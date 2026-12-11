"""User watchlists: {"lists": {name: [{"market": "stocks|crypto", "symbol": "X"}, ...]}} in data/app/watchlist.json.

The "Traded stocks" list is not stored: the UI derives it from the imported trades.
"""
from __future__ import annotations

import json

from .. import config as C
from . import market_data as md

MAX_LISTS, MAX_ITEMS, MAX_NAME = 50, 500, 40
DEFAULT = {"lists": {"My list": []}}


def load() -> dict:
    if C.WATCHLIST_FILE.exists():
        try:
            data = json.loads(C.WATCHLIST_FILE.read_text())
            if isinstance(data.get("lists"), dict):
                return {"lists": data["lists"]}
        except (json.JSONDecodeError, AttributeError):
            pass
    return json.loads(json.dumps(DEFAULT))


def validate(payload: dict) -> dict:
    """Clean a client-sent structure: known symbols only, deduped, bounded. Raises ValueError if unusable."""
    lists = payload.get("lists") if isinstance(payload, dict) else None
    if not isinstance(lists, dict) or not lists:
        raise ValueError("expected {\"lists\": {name: [...]}}")
    if len(lists) > MAX_LISTS:
        raise ValueError(f"at most {MAX_LISTS} lists")
    known = {m: set(md.list_symbols(m)) for m in ("stocks", "crypto")}
    out: dict[str, list[dict]] = {}
    for name, items in lists.items():
        name = str(name).strip()[:MAX_NAME]
        if not name or not isinstance(items, list):
            raise ValueError("every list needs a name and an array of symbols")
        seen, clean = set(), []
        for it in items[:MAX_ITEMS]:
            m, s = (it.get("market"), str(it.get("symbol", "")).upper()) if isinstance(it, dict) else (None, "")
            if m in known and s in known[m] and (m, s) not in seen:
                seen.add((m, s))
                clean.append({"market": m, "symbol": s})
        out[name] = clean
    return {"lists": out}


def save(payload: dict) -> dict:
    data = validate(payload)
    md._atomic_write_bytes(C.WATCHLIST_FILE, json.dumps(data, indent=1).encode())
    return data


def symbols(market: str) -> list[str]:
    return sorted({i["symbol"] for items in load()["lists"].values() for i in items if i["market"] == market})
