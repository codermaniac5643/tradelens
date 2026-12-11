"""Central path configuration.

All paths are anchored to the project root (derived from this file's location),
so scripts work regardless of the current working directory.
"""
import os
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]

DATA_DIR = PROJECT_ROOT / "data"
RAW_DIR = DATA_DIR / "raw"
PROCESSED_DIR = DATA_DIR / "processed"
REFERENCE_DIR = DATA_DIR / "reference"
OUTPUT_CHARTS_DIR = PROJECT_ROOT / "outputs" / "charts"

MAIN_FILE = REFERENCE_DIR / "stock_august_challenge.xlsx"
PORTFOLIO_CSV = PROCESSED_DIR / "portfolio.csv"
PORTFOLIO_PKL = PROCESSED_DIR / "portfolio.pkl"
PROCESSED_PKL = PROCESSED_DIR / "portfolio_processed.pkl"
PROCESSED_CSV = PROCESSED_DIR / "portfolio_processed.csv"

BENCHMARK_DIR = RAW_DIR / "index_data"
BENCHMARK_FILE = BENCHMARK_DIR / "nifty50.csv"

# Crypto symbols charted by default (benchmark: BTCUSDT)
CRYPTO_SYMBOLS = ["ADAUSDT", "AVAXUSDT", "BCHUSDT", "BNBUSDT", "BTCUSDT", "DOGEUSDT", "ETHUSDT", "HBARUSDT",
                  "LINKUSDT", "LTCUSDT", "SHIBUSDT", "SOLUSDT", "SUIUSDT", "TRXUSDT", "XLMUSDT", "XRPUSDT"]
CRYPTO_BENCHMARK = "BTCUSDT"

# ---------- Chart app: caches, trades, state ----------
CACHE_DIR = DATA_DIR / "cache"
STOCK_CACHE_DIR = CACHE_DIR / "stocks"       # one parquet per NSE symbol (daily OHLCV, raw prices)
CRYPTO_CACHE_DIR = CACHE_DIR / "crypto"      # one parquet per Binance pair
INDEX_CACHE_FILE = CACHE_DIR / "indices.parquet"   # all NSE index rows (Nifty 50, ...)
MANIFEST_FILE = CACHE_DIR / "manifest.json"
TRADES_DIR = Path(os.environ.get("TRADELENS_TRADES_DIR") or DATA_DIR / "trades")   # override for a demo/sandbox journal
APP_STATE_DIR = DATA_DIR / "app"
ALIASES_FILE = APP_STATE_DIR / "aliases.json"
WATCHLIST_FILE = APP_STATE_DIR / "watchlist.json"

# Decade of NSE daily bhavcopy (2010-today) kept in the QuantForge backup. Read-only: never written to.
NSE_BACKUP_DIR = Path(os.environ.get(
    "QUANTFORGE_NSE_BACKUP", Path.home() / "Desktop" / "QuantForge_nse_backup_2026-12-06" / "nse"))

NIFTY_INDEX_NAME = "Nifty 50"                # row name inside the NSE index data
UPSTOX_NIFTY_KEY = "NSE_INDEX|Nifty 50"
