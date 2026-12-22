"""Chart drawings (trend lines, Fibonacci, notes ...) saved per symbol in data/app/drawings.json.

File shape: {"stocks:HAL": [drawing, ...], "crypto:BTCUSDT": [...]}. A drawing is
{"id", "type", "points": [{"t": "YYYY-MM-DD", "p": price}], "style": {...}, "locked", "hidden"}.
Anchors are dates (not bar indexes), so one drawing lines up on the daily, weekly and monthly charts.
"""
from __future__ import annotations

import json
import math
import re
import threading

from .. import config as C
from . import market_data as md

FILE = C.APP_STATE_DIR / "drawings.json"
MAX_PER_SYMBOL, MAX_TEXT = 500, 500

# type -> number of anchor points
TYPES = {"trend": 2, "ray": 2, "extended": 2, "hline": 1, "hray": 1, "vline": 1, "rect": 2, "channel": 3,
         "fib": 2, "range": 2, "arrow": 2, "text": 1}
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_COLOR = re.compile(r"^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$")
_ID = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
_LOCK = threading.Lock()


def _key(market: str, symbol: str) -> str:
    return f"{market}:{symbol}"


def _load_all() -> dict:
    if FILE.exists():
        try:
            data = json.loads(FILE.read_text())
            if isinstance(data, dict):
                return data
        except json.JSONDecodeError:
            pass
    return {}


def load(market: str, symbol: str) -> list[dict]:
    return _load_all().get(_key(market, symbol), [])


def _style(raw) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    out = {}
    for k in ("color", "fill"):
        v = raw.get(k)
        if isinstance(v, str) and _COLOR.match(v):
            out[k] = v
    w = raw.get("width")
    out["width"] = int(w) if isinstance(w, (int, float)) and 1 <= w <= 6 else 1
    d = raw.get("dash")
    out["dash"] = int(d) if d in (0, 1, 2) else 0
    if isinstance(raw.get("text"), str):
        out["text"] = raw["text"][:MAX_TEXT]
    lv = raw.get("levels")                           # custom Fibonacci ratios
    if isinstance(lv, list) and 2 <= len(lv) <= 20 and all(
            isinstance(v, (int, float)) and not isinstance(v, bool) and -10 <= v <= 10 for v in lv):
        out["levels"] = lv
    fs = raw.get("fontSize")
    if isinstance(fs, (int, float)) and 8 <= fs <= 40:
        out["fontSize"] = int(fs)
    for flag in ("extendLeft", "extendRight", "showLabels"):
        if isinstance(raw.get(flag), bool):
            out[flag] = raw[flag]
    return out


def validate(items) -> list[dict]:
    """Clean a client-sent list. Unknown fields are dropped; a malformed drawing raises ValueError."""
    if not isinstance(items, list):
        raise ValueError("expected a list of drawings")
    if len(items) > MAX_PER_SYMBOL:
        raise ValueError(f"at most {MAX_PER_SYMBOL} drawings per symbol")
    out, seen = [], set()
    for d in items:
        if not isinstance(d, dict) or d.get("type") not in TYPES:
            raise ValueError("unknown drawing type")
        did = str(d.get("id", ""))
        if not _ID.match(did) or did in seen:
            raise ValueError("every drawing needs a unique id")
        seen.add(did)
        pts = d.get("points")
        if not isinstance(pts, list) or len(pts) != TYPES[d["type"]]:
            raise ValueError(f"{d['type']} needs {TYPES[d['type']]} point(s)")
        clean_pts = []
        for p in pts:
            t, v = (p.get("t"), p.get("p")) if isinstance(p, dict) else (None, None)
            if not (isinstance(t, str) and _DATE.match(t)) or not isinstance(v, (int, float)) \
                    or isinstance(v, bool) or not math.isfinite(v) or v <= 0:
                raise ValueError("a point needs a date (YYYY-MM-DD) and a positive price")
            clean_pts.append({"t": t, "p": float(v)})
        out.append({"id": did, "type": d["type"], "points": clean_pts, "style": _style(d.get("style")),
                    "locked": bool(d.get("locked")), "hidden": bool(d.get("hidden"))})
    return out


def save(market: str, symbol: str, items) -> list[dict]:
    if market not in ("stocks", "crypto") or symbol not in md.list_symbols(market):
        raise LookupError(f"no data for {symbol}")
    clean = validate(items)
    with _LOCK:
        data = _load_all()
        if FILE.exists():                              # one-step backup so a bad save can always be undone by hand
            try:
                md._atomic_write_bytes(FILE.with_suffix(".json.bak"), FILE.read_bytes())
            except OSError:
                pass
        if clean:
            data[_key(market, symbol)] = clean
        else:
            data.pop(_key(market, symbol), None)
        md._atomic_write_bytes(FILE, json.dumps(data, separators=(",", ":")).encode())
    return clean
