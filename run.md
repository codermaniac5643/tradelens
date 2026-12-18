# Running TradeLens

TradeLens is a local web app. A small Python server (FastAPI) runs on your own machine and serves the chart page to
your browser. TradeLens is a complete charting app (drawing tools, indicators, replay, export), with an optional trade-review layer on top. Your price data, journal and drawings stay in the project's `data/` folder and never leave your computer.

## 1. One-time setup

You need Python 3.10 or newer.

```bash
cd tradelens
python -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
```

## 2. Build the price cache (first time only)

The repository ships no market data. The cache is one parquet file per symbol, written to `data/cache/`.

```bash
# NSE stocks: from a folder of NSE bhavcopy parquet files (see the README for the format)
export QUANTFORGE_NSE_BACKUP=/path/to/your/nse/folder
PYTHONPATH=src .venv/bin/python -m post_analysis.app.refresh build-cache --stocks

# Crypto: downloads from Binance's public API (no key needed)
PYTHONPATH=src .venv/bin/python -m post_analysis.app.refresh add-crypto BTCUSDT ETHUSDT SOLUSDT
```

## 3. Start the app

```bash
PYTHONPATH=src .venv/bin/python -m post_analysis.app
```

This starts the server at **http://127.0.0.1:8000** and opens it in your browser after about a second.
Press `Ctrl+C` in the terminal to stop it.

| Option | What it does |
|---|---|
| `--port 8010` | Use another port (when 8000 is taken) |
| `--no-browser` | Don't open a browser tab |

```bash
PYTHONPATH=src .venv/bin/python -m post_analysis.app --port 8010 --no-browser
```

**After changing the Python code, restart the server.** Changes to the files in `web/` only need a browser reload,
because the server stamps each script URL with the file's modification time and turns off caching.

## What happens when it runs

```
browser (web/)                         Python server (src/post_analysis/app/)         files (data/)
 index.html, app.js, js/*.js  ── HTTP ──▶ server.py  ── market_data.py ──▶ cache/stocks|crypto/*.parquet
 Lightweight Charts (vendored)            series.py   (bars + indicators)   cache/indices.parquet (Nifty 50)
                                          trades.py   (journal import)      trades/trades.json
                                          drawings.py, watchlists.py        app/drawings.json, app/watchlist.json
                                          export.py   (matplotlib print)    outputs/charts/
                                          refresh.py  ──▶ Upstox / Binance (public daily candles)
```

1. **Startup.** `python -m post_analysis.app` runs uvicorn with the FastAPI app in `server.py`, bound to `127.0.0.1`
   only, so nothing outside your machine can reach it. On startup it auto-imports every `trades*.json` in the project
   folder or `data/trades/inbox/` that is new or has changed since the last run. Set `TRADELENS_NO_AUTOIMPORT=1` to skip this.
2. **The page loads.** The browser gets `web/index.html`. The page asks `/api/design` for the chart design (the
   colours, moving averages and sizes in `indicators.py`). The same constants are used by the printable matplotlib
   chart, so the screen and print versions match.
3. **A symbol opens.** The page calls `/api/bars/{market}/{symbol}?tf=D|W|M`. The server reads that symbol's parquet
   file, resamples it to weekly or monthly if asked, and computes the design's moving averages, the 50-bar volume
   average, the benchmark (Nifty 50 or BTC), the RS line and the header stats. It returns all of this as JSON.
4. **The browser draws the chart.**
   - Lightweight Charts draws the chart, with custom renderers for the OHLC bars and volume.
   - Any indicators you added (RSI, MACD, Bollinger Bands and so on) are computed in the browser by `web/js/ta.js`.
   - Your trades come from `/api/trades` and appear as arrows.
   - Your drawings come from `/api/drawings/{market}/{symbol}` and are saved back about 0.4 s after each change.
5. **Print and export.** *Print A4* and *Export…* call `/api/export`. That endpoint renders the chart with matplotlib on
   the server and returns a PDF, JPG or PNG. *Snapshot* (`S`) is different: it saves the chart exactly as it looks on
   screen, drawings included, entirely in the browser.
6. **Refresh.** *Refresh data* (`POST /api/refresh`) runs in a background thread. It fetches new daily candles from
   Upstox (NSE stocks and the Nifty 50) and Binance (crypto) for your watchlists and traded symbols. The
   page asks for progress every 1.5 s and reloads the chart when the refresh finishes.

## Where things are saved

| What | Where | Kept by |
|---|---|---|
| Price cache | `data/cache/` | the refresh commands |
| Imported trades | `data/trades/trades.json` | the server |
| Watchlists | `data/app/watchlist.json` | the server |
| Drawings | `data/app/drawings.json` | the server |
| Chart settings, indicator set, last symbol, recent searches | browser `localStorage` | the browser (per browser) |
| Exported charts | `outputs/charts/` | *Export…* with *Save to folder* |

Everything under `data/app/` except `aliases.json`, plus your trades and the cache, is git-ignored.

## Keeping the data current

Run a refresh after the market closes, either from the app's *Refresh data* button or from the terminal:

```bash
PYTHONPATH=src .venv/bin/python -m post_analysis.app.refresh refresh            # watchlists + traded + crypto
PYTHONPATH=src .venv/bin/python -m post_analysis.app.refresh refresh --dry-run  # show what would be fetched
```

To have macOS run it every evening:

```bash
scripts/install_daily_refresh.sh            # every day at 18:30
scripts/install_daily_refresh.sh 19 15      # at 19:15 instead
scripts/install_daily_refresh.sh --remove   # uninstall
```

Each run appends a summary to `data/cache/refresh.log`.

## Environment variables

| Variable | Purpose |
|---|---|
| `QUANTFORGE_NSE_BACKUP` | Folder of NSE bhavcopy files, used by `build-cache --stocks` |
| `TRADELENS_TRADES_DIR` | Use a different trades folder, for example to keep a demo journal separate |
| `TRADELENS_NO_AUTOIMPORT` | Set to `1` to skip auto-importing journal files on startup |
| `UPSTOX_ACCESS_TOKEN` | Optional; only needed if Upstox ever requires a login for historical candles |

Try the app with the demo journal without touching your real trades:

```bash
TRADELENS_TRADES_DIR=/tmp/tradelens-demo TRADELENS_NO_AUTOIMPORT=1 PYTHONPATH=src .venv/bin/python -m post_analysis.app
```

Then use *Import trades…* and pick `docs/demo/demo_trades.json`.

## Tests

```bash
.venv/bin/python -m pytest -q
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| `address already in use` | Another copy is running. Stop it, or start with `--port 8010` |
| The toolbar shows "server is OLD: restart it" | The page is newer than the running server. Restart it |
| Drawings don't save (toast: "Could not save drawings") | The server predates the drawings feature. Restart it |
| "no data for SYMBOL" | The symbol isn't in the cache. Run `add-crypto` for a crypto pair, or run a refresh for stocks |
| A trade shows "no price data" | Its journal symbol doesn't match a cached symbol. Add a mapping to `data/app/aliases.json` |
| The chart looks wrong after experimenting | ⚙ → *Reset to default*, and *ƒx Indicators* → *Reset to the default* |
