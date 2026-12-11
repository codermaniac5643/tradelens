"""Daily klines from Binance's public market-data API (no API key needed). Crypto counterpart of upstox.py.

Binance days run 00:00-24:00 UTC. The current (unfinished) UTC day is never stored: candles whose close time is
in the future are dropped. If api.binance.com is blocked in your region the mirror data-api.binance.vision is tried.
"""
from __future__ import annotations

import time
from datetime import datetime, timezone

import pandas as pd

from . import market_data as md
from .http import HttpError, get_json

BASES = ("https://api.binance.com", "https://data-api.binance.vision")
FUTURES_BASE = "https://fapi.binance.com"   # USDT-margined perpetuals: longer history for newer listings
PAGE = 1000
OVERLAP_TOLERANCE = 0.01
REQUEST_GAP = 0.1
DEFAULT_START = "2023-01-01"      # where the shipped crypto Excel files start


def parse_klines(rows: list, now_ms: int) -> pd.DataFrame:
    """Binance kline rows -> OHLCV frame indexed by UTC Date; unfinished candles are dropped."""
    done = [r for r in rows if int(r[6]) <= now_ms]
    if not done:
        return pd.DataFrame(columns=md.OHLCV, index=pd.DatetimeIndex([], name="Date"))
    df = pd.DataFrame([[r[0], r[1], r[2], r[3], r[4], r[5]] for r in done], columns=["Date", *md.OHLCV])
    df["Date"] = pd.to_datetime(df["Date"].astype("int64"), unit="ms").dt.normalize()
    return df.drop_duplicates("Date").set_index("Date").sort_index().astype(float)


def fetch_klines(symbol: str, start_ms: int, now_ms: int, *, get=get_json, sleep=time.sleep,
                 futures: bool = False) -> pd.DataFrame:
    parts, cur = [], start_ms
    while True:
        rows, last_err = None, None
        for base in ((FUTURES_BASE,) if futures else BASES):
            try:
                path = "fapi/v1" if futures else "api/v3"
                rows = get(f"{base}/{path}/klines?symbol={symbol}&interval=1d&startTime={cur}&limit={PAGE}")
                break
            except HttpError as e:
                last_err = e
                if e.status not in (451, 403, None):      # geo-block / network: try the mirror; anything else is final
                    raise
        if rows is None:
            raise last_err
        if not rows:
            break
        parts.append(parse_klines(rows, now_ms))
        if len(rows) < PAGE:
            break
        cur = int(rows[-1][0]) + 86_400_000
        sleep(REQUEST_GAP)
    parts = [p for p in parts if len(p)]
    if not parts:
        return pd.DataFrame(columns=md.OHLCV, index=pd.DatetimeIndex([], name="Date"))
    return pd.concat(parts).sort_index()[lambda d: ~d.index.duplicated(keep="last")]


def refresh_symbol(symbol: str, *, now: datetime | None = None, get=get_json, sleep=time.sleep) -> dict:
    now = now or datetime.now(timezone.utc)
    now_ms = int(now.timestamp() * 1000)
    cached = md.load_bars("crypto", symbol)
    if cached is None or cached.empty:
        last, start = None, pd.Timestamp(DEFAULT_START, tz="UTC")
    else:
        last = cached.index.max()
        start = last.tz_localize("UTC")                  # re-fetch the last day to verify the overlap
    fut = "futures" in str(md.list_symbols("crypto").get(symbol, {}).get("source", ""))   # pairs added from futures stay on futures
    try:
        fetched = fetch_klines(symbol, int(start.timestamp() * 1000), now_ms, get=get, sleep=sleep, futures=fut)
    except HttpError as e:
        return {"symbol": symbol, "status": "error", "error": str(e)}
    if last is not None and last in fetched.index:
        a, b = float(cached.loc[last, "Close"]), float(fetched.loc[last, "Close"])
        if abs(b / a - 1) > OVERLAP_TOLERANCE:
            return {"symbol": symbol, "status": "overlap_mismatch",
                    "error": f"close on {last.date()} differs (cache {a:g} vs Binance {b:g})"}
    new = fetched if last is None else fetched[fetched.index > last]
    if new.empty:
        return {"symbol": symbol, "status": "up_to_date" if last is not None else "no_new_bars",
                "last": str(last.date()) if last is not None else None}
    return {"symbol": symbol, "status": "updated", "meta": md.merge_new_bars("crypto", symbol, new)}


MIN_HISTORY_BARS = 300


def add_symbol(symbol: str, *, start: str = "2024-01-01", now: datetime | None = None, get=get_json) -> dict:
    """Fetch a crypto pair that isn't cached yet (spot first; futures if spot has little history) and store it.

    Only the public symbol name is sent. Returns {"symbol", "status", "source", "rows"}."""
    symbol = symbol.strip().upper()
    now_ms = int((now or datetime.now(timezone.utc)).timestamp() * 1000)
    start_ms = int(pd.Timestamp(start).timestamp() * 1000)
    best, source = pd.DataFrame(), None
    for fut in (False, True):
        try:
            df = fetch_klines(symbol, start_ms, now_ms, get=get, futures=fut)
        except HttpError as e:
            if e.status in (400, 404) or fut:      # unknown symbol on this market
                continue
            raise
        if len(df) > len(best):
            best, source = df, "futures" if fut else "spot"
        if len(best) >= MIN_HISTORY_BARS:
            break
    if best.empty:
        return {"symbol": symbol, "status": "not_found"}
    best, _ = md.clean_ohlc(best)
    md._write_parquet(best, md.symbol_path("crypto", symbol))
    md.update_manifest("crypto", {symbol: {"rows": int(len(best)), **md._meta(best), "source": f"binance {source}"}})
    return {"symbol": symbol, "status": "added", "source": source, "rows": int(len(best))}
