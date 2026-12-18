"""Screener output (Excel/CSV) -> a watchlist the app can show and step through.

The file path is stored in data/app/settings.json ("screener_file") or given by the TRADELENS_SCREENER env var.
A macOS Finder alias to the file works too: it is resolved to the real file. The file is only ever read.
Any Excel (.xlsx .xlsm .xlsb .xls .ods) or delimited text (.csv .tsv .txt) file works, as long as it has a column
headed "Symbol" (the header row may sit below title rows, and any sheet may hold it). TradingView-style trailing
commas and "NSE:" prefixes are stripped. All other columns are passed through and shown in the app.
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
EXTENSIONS = (".xlsx", ".xlsm", ".xlsb", ".xls", ".ods", ".csv", ".tsv", ".txt")
TEXT_EXTENSIONS = (".csv", ".tsv", ".txt")
SYMBOL_COLUMN = "symbol"                         # the one required column (case and spacing are ignored)
HEADER_SCAN_ROWS = 30
UPLOAD_DIR = C.APP_STATE_DIR / "screener"
MAX_UPLOAD = 50 * 1024 * 1024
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
        raise ValueError(f"expected an Excel or CSV/TSV file ({', '.join(EXTENSIONS)}), got {p.name}")
    return p


def parse_bytes(name: str, data: bytes) -> dict:
    """Read an uploaded sheet without keeping it: {"columns", "rows", "unmatched"}; needs a Symbol column."""
    import tempfile
    suffix = Path(name).suffix.lower()
    if suffix not in EXTENSIONS:
        raise ValueError(f"expected an Excel or CSV/TSV file ({', '.join(EXTENSIONS)}), got {Path(name).name}")
    if not data or len(data) > MAX_UPLOAD:
        raise ValueError("the file is empty" if not data else "the file is larger than 50 MB")
    with tempfile.TemporaryDirectory() as d:
        f = Path(d) / f"sheet{suffix}"
        f.write_bytes(data)
        return read(f)


def save_upload(name: str, data: bytes) -> dict:
    """A file picked in the browser: keep a copy in data/app/screener/ and use it as the screener."""
    safe = "".join(ch if ch.isalnum() or ch in "._- " else "_" for ch in Path(name).name).strip() or "screener.xlsx"
    if Path(safe).suffix.lower() not in EXTENSIONS:
        raise ValueError(f"expected an Excel or CSV/TSV file ({', '.join(EXTENSIONS)}), got {safe}")
    if not data or len(data) > MAX_UPLOAD:
        raise ValueError("the file is empty" if not data else "the file is larger than 50 MB")
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    dest = UPLOAD_DIR / safe
    md._atomic_write_bytes(dest, data)
    try:
        read(dest)                                   # reject a sheet without a Symbol column before adopting it
    except Exception:
        dest.unlink(missing_ok=True)
        raise
    return set_path(str(dest))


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


def _frames(real: Path) -> list[tuple[str, pd.DataFrame]]:
    """Every sheet of the file as a raw grid (no header guessing yet)."""
    if real.suffix.lower() in TEXT_EXTENSIONS:
        last = None
        for enc in ("utf-8-sig", "cp1252", "latin-1"):
            try:
                return [("", pd.read_csv(real, header=None, sep=None, engine="python", dtype=object, encoding=enc, skip_blank_lines=True))]
            except UnicodeDecodeError as e:
                last = e
            except pd.errors.EmptyDataError:
                raise ValueError("the file is empty") from None
        raise ValueError(f"could not decode the file: {last}")
    try:
        xl = pd.ExcelFile(real)
    except ImportError as e:
        raise ValueError(f"reading {real.suffix} needs an extra package ({e}); run: pip install -r requirements.txt") from None
    return [(str(n), xl.parse(n, header=None, dtype=object)) for n in xl.sheet_names]


def _typed(col: pd.Series) -> pd.Series:
    """Text cells from CSV become numbers / booleans again when the whole column allows it."""
    vals = col.dropna()
    if not len(vals) or not all(isinstance(v, str) for v in vals):
        return col
    if all(v.strip().lower() in ("true", "false") for v in vals):
        return col.map(lambda v: v if pd.isna(v) else v.strip().lower() == "true")
    num = pd.to_numeric(col, errors="coerce")
    return num if num.notna().sum() == len(vals) else col


def _with_header(grid: pd.DataFrame) -> pd.DataFrame | None:
    """Use the first row (within the top few) that has a 'Symbol' cell as the header; None if there isn't one."""
    for i in range(min(HEADER_SCAN_ROWS, len(grid))):
        if any(str(c).strip().lower() == SYMBOL_COLUMN for c in grid.iloc[i].tolist() if pd.notna(c)):
            names, used = [], {}
            for j, c in enumerate(grid.iloc[i].tolist()):
                n = str(c).strip() if pd.notna(c) and str(c).strip() else f"Column {j + 1}"
                used[n] = used.get(n, 0) + 1
                names.append(n if used[n] == 1 else f"{n} ({used[n]})")
            df = grid.iloc[i + 1:].copy()
            df.columns = names
            return df.dropna(how="all").dropna(axis=1, how="all").reset_index(drop=True).apply(_typed)
    return None


def read(real: Path) -> dict:
    frames = _frames(real)
    df = next((d for _, g in frames if (d := _with_header(g)) is not None), None)
    if df is None:
        raise ValueError('no "Symbol" column found: the sheet needs a column headed Symbol'
                         + (f' (sheets checked: {", ".join(n for n, _ in frames)})' if len(frames) > 1 else ""))
    col = next(c for c in df.columns if str(c).strip().lower() == SYMBOL_COLUMN)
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
