"""Trade-journal import: validate, normalise, store, and enrich with P&L / markers / warnings.

Input is a JSON list of trades (see docs/chart_app_plan.md). Broker order ids and fill details are NOT
stored: only what the chart and the P&L panel need. Data stays local (data/trades/).
"""
from __future__ import annotations

import json
import math
from datetime import datetime, timezone

import pandas as pd

from .. import config as C
from . import market_data as md

QTY_TOL = 0.01
PRICE_TOL = 0.02          # a leg price may sit this far outside the bar's low-high before we warn
SUMMARY_TOL = 1.0         # rupees
STALE_DAYS = 5
MAX_IMPORT_BYTES = 10 * 1024 * 1024
STORE = C.TRADES_DIR / "trades.json"
IMPORTS = C.TRADES_DIR / "imports"


def to_num(v):
    """'6.0000' / 6 / 6.0 -> float; '' / None -> None; anything unparseable -> NaN (caller warns)."""
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return math.nan
    return f if math.isfinite(f) else math.nan


def _date(v):
    if not v:
        return None
    try:
        return str(pd.Timestamp(v).date())
    except (ValueError, TypeError):
        return None


def _leg(raw: dict, side: str, idx: int) -> tuple[dict | None, list[str]]:
    """Normalised leg, or None for an empty placeholder. Second item: warnings."""
    price, qty, date = to_num(raw.get("price")), to_num(raw.get("quantity")), _date(raw.get("date"))
    if price is None and not qty and date is None:
        return None, []
    warns = []
    cap = to_num(raw.get("capital"))
    if not qty and price and cap and cap == cap and price == price:      # entered by capital (crypto): qty = capital / price
        qty = cap / price
    if price is not None and price != price or qty is not None and qty != qty:
        warns.append(f"{side} leg {idx + 1}: unreadable number")
    if date is None:
        warns.append(f"{side} leg {idx + 1}: no date, kept in P&L but not drawn")
    if not price or not qty or price != price or qty != qty:
        return None, warns + [f"{side} leg {idx + 1}: missing price or quantity, skipped"]
    charges = to_num(raw.get("charges"))
    return {"side": side, "date": date, "time": raw.get("time") or "", "price": price, "qty": qty,
            "charges": 0.0 if charges is None or charges != charges else charges}, warns


def normalise(raw: dict, known: dict[str, set[str]]) -> tuple[dict | None, list[str]]:
    """One raw trade -> stored trade. Returns (None, [reason]) when it can't be used at all."""
    if not isinstance(raw, dict) or not str(raw.get("symbol") or "").strip():
        return None, ["missing symbol"]
    market = "crypto" if str(raw.get("market", "stocks")).lower().startswith("crypto") else "stocks"
    legs, warns, dropped = [], [], 0
    isin = None
    for side, key in (("buy", "buy_legs"), ("sell", "sell_legs")):
        for i, r in enumerate(raw.get(key) or []):
            leg, w = _leg(r, side, i)
            warns += w
            dropped += leg is None and not w
            if leg:
                legs.append(leg)
            isin = isin or ((r.get("dhanInstrument") or {}).get("isin") if isinstance(r, dict) else None)
    if not legs:
        return None, ["no usable legs"]
    symbol = str(raw["symbol"]).strip()
    if market == "crypto":
        cand = symbol.upper().replace("/", "").replace("-", "")
        ticker, how = (cand if cand in known["crypto"] else cand + "USDT" if cand + "USDT" in known["crypto"] else None), "exact"
        ticker, how = (ticker, how) if ticker else (None, "unmatched")
    else:
        ticker, how = md.resolve_symbol(symbol, known["stocks"], isin)
    if ticker is None:
        warns.append(f"no price data for {symbol}")
    elif how != "exact":
        warns.append(f"{symbol} matched to {ticker} via {how}")
    summary = {k: to_num(v) for k, v in (raw.get("summary") or {}).items()}
    trade = {
        "id": str(raw.get("id")), "market": market, "symbol": symbol, "ticker": ticker,
        "setup": raw.get("setup") or "", "direction": "short" if raw.get("direction") == "short" else "long",
        "status": raw.get("status") or "", "trade_type": raw.get("trade_type") or "",
        "stop_loss": to_num(raw.get("stop_loss")), "notes": raw.get("notes") or "",
        "legs": legs, "dropped_legs": dropped, "summary": summary, "import_warnings": warns,
        "created_at": raw.get("created_at") or "",
    }
    if trade["id"] in ("None", ""):
        return None, ["missing id"]
    return trade, []


# ---------- store ----------
def load_store() -> dict[str, dict]:
    return json.loads(STORE.read_text()) if STORE.exists() else {}


def _save_store(store: dict) -> None:
    STORE.parent.mkdir(parents=True, exist_ok=True)
    md._atomic_write_bytes(STORE, json.dumps(store, indent=1).encode())


def _known() -> dict[str, set[str]]:
    return {"stocks": set(md.list_symbols("stocks")), "crypto": set(md.list_symbols("crypto"))}


def _add_missing_crypto(data: list, known: dict[str, set[str]]) -> None:
    """Crypto trades whose pair isn't cached: fetch its public daily candles from Binance (best effort, offline is fine)."""
    from . import binance
    want = {str(t.get("symbol", "")).upper().replace("/", "").replace("-", "") for t in data
            if isinstance(t, dict) and str(t.get("market", "")).lower().startswith("crypto")}
    for sym in sorted(want - known["crypto"]):
        if not sym.isalnum() or len(sym) > 20:
            continue
        for cand in (sym, sym + "USDT"):
            if cand in known["crypto"]:
                break
            try:
                if binance.add_symbol(cand).get("status") == "added":
                    known["crypto"].add(cand)
                    break
            except Exception:       # offline / blocked: the trade is still imported, flagged "no price data"
                break


def import_trades(raw_bytes: bytes) -> dict:
    """Parse + upsert (by id). Raises ValueError for unusable input; otherwise returns a report."""
    if len(raw_bytes) > MAX_IMPORT_BYTES:
        raise ValueError("file too large (max 10 MB)")
    try:
        data = json.loads(raw_bytes)
    except json.JSONDecodeError as e:
        raise ValueError(f"not valid JSON: {e}") from None
    if isinstance(data, dict):
        data = data.get("trades") if isinstance(data.get("trades"), list) else None
    if not isinstance(data, list):
        raise ValueError("expected a JSON list of trades")
    known, store = _known(), load_store()
    _add_missing_crypto(data, known)
    rep = {"total": len(data), "imported": 0, "updated": 0, "skipped": [], "dropped_legs": 0, "warnings": []}
    for raw in data:
        trade, why = normalise(raw, known)
        if trade is None:
            rep["skipped"].append({"id": raw.get("id") if isinstance(raw, dict) else None, "reason": "; ".join(why)})
            continue
        rep["updated" if trade["id"] in store else "imported"] += 1
        store[trade["id"]] = trade
        rep["dropped_legs"] += trade["dropped_legs"]
        rep["warnings"] += [{"id": trade["id"], "symbol": trade["symbol"], "message": w} for w in trade["import_warnings"]]
    _save_store(store)
    IMPORTS.mkdir(parents=True, exist_ok=True)
    md._atomic_write_bytes(IMPORTS / f"import_{datetime.now(timezone.utc):%Y%m%dT%H%M%S}.json", raw_bytes)
    return rep


def delete_trade(trade_id: str) -> bool:
    store = load_store()
    if store.pop(str(trade_id), None) is None:
        return False
    _save_store(store)
    return True


# ---------- enrichment ----------
def _wavg(legs):
    q = sum(l["qty"] for l in legs)
    return (sum(l["qty"] * l["price"] for l in legs) / q) if q else None


def enrich(trade: dict, bars: pd.DataFrame | None) -> dict:
    """Adds metrics, warnings and chart markers to a stored trade (non-destructive copy)."""
    t = dict(trade)
    short = t["direction"] == "short"
    entry_side, exit_side = ("sell", "buy") if short else ("buy", "sell")
    ent = [l for l in t["legs"] if l["side"] == entry_side]
    ext = [l for l in t["legs"] if l["side"] == exit_side]
    warns = list(t["import_warnings"])
    eq, xq = sum(l["qty"] for l in ent), sum(l["qty"] for l in ext)
    avg_in, avg_out = _wavg(ent), _wavg(ext)
    charges = sum(l["charges"] for l in t["legs"])
    sign = -1 if short else 1
    realised = sign * (avg_out - avg_in) * xq if ent and ext else 0.0
    open_qty = max(eq - xq, 0.0)
    if xq - eq > QTY_TOL:
        warns.append(f"sold {xq:g} but bought {eq:g}")
    if t["status"] == "closed" and abs(eq - xq) > QTY_TOL:
        warns.append(f"marked closed but quantities differ ({eq:g} vs {xq:g}); remainder treated as open")
    dates = sorted(l["date"] for l in t["legs"] if l["date"])
    last_bar = bars.index.max() if bars is not None and len(bars) else None
    last_close = float(bars["Close"].iloc[-1]) if last_bar is not None else None
    unreal = sign * (last_close - avg_in) * open_qty if open_qty > QTY_TOL and last_close and avg_in else 0.0
    if open_qty > QTY_TOL and last_bar is not None and (pd.Timestamp.now().normalize() - last_bar).days > STALE_DAYS:
        warns.append(f"price data ends {last_bar.date()} (stale): unrealised P&L uses that close")
    summ = t["summary"].get("pl")
    if summ is not None and summ == summ and ent and ext and abs(summ - realised) > SUMMARY_TOL:
        warns.append(f"P&L {realised:.2f} differs from journal summary {summ:.2f}")
    cost = avg_in * xq if avg_in else 0.0
    risk = (avg_in - t["stop_loss"]) * sign if t["stop_loss"] and avg_in else None

    markers = []
    for l in t["legs"]:
        if not l["date"]:
            continue
        m = {"side": l["side"], "date": l["date"], "qty": l["qty"], "price": l["price"]}
        if bars is not None and last_bar is not None:
            d = pd.Timestamp(l["date"])
            if d > last_bar:
                m["hidden"] = True
                warns.append(f"{l['side']} {l['date']}: after price data end ({last_bar.date()}), refresh data")
            elif d not in bars.index:
                warns.append(f"{l['side']} {l['date']}: no trading bar, snapped to earlier day")
            elif t["trade_type"] != "futures":
                row = bars.loc[d]
                if not (row["Low"] * (1 - PRICE_TOL) <= l["price"] <= row["High"] * (1 + PRICE_TOL)):
                    warns.append(f"{l['side']} {l['date']}: price {l['price']:g} outside that day's range {row['Low']:g}-{row['High']:g}")
        markers.append(m)
    t.update({
        "entry_date": next((l["date"] for l in sorted(ent, key=lambda l: l["date"] or "") if l["date"]), None),
        "exit_date": (dates[-1] if ext and not open_qty > QTY_TOL and any(l["date"] for l in ext) else None),
        "first_date": dates[0] if dates else None, "last_date": dates[-1] if dates else None,
        "avg_in": avg_in, "avg_out": avg_out, "qty_in": eq, "qty_out": xq, "open_qty": open_qty,
        "realised_gross": realised, "charges": charges, "realised_net": realised - charges,
        "realised_pct": (realised / cost * 100) if cost else None,
        "unrealised": unreal, "r_multiple": ((avg_out - avg_in) * sign / risk) if risk and avg_out else None,
        "is_open": open_qty > QTY_TOL, "is_fut": t["trade_type"] == "futures",
        "markers": markers, "warnings": warns, "data_end": str(last_bar.date()) if last_bar is not None else None,
    })
    t.pop("legs"), t.pop("import_warnings")
    return t


def list_trades(symbol: str | None = None, status: str | None = None) -> list[dict]:
    out, cache = [], {}
    for tr in load_store().values():
        if symbol and tr["ticker"] != symbol:
            continue
        key = (tr["market"], tr["ticker"])
        if key not in cache:
            cache[key] = md.load_bars(*key) if tr["ticker"] else None
        e = enrich(tr, cache[key])
        if status == "open" and not e["is_open"] or status == "closed" and e["is_open"]:
            continue
        out.append(e)
    return sorted(out, key=lambda t: (t["last_date"] or "", t["id"]), reverse=True)
