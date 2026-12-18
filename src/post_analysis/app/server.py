"""Local chart app server: FastAPI on 127.0.0.1 serving the JSON API and the static UI in web/."""
from __future__ import annotations

import json
import os
import re
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import HTMLResponse, Response
from fastapi.staticfiles import StaticFiles

from .. import config as C
from .. import indicators as ind
from . import market_data as md
import threading

from . import drawings, export, refresh, screener, series, trades, watchlists

WEB_DIR = Path(C.PROJECT_ROOT) / "web"
MARKETS = ("stocks", "crypto")

app = FastAPI(title="Post-analysis chart app", docs_url=None, redoc_url=None)


@app.middleware("http")
async def no_cache(request: Request, call_next):
    """Local dev app: never let the browser keep an old app.js / styles.css."""
    resp = await call_next(request)
    resp.headers["Cache-Control"] = "no-store"
    return resp


def _check(market: str, symbol: str) -> None:
    """Only symbols present in the manifest are allowed (also blocks path tricks like ../)."""
    if market not in MARKETS:
        raise HTTPException(404, "unknown market")
    if symbol not in md.list_symbols(market):
        raise HTTPException(404, f"no data for {symbol}")


BUILD = "m8-charting"


@app.get("/api/version")
def version() -> dict:
    return {"build": BUILD}


@app.get("/api/search")
def search(q: str = "", limit: int = Query(15, ge=1, le=50)) -> list[dict]:
    """Symbols across both markets: exact match first, then prefix, then substring (stocks before crypto)."""
    q = q.strip().upper()
    if not q:
        return []
    hits: list[tuple[int, int, str, str, str | None]] = []
    for mi, market in enumerate(MARKETS):
        for sym, m in md.list_symbols(market).items():
            short = sym[:-4] if market == "crypto" and sym.endswith("USDT") else sym
            rank = 0 if q in (sym, short) else 1 if sym.startswith(q) else 2 if q in sym else None
            if rank is not None:
                hits.append((rank, mi, sym, market, m.get("last")))
    hits.sort()
    return [{"market": mk, "symbol": s, "last": last} for _, _, s, mk, last in hits[:limit]]


@app.get("/api/screener")
def get_screener() -> dict:
    try:
        return screener.load()
    except Exception as e:  # unreadable sheet: show the reason in the UI
        return {"configured": True, "error": str(e)}


@app.put("/api/screener")
async def set_screener(request: Request) -> dict:
    """Body: {"path": "/path/to/Screened_Stocks.xlsx"} (a Finder alias is fine). Only that one file is read."""
    try:
        body = await request.json()
        return screener.set_path(str(body.get("path", "")))
    except ValueError as e:
        raise HTTPException(400, str(e)) from None
    except Exception as e:
        raise HTTPException(400, f"could not read the sheet: {e}") from None


@app.put("/api/screener/upload")
async def upload_screener(request: Request, name: str = Query(...)) -> dict:
    """Body = the chosen spreadsheet's bytes (picked with the browser's file dialog)."""
    try:
        return screener.save_upload(name, await request.body())
    except ValueError as e:
        raise HTTPException(400, str(e)) from None
    except Exception as e:
        raise HTTPException(400, f"could not read the sheet: {e}") from None


@app.post("/api/sheet/symbols")
async def sheet_symbols(request: Request, name: str = Query(...)) -> dict:
    """Body = an Excel/CSV file's bytes. Returns its stocks (needs a Symbol column) so the browser can make a watchlist."""
    try:
        out = screener.parse_bytes(name, await request.body())
    except ValueError as e:
        raise HTTPException(400, str(e)) from None
    except Exception as e:
        raise HTTPException(400, f"could not read the sheet: {e}") from None
    return {"symbols": [{"market": r["market"], "symbol": r["ticker"]} for r in out["rows"] if r["ticker"]], "unmatched": out["unmatched"]}


@app.get("/api/watchlists")
def get_watchlists() -> dict:
    return watchlists.load()


@app.put("/api/watchlists")
async def put_watchlists(request: Request) -> dict:
    try:
        return watchlists.save(await request.json())
    except ValueError as e:
        raise HTTPException(400, str(e)) from None


_REFRESH = {"running": False, "message": "", "started": None, "finished": None, "report": None, "error": None}
_REFRESH_LOCK = threading.Lock()


def _refresh_job() -> None:
    try:
        rep = refresh.run_refresh("all", progress=lambda msg: _REFRESH.update(message=str(msg)))
        _REFRESH.update(report={k: rep.get(k) for k in ("stocks", "crypto", "stocks_problems", "crypto_problems", "stocks_unmatched")})
    except refresh.RefreshBusy as e:
        _REFRESH.update(error=f"another refresh is already running ({e})")
    except Exception as e:  # surface to the UI instead of dying silently in the thread
        _REFRESH.update(error=str(e))
    finally:
        _REFRESH.update(running=False, finished=True)


@app.post("/api/refresh")
def start_refresh() -> dict:
    """Update watchlist + traded stocks (Upstox) and the crypto set (Binance) in the background."""
    with _REFRESH_LOCK:
        if _REFRESH["running"]:
            return dict(_REFRESH)
        _REFRESH.update(running=True, message="starting…", started=True, finished=False, report=None, error=None)
    threading.Thread(target=_refresh_job, daemon=True).start()
    return dict(_REFRESH)


@app.get("/api/refresh/status")
def refresh_status() -> dict:
    return dict(_REFRESH)


@app.get("/api/drawings/{market}/{symbol}")
def get_drawings(market: str, symbol: str) -> list[dict]:
    _check(market, symbol)
    return drawings.load(market, symbol)


@app.put("/api/drawings/{market}/{symbol}")
async def put_drawings(market: str, symbol: str, request: Request) -> list[dict]:
    """Body: the full list of drawings for this symbol (replaces what was stored)."""
    _check(market, symbol)
    try:
        return drawings.save(market, symbol, await request.json())
    except (ValueError, LookupError) as e:
        raise HTTPException(400, str(e)) from None


@app.get("/api/design")
def design() -> dict:
    return ind.design_dict()


@app.get("/api/symbols")
def symbols(market: str = "stocks") -> list[dict]:
    if market not in MARKETS:
        raise HTTPException(404, "unknown market")
    return [{"symbol": s, "last": m.get("last"), "rows": m.get("rows")}
            for s, m in sorted(md.list_symbols(market).items())]


@app.get("/api/bars/{market}/{symbol}")
def bars(market: str, symbol: str, tf: str = Query("D", pattern="^[DWM]$")) -> dict:
    _check(market, symbol)
    payload = series.build_payload(market, symbol, tf)
    if payload is None:
        raise HTTPException(404, f"no data for {symbol}")
    return payload


@app.get("/api/trades")
def list_trades(symbol: str | None = None, status: str | None = Query(None, pattern="^(open|closed)$")) -> list[dict]:
    return trades.list_trades(symbol, status)


@app.post("/api/trades/import")
async def import_trades(request: Request) -> dict:
    """Body = the journal JSON itself (the browser reads the chosen file and posts its text)."""
    body = await request.body()
    try:
        return trades.import_trades(body)
    except ValueError as e:
        raise HTTPException(400, str(e)) from None


def _journal_files() -> dict[str, Path]:
    """Journal JSON files we offer for one-click import: project root and data/trades/inbox (read-only)."""
    out: dict[str, Path] = {}
    for folder in (Path(C.PROJECT_ROOT), Path(C.TRADES_DIR) / "inbox"):
        if folder.is_dir():
            for f in sorted(folder.glob("*.json")):
                if f.name.lower().startswith("trades") and f.stat().st_size <= trades.MAX_IMPORT_BYTES:
                    out[f.name] = f
    return out


def auto_import() -> list[str]:
    """Import journal files found in the project folder / data/trades/inbox that are new or changed since last time."""
    seen_path = Path(C.TRADES_DIR) / ".auto_imported.json"
    seen = json.loads(seen_path.read_text()) if seen_path.exists() else {}
    done = []
    for name, f in _journal_files().items():
        stamp = f"{f.stat().st_size}:{int(f.stat().st_mtime)}"
        if seen.get(name) == stamp:
            continue
        try:
            trades.import_trades(f.read_bytes())
            seen[name] = stamp
            done.append(name)
        except ValueError as e:
            print(f"auto-import skipped {name}: {e}")
    if done:
        seen_path.parent.mkdir(parents=True, exist_ok=True)
        seen_path.write_text(json.dumps(seen))
    return done


@app.on_event("startup")
def _startup() -> None:
    if os.environ.get("TRADELENS_NO_AUTOIMPORT"):
        return
    for name in auto_import():
        print(f"auto-imported {name}")


@app.get("/api/trades/files")
def journal_files() -> list[dict]:
    return [{"name": n, "size": f.stat().st_size, "modified": f.stat().st_mtime} for n, f in _journal_files().items()]


@app.post("/api/trades/import-file")
def import_journal_file(name: str = Query(...)) -> dict:
    f = _journal_files().get(name)          # only names from the list above: no arbitrary paths
    if f is None:
        raise HTTPException(404, "no such journal file")
    try:
        return trades.import_trades(f.read_bytes())
    except ValueError as e:
        raise HTTPException(400, str(e)) from None


@app.delete("/api/trades/{trade_id}")
def delete_trade(trade_id: str) -> dict:
    if not trades.delete_trade(trade_id):
        raise HTTPException(404, "no such trade")
    return {"deleted": trade_id}


@app.get("/api/export/{market}/{symbol}")
def export_chart(market: str, symbol: str, tf: str = Query("D", pattern="^[DWM]$"),
                 fmt: str = Query("pdf", pattern="^(pdf|jpg|png)$"), size: str = "a4",
                 start: str | None = Query(None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
                 end: str | None = Query(None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
                 trades_on: bool = True, download: bool = False) -> Response:
    """The printable matplotlib render (A4 landscape by default) of one symbol, with its trade arrows."""
    _check(market, symbol)
    try:
        data = export.render(market, symbol, tf=tf, start=start, end=end, size=size, fmt=fmt, with_trades=trades_on)
    except (ValueError, LookupError) as e:
        raise HTTPException(400, str(e)) from None
    disp = "attachment" if download else "inline"
    return Response(data, media_type=export.FORMATS[fmt],
                    headers={"Content-Disposition": f'{disp}; filename="{export.filename(symbol, tf, fmt)}"'})


@app.post("/api/export/bulk")
async def export_bulk(request: Request, save: bool = False) -> Response:
    """Body: {items:[{market,symbol}], tf, fmt, size, window: trade|recent, months_before, combine_pdf}.
    Returns a ZIP (or one combined PDF) to download; with ?save=true writes the files into outputs/charts instead."""
    try:
        body = await request.json()
        opts = dict(tf=str(body.get("tf", "D")), size=str(body.get("size", "a4")), fmt=str(body.get("fmt", "jpg")),
                    window="trade" if body.get("window") == "trade" else "recent",
                    months_before=max(0, min(int(body.get("months_before", 9)), 120)))
        if opts["tf"] not in export.TF_LABEL:
            raise ValueError("bad timeframe")
        items = body.get("items")
        if not isinstance(items, list):
            raise ValueError("items must be a list")
        if save:
            from pathlib import Path
            out = Path(C.PROJECT_ROOT) / "outputs" / "charts"
            out.mkdir(parents=True, exist_ok=True)
            data, name, mime, rep = export.bulk(items, combine_pdf=bool(body.get("combine_pdf")), **opts)
            if name.endswith(".zip"):
                import io, zipfile
                with zipfile.ZipFile(io.BytesIO(data)) as z:
                    z.extractall(out)
                written = z.namelist()
            else:
                (out / name).write_bytes(data)
                written = [name]
            return Response(json.dumps({"folder": str(out), "files": written, **rep}), media_type="application/json")
        data, name, mime, rep = export.bulk(items, combine_pdf=bool(body.get("combine_pdf")), **opts)
    except (ValueError, LookupError, TypeError) as e:
        raise HTTPException(400, str(e)) from None
    return Response(data, media_type=mime, headers={
        "Content-Disposition": f'attachment; filename="{name}"',
        "X-Export-Report": json.dumps({"saved": len(rep["saved"]), "failed": rep["failed"][:10]}),
        "Access-Control-Expose-Headers": "X-Export-Report, Content-Disposition"})


@app.post("/api/export/batch")
def export_batch(scope: str = Query("traded", pattern="^(traded|open)$"), tf: str = Query("D", pattern="^[DWM]$"),
                 fmt: str = Query("jpg", pattern="^(pdf|jpg|png)$"), size: str = "a4") -> dict:
    """Writes one chart per traded symbol into outputs/charts (fixed folder, no client-chosen paths)."""
    try:
        return export.batch(scope, tf=tf, size=size, fmt=fmt, progress=lambda *_: None)
    except ValueError as e:
        raise HTTPException(400, str(e)) from None


@app.get("/")
def index() -> HTMLResponse:
    """index.html with ?v=<last change> on app.js / styles.css, so a browser can never mix new HTML with an old script."""
    ver = int(max(f.stat().st_mtime for f in WEB_DIR.rglob("*") if f.is_file()))
    html = (WEB_DIR / "index.html").read_text()
    html = re.sub(r'(src="(?:app|js/[a-z]+)\.js)"', rf'\1?v={ver}"', html)
    html = re.sub(r'(href="[a-z]+\.css)"', rf'\1?v={ver}"', html)
    return HTMLResponse(html, headers={"Cache-Control": "no-store"})


app.mount("/", StaticFiles(directory=WEB_DIR), name="web")
