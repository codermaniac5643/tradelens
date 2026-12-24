# TradeLens

TradeLens is a complete charting app for NSE stocks and Binance crypto pairs. Chart any symbol, draw on it, add indicators, replay bars, print or export it, and, when you want to, lay your trade journal on top to review every entry and exit. It is a charting workstation first and a post-trade analysis tool second.

It runs on your own machine at `http://127.0.0.1:8000`, with no account and no cloud. Your price data, drawings and trade journal never leave your computer.

![TradeLens main screen](docs/images/app.png)

*All screenshots use the fictional demo journal in [docs/demo/demo_trades.json](docs/demo/demo_trades.json).*

## Features

### Charting

- **MarketSmith-style chart:**
  - OHLC bars (blue up, magenta down) on a log price scale.
  - SMA 21/55/100 and EMA 26/61.
  - A volume panel with its 50-day average.
  - A benchmark line (Nifty 50 for stocks, BTC for crypto) and a Relative Strength line.
  - A header with 50-day average volume, distance from the 52-week high, the 52-week range, and OH/OL for the visible window.

The chart opens in the MarketSmith design above. Everything below is optional, and *Reset to default* in the settings
and indicator dialogs brings the design back.

- **Drawing tools** (left strip):
  - The tools are trend line, ray, extended line, horizontal line and ray, vertical line, rectangle, parallel channel,
    Fibonacci retracement, measure (price, % and bars), arrow and text note.
  - Click a drawing to select it, then drag a handle or the whole drawing. A bar appears for colour, width, style,
    extend, lock, clone and delete.
  - Magnet snaps points to open/high/low/close. Shift keeps a line flat. ⌘/Ctrl+Z undoes and ⌘/Ctrl+Shift+Z redoes.
  - Drawings are saved per symbol in `data/app/drawings.json`. They are anchored to dates, so they line up on
    daily, weekly and monthly charts.
- **Indicators** (*ƒx Indicators* or `I`):
  - Overlays: any number of SMA/EMA, Bollinger Bands, Donchian, Keltner and SuperTrend.
  - Oscillators in their own pane: RSI, MACD, Stochastic, ATR, ADX/DMI, OBV and rate of change.
  - The benchmark, RS line and volume can be hidden or shown again.
  - Hover a legend entry to hide it, change its settings or remove it.
- **Chart settings** (⚙ or `,`):
  - Chart type: OHLC bars, candles, Heikin Ashi, line or area.
  - Scale: log, linear or percent.
  - Price window: the design's window, or auto-scale.
  - Also: grid, crosshair magnet, right margin, a dark theme, and on/off for the header, legend, tooltip, LOG labels and
    trade arrows, and the trades table.
- **Bar replay** (`R`):
  - Click a bar to start there, or start just before the selected trade.
  - Step with ← and →, play or pause with Space, and choose the speed.
  - Trade arrows and drawings from after the replay date stay hidden.
- **Ranges and navigation:** 1M to All, and *Go to date…* (`G`).
- **Snapshot** (`S`): a PNG of the chart on screen, drawings included. Shift copies it to the clipboard.
- **Hover info:** the OHLCV and moving-average readout is docked in a corner of the chart (top right by default) so it never
  covers the bars. Move it to another corner, make it follow the cursor, or turn it off in *Chart settings*.
- **Keyboard shortcuts:** every button shows its key when you hover it (for example *Next symbol (↓ / Space)*).
  Press `?`, or use *Chart settings → Customize keyboard shortcuts…*, to add, remove or reassign keys. Your choices are saved.
  Defaults: `↑` `↓`/`Space` previous/next symbol, `D` `W` `M` timeframe, `I` indicators, `,` settings, `R` replay, `S` snapshot,
  `F` focus, `G` go to date, `L` watchlist, `T` trades table, `A` choose watchlists, `/` search.
  `Shift`+click measures price, % and bars; right-click cancels it.
- **Focus mode** (`F`) hides the sidebar and trade panel. The trades table can also be hidden on its own (`T`).

### Trade review and workflow

Load a trade journal and the same chart becomes a review tool. Skip the journal and everything above still works.

- **Your trades on the chart:**
  - Each buy is a green arrowhead and each sell a red one, placed under the bar it happened on.
  - Select a trade and the other trades' arrows fade.
  - Hovering a bar lists the legs filled on it.
- **Trade panel:** P&L per trade (net of charges), P&L %, R multiple when a stop loss is set, and FUT/SHORT tags.
  - Filters: status, month and symbol, plus a search box.
  - Totals: realised and unrealised P&L, shown separately for stocks (₹) and crypto ($), and the win rate.
- **Import:** load your journal JSON with the *Import trades…* button. Journal files named `trades*.json` in the project folder load automatically when the app starts.
- **Search and watchlists:**
  - One search box covers every NSE stock and crypto pair; press `/` to focus it.
  - An automatic *Traded* list, plus your own lists. ☆ beside the search box shows every list; tick the ones the symbol belongs in.
  - The 🗑 button clears a list's symbols or deletes the list (on *Traded* it clears the imported trades).
  - ◀ ▶, ↑ ↓ or Space step through the selected list.
- **Daily, weekly and monthly views:** arrows land on the bar that contains the trade date.
- **Print and export:**
  - *Print A4* opens a one-page A4 landscape PDF of the chart you are looking at.
  - *Export…* gives PDF, JPG or PNG for one chart or for many stocks at once, as a ZIP or one combined PDF.
- **Data refresh:** *Refresh data* fetches the latest daily candles from Upstox for NSE stocks and the Nifty 50, and from Binance for crypto.

### Crypto trades

![Crypto trade on the chart](docs/images/crypto.png)

### Export several charts at once

![Export dialog](docs/images/export-dialog.png)

### Printable chart (A4)

The printed and exported charts come from the original matplotlib renderer. The on-screen chart is a close copy of the same design; every colour, moving average and size comes from one file, [src/post_analysis/indicators.py](src/post_analysis/indicators.py).

![A4 print](docs/images/print-a4.jpg)

## Quick start

You need Python 3.10 or newer.

```bash
python -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
```

### 1. Get price data

The repository has no market data. Build a local cache once; it lands in `data/cache/` as one parquet file per symbol.

**NSE stocks** come from a folder of NSE bhavcopy files: one parquet file per year in `<folder>/daily/` with the columns `date, series, symbol, security, open, high, low, close, volume, index_flag`. Two optional files improve the result:

- `securities.csv` maps ISINs to symbols, so journal symbols can be matched by ISIN.
- `symbolchange.csv` joins the history of renamed stocks.

Splits and bonuses are adjusted using `<folder>/actions/*.parquet` (corporate actions with the columns `series, symbol, ex_date, purpose`), but only where the price gap confirms them.

```bash
export QUANTFORGE_NSE_BACKUP=/path/to/your/nse/folder
PYTHONPATH=src .venv/bin/python -m post_analysis.app.refresh build-cache --stocks
```

**Crypto pairs** download straight from Binance's public API (no API key):

```bash
PYTHONPATH=src .venv/bin/python -m post_analysis.app.refresh add-crypto BTCUSDT ETHUSDT SOLUSDT
```

If a pair is new on Binance spot, the full history comes from Binance futures instead. Importing a crypto trade for a pair you haven't added fetches that pair automatically.

### 2. Start the app

```bash
PYTHONPATH=src .venv/bin/python -m post_analysis.app            # opens http://127.0.0.1:8000
PYTHONPATH=src .venv/bin/python -m post_analysis.app --port 8010 --no-browser
```

### 3. Try it with the demo journal

Click *Import trades…* and choose `docs/demo/demo_trades.json`. Or copy it into the project folder with a name starting with `trades`, and it loads on the next start. To keep demo trades apart from your real journal, point the app at a separate folder:

```bash
TRADELENS_TRADES_DIR=/tmp/tradelens-demo TRADELENS_NO_AUTOIMPORT=1 PYTHONPATH=src .venv/bin/python -m post_analysis.app
```

## Trade journal format

The journal is a JSON list of trades. Fields the app does not use are ignored. Numbers may be written as numbers or strings, so `"6.0000"` and `6` both work, and `""` means empty.

```json
[
  {
    "id": "demo-1",
    "market": "stocks",
    "symbol": "ETERNAL",
    "setup": "breakout",
    "direction": "long",
    "status": "closed",
    "trade_type": "equity",
    "stop_loss": "",
    "buy_legs":  [{ "date": "2026-09-22", "time": "10:15", "price": 336.5, "quantity": 40, "charges": 15 }],
    "sell_legs": [{ "date": "2026-11-25", "time": "10:15", "price": 371.7, "quantity": 80, "charges": 15 }]
  }
]
```

- `market` is `stocks` or `crypto`. `direction` is `long` or `short`; for a short, the sell legs are the entries. `trade_type: "futures"` adds a FUT tag.
- A leg with a blank `quantity` but a `capital` gets `capital / price` as its quantity.
- Empty placeholder legs are dropped. A leg without a date still counts in P&L but gets no arrow, and its trade shows a ⚠ with the reason.
- Importing the same `id` again updates that trade instead of duplicating it.
- Symbols are matched to price data in this order: exact symbol, the leg's `dhanInstrument.isin`, `data/app/aliases.json`, then NSE rename history. A symbol with no match keeps its trade but shows "no price data".

The app stores only what it needs (dates, prices, quantities and charges) in `data/trades/trades.json`. Broker order IDs and fill details are never saved.

## Daily refresh

Run this after the market closes. Upstox candles are final after 16:00 IST; Binance days close at 00:00 UTC.

```bash
PYTHONPATH=src .venv/bin/python -m post_analysis.app.refresh refresh             # watchlists + traded stocks + crypto set
PYTHONPATH=src .venv/bin/python -m post_analysis.app.refresh refresh --dry-run   # show what would be fetched
```

To run it automatically on macOS every evening, install the launchd job. It needs no admin rights, and if the Mac is asleep at that time it runs when the Mac wakes:

```bash
scripts/install_daily_refresh.sh            # every day at 18:30 local time
scripts/install_daily_refresh.sh 19 15      # or pick a time
scripts/install_daily_refresh.sh --remove   # uninstall
```

Each scheduled run appends a summary to `data/cache/refresh.log`. The job starts Python directly: if macOS asks whether Python may access the folder the project lives in (for example Desktop), allow it.

The *Refresh data* button in the app runs the same update. Only public data goes to Upstox and Binance: instrument keys or symbols, and dates. If the last cached close disagrees with the fetched one, for example after an unadjusted split, that symbol is skipped and reported instead of merged. If the network is down, the run stops after two failures instead of hanging.

The `UPSTOX_ACCESS_TOKEN` environment variable is optional: it is only used if Upstox ever requires login for historical candles.

## Batch export from the command line

```bash
PYTHONPATH=src .venv/bin/python -m post_analysis.app.export --scope traded --fmt jpg     # one chart per traded symbol -> outputs/charts
PYTHONPATH=src .venv/bin/python -m post_analysis.app.export --scope open --fmt pdf --tf W
```

## Project layout

```
src/post_analysis/
  indicators.py          the chart design (colours, MAs, sizes) and indicator maths, shared by screen and print
  plotter_annotater.py   matplotlib / mplfinance renderer used for print and export
  config.py              paths and settings
  app/
    server.py            FastAPI app: JSON API and the web UI
    series.py            bars + indicators + benchmark + RS for one symbol (D/W/M)
    trades.py            journal import, P&L, markers, warnings
    watchlists.py        saved watchlists
    screener.py          reads an Excel/CSV sheet with a Symbol column (API only; not shown in the UI)
    drawings.py          saved drawings per symbol
    export.py            A4/PDF/JPG/PNG rendering, bulk ZIP / combined PDF
    market_data.py       parquet cache, NSE backup reader, symbol resolution
    adjust.py            split/bonus adjustment from NSE corporate actions
    upstox.py, binance.py, refresh.py   daily data refresh
web/                     the browser UI (plain HTML/JS, no build step)
  js/                    drawing tools, indicators, settings, replay, keyboard shortcuts
  aurora.css             the visual theme
tests/                   pytest suite
docs/                    plans, demo journal, screenshots
```

## Tests

```bash
PYTHONPATH=src .venv/bin/python -m pytest -q
```

## Notes

- The server listens on `127.0.0.1` only and has no login, so don't expose it to a network.
- Market data, trade journals, generated charts and the cache are git-ignored on purpose.
- The chart library is [TradingView Lightweight Charts](https://github.com/tradingview/lightweight-charts) 5.3.0 (Apache-2.0), stored in `web/vendor/` so the app works offline. Its licence is in `web/vendor/LICENSE-lightweight-charts.txt`.
- This is a personal analysis tool, not investment advice.
