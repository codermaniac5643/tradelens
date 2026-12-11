"""Daily data refresh + cache build.

    PYTHONPATH=src python -m post_analysis.app.refresh build-cache [--stocks] [--crypto]
    PYTHONPATH=src python -m post_analysis.app.refresh refresh [--market stocks|crypto|all]
                                   [--symbols A,B] [--trades-json FILE] [--all-symbols] [--dry-run]

``refresh`` is meant to run once a day (after 16:00 IST for stocks; crypto any time): Upstox for stocks + Nifty 50,
Binance for crypto. Default stock set = watchlist + symbols in the trade journal(s); pass --all-symbols to
refresh every cached stock (~3,000 calls, about 10 minutes). Safe to re-run: only missing bars are added.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from datetime import datetime
from pathlib import Path

from .. import config as C
from . import binance, market_data as md, upstox

LOCK_FILE = C.CACHE_DIR / ".refresh.lock"
LOG_FILE = C.CACHE_DIR / "last_refresh.json"
LOCK_STALE_SECONDS = 2 * 3600


class RefreshBusy(RuntimeError):
    pass


def _lock_owner_alive() -> bool:
    try:
        os.kill(int(LOCK_FILE.read_text().strip()), 0)
        return True
    except (ValueError, ProcessLookupError, FileNotFoundError):
        return False
    except PermissionError:
        return True


def _acquire_lock() -> None:
    C.CACHE_DIR.mkdir(parents=True, exist_ok=True)
    if LOCK_FILE.exists() and (time.time() - LOCK_FILE.stat().st_mtime > LOCK_STALE_SECONDS or not _lock_owner_alive()):
        LOCK_FILE.unlink()                                   # a crashed / killed run left it behind
    try:
        fd = os.open(LOCK_FILE, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except FileExistsError:
        raise RefreshBusy("another refresh is already running") from None
    os.write(fd, str(os.getpid()).encode())
    os.close(fd)


def _release_lock() -> None:
    LOCK_FILE.unlink(missing_ok=True)


# ---------- which symbols ----------
def symbols_from_trades_json(path: Path) -> tuple[list[str], list[str]]:
    """Resolved stock tickers (and unmatched journal symbols) for a trade-journal JSON file."""
    data = json.loads(Path(path).read_text())
    known = set(md.list_symbols("stocks"))
    resolved, unmatched = [], []
    for t in data if isinstance(data, list) else []:
        legs = (t.get("buy_legs") or []) + (t.get("sell_legs") or [])
        isin = next(((l.get("dhanInstrument") or {}).get("isin") for l in legs if (l.get("dhanInstrument") or {}).get("isin")), None)
        sym, _ = md.resolve_symbol(t.get("symbol", ""), known, isin)
        (resolved if sym else unmatched).append(sym or t.get("symbol", ""))
    return sorted(set(resolved)), sorted(set(unmatched))


def tracked_stock_symbols(trades_json: list[str] | None = None) -> tuple[list[str], list[str]]:
    from . import screener, watchlists
    syms, unmatched = set(watchlists.symbols("stocks")), set()
    try:                                          # the screener's stocks are refreshed too, so they open up to date
        syms |= {r["ticker"] for r in screener.load().get("rows", []) if r.get("ticker")}
    except Exception:
        pass
    stored = C.TRADES_DIR / "trades.json"
    if stored.exists():                          # normalised store: tickers are already resolved
        for t in json.loads(stored.read_text()).values():
            if t.get("market") == "stocks":
                (syms if t.get("ticker") else unmatched).add(t.get("ticker") or t.get("symbol", ""))
    for f in trades_json or []:
        ok, bad = symbols_from_trades_json(Path(f))
        syms |= set(ok)
        unmatched |= set(bad)
    return sorted(syms), sorted(unmatched)


def _tracked_crypto(known: set[str]) -> set[str]:
    from . import watchlists
    out = set(watchlists.symbols("crypto"))
    stored = C.TRADES_DIR / "trades.json"
    if stored.exists():
        out |= {t["ticker"] for t in json.loads(stored.read_text()).values() if t.get("market") == "crypto" and t.get("ticker")}
    return out & known


# ---------- jobs ----------
OFFLINE_STOP_AFTER = 2


def _offline(r: dict) -> bool:
    """The fetch failed because the network/host is unreachable (not because of the symbol)."""
    return r.get("status") == "error" and "HTTP None" in str(r.get("error", ""))


def refresh_stocks(symbols: list[str], progress=print, *, now=None) -> list[dict]:
    results = [upstox.refresh_index(now=now)]
    progress(f"  Nifty 50: {results[0]['status']}")
    down = 1 if _offline(results[0]) else 0
    for n, sym in enumerate(symbols, 1):
        r = upstox.refresh_symbol(sym, now=now)
        results.append(r)
        down = down + 1 if _offline(r) else 0
        if down >= OFFLINE_STOP_AFTER:
            progress("  network unreachable: stopping the Upstox refresh")
            results += [{"symbol": x, "status": "skipped_offline"} for x in symbols[n:]]
            break
        if r["status"] not in ("up_to_date", "no_new_bars") or n % 50 == 0 or len(symbols) <= 40:
            progress(f"  [{n}/{len(symbols)}] {sym}: {r['status']}" + (f" ({r['error']})" if r.get("error") else ""))
        time.sleep(upstox.REQUEST_GAP)
    updates = {r["symbol"]: r["meta"] for r in results if r["status"] == "updated" and r["symbol"] in symbols}
    if updates:
        md.update_manifest("stocks", updates)
    return results


def refresh_crypto(symbols: list[str], progress=print, *, now=None) -> list[dict]:
    results, down = [], 0
    for n, sym in enumerate(symbols, 1):
        r = binance.refresh_symbol(sym, now=now)
        results.append(r)
        down = down + 1 if _offline(r) else 0
        if down >= OFFLINE_STOP_AFTER:
            progress("  network unreachable: stopping the Binance refresh")
            results += [{"symbol": x, "status": "skipped_offline"} for x in symbols[n:]]
            break
        if r["status"] not in ("up_to_date", "no_new_bars") or len(symbols) <= 40:
            progress(f"  [{n}/{len(symbols)}] {sym}: {r['status']}" + (f" ({r['error']})" if r.get("error") else ""))
        time.sleep(binance.REQUEST_GAP)
    updates = {r["symbol"]: r["meta"] for r in results if r["status"] == "updated"}
    if updates:
        md.update_manifest("crypto", updates)
    return results


def summarize(results: list[dict]) -> dict:
    out: dict = {}
    for r in results:
        out[r["status"]] = out.get(r["status"], 0) + 1
    return out


def run_refresh(market: str = "all", symbols: list[str] | None = None, trades_json: list[str] | None = None,
                all_symbols: bool = False, dry_run: bool = False, progress=print) -> dict:
    report: dict = {"started": datetime.now().isoformat(timespec="seconds")}
    _acquire_lock()
    try:
        if market in ("stocks", "all"):
            if symbols:
                known = set(md.list_symbols("stocks"))
                targets = [md.resolve_symbol(s, known)[0] or s.upper() for s in symbols]
                unmatched = []
            elif all_symbols:
                targets, unmatched = sorted(md.list_symbols("stocks")), []
            else:
                targets, unmatched = tracked_stock_symbols(trades_json)
            report["stocks_unmatched"] = unmatched
            progress(f"Stocks (Upstox): {len(targets)} symbols" + (f", unmatched journal symbols: {unmatched}" if unmatched else ""))
            if dry_run:
                report["stocks_targets"] = targets
            else:
                res = refresh_stocks(targets, progress)
                report["stocks"] = summarize(res)
                report["stocks_problems"] = [r for r in res if r["status"] in ("error", "adjusted_mismatch", "no_instrument_key")]
        if market in ("crypto", "all"):
            known = set(md.list_symbols("crypto"))
            targets = [s.upper() for s in symbols if s.upper() in known] if symbols else \
                (sorted(known) if all_symbols else sorted({*(x for x in C.CRYPTO_SYMBOLS if x in known), *_tracked_crypto(known)}))
            progress(f"Crypto (Binance): {len(targets)} symbols")
            if dry_run:
                report["crypto_targets"] = targets
            else:
                res = refresh_crypto(targets, progress)
                report["crypto"] = summarize(res)
                report["crypto_problems"] = [r for r in res if r["status"] in ("error", "overlap_mismatch")]
        report["finished"] = datetime.now().isoformat(timespec="seconds")
        if not dry_run:
            C.CACHE_DIR.mkdir(parents=True, exist_ok=True)
            LOG_FILE.write_text(json.dumps(report, indent=1, default=str))
        return report
    finally:
        _release_lock()


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build-cache", help="build the per-symbol parquet cache (from the NSE backup / crypto Excel files)")
    b.add_argument("--stocks", action="store_true")
    b.add_argument("--crypto", action="store_true")
    b.add_argument("--years", help="comma-separated years of the backup to read (default: all)")
    r = sub.add_parser("refresh", help="add missing daily bars (Upstox for stocks, Binance for crypto)")
    r.add_argument("--market", choices=["stocks", "crypto", "all"], default="all")
    r.add_argument("--symbols", help="comma-separated symbols (journal names or tickers)")
    r.add_argument("--trades-json", action="append", help="trade journal JSON whose symbols should be refreshed")
    r.add_argument("--all-symbols", action="store_true", help="every cached symbol (slow)")
    r.add_argument("--dry-run", action="store_true")
    r.add_argument("--log", action="store_true", help="also append a summary to data/cache/refresh.log (scheduled runs)")
    a = sub.add_parser("add-crypto", help="download full daily history for new crypto pairs from Binance (e.g. BTCUSDT)")
    a.add_argument("symbols", nargs="+")
    a.add_argument("--start", default="2023-01-01")
    args = ap.parse_args(argv)

    if args.cmd == "add-crypto":
        from . import binance
        for sym in args.symbols:
            print(binance.add_symbol(sym, start=args.start))
        return 0
    if args.cmd == "build-cache":
        both = not (args.stocks or args.crypto)
        if args.stocks or both:
            md.build_stock_cache(years={int(y) for y in args.years.split(",")} if args.years else None)
        if args.crypto or both:
            md.build_crypto_cache()
        return 0
    try:
        report = run_refresh(args.market, [s.strip() for s in args.symbols.split(",")] if args.symbols else None,
                             args.trades_json, args.all_symbols, args.dry_run)
    except RefreshBusy as e:
        print(f"Skipped: {e}", file=sys.stderr)
        return 2
    text = json.dumps({k: v for k, v in report.items() if not k.endswith("_problems") or v}, indent=1, default=str)
    print(text)
    if getattr(args, "log", False):
        log = C.CACHE_DIR / "refresh.log"
        lines = (log.read_text().splitlines() if log.exists() else [])[-2000:]
        log.write_text("\n".join(lines + [f"=== {datetime.now():%Y-%m-%d %H:%M:%S}", text]) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
