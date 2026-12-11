"""Printable charts: the exact matplotlib MarketSmith render (A4 landscape by default), with the trade arrows.

The on-screen chart copies this design; THIS is the pixel-exact one used for printing and batch export.
"""
from __future__ import annotations

import io
import re
import threading
from datetime import date
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import pandas as pd  # noqa: E402

from .. import config as C  # noqa: E402
from .. import indicators as ind  # noqa: E402
from ..plotter_annotater import plot_symbol_chart  # noqa: E402
from . import market_data as md  # noqa: E402
from . import series, trades  # noqa: E402

_LOCK = threading.Lock()          # matplotlib's pyplot state is not thread-safe
SIZES = {"a4": ind.A4_LANDSCAPE, "screen": ind.SCREEN_SIZE}
TF_LABEL = {"D": "Daily", "W": "Weekly", "M": "Monthly"}
YEAR = {"D": None, "W": 52, "M": 12}
FORMATS = {"jpg": "image/jpeg", "png": "image/png", "pdf": "application/pdf"}
DEFAULT_BARS = {"D": 520, "W": 200, "M": 60}


def _snap(date_str: str, index: pd.DatetimeIndex, tf: str) -> pd.Timestamp | None:
    """Same rule as the screen: daily = that bar (or the last one before); W/M = the bar that contains the date."""
    d = pd.Timestamp(date_str)
    if tf == "D":
        i = index.searchsorted(d, side="right") - 1
    else:
        i = index.searchsorted(d, side="left")
        i = i if i < len(index) else -1
    return index[i] if 0 <= i < len(index) else None


def _build_fig(market: str, ticker: str, *, tf: str, start: str | None, end: str | None, size: str,
               with_trades: bool):
    """Matplotlib figure for one symbol. Caller must hold _LOCK and close the figure."""
    if tf not in TF_LABEL:
        raise ValueError("bad timeframe")
    figsize = SIZES.get(size) or _parse_size(size)
    bars = md.load_bars(market, ticker)
    if bars is None or bars.empty:
        raise LookupError(f"no data for {ticker}")
    bars = series.resample(bars.dropna(subset=["Open", "High", "Low", "Close"]), tf)
    bench_name, bench = md.load_benchmark(market)
    if bench is not None and tf != "D":
        bench = bench.sort_index().resample(series.TIMEFRAMES[tf]).last().dropna()
    if market == "crypto" and ticker == C.CRYPTO_BENCHMARK:
        bench = None
    if start is None:
        start = str(bars.index[-min(DEFAULT_BARS[tf], len(bars))].date())

    buys, sells = [], []
    if with_trades:
        for t in trades.list_trades(symbol=ticker):
            if t["market"] != market:
                continue
            for m in t["markers"]:
                if m.get("hidden"):
                    continue
                snapped = _snap(m["date"], bars.index, tf)
                if snapped is not None:
                    (buys if m["side"] == "buy" else sells).append(snapped)
    sd = pd.DataFrame({"symbol": [ticker], "buy_date": [buys], "sold_date": [sells]})
    return plot_symbol_chart(ticker, bars, sd, start_date=start, end_date=end, chart_style="marketsmith",
                             figsize=figsize, benchmark=bench, benchmark_name=bench_name,
                             market="crypto" if market == "crypto" else "stock",
                             timeframe_label=TF_LABEL[tf], year_bars=YEAR[tf])


def _save(fig, target, fmt: str, dpi: int) -> None:
    # PDF keeps the exact page size; images are cropped like the earlier outputs/charts
    fig.savefig(target, format=fmt, dpi=dpi, **({} if fmt == "pdf" else {"bbox_inches": "tight"}))


def render(market: str, ticker: str, *, tf: str = "D", start: str | None = None, end: str | None = None,
           size: str = "a4", fmt: str = "pdf", with_trades: bool = True, dpi: int = 200) -> bytes:
    if fmt not in FORMATS:
        raise ValueError("bad format")
    with _LOCK:
        fig = _build_fig(market, ticker, tf=tf, start=start, end=end, size=size, with_trades=with_trades)
        buf = io.BytesIO()
        try:
            _save(fig, buf, fmt, dpi)
        finally:
            plt.close(fig)
    return buf.getvalue()


MAX_BULK = 300


def window_start(market: str, ticker: str, mode: str, months_before: int) -> str | None:
    """'trade': N months before the symbol's first trade (falls back to the recent window); 'recent': default window."""
    if mode != "trade":
        return None
    firsts = [t["first_date"] for t in trades.list_trades(symbol=ticker) if t["market"] == market and t["first_date"]]
    return str((pd.Timestamp(min(firsts)) - pd.DateOffset(months=months_before)).date()) if firsts else None


def bulk(items: list[dict], *, tf: str = "D", size: str = "a4", fmt: str = "jpg", window: str = "trade",
         months_before: int = 9, combine_pdf: bool = False, dpi: int = 200):
    """Render many symbols. Returns (bytes, filename, mimetype, report) as one ZIP, or one combined PDF.

    items: [{"market": "stocks|crypto", "symbol": "X"}]. A failing symbol is reported, never fatal."""
    if fmt not in FORMATS:
        raise ValueError("bad format")
    if not items or len(items) > MAX_BULK:
        raise ValueError(f"choose between 1 and {MAX_BULK} symbols")
    known = {m: set(md.list_symbols(m)) for m in ("stocks", "crypto")}
    todo, failed = [], []
    for it in items:
        m, s = it.get("market"), str(it.get("symbol", "")).upper()
        (todo if m in known and s in known[m] else failed).append((m, s) if m in known and s in known[m]
                                                                      else {"symbol": s, "error": "unknown symbol"})
    done, stamp = [], f"{date.today():%Y%m%d}"
    if combine_pdf and fmt == "pdf":
        from matplotlib.backends.backend_pdf import PdfPages
        buf = io.BytesIO()
        with _LOCK, PdfPages(buf) as pdf:
            for m, s in todo:
                try:
                    fig = _build_fig(m, s, tf=tf, start=window_start(m, s, window, months_before), end=None,
                                     size=size, with_trades=True)
                    try:
                        pdf.savefig(fig)
                        done.append(s)
                    finally:
                        plt.close(fig)
                except Exception as e:
                    failed.append({"symbol": s, "error": str(e)})
        if not done:
            raise LookupError("nothing could be rendered")
        return buf.getvalue(), f"charts_{tf}_{stamp}.pdf", "application/pdf", {"saved": done, "failed": failed}

    import zipfile
    zbuf = io.BytesIO()
    with zipfile.ZipFile(zbuf, "w", zipfile.ZIP_DEFLATED) as z:
        for m, s in todo:
            try:
                z.writestr(f"{s}_chart.{fmt}", render(m, s, tf=tf, start=window_start(m, s, window, months_before),
                                                    size=size, fmt=fmt, dpi=dpi))
                done.append(s)
            except Exception as e:
                failed.append({"symbol": s, "error": str(e)})
    if not done:
        raise LookupError("nothing could be rendered")
    return zbuf.getvalue(), f"charts_{tf}_{stamp}.zip", "application/zip", {"saved": done, "failed": failed}


def _parse_size(text: str) -> tuple[float, float]:
    m = re.fullmatch(r"(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)", text or "")
    if not m or not all(0 < float(v) <= 60 for v in m.groups()):
        raise ValueError("size must be a4, screen or WxH inches")
    return float(m.group(1)), float(m.group(2))


def filename(ticker: str, tf: str, fmt: str) -> str:
    return f"{ticker}_{TF_LABEL[tf].lower()}_{date.today():%Y%m%d}.{fmt}"


def batch(scope: str = "traded", *, tf: str = "D", size: str = "a4", fmt: str = "jpg", out: Path | None = None,
          months_before: int = 9, progress=print) -> dict:
    """Render every traded symbol (scope 'traded') or only symbols with open positions ('open') into `out`."""
    out = Path(out or Path(C.PROJECT_ROOT) / "outputs" / "charts")
    out.mkdir(parents=True, exist_ok=True)
    pick: dict[tuple[str, str], str] = {}
    for t in trades.list_trades():
        if not t["ticker"] or (scope == "open" and not t["is_open"]):
            continue
        key = (t["market"], t["ticker"])
        first = t["first_date"]
        if first and (key not in pick or first < pick[key]):
            pick[key] = first
    done, failed = [], []
    for (market, ticker), first in sorted(pick.items()):
        start = str((pd.Timestamp(first) - pd.DateOffset(months=months_before)).date())
        try:
            data = render(market, ticker, tf=tf, start=start, size=size, fmt=fmt)
            path = out / f"{ticker}_chart.{fmt}"
            path.write_bytes(data)
            done.append(path.name)
            progress(f"saved {path}")
        except Exception as e:  # keep going: one bad symbol must not stop the batch
            failed.append({"symbol": ticker, "error": str(e)})
            progress(f"FAILED {ticker}: {e}")
    return {"folder": str(out), "saved": done, "failed": failed}


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser(description="Batch-export printable charts of your traded symbols")
    ap.add_argument("--scope", choices=["traded", "open"], default="traded")
    ap.add_argument("--tf", choices=list(TF_LABEL), default="D")
    ap.add_argument("--size", default="a4")
    ap.add_argument("--fmt", choices=list(FORMATS), default="jpg")
    ap.add_argument("--out")
    ap.add_argument("--months-before", type=int, default=9)
    a = ap.parse_args()
    r = batch(a.scope, tf=a.tf, size=a.size, fmt=a.fmt, out=a.out, months_before=a.months_before)
    print(f"{len(r['saved'])} saved, {len(r['failed'])} failed -> {r['folder']}")
