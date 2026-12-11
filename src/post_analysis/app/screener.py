"""Screener output (Excel/CSV) -> a watchlist the app can show and step through.

The file path is stored in data/app/settings.json ("screener_file") or given by the TRADELENS_SCREENER env var.
A macOS Finder alias to the file works too: it is resolved to the real file. The file is only ever read.
Expected: one row per stock with a symbol column (Symbol / Ticker / Stock / Name; TradingView-style trailing
commas and "NSE:" prefixes are stripped). All other columns are passed through and shown in the app.
"""
from __future__ import annotations

import json
import math
import os
import subprocess
import sys
from pathlib import Path

import pandas as pd

from .. import config as C
from . import market_data as md

SETTINGS = C.APP_STATE_DIR / "settings.json"
EXTENSIONS = (".xlsx", ".xlsm", ".xls", ".csv")
SYMBOL_COLUMNS = ("symbol", "ticker", "stock", "nse code", "nsecode", "name")
_cache: dict = {"key": None, "data": None}


def _settings() -> dict:
    try:
        return json.loads(SETTINGS.read_text()) if SETTINGS.exists() else {}
    except json.JSONDecodeError:
        return {}


def configured_path() -> str | None:
    return os.environ.get("TRADELENS_SCREENER") or _settings().get("screener_file")


def _is_finder_alias(p: Path) -> bool:
    try:
        with open(p, "rb") as f:
            head = f.read(16)
    except OSError:
        return False
    return head.startswith(b"book") or b"alis" in head          # Finder bookmark / classic alias record


def resolve(path: str) -> Path:
    """Expand ~, follow symlinks and macOS Finder aliases. Raises ValueError if it isn't a readable sheet."""
    p = Path(os.path.expanduser(path.strip().strip('"').strip("'")))
    if not p.exists():
        raise ValueError(f"file not found: {p}")
    p = p.resolve()
    if p.suffix.lower() not in EXTENSIONS and sys.platform == "darwin" and _is_finder_alias(p):
        script = f'tell application "Finder" to get POSIX path of (original item of (POSIX file "{p}" as alias) as alias)'
        out = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=10)
        if out.returncode != 0 or not out.stdout.strip():
            raise ValueError("could not resolve the Finder alias; give the real file path")
        p = Path(out.stdout.strip()).resolve()
    if p.suffix.lower() not in EXTENSIONS or not p.is_file():
        raise ValueError(f"expected an Excel or CSV file ({', '.join(EXTENSIONS)}), got {p.name}")
    return p


def set_path(path: str) -> dict:
    real = resolve(path)
    read(real)                                       # fail now if the sheet can't be read
    s = _settings()
    s["screener_file"] = path.strip()
    SETTINGS.parent.mkdir(parents=True, exist_ok=True)
    md._atomic_write_bytes(SETTINGS, json.dumps(s, indent=1).encode())
    return load()


def _clean_symbol(v) -> str:
    s = str(v or "").strip().upper().rstrip(",").strip()
    return s.split(":", 1)[1] if ":" in s else s        # "NSE:HAL" -> "HAL"


def _json_value(v):
    if isinstance(v, (bool,)) or v is None:
        return v
    if isinstance(v, (int, float)):
        return None if isinstance(v, float) and not math.isfinite(v) else round(v, 4) if isinstance(v, float) else v
    if hasattr(v, "item"):                           # numpy scalar
        return _json_value(v.item())
    if isinstance(v, pd.Timestamp):
        return str(v.date())
    return str(v)


def read(real: Path) -> dict:
    df = pd.read_csv(real) if real.suffix.lower() == ".csv" else pd.read_excel(real)
    col = next((c for c in df.columns if str(c).strip().lower() in SYMBOL_COLUMNS), df.columns[0] if len(df.columns) else None)
    if col is None:
        raise ValueError("the sheet is empty")
    known = set(md.list_symbols("stocks"))
    rows, unmatched, seen = [], [], set()
    for rec in df.to_dict("records"):
        sym = _clean_symbol(rec.get(col))
        if not sym or sym in seen or sym == "NAN":
            continue
        seen.add(sym)
        ticker, how = md.resolve_symbol(sym, known)
        if ticker is None:
            unmatched.append(sym)
        rows.append({"symbol": sym, "ticker": ticker, "market": "stocks",
                     "values": {str(k): _json_value(v) for k, v in rec.items() if k != col}})
    return {"columns": [str(c) for c in df.columns if c != col], "rows": rows, "unmatched": unmatched}


def load() -> dict:
    """Current screener (re-read only when the file changes)."""
    path = configured_path()
    if not path:
        return {"configured": False}
    try:
        real = resolve(path)
    except ValueError as e:
        return {"configured": True, "path": path, "error": str(e)}
    key = (str(real), real.stat().st_mtime, real.stat().st_size)
    if _cache["key"] != key:
        _cache.update(key=key, data=read(real))
    return {"configured": True, "path": path, "file": real.name, "modified": int(real.stat().st_mtime), **_cache["data"]}
