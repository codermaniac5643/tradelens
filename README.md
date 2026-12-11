# TradeLens

TradeLens is a local chart app for reviewing your trades. It draws MarketSmith-style charts for NSE stocks and Binance crypto pairs and marks every buy and sell from your trade journal on them. It can also print those charts on A4 or export many of them at once.

It runs on your own machine at `http://127.0.0.1:8000`. Your trade journal never leaves your computer.

![TradeLens main screen](docs/images/app.png)

*All screenshots use the fictional demo journal in [docs/demo/demo_trades.json](docs/demo/demo_trades.json).*

## Features

- **MarketSmith-style chart:**
  - OHLC bars (blue up, magenta down) on a log price scale.
  - SMA 21/55/100 and EMA 26/61.
  - A volume panel with its 50-day average.
  - A benchmark line (Nifty 50 for stocks, BTC for crypto) and a Relative Strength line.
  - A header with 50-day average volume, distance from the 52-week high, the 52-week range, and OH/OL for the visible window.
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
  - An automatic *Traded* list, plus your own lists.
  - ◀ ▶ or the ↑ ↓ keys step through the selected list.
- **Screener list:** point the app at your screener's output (Excel or CSV, one row per stock) and it becomes a *Screener (auto)* list in the sidebar.
  - Each row shows its RS rating, ▲ when the RS line is at a new high and ● for a strong blue dot; hover a row to see every column.
  - The file is re-read whenever it changes, its stocks are included in *Refresh data*, and the export dialog has a *Screener* preset.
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

## Screener file

Choose *Screener (auto)* in the sidebar and click *Set screener file…*, then paste the path. A macOS Finder alias works too. Or set it before starting the app:

```bash
export TRADELENS_SCREENER=/path/to/Screened_Stocks.xlsx
```

The first column named `Symbol`, `Ticker`, `Stock` or `Name` holds the stock; TradingView-style trailing commas and `NSE:` prefixes are removed. Every other column is shown in the row tooltip. The columns `RS_Rating`, `Strong_Blue_Dot` and `RS_At_New_High` also get badges in the list. The path is saved in `data/app/settings.json`, which is git-ignored, and the app only ever reads the file.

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
    screener.py          screener Excel/CSV -> sidebar list
    export.py            A4/PDF/JPG/PNG rendering, bulk ZIP / combined PDF
    market_data.py       parquet cache, NSE backup reader, symbol resolution
    adjust.py            split/bonus adjustment from NSE corporate actions
    upstox.py, binance.py, refresh.py   daily data refresh
web/                     the browser UI (plain HTML/JS, no build step)
tests/                   pytest suite
docs/                    plan, demo journal, screenshots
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
