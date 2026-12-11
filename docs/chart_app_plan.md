# Plan: TradingView-style chart app with trade-journal import

## Context
The project currently renders static MarketSmith-style JPGs (matplotlib/mplfinance via
`src/post_analysis/exporter.py` + `plotter_annotater.py`). You want an interactive local app
in the spirit of TradingView, using the same chart design: blue/magenta OHLC bars, SMA 21/55/100,
EMA 26/61, log axes, a volume panel with a 50-day average, the Nifty/BTC benchmark band, the RS line
and tail-less buy/sell arrowheads. You'll import your trade journal as JSON
(sample: `trades_stocks_2026-09-09_2026-12-08.json`, 36 trades in 28 symbols, Sep–Dec 2026) and see
every trade annotated on its chart.

Decisions already made:
- **Local web app:** FastAPI on localhost, with a browser UI on TradingView's open-source Lightweight Charts.
- **Prices:** existing files, plus a refresh that reuses the Upstox scraper. The current stock files end
  2025-09-19, so without a refresh none of the 2026 trades would have candles.
- **v1 features:** symbol search and watchlist, D/W/M timeframes, a trade list with a P&L panel,
  and PNG export plus A4 print.
- **Symbol mismatches:** an alias file plus a warning. **Futures** are drawn on the equity chart, tagged
  FUT. **Bad legs:** empty placeholder legs are skipped, and undated legs are flagged.

**Step 0 of implementation:** copy this plan into the project as `docs/chart_app_plan.md`.
That is the deliverable you asked for.

## Design lock and printing (hard requirements)
The chart design we created is **frozen**: the app must look the same as the saved JPGs, and anything you print must be identical to them.

**Two layers, one design:**
1. **Print / export = the existing matplotlib renderer, unchanged.** `/api/export` calls `plot_symbol_chart(..., chart_style="marketsmith")`
   with your trades as arrows, and returns the A4 landscape JPG/PDF (or the wide screen size). It's the same code that produced
   `outputs/charts`, so printed output is pixel-identical to what you have now. The app never re-draws a print layout of its own.
2. **Interactive view = Lightweight Charts, styled to match.** A canvas library can't be pixel-identical to matplotlib, so the
   on-screen chart copies every design element, and the print button is always one click away for the exact version.

**Single source of truth for the design:** the constants live in one place (`indicators.py` / a `design.json` served by `/api/design`)
and are read by both the matplotlib renderer and the browser: bar up/down colours (`#2b3fd6` / `#d6249f`), moving averages
(SMA 21 `#22c55e`, EMA 26 `#e0309a`, SMA 55 `#f08a00`, EMA 61 `#c8a165`, SMA 100 `#e02020`), benchmark grey `#9a9a9a` with its 5-bar smoothing,
RS blue `#1f3fd0`, volume colours and red 50-bar average, log axes with the "nice tick" rule (1, 1.2, 1.4 ... ×10^k), band positions
(benchmark 0.72–0.96, RS 0.04–0.30), tail-less triangle arrows (green `#00a651` / red `#e60000`), the header layout (symbol, 50-day average volume,
off 52-week high, 52-week hi-lo, OH/OL, last price and change, no "INR"/volume line), the right-axis price and volume tags,
the legend text (`Nifty 50 24,141.95 → 25,327.05 (+4.9%)`), one dividing line between the price and volume panels, and the crypto formats (k/M/B/T volumes, plain-decimal tiny prices).
Changing a colour in one place changes both. **No design changes happen as part of this app.**

**Parity checks (part of the milestones):**
- A script renders the same symbol and window in matplotlib and in the browser (headless screenshot) and writes them side by side to
  `docs/parity/` for review. Milestone 2 doesn't close until you approve the side-by-side.
- A test asserts that every colour and constant used by the browser equals the matplotlib value.

**Printing:**
- "Print" opens an options dialog: symbol, date range (start/end), size (A4 landscape default, screen), and format (JPG or PDF), then downloads
  or sends it to the system print dialog.
- It uses the trades currently imported, so the printed chart has the same arrows as the screen.
- Batch print: "Export all imported-trade symbols" writes one A4 chart per symbol to `outputs/charts/`, as `exporter.py` does today.

## Architecture
```
browser (web/)                      FastAPI (src/post_analysis/app/)          data/
 index.html + app.js  ── /api/* ──▶  server.py  ── market_data.py ──▶ data/cache/{stocks,crypto}/*.csv
 Lightweight Charts v5 (vendored)    trades.py (import/validate)     ──▶ data/trades/trades.json
                                     indicators.py (shared w/ exporter)   data/app/{watchlist,aliases}.json
                                     upstox.py (refresh)  ──▶ api.upstox.com (public historical candles)
```
- No Node build step: plain ES modules, plus a pinned copy of `lightweight-charts.standalone.production.js`
  in `web/vendor/`, so the app works offline. Keep its Apache-2.0 attribution link.
- Start it with `PYTHONPATH=src .venv/bin/python -m post_analysis.app`. It binds to **127.0.0.1 only**
  and opens the browser.
- New dependencies, added to `requirements.txt` and `pyproject.toml`: `fastapi`, `uvicorn`,
  `python-multipart`, `requests`.

## Reuse (don't rewrite)
| Existing | Use in app |
|---|---|
| `config.py` paths (`PROJECT_ROOT`, `RAW_DIR`, `CRYPTO_SYMBOLS`, `CRYPTO_BENCHMARK`) | Extend with `CACHE_DIR`, `TRADES_DIR`, `APP_STATE_DIR` |
| `plotter_annotater.py`: `MARKETSMITH_MAS`, `UP/DOWN_COLOR`, `NIFTY_COLOR`, `VOLUME_AVG_DAYS`, `_ma`, `_humanize`, `_price`, `_num` | Move the indicator math and constants into a new `indicators.py`, imported by both the plotter and the API. The app and the JPGs then stay identical. |
| `data_loader.load_stock_data` (wide Excel → per-symbol OHLCV) | One-time migration into the per-symbol CSV cache, so the app avoids re-reading the 3.6 MB × 5 Excel files |
| The `NIFTY` column in the stock files, and `load_benchmark()` | Benchmark for stocks. BTCUSDT for crypto. |
| `exporter.save_portfolio_charts` / `plot_symbol_chart(..., chart_style="marketsmith", figsize=...)` | `/api/export` returns the A4/screen JPG (or PDF) of the chosen symbol, window and trades |
| Upstox code in `notebooks/data_scraper_test.ipynb` (instrument master `NSE.json.gz`, `/v3/historical-candle/{key}/days/1/{to}/{from}`, `NSE_INDEX\|Nifty 50`) | Becomes `app/upstox.py`. Fix the notebook bug that dropped the `Close` column. |

## Components

### 1. Market data (`app/market_data.py`, `app/upstox.py`)
- **Cache:** one CSV per symbol, `data/cache/{stocks|crypto}/{SYMBOL}.csv` (Date, OHLCV). It's built from
  the Excel files on first run, and a manifest stores the last date per symbol.
- **Upstox refresh:**
  - The "Refresh data" button or `python -m post_analysis.app.refresh [--symbols ...|--imported|--all]`
    runs a background job with progress at `/api/data/status`.
  - Instrument keys are resolved by trading symbol. For trade-JSON symbols, the leg's
    `dhanInstrument.isin` is tried first, as `NSE_EQ|<ISIN>`. That auto-fixes `GARWARE` and
    `OMNITECH ENGINEERING`.
  - Only candles after the cached last date are fetched, in ≤1-year chunks, then sorted ascending.
    `+05:30` timestamps are normalised to dates.
  - Requests use a polite rate (≈5 req/s), retry with backoff on 429/5xx, and an optional
    `UPSTOX_ACCESS_TOKEN` from `.env` if the public endpoint ever returns 401.
  - Today's candle is skipped until after 15:30 IST, since it isn't final yet.
- **Crypto:** existing files only in v1 (the JSON's `market` is "stocks"). The importer still routes
  `market: "crypto"` to the crypto cache.

### 2. Indicators and timeframes (`indicators.py`)
- **D/W/M:** resample from daily (`W-FRI`, month-end), using O=first, H=max, L=min, C=last, V=sum.
  The same SMA/EMA periods apply to each timeframe, and the 50-period volume average follows the timeframe.
- **MAs:** use full-period warm-up (NaN until enough bars) in the app, so new listings don't show
  misleading early MAs. The JPG keeps its current behaviour unless told otherwise.
- **Benchmark and RS:** the benchmark is forward-filled onto the symbol's dates, and RS = close / benchmark.
  Both are hidden when the symbol is the benchmark itself (NIFTY, BTCUSDT).
- **Header stats:** last price and change, 50-day average volume, off 52-week high, 52-week high/low
  (252 bars for stocks, 365 for crypto), and OH/OL. All come from the same helpers as the JPG.

### 3. Trade import (`app/trades.py`): built around your JSON
- **Input:** a top-level list of trades. Fields: `id, market, symbol, setup, direction, status,
  trade_type, entry_timeframe, position_size, stop_loss, notes, buy_legs[], sell_legs[], x_links,
  summary{}, created_at`. Each leg has `id, date, time, price, quantity, capital`, and optionally
  `charges, product, dhanFills, inputMode, exitReason, customExitReason, dhanInstrument{isin},
  dhanLinked`.
- **Storage:** trades are normalised into `data/trades/trades.json`, upserted by `id` so a re-import
  updates instead of duplicating. The raw file is archived under `data/trades/imports/`.
- **Import report** (returned by the API and shown in the UI): imported, updated, skipped, and warnings per trade.

### 4. API (`app/server.py`)
- `GET /api/symbols?market=` returns symbols plus the last date of data.
- `GET /api/bars/{market}/{symbol}?tf=D|W|M` returns bars, MAs, volume average, benchmark, RS, header
  stats and that symbol's trade markers.
- `GET /api/trades` (with filters), `POST /api/trades/import` (multipart, ≤10 MB), `DELETE /api/trades/{id}`.
- `GET|PUT /api/watchlist`, `GET|PUT /api/aliases`.
- `POST /api/data/refresh`, `GET /api/data/status`.
- `GET /api/design` returns the frozen design constants (colours, MAs, bands) used by both renderers.
- `GET /api/export/{market}/{symbol}?tf&start&end&size=a4|screen&fmt=jpg|pdf` returns the
  matplotlib MarketSmith render (the exact printable version).

### 5. UI (`web/`)
- **Layout:** like TradingView. Left: symbol search over ~1,400 stocks and ~100 crypto, plus watchlists
  ("Imported trades", which fills itself, and "My list"). Centre: the chart. Right/bottom: trade list.
  Top: header strip (symbol, D/W/M, last price and change, stats, OH/OL, refresh, export, import).
- **Chart, matching the JPG design:**
  - Bar series (blue up, magenta down) on a log price scale on the right.
  - Five MA line series, and the benchmark and RS lines on hidden overlay scales using `scaleMargins`
    bands: benchmark at the top, RS at the bottom. This is the same band idea as the JPG.
  - Volume histogram in a second pane on a log scale, with the red 50-bar average.
  - Last-price and average-volume labels on the right axis.
- **Trade markers:**
  - Tail-less triangles below the bar, green for buys and red for sells. They're drawn with a small
    custom series primitive, because the built-in `arrowUp` marker has a tail.
  - Several legs on the same bar merge into one marker, with qty and price in the tooltip.
  - Selecting a trade highlights its markers and dims the others.
- **Crosshair tooltip** (like your screenshot): date, O/H/L/C and change, volume with % vs average,
  each MA value with % distance, the benchmark value, and RSI(14).
- **Trade panel:**
  - Columns: symbol, FUT tag, setup, status, entry/exit dates, average buy/sell, qty, P&L, P&L %,
    an R-multiple when `stop_loss` is set, and warning icons.
  - Filters for status, setup and month. Totals for realised and unrealised P&L and win rate.
  - Clicking a row loads the symbol and zooms to the trade range with padding.
- **Export:** "Print" calls `/api/export` (exact matplotlib design, A4). "PNG of current view" uses the chart's screenshot API and is for quick sharing only.
- **Persistence:** UI state (last symbol, timeframe, panel sizes) is kept in localStorage.

## Edge cases (found in your sample JSON → handling)
| Case (count in sample) | Handling |
|---|---|
| Numbers as str/int/float, e.g. `"6.0000"`, `""` (29 legs) | One `to_num()` parser: `""`/None become missing, invalid values become a warning |
| Empty placeholder legs with no date/price/qty (HAL 452, UNIONBANK 443, ETERNAL 439) | Dropped silently and counted in the report |
| Sell legs with a price but no date (MCX 421, ETERNAL 420, STAR 419, TALBROAUTO 413) | Kept in P&L, no arrow, warning shown |
| Fractional qty drift (35.0003 vs 35; 59.9998) | Qty compared with a 0.01 tolerance. Display rounds to 4 dp. |
| Oversold beyond tolerance, or closed with qty mismatch (APARINDS 412: 1 bought, 0.0001 sold) | Warning "closed but qty mismatch". Remaining qty treated as open. |
| `status` open, or partially sold (GARWARE 438: 4 bought, 2 sold) | Unrealised P&L on the remaining qty at the last close. "Stale" warning if data is older than 5 trading days. |
| `x_links` null vs list (6 null) | Treat null as [] |
| Optional leg fields missing (charges on 46/102, dhanFills, inputMode...) | All optional. Charges default to 0. Net P&L = gross − charges. |
| `summary` values are strings | Parsed. P&L recomputed and compared with `summary.pl`. Flagged if the gap is over ₹1. |
| Symbol mismatch: GARWARE, "OMNITECH ENGINEERING", OMNIENG, NINSYS | ISIN lookup first, then `aliases.json`, then a "no price data" badge with "Fix alias" in the UI. Trades are still imported. |
| `trade_type: futures` (12) | Drawn on the equity chart, tagged FUT. A price-sanity warning is suppressed for FUT. |
| Leg date on a weekend or holiday | Snapped to the nearest earlier trading bar, with a warning |
| Leg date after the last cached bar | Marker hidden, banner "price data ends X — Refresh" |
| Leg price outside that bar's low–high by more than 2% | Warning (wrong date or symbol?) |
| Same symbol in several trades (ETERNAL, ADANIPORTS) | All shown, distinguished by trade selection |
| `direction: short` (none yet) | Supported: arrows and P&L sign mirrored |
| Duplicate ids on re-import | Upsert, and the report shows "updated" |
| Invalid JSON, not a list, or missing `symbol`/legs | Rejected with a clear error. Valid trades in the same file still import. |
| `time` empty or "HH:MM" | Only used to order legs on the same day (the app is daily/weekly/monthly only) |

**Chart and data edge cases:**
- Tiny crypto prices (plain decimals, never scientific notation).
- Zero volume on a log axis (floored).
- Pre-listing NaN rows (dropped).
- Suspended or missing days.
- Benchmark gaps (forward-filled).
- Short history (MAs hidden until warm).
- Unadjusted splits/bonuses: a single-day gap over 40% gets a "possible corporate action" notice.
  Adjustment is a v2 item.
- Large symbol lists: the search runs client-side over a compact list.

## Files
- **New:**
  - `src/post_analysis/indicators.py`
  - `src/post_analysis/app/{__init__,__main__,server,market_data,upstox,trades,refresh}.py`
  - `web/{index.html,app.js,chart.js,trades.js,styles.css,vendor/...}`
  - `data/app/aliases.json` (seeded with `GARWARE→GRWRHITECH` and `OMNITECH ENGINEERING→OMNIENG`)
  - `docs/chart_app_plan.md`
- **Modified:**
  - `plotter_annotater.py` imports from `indicators.py`
  - `exporter.py` accepts the normalised trades as markers
  - `config.py`
  - `requirements.txt` and `pyproject.toml`
  - `.gitignore` (`data/trades/`, `data/cache/`, `.env`)
  - Fix the broken `tests/test_charting.py`
- **Privacy:** the trade JSON holds broker order ids. It stays local, nothing is uploaded, and the server
  binds to localhost.

## Milestones
1. Shared `indicators.py`, the cache builder, and the Upstox refresh. Then refresh the 28 imported
   symbols plus NIFTY.
2. `/api/bars`, and the chart UI at design parity with the JPG (side-by-side check).
3. Trade importer, report, markers and trade panel.
4. Search, watchlists and D/W/M.
5. Print dialog, batch export and polish.

## Verification
- **Unit tests** (`pytest`):
  - `tests/test_trades_import.py` runs against the sample JSON and asserts 36 trades, the expected
    dropped and flagged legs, recomputed P&L matching `summary.pl` within ₹1, and alias/ISIN resolution
    of the 4 mismatched symbols.
  - `tests/test_indicators.py` checks MA/EMA warm-up, W/M resampling, and that RS is hidden for the
    benchmark itself.
  - `tests/test_upstox.py` uses mocked HTTP for the candle parsing and incremental merge.
- **Manual check:**
  - Refresh, then confirm the last date for e.g. ETERNAL is ≥ 2026-12-01.
  - Import the JSON, then confirm the report counts and that clicking ETERNAL trade 420 shows its
    buy arrows on the right bars.
  - Switch D/W/M and check that arrows land on the containing bar.
  - Export A4 and compare it with the existing `outputs/charts` look.
- **API smoke test:** `curl 127.0.0.1:8000/api/bars/stocks/POCL?tf=W`.

---

## Milestone 1 status (done, 2026-12-08): what changed vs the plan above
- **Primary stock source is the QuantForge NSE backup** (read-only, ~a decade of raw bhavcopy), not the Excel files. 4,575 symbols cached as **parquet** (`data/cache/stocks/`), crypto 100 (`data/cache/crypto/`), Nifty in `indices.parquet`, plus `manifest.json`.
- **Adjustment built now** (`app/adjust.py`): splits/bonuses parsed from NSE corporate-action text and applied only when the price gap confirms it; renames stitched via `symbolchange.csv`. Validation vs the old Upstox-adjusted Excel: 98.8% of symbols within 1% on >=99% of days. Remaining raw gaps >40% are flagged in the manifest.
- **Symbols:** ISIN lookup, then `data/app/aliases.json` (GARWARE, OMNIENG, OMNITECH ENGINEERING). NINSYS exists in the backup. All 28 journal symbols resolve; all 95 dated legs sit inside their day's range.
- **Daily refresh:** `python -m post_analysis.app.refresh refresh [--market stocks|crypto|all] [--trades-json F] [--all-symbols] [--dry-run]`. Upstox for stocks and Nifty (last final day after 16:00 IST), Binance public klines for crypto (UTC, unfinished candle dropped). Default stock set = watchlist + journal symbols. Overlap-day check (1%) refuses to merge on an adjustment mismatch. Lock file and `last_refresh.json` log.
- **Data fix:** SUIUSDT's Excel history disagreed with Binance on 849 of 878 days; it was replaced wholesale with Binance data (2023-05-03 onward).
- **Scheduling:** not installed. Options: launchd/cron calling the CLI, or the in-app scheduler (milestone 2+).

## Milestone 2 status (done, 2026-12-08): API + chart UI
- Run: `PYTHONPATH=src .venv/bin/python -m post_analysis.app` (127.0.0.1:8000, opens the browser; `--no-browser`, `--port`).
- API: `/api/design` (constants from `indicators.py`), `/api/symbols?market=`, `/api/bars/{market}/{symbol}?tf=D|W|M` (bars, MAs, 50-bar volume avg, smoothed benchmark, RS, header stats). Symbols are validated against the manifest.
- UI (`web/`): Lightweight Charts 5.3.0 vendored offline. Same colours, MA set, log price/volume panes (3.2:1), benchmark/RS in hidden-scale bands, black last-value tags, header fields and OH/OL, legend with window start/end benchmark values, crosshair tooltip.
- Known on-screen differences vs the matplotlib render (print stays the exact matplotlib output): axis tick values are chosen by Lightweight Charts, not the 1/1.2/1.4 rule; bar/line thickness is approximate; the TradingView attribution logo is kept (licence).
- Not yet: trade markers (M3), search/watchlist UI beyond a symbol box (M4), print/export endpoint (M5).

## Milestone 3 status (done, 2026-12-09): trade import, markers, trade panel
- `app/trades.py`: tolerant parsing (`to_num`), empty placeholder legs dropped, undated legs kept in P&L but not drawn, upsert by id into `data/trades/trades.json` (broker order ids and fills are NOT stored), raw import archived in `data/trades/imports/`. Symbols resolved by ISIN, then `aliases.json`, else flagged "no price data".
- Enrichment: avg buy/sell, realised gross/net (charges), unrealised on open qty at last close, R multiple from `stop_loss`, short support, FUT tag, warnings (qty mismatch, summary P&L > Rs 1 apart, price outside the bar's range, weekend/holiday snap, after data end, stale data).
- API: `GET /api/trades?symbol=&status=`, `POST /api/trades/import` (body = journal JSON, max 10 MB), `DELETE /api/trades/{id}`.
- UI: tail-less triangles (green buy / red sell) under the bar's low, one per side per bar, other trades dimmed when one is selected; hover tooltip lists the legs; bottom panel with status/month/this-symbol filters, totals and win rate; clicking a row loads the symbol and zooms to the trade; `?trade=<id>` deep link. Weekly/monthly markers land on the containing bar.
- Sample journal: 36 trades import, 3 empty legs dropped, all recomputed P&L within Rs 1 of the journal summary.

## Milestone 5 (part 1) status (done, 2026-12-09): A4 print + batch export
- `app/export.py`: renders with the unchanged matplotlib `plot_symbol_chart` (A4 landscape default) plus the trade arrows, for D/W/M (weekly/monthly arrows snap to the containing bar, daily to the bar or the one before). Formats: PDF (exact A4 page), JPG/PNG (cropped like earlier outputs/charts).
- API: `GET /api/export/{market}/{symbol}?tf&fmt=pdf|jpg|png&size=a4|screen|WxH&start&end&download` and `POST /api/export/batch?scope=traded|open` (writes `outputs/charts/<SYMBOL>_chart.<fmt>`, window starts 9 months before the symbol's first trade).
- CLI: `PYTHONPATH=src .venv/bin/python -m post_analysis.app.export --scope traded --fmt jpg`.
- UI: Print A4 (opens the PDF for the visible window), JPG (download), Export all traded.

## Milestone 4 status (done, 2026-12-09): search, watchlists, in-app refresh
- Search: `GET /api/search?q=` (exact, then prefix, then substring; stocks before crypto). Toolbar box with suggestions, arrow keys/Enter, "/" to focus, recent symbols when empty. Market is implied by the result (the market dropdown is gone).
- Watchlists: `GET|PUT /api/watchlists` (data/app/watchlist.json; unknown symbols dropped, max 50 lists x 500). Sidebar: auto "Traded stocks" (read-only, open positions dotted) plus your own lists (new / rename / delete, star button to add/remove the current symbol). Prev/next buttons and up/down keys step through the selected list.
- Refresh: `POST /api/refresh` (background) + `GET /api/refresh/status`; covers watchlist + traded stocks (Upstox) and the crypto set (Binance). Fails fast when offline (2 network errors -> stop) and clears locks left by dead processes.

## Export options + bulk download (done, 2026-12-09)
- Toolbar: **Print A4** (quick PDF of the visible window) and **Export…** (dialog): format PDF/JPG/PNG, page size A4/wide screen, timeframe D/W/M, **This chart** or **Several stocks** (tick boxes; presets Traded / Open positions / Selected watchlist / All shown / None; filter box), window (N months before the first trade, or recent bars), optional one combined PDF, output Download or Save to outputs/charts.
- API: `POST /api/export/bulk` (max 100 symbols; ZIP or combined PDF; `?save=true` writes into outputs/charts); a failing symbol is reported, never fatal.
