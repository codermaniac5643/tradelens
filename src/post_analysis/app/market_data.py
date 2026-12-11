"""Market-data cache for the chart app.

Stocks: built from the QuantForge NSE backup (decade of daily bhavcopy, RAW unadjusted prices), then kept
current by the Upstox refresh. Crypto: built from data/raw/crypto_data, kept current by the Binance refresh.
One parquet per symbol under data/cache/{stocks,crypto}/ with columns Open High Low Close Volume (index Date).

The backup is only ever READ. Prices are raw (not split/bonus adjusted): see ``find_gaps`` for the notice.
"""
from __future__ import annotations

import json
import os
import tempfile
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd

from .. import config as C

OHLCV = ["Open", "High", "Low", "Close", "Volume"]
PRICE = ["Open", "High", "Low", "Close"]
# Equity-like NSE series, best first: the first one listed wins when a symbol appears twice on a day
EQUITY_SERIES = ("EQ", "BE", "BZ", "SM", "ST")
GAP_NOTICE = 0.40     # a one-day move bigger than this is flagged as a possible unadjusted corporate action


# ---------- small io helpers ----------
def _safe(symbol: str) -> str:
    return symbol.replace("/", "_")


def cache_dir(market: str) -> Path:
    return C.CRYPTO_CACHE_DIR if market == "crypto" else C.STOCK_CACHE_DIR


def symbol_path(market: str, symbol: str) -> Path:
    return cache_dir(market) / f"{_safe(symbol)}.parquet"


def _atomic_write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def _write_parquet(df: pd.DataFrame, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    os.close(fd)
    try:
        df.to_parquet(tmp)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


# ---------- cleaning ----------
def clean_ohlc(df: pd.DataFrame) -> tuple[pd.DataFrame, dict]:
    """Drop rows with missing/non-positive prices, repair high/low that don't bound open/close."""
    stats = {"non_positive_dropped": 0, "high_low_fixed": 0}
    px = df[PRICE]
    bad = px.isna().any(axis=1) | (px <= 0).any(axis=1)
    stats["non_positive_dropped"] = int(bad.sum())
    df = df[~bad].copy()
    hi, lo = df[PRICE].max(axis=1), df[PRICE].min(axis=1)
    fix = (df["High"] < hi) | (df["Low"] > lo)
    stats["high_low_fixed"] = int(fix.sum())
    df["High"], df["Low"] = hi, lo
    df["Volume"] = df["Volume"].fillna(0).clip(lower=0)
    return df, stats


def find_gaps(df: pd.DataFrame, threshold: float = GAP_NOTICE) -> list[dict]:
    """One-day close-to-close moves beyond `threshold`: likely a split/bonus in the raw (unadjusted) series."""
    if len(df) < 2:
        return []
    ret = df["Close"].pct_change().abs()
    hits = ret[ret > threshold]
    return [{"date": str(i.date()), "move": round(float(v), 3)} for i, v in hits.items()]


# ---------- backup readers ----------
def load_backup_daily(backup_dir: Path | None = None, years=None) -> tuple[dict[str, pd.DataFrame], pd.DataFrame]:
    """Read the NSE backup. Returns ({symbol: OHLCV frame indexed by Date}, indices frame)."""
    backup = Path(backup_dir or C.NSE_BACKUP_DIR)
    files = sorted((backup / "daily").glob("*.parquet"))
    if not files:
        raise FileNotFoundError(f"No daily parquet files in {backup / 'daily'}")
    rank = {s: i for i, s in enumerate(EQUITY_SERIES)}
    cols = ["date", "series", "symbol", "security", "open", "high", "low", "close", "volume", "index_flag"]
    eq_parts, idx_parts = [], []
    for f in files:
        if years and int(f.stem) not in years:
            continue
        d = pd.read_parquet(f, columns=cols)
        d["date"] = d["date"].astype("datetime64[ns]")
        idx = d[(d["symbol"] == "") & (d["index_flag"] == "Y")]
        idx_parts.append(idx.assign(security=idx["security"].str.strip())
                         [["date", "security", "open", "high", "low", "close", "volume"]])
        eq = d[(d["symbol"] != "") & d["series"].isin(EQUITY_SERIES)].copy()
        eq["_rank"] = eq["series"].map(rank)
        eq = eq.sort_values(["symbol", "date", "_rank"]).drop_duplicates(["symbol", "date"], keep="first")
        eq_parts.append(eq[["date", "symbol", "open", "high", "low", "close", "volume"]])
    eq = pd.concat(eq_parts, ignore_index=True)
    eq.columns = ["Date", "symbol", *OHLCV]
    eq = eq.drop_duplicates(["symbol", "Date"], keep="last")        # a symbol can span the year files
    per_symbol = {sym: g.drop(columns="symbol").set_index("Date").sort_index()
                  for sym, g in eq.groupby("symbol", sort=False)}
    indices = pd.concat(idx_parts, ignore_index=True)
    indices.columns = ["Date", "name", *OHLCV]
    return per_symbol, indices.drop_duplicates(["name", "Date"], keep="last")


def read_symbol_changes(backup_dir: Path | None = None) -> pd.DataFrame:
    path = Path(backup_dir or C.NSE_BACKUP_DIR) / "symbolchange.csv"
    if not path.exists():
        return pd.DataFrame(columns=["old", "new", "eff"])
    df = pd.read_csv(path)
    df.columns = [c.strip() for c in df.columns]
    out = pd.DataFrame({"old": df["OLD SYMBOL"].astype(str).str.strip(),
                        "new": df["NEW SYMBOL"].astype(str).str.strip(),
                        "eff": pd.to_datetime(df["EFFECTIVE DATE"].astype(str).str.strip(),
                                              format="%d-%b-%Y", errors="coerce")})
    return out.dropna().query("old != new").sort_values("eff", kind="stable").reset_index(drop=True)


def stitch_renames(per_symbol: dict[str, pd.DataFrame], changes: pd.DataFrame) -> dict:
    """
    Join history under an old ticker onto the new one (e.g. ZOMATO -> ETERNAL). Conservative: only moves
    rows dated before the effective date, only when the new ticker has no rows before it and no date overlaps.
    Boundary price jumps are reported, never repaired. Mutates ``per_symbol``.
    """
    report: dict = {"applied": [], "skipped": [], "boundary_jumps": []}
    for old, new, eff in changes.itertuples(index=False):
        old_df = per_symbol.get(old)
        if old_df is None or old_df.empty:
            continue
        pre, post = old_df[old_df.index < eff], old_df[old_df.index >= eff]
        if pre.empty:
            continue
        new_df = per_symbol.get(new)
        if new_df is not None and not new_df.empty:
            if new_df.index.min() < eff:
                report["skipped"].append({"old": old, "new": new, "why": "new ticker already trades before the change"})
                continue
            if pre.index.intersection(new_df.index).size:
                report["skipped"].append({"old": old, "new": new, "why": "dates overlap"})
                continue
            joined = pd.concat([pre, new_df]).sort_index()
            first_new = float(new_df["Close"].iloc[0])
        else:
            joined, first_new = pre, None
        if first_new:
            ratio = first_new / float(pre["Close"].iloc[-1])
            if ratio < 0.5 or ratio > 2:
                report["boundary_jumps"].append({"old": old, "new": new, "date": str(eff.date()), "ratio": round(ratio, 3)})
        per_symbol[new] = joined
        if post.empty:
            del per_symbol[old]
        else:
            per_symbol[old] = post
        report["applied"].append({"old": old, "new": new, "effective": str(eff.date()), "rows": int(len(pre))})
    return report


# ---------- manifest ----------
def read_manifest() -> dict:
    if C.MANIFEST_FILE.exists():
        return json.loads(C.MANIFEST_FILE.read_text())
    return {}


def write_manifest(manifest: dict) -> None:
    _atomic_write_bytes(C.MANIFEST_FILE, json.dumps(manifest, indent=1, sort_keys=True).encode())


def _meta(df: pd.DataFrame, **extra) -> dict:
    return {"first": str(df.index.min().date()), "last": str(df.index.max().date()), "rows": int(len(df)), **extra}


# ---------- build caches ----------
def build_stock_cache(backup_dir: Path | None = None, years=None, progress=print) -> dict:
    """Backup -> data/cache/stocks/*.parquet + indices.parquet + manifest. Safe to re-run (rewrites the cache)."""
    progress("Reading NSE backup ...")
    per_symbol, indices = load_backup_daily(backup_dir, years)
    progress(f"  {len(per_symbol)} symbols, {len(indices)} index rows")
    stitch = stitch_renames(per_symbol, read_symbol_changes(backup_dir))
    progress(f"  stitched {len(stitch['applied'])} renames ({len(stitch['skipped'])} skipped, "
             f"{len(stitch['boundary_jumps'])} boundary jumps)")
    manifest = read_manifest()
    totals = {"non_positive_dropped": 0, "high_low_fixed": 0}
    for sym in list(per_symbol):                          # clean first: the adjuster needs valid closes
        per_symbol[sym], st = clean_ohlc(per_symbol[sym])
        for k in totals:
            totals[k] += st[k]
        if per_symbol[sym].empty:
            del per_symbol[sym]
    from . import adjust                                   # local import: adjust imports EQUITY_SERIES from here
    adj = adjust.adjust_all(per_symbol, adjust.load_actions(backup_dir, years), rename_map())
    by_reason: dict = {}
    for evs in adj["skipped"].values():
        for e in evs:
            key = e["why"].split(" (")[0]
            by_reason[key] = by_reason.get(key, 0) + 1
    progress(f"  adjusted {sum(len(v) for v in adj['applied'].values())} split/bonus events in "
             f"{len(adj['applied'])} symbols; skipped {by_reason}")
    entries = {}
    C.STOCK_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    for old in C.STOCK_CACHE_DIR.glob("*.parquet"):      # drop symbols that no longer exist after stitching
        if old.stem not in {_safe(s) for s in per_symbol}:
            old.unlink()
    for sym, df in per_symbol.items():
        _write_parquet(df, symbol_path("stocks", sym))
        extra = {}
        if sym in adj["applied"]:
            extra["adjusted"] = adj["applied"][sym]
        if sym in adj["skipped"]:
            extra["unadjusted_notices"] = adj["skipped"][sym]
        gaps = find_gaps(df)
        if gaps:
            extra["gaps"] = gaps
        entries[sym] = _meta(df, **extra)
    idx, _ = clean_ohlc(indices.set_index("Date"))
    _write_parquet(idx.reset_index(), C.INDEX_CACHE_FILE)
    manifest["stocks"] = entries
    manifest["stocks_build"] = {"source": str(backup_dir or C.NSE_BACKUP_DIR), "cleaning": totals,
                                "stitch": stitch, "symbols": len(entries),
                                "adjust": {"symbols_adjusted": len(adj["applied"]),
                                           "events_applied": sum(len(v) for v in adj["applied"].values()),
                                           "skipped_by_reason": by_reason,
                                           "events_for_unknown_symbols": adj["events_for_unknown_symbols"]}}
    manifest["indices"] = {n: _meta(g.set_index("Date")) for n, g in idx.reset_index().groupby("name")}
    write_manifest(manifest)
    progress(f"Stock cache ready: {len(entries)} symbols, cleaning {totals}")
    return manifest["stocks_build"]


def build_crypto_cache(progress=print) -> dict:
    """data/raw/crypto_data/*.xlsx -> data/cache/crypto/*.parquet + manifest."""
    from ..data_loader import load_stock_data
    progress("Reading crypto Excel files ...")
    data = load_stock_data("crypto_data")
    manifest = read_manifest()
    entries = {}
    for sym, df in data.items():
        df, _ = clean_ohlc(df[OHLCV].dropna(subset=PRICE))
        if df.empty:
            continue
        _write_parquet(df, symbol_path("crypto", sym))
        gaps = find_gaps(df)
        entries[sym] = _meta(df, **({"gaps": gaps} if gaps else {}))
    manifest["crypto"] = entries
    write_manifest(manifest)
    progress(f"Crypto cache ready: {len(entries)} symbols")
    return {"symbols": len(entries)}


# ---------- reading ----------
def list_symbols(market: str = "stocks") -> dict[str, dict]:
    return read_manifest().get(market, {})


def load_bars(market: str, symbol: str) -> pd.DataFrame | None:
    path = symbol_path(market, symbol)
    return pd.read_parquet(path) if path.exists() else None


def load_index(name: str = C.NIFTY_INDEX_NAME) -> pd.Series | None:
    if not C.INDEX_CACHE_FILE.exists():
        return None
    df = pd.read_parquet(C.INDEX_CACHE_FILE)
    df = df[df["name"] == name]
    return df.set_index("Date")["Close"].sort_index() if len(df) else None


def load_benchmark(market: str = "stocks") -> tuple[str, pd.Series | None]:
    """(label, close series): Nifty 50 for stocks, BTCUSDT for crypto."""
    if market == "crypto":
        bars = load_bars("crypto", "BTCUSDT")
        return "BTC", (bars["Close"] if bars is not None else None)
    return "Nifty 50", load_index()


def merge_new_bars(market: str, symbol: str, new: pd.DataFrame) -> dict:
    """Append `new` bars (index Date, OHLCV columns) to the cached symbol; new rows win on the same date."""
    new = new[OHLCV].copy()
    new.index = pd.DatetimeIndex(new.index).normalize()
    old = load_bars(market, symbol)
    merged = new if old is None else pd.concat([old[~old.index.isin(new.index)], new])
    merged, _ = clean_ohlc(merged.sort_index())
    added = len(merged) - (0 if old is None else len(old))
    _write_parquet(merged, symbol_path(market, symbol))
    return {"added": int(added), **_meta(merged)}


def merge_index_bars(name: str, new: pd.DataFrame) -> dict:
    """Append bars for one NSE index (e.g. "Nifty 50") into indices.parquet; new rows win on the same date."""
    new = new[OHLCV].copy()
    new.index = pd.DatetimeIndex(new.index).normalize()
    new = new.rename_axis("Date").reset_index().assign(name=name)
    if C.INDEX_CACHE_FILE.exists():
        old = pd.read_parquet(C.INDEX_CACHE_FILE)
        keep = old[~((old["name"] == name) & old["Date"].isin(new["Date"]))]
        merged = pd.concat([keep, new], ignore_index=True)
    else:
        merged = new
    merged = merged.sort_values(["name", "Date"], ignore_index=True)
    _write_parquet(merged, C.INDEX_CACHE_FILE)
    mine = merged[merged["name"] == name].set_index("Date")
    return {"rows": int(len(mine)), **_meta(mine)}


def update_manifest(market: str, updates: dict[str, dict]) -> None:
    manifest = read_manifest()
    manifest.setdefault(market, {}).update(updates)
    write_manifest(manifest)


# ---------- symbol resolution (aliases / ISIN / renames) ----------
@lru_cache(maxsize=1)
def _securities() -> pd.DataFrame:
    path = Path(C.NSE_BACKUP_DIR) / "securities.csv"
    if not path.exists():
        return pd.DataFrame({"SYMBOL": [], "ISIN NUMBER": []})
    df = pd.read_csv(path)
    df.columns = [c.strip() for c in df.columns]
    df["SYMBOL"] = df["SYMBOL"].astype(str).str.strip()
    df["ISIN NUMBER"] = df["ISIN NUMBER"].astype(str).str.strip()
    return df


def isin_to_symbol() -> dict[str, str]:
    s = _securities()
    return dict(zip(s["ISIN NUMBER"], s["SYMBOL"]))


def symbol_to_isin() -> dict[str, str]:
    s = _securities()
    return dict(zip(s["SYMBOL"], s["ISIN NUMBER"]))


@lru_cache(maxsize=1)
def rename_map() -> dict[str, str]:
    """old ticker -> current ticker, following chains (A->B->C gives A->C)."""
    step = {r.old: r.new for r in read_symbol_changes().itertuples()}
    out = {}
    for old in step:
        cur, seen = old, {old}
        while cur in step and step[cur] not in seen:
            cur = step[cur]
            seen.add(cur)
        out[old] = cur
    return out


def load_aliases() -> dict[str, str]:
    if C.ALIASES_FILE.exists():
        raw = json.loads(C.ALIASES_FILE.read_text())
        return {k.strip().upper(): v.strip().upper() for k, v in raw.items() if not k.startswith("_")}
    return {}


def save_aliases(aliases: dict[str, str]) -> None:
    _atomic_write_bytes(C.ALIASES_FILE, json.dumps(dict(sorted(aliases.items())), indent=1).encode())


def resolve_symbol(symbol: str, known, isin: str | None = None) -> tuple[str | None, str]:
    """Map a journal symbol to a cached ticker. Order: exact, ISIN, alias file, NSE rename. -> (symbol|None, how)"""
    s = (symbol or "").strip().upper()
    if s in known:
        return s, "exact"
    if isin:
        via = isin_to_symbol().get(isin.strip())
        if via and via in known:
            return via, "isin"
    alias = load_aliases().get(s)
    if alias and alias in known:
        return alias, "alias"
    renamed = rename_map().get(s)
    if renamed and renamed in known:
        return renamed, "rename"
    return None, "unmatched"
