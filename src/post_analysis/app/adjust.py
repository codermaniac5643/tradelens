"""Split / bonus adjustment for the raw NSE backup prices.

The backup holds RAW prices, so a 5:1 split shows up as an 80% cliff. Upstox candles (used for the daily
refresh) are already split-adjusted, so the cache must be too or the two would not join.

Same approach as QuantForge's backtesting/data/adjust.py (notice wording parsed with the same patterns), kept
deliberately small: only splits and bonuses, and an event is applied only when the PRICE confirms it (the close
actually drops by about the stated factor within a few bars of the ex-date). Rights issues, demergers/schemes and
anything unreadable or unconfirmed are listed in the report and never guessed. Dividends are not adjusted.
"""
from __future__ import annotations

import math
import re
from pathlib import Path

import numpy as np
import pandas as pd

from .. import config as C
from .market_data import EQUITY_SERIES

_SPLIT = re.compile(r"SPL[A-Z]*[^0-9]{0,12}?R[SE]\.?\s*(\d+(?:\.\d+)?)\s*(?:/-)?\s*TO\s*(?:R[SE]\.?)?\s*(\d+(?:\.\d+)?)")
_BONUS = re.compile(r"\bBON(?:US)?\s*-?\s*(\d+)\s*:\s*(\d+)")
_BREAK = re.compile(r"DE-?MERGER|SCHEME|SCHM|SCH OF|SCH ?AGMT|AMALG|AMLGM|ARRANGEMENT|CAPITAL RED")
_RIGHTS = re.compile(r"\bR(?:IGHTS?|GHTS?|HTS?)\s*:?\s*\d+\s*:\s*\d+")
_HINT = re.compile(r"\bBON(?!D)|BONUS|SPLIT|SPLT|FVSPL|FV SPL|CONSOL")

SEARCH_BARS = 3            # the price move may land a few bars off the stated ex-date
CONFIRM_TOLERANCE = 0.30   # |observed move / stated factor - 1| allowed
CONFIRM_BELOW = 0.80       # factors at/above this (tiny splits/bonuses) are applied as stated, not confirmed


def parse_purpose(purpose: str) -> tuple[float | None, str]:
    """-> (price factor, kind). kind: split|bonus|split+bonus, or break|rights|unread|none (factor None)."""
    text = " ".join(str(purpose).upper().split())
    if _BREAK.search(text):
        return None, "break"
    factor, kinds = 1.0, []
    m = _SPLIT.search(text)
    if m and float(m[1]) > 0 and float(m[2]) > 0 and m[1] != m[2]:
        factor *= float(m[2]) / float(m[1])
        kinds.append("split")
    m = _BONUS.search(text)
    if m and int(m[1]) > 0 and int(m[2]) > 0:
        factor *= int(m[2]) / (int(m[1]) + int(m[2]))
        kinds.append("bonus")
    if kinds:
        return factor, "+".join(kinds)
    if _RIGHTS.search(text):
        return None, "rights"
    return None, "unread" if _HINT.search(text) else "none"


def load_actions(backup_dir: Path | None = None, years=None) -> pd.DataFrame:
    """(symbol, ex_date, purpose) rows that could change the share price, deduplicated."""
    backup = Path(backup_dir or C.NSE_BACKUP_DIR)
    parts = []
    for f in sorted((backup / "actions").glob("*.parquet")):
        if years and int(f.stem) not in years:
            continue
        d = pd.read_parquet(f, columns=["series", "symbol", "ex_date", "purpose"])
        d = d[d["series"].isin(EQUITY_SERIES) & (d["symbol"] != "") & d["ex_date"].notna()]
        parts.append(d[d["purpose"].str.upper().str.contains(_HINT.pattern + "|" + _BREAK.pattern + "|RIGHTS|RGHTS|RHTS",
                                                              regex=True, na=False)][["symbol", "ex_date", "purpose"]])
    if not parts:
        return pd.DataFrame(columns=["symbol", "ex_date", "purpose"])
    out = pd.concat(parts, ignore_index=True)
    out["ex_date"] = pd.to_datetime(out["ex_date"]).astype("datetime64[ns]")
    return out.drop_duplicates().sort_values(["symbol", "ex_date"], ignore_index=True)


def _locate(close: pd.Series, ex_date: pd.Timestamp, factor: float) -> tuple[int | None, float | None]:
    """Bar position (first bar at/after the split) whose close/previous-close best matches `factor`."""
    pos = int(close.index.searchsorted(ex_date))
    best, best_err, best_move = None, None, None
    for i in range(max(1, pos - SEARCH_BARS), min(len(close), pos + SEARCH_BARS + 1)):
        move = close.iloc[i] / close.iloc[i - 1]
        err = abs(math.log(move / factor))
        if best_err is None or err < best_err:
            best, best_err, best_move = i, err, float(move)
    return best, best_move


def adjust_symbol(df: pd.DataFrame, events: pd.DataFrame) -> tuple[pd.DataFrame, list, list]:
    """Apply confirmed split/bonus events to one symbol. -> (adjusted frame, applied, skipped).

    Notices on the same ex-date are judged together: a split and a bonus announced separately for one day
    combine multiplicatively, and the candidate (each factor alone, or all of them) closest to the observed price
    move is the one tested. Duplicate wordings of the same notice (equal factors) count once."""
    applied, skipped, boundaries = [], [], []
    for ex_date, grp in events.groupby("ex_date", sort=True):
        purposes = list(dict.fromkeys(grp["purpose"]))
        parsed = [parse_purpose(p) for p in purposes]
        entry = {"ex_date": str(ex_date.date()), "purpose": " | ".join(purposes)}
        unique = sorted({(kind, round(f, 6)) for f, kind in parsed if f is not None})   # duplicate wordings count once
        factors = [f for _, f in unique]
        if not factors:
            for (_, kind), p in zip(parsed, purposes):
                if kind in ("break", "rights", "unread"):
                    skipped.append({"ex_date": entry["ex_date"], "purpose": p, "why": kind})
            continue
        if len(df) < 2 or ex_date <= df.index[0] or ex_date > df.index[-1] + pd.Timedelta(days=SEARCH_BARS):
            skipped.append({**entry, "why": "outside price history"})
            continue
        candidates = sorted(set(factors)) + ([float(np.prod(factors))] if len(factors) > 1 else [])
        best = None
        for f in candidates:
            pos, move = _locate(df["Close"], ex_date, f)
            if pos is not None and (best is None or abs(math.log(move / f)) < best[0]):
                best = (abs(math.log(move / f)), f, pos, move)
        if best is None:
            skipped.append({**entry, "why": "no price to confirm"})
            continue
        _, factor, pos, move = best
        if factor < CONFIRM_BELOW and abs(move / factor - 1) > CONFIRM_TOLERANCE:
            skipped.append({**entry, "why": f"price did not confirm (move {move:.3f} vs factor {factor:.3f})"})
        else:
            boundaries.append((pos, factor))
            applied.append({**entry, "factor": round(factor, 6), "bar": str(df.index[pos].date())})
    if not boundaries:
        return df, applied, skipped
    mult = np.ones(len(df))
    seen = set()
    for pos, factor in sorted(boundaries):
        if pos in seen:            # two notices for the same bar: the first stands
            continue
        seen.add(pos)
        mult[:pos] *= factor
    out = df.copy()
    for col in ("Open", "High", "Low", "Close"):
        out[col] = out[col].to_numpy() * mult
    out["Volume"] = out["Volume"].to_numpy() / mult
    return out, applied, skipped


def adjust_all(per_symbol: dict[str, pd.DataFrame], actions: pd.DataFrame, renames: dict[str, str]) -> dict:
    """Adjust every symbol in place. Returns {applied: {symbol: [...]}, skipped: {symbol: [...]}, ...}."""
    report: dict = {"applied": {}, "skipped": {}, "events_for_unknown_symbols": 0}
    for sym, ev in actions.groupby("symbol", sort=False):
        target = sym if sym in per_symbol else renames.get(sym)
        if target not in per_symbol:
            report["events_for_unknown_symbols"] += len(ev)
            continue
        adj, applied, skipped = adjust_symbol(per_symbol[target], ev)
        per_symbol[target] = adj
        if applied:
            report["applied"].setdefault(target, []).extend(applied)
        if skipped:
            report["skipped"].setdefault(target, []).extend(skipped)
    return report
