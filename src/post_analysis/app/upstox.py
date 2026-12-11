"""Daily candles from Upstox's public historical-candle API (stocks + Nifty 50).

Reuses the approach from notebooks/data_scraper_test.ipynb: instrument key ``NSE_EQ|<ISIN>`` /
``NSE_INDEX|Nifty 50``, endpoint ``/v3/historical-candle/{key}/days/1/{to}/{from}``. The notebook dropped the
Close column; here every OHLCV field is kept. Only bars after the cached last date are added.
Optional env var UPSTOX_ACCESS_TOKEN is sent as a bearer token if the endpoint ever requires auth.
"""
from __future__ import annotations

import gzip
import json
import os
import time
import urllib.parse
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pandas as pd

from .. import config as C
from . import market_data as md
from .http import HttpError, get_bytes, get_json

BASE = "https://api.upstox.com/v3/historical-candle"
MASTER_URL = "https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz"
IST = ZoneInfo("Asia/Kolkata")
EOD_READY_HOUR = 16            # IST: today's daily candle is treated as final only after 16:00
CHUNK_DAYS = 360               # request window (kept under the API's per-call limit)
OVERLAP_TOLERANCE = 0.01       # cached vs Upstox close on the overlap day must agree within 1%
REQUEST_GAP = 0.2              # seconds between requests (~5/s)
MASTER_CACHE = C.CACHE_DIR / "upstox_instruments.json"


def _headers() -> dict:
    token = os.environ.get("UPSTOX_ACCESS_TOKEN")
    return {"Authorization": f"Bearer {token}"} if token else {}


def last_final_day(now: datetime | None = None) -> date:
    """Most recent date whose daily candle should be final: today after 16:00 IST on a weekday, else the
    previous weekday. (Exchange holidays simply return no candle and are reported as 'no new bars'.)"""
    now = (now or datetime.now(IST)).astimezone(IST)
    day = now.date()
    if now.hour < EOD_READY_HOUR or day.weekday() >= 5:
        day -= timedelta(days=1)
    while day.weekday() >= 5:
        day -= timedelta(days=1)
    return day


# ---------- instrument keys ----------
def _load_master(refresh: bool = False, get_bytes_fn=get_bytes) -> dict[str, str]:
    """trading_symbol -> instrument_key for NSE_EQ, from Upstox's public instrument file (cached a week)."""
    if MASTER_CACHE.exists() and not refresh and time.time() - MASTER_CACHE.stat().st_mtime < 7 * 86400:
        return json.loads(MASTER_CACHE.read_text())
    raw = json.loads(gzip.decompress(get_bytes_fn(MASTER_URL, timeout=120)))
    keys = {i["trading_symbol"]: i["instrument_key"] for i in raw
            if i.get("segment") == "NSE_EQ" and i.get("trading_symbol") and i.get("instrument_key")}
    MASTER_CACHE.parent.mkdir(parents=True, exist_ok=True)
    MASTER_CACHE.write_text(json.dumps(keys))
    return keys


def instrument_key(symbol: str, get_bytes_fn=get_bytes) -> str | None:
    """NSE_EQ|ISIN from the NSE securities list (no download); falls back to Upstox's instrument master."""
    isin = md.symbol_to_isin().get(symbol)
    if isin and isin.startswith("INE"):
        return f"NSE_EQ|{isin}"
    try:
        return _load_master(get_bytes_fn=get_bytes_fn).get(symbol)
    except HttpError:
        return None


# ---------- candles ----------
def parse_candles(payload: dict) -> pd.DataFrame:
    """Upstox payload -> OHLCV frame indexed by Date (newest-first input is sorted ascending)."""
    candles = (payload or {}).get("data", {}).get("candles", [])
    if not candles:
        return pd.DataFrame(columns=md.OHLCV, index=pd.DatetimeIndex([], name="Date"))
    df = pd.DataFrame([c[:6] for c in candles], columns=["Date", *md.OHLCV])
    df["Date"] = pd.to_datetime(df["Date"].str[:10])          # "2026-12-07T00:00:00+05:30" -> 2026-12-07
    return df.drop_duplicates("Date").set_index("Date").sort_index().astype(float)


def fetch_daily(key: str, start: date, end: date, *, get=get_json, sleep=time.sleep) -> pd.DataFrame:
    """Daily bars for [start, end] inclusive, fetched in chunks."""
    parts, cur = [], start
    while cur <= end:
        stop = min(cur + timedelta(days=CHUNK_DAYS), end)
        url = f"{BASE}/{urllib.parse.quote(key, safe='')}/days/1/{stop.isoformat()}/{cur.isoformat()}"
        parts.append(parse_candles(get(url, _headers())))
        cur = stop + timedelta(days=1)
        if cur <= end:
            sleep(REQUEST_GAP)
    parts = [p for p in parts if len(p)]
    if not parts:
        return pd.DataFrame(columns=md.OHLCV, index=pd.DatetimeIndex([], name="Date"))
    return pd.concat(parts).sort_index()[lambda d: ~d.index.duplicated(keep="last")]


def _new_bars(cached: pd.DataFrame | None, fetched: pd.DataFrame, end: date) -> tuple[pd.DataFrame | None, str | None]:
    """Cut `fetched` down to bars after the cache; verify the overlap day agrees with the cache."""
    fetched = fetched[fetched.index <= pd.Timestamp(end)]
    if cached is None or cached.empty:
        return (fetched if len(fetched) else None), None
    last = cached.index.max()
    if last in fetched.index:
        a, b = float(cached.loc[last, "Close"]), float(fetched.loc[last, "Close"])
        if abs(b / a - 1) > OVERLAP_TOLERANCE:
            return None, f"close on {last.date()} differs (cache {a:g} vs Upstox {b:g}): possible split/bonus adjustment"
    new = fetched[fetched.index > last]
    return (new if len(new) else None), None


# ---------- refresh ----------
def refresh_symbol(symbol: str, *, now: datetime | None = None, get=get_json, sleep=time.sleep,
                   key: str | None = None) -> dict:
    """Bring one stock up to date. Returns {symbol, status, ...}. Never raises for per-symbol problems."""
    end = last_final_day(now)
    cached = md.load_bars("stocks", symbol)
    last = None if cached is None or cached.empty else cached.index.max().date()
    if last is not None and last >= end:
        return {"symbol": symbol, "status": "up_to_date", "last": str(last)}
    key = key or instrument_key(symbol)
    if not key:
        return {"symbol": symbol, "status": "no_instrument_key"}
    start = last if last else date(2010, 1, 1)
    try:
        fetched = fetch_daily(key, start, end, get=get, sleep=sleep)
    except HttpError as e:
        return {"symbol": symbol, "status": "error", "error": str(e)}
    new, problem = _new_bars(cached, fetched, end)
    if problem:
        return {"symbol": symbol, "status": "adjusted_mismatch", "error": problem}
    if new is None:
        return {"symbol": symbol, "status": "no_new_bars", "last": str(last) if last else None}
    meta = md.merge_new_bars("stocks", symbol, new)
    return {"symbol": symbol, "status": "updated", "meta": meta}


def refresh_index(name: str = C.NIFTY_INDEX_NAME, key: str = C.UPSTOX_NIFTY_KEY, *, now: datetime | None = None,
                  get=get_json, sleep=time.sleep) -> dict:
    end = last_final_day(now)
    series = md.load_index(name)
    cached = None if series is None else pd.DataFrame({"Close": series})
    last = None if cached is None else cached.index.max().date()
    if last is not None and last >= end:
        return {"symbol": name, "status": "up_to_date", "last": str(last)}
    try:
        fetched = fetch_daily(key, last or date(2010, 1, 1), end, get=get, sleep=sleep)
    except HttpError as e:
        return {"symbol": name, "status": "error", "error": str(e)}
    new, problem = _new_bars(cached, fetched, end)
    if problem:
        return {"symbol": name, "status": "adjusted_mismatch", "error": problem}
    if new is None:
        return {"symbol": name, "status": "no_new_bars", "last": str(last) if last else None}
    return {"symbol": name, "status": "updated", "meta": md.merge_index_bars(name, new)}
