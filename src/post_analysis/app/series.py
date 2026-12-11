"""Builds the JSON payload the chart UI needs for one symbol: bars, indicators, benchmark, RS, stats.

All indicator maths comes from ``post_analysis.indicators`` (shared with the printable matplotlib render).
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .. import indicators as ind
from . import market_data as md

TIMEFRAMES = {"D": None, "W": "W-FRI", "M": "ME"}
AGG = {"Open": "first", "High": "max", "Low": "min", "Close": "last", "Volume": "sum"}


def resample(df: pd.DataFrame, tf: str) -> pd.DataFrame:
    rule = TIMEFRAMES[tf]
    if rule is None:
        return df
    return df.resample(rule).agg(AGG).dropna(subset=["Open", "High", "Low", "Close"])


def _clean(values) -> list:
    """NaN/inf -> None so the JSON is valid."""
    arr = np.asarray(values, dtype=float)
    return [None if not np.isfinite(v) else float(v) for v in arr]


def build_payload(market: str, symbol: str, tf: str = "D") -> dict | None:
    bars = md.load_bars(market, symbol)
    if bars is None or bars.empty:
        return None
    bars = bars.dropna(subset=["Open", "High", "Low", "Close"])
    daily_last = bars.index.max()
    df = resample(bars, tf)
    kind = "crypto" if market == "crypto" else "stock"
    df = ind.add_marketsmith_indicators(df, warm=True)

    bench_name, bench = md.load_benchmark(market)
    bench_on = bench is not None and not (market == "crypto" and symbol == C_BENCH)
    bench_vals = rs_vals = None
    if bench_on:
        b = bench.sort_index()
        if tf != "D":
            b = b.resample(TIMEFRAMES[tf]).last().dropna()
        b = b.reindex(df.index, method="ffill")
        if b.notna().any():
            bench_vals = ind.smooth_benchmark(b)
            rs_vals = ind.relative_strength(df["Close"], b)
            raw_bench = b
        else:
            bench_on = False

    year_bars = ind.YEAR_BARS[kind] if tf == "D" else {"W": 52, "M": 12}[tf]
    last, prev = float(df["Close"].iloc[-1]), float(df["Close"].iloc[-2]) if len(df) > 1 else float("nan")
    year = df.iloc[-year_bars:]
    stats = {
        "last": last, "change": last - prev, "changePct": (last / prev - 1) * 100 if prev == prev else None,
        "avgVolume": float(df["VolAvg"].iloc[-1]),
        "offHigh": (last / float(year["High"].max()) - 1) * 100,
        "yearHigh": float(year["High"].max()), "yearLow": float(year["Low"].min()),
    }
    out = {
        "symbol": symbol, "market": market, "kind": kind, "tf": tf, "lastDate": str(daily_last.date()),
        "time": [d.strftime("%Y-%m-%d") for d in df.index],
        "open": _clean(df["Open"]), "high": _clean(df["High"]), "low": _clean(df["Low"]),
        "close": _clean(df["Close"]), "volume": _clean(df["Volume"]), "volAvg": _clean(df["VolAvg"]),
        "ma": {f"{k}{n}": _clean(df[f"{k}{n}"]) for k, n, _ in ind.MARKETSMITH_MAS},
        "benchmark": None, "stats": stats,
    }
    if bench_on:
        out["benchmark"] = {"name": bench_name, "smooth": _clean(bench_vals), "raw": _clean(raw_bench),
                            "rs": _clean(rs_vals)}
    return out


from .. import config as _C  # noqa: E402
C_BENCH = _C.CRYPTO_BENCHMARK
