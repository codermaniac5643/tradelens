#!/usr/bin/env python3
"""
Process Stock Challenge Excel file:
- Normalize column names
- Split comma-separated strings into Python lists
- Convert numeric strings to floats
- Parse date columns into datetime objects (supports lists)
- Save human-readable CSV (lists joined back into strings)
- Save .pkl file preserving Python lists for later use
- Load the stock data
"""

from pathlib import Path
import pandas as pd
from datetime import datetime
import warnings
import pickle



try:
    from .config import MAIN_FILE, RAW_DIR, BENCHMARK_FILE, PORTFOLIO_CSV as CSV_OUTPUT, PORTFOLIO_PKL as PKL_OUTPUT
except ImportError:  # run as a plain script
    from config import MAIN_FILE, RAW_DIR, BENCHMARK_FILE, PORTFOLIO_CSV as CSV_OUTPUT, PORTFOLIO_PKL as PKL_OUTPUT


# ---------- FUNCTIONS ----------

def normalize_column_names(df: pd.DataFrame) -> pd.DataFrame:
    """Normalize column names to predictable snake_case."""
    df.columns = (
        df.columns
        .str.strip()
        .str.lower()
        .str.replace(" ", "_")
    )
    return df


def normalize_numeric_lists(df: pd.DataFrame) -> pd.DataFrame:
    """Split comma-separated strings into lists and convert numeric values to floats."""
    def process_cell(x):
        if isinstance(x, str):
            parts = [p.strip() for p in x.split(",")]
            processed = []
            for p in parts:
                try:
                    processed.append(float(p))
                except ValueError:
                    processed.append(p)
            return processed if len(processed) > 1 else processed[0]
        return x

    return df.map(process_cell)


def parse_dates_in_df(df: pd.DataFrame, date_columns: list) -> pd.DataFrame:
    """Parse date strings into datetime objects, supports lists. Unparseable dates become None."""
    def try_parse_date(value):
        if isinstance(value, list):
            return [try_parse_date(v) for v in value]
        if isinstance(value, str):
            for fmt in ("%d-%m-%Y", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
                try:
                    return datetime.strptime(value.strip(), fmt)
                except ValueError:
                    continue
            warnings.warn(f"Could not parse date: {value}")
            return None
        return value

    df[date_columns] = df[date_columns].map(try_parse_date)
    return df


def save_dataframe(df: pd.DataFrame, csv_path: Path, pkl_path: Path) -> None:
    """
    Save a human-readable CSV (lists joined as strings) and a pickle file
    that preserves Python objects for later use.
    """
    df_csv = df.copy()
    for col in df_csv.columns:
        df_csv[col] = df_csv[col].apply(
            lambda x: ", ".join(map(str, x)) if isinstance(x, list) else x
        )

    csv_path.parent.mkdir(parents=True, exist_ok=True)
    df_csv.to_csv(csv_path, index=False)
    df.to_pickle(pkl_path)

    print(f"✅ Saved CSV to {csv_path}")
    print(f"✅ Saved pickle to {pkl_path}")




def load_stock_data(data_dir: str = "stock_data") -> dict:
    """Load OHLCV for every symbol from data/raw/<data_dir>/ (e.g. "stock_data" or "crypto_data")."""
    all_stock_data = {}
    base = RAW_DIR / data_dir

    file_paths = {name: base / f"{name}_price_data.xlsx"
                  for name in ("close", "open", "high", "low", "volume")}

    df_dict = {name: pd.read_excel(fp) for name, fp in file_paths.items()}

    for symbol in df_dict["close"].columns:
        if symbol == "Date":
            continue  # Skip the Date column

        try:
            symbol_df = pd.DataFrame({
                "Date": df_dict["close"]["Date"],
                "Open": df_dict["open"][symbol],
                "High": df_dict["high"][symbol],
                "Low": df_dict["low"][symbol],
                "Close": df_dict["close"][symbol],
                "Volume": df_dict["volume"][symbol]
            })

            # ✅ Make Date the index
            symbol_df["Date"] = pd.to_datetime(symbol_df["Date"])
            symbol_df.set_index("Date", inplace=True)

            # ✅ Ensure numeric types
            for col in ["Open", "High", "Low", "Close", "Volume"]:
                symbol_df[col] = pd.to_numeric(symbol_df[col], errors="coerce")

            # ✅ Calculate EMA21
            symbol_df["EMA21"] = symbol_df["Close"].ewm(span=21, adjust=False).mean()
            # symbol_df["EMA55"] = symbol_df["Close"].ewm(span=55, adjust=False).mean()
            
            # ✅ Calculate SMA55 (Simple Moving Average 55 period)
            symbol_df["SMA55"] = symbol_df["Close"].rolling(window=55, min_periods=1).mean()


            # Save it
            all_stock_data[symbol] = symbol_df

        except Exception as e:
            print(f"Error processing symbol {symbol}: {e}")

    return all_stock_data



def download_benchmark(symbol: str = "^NSEI", start: str = "2023-01-01") -> pd.DataFrame:
    """Download daily closes for an index from Yahoo Finance's public chart endpoint (no API key)."""
    import json
    import time
    import urllib.parse
    import urllib.request

    period1 = int(pd.Timestamp(start).timestamp())
    url = (f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(symbol)}"
           f"?period1={period1}&period2={int(time.time())}&interval=1d")
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        result = json.load(resp)["chart"]["result"][0]
    df = pd.DataFrame({
        "Date": pd.to_datetime(result["timestamp"], unit="s").normalize(),
        "Close": result["indicators"]["quote"][0]["close"],
    }).dropna()
    return df.drop_duplicates("Date").sort_values("Date")


def load_benchmark(refresh: bool = False):
    """
    Nifty 50 daily closes as a Series indexed by date, cached in data/raw/index_data/nifty50.csv.
    Downloads when the cache is missing or refresh=True. Returns None if unavailable.
    """
    path = BENCHMARK_FILE
    try:
        if refresh or not path.exists():
            df = download_benchmark()
            path.parent.mkdir(parents=True, exist_ok=True)
            df.to_csv(path, index=False)
            print(f"✅ Saved benchmark to {path}")
        df = pd.read_csv(path, parse_dates=["Date"])
        return df.set_index("Date")["Close"]
    except Exception as e:
        warnings.warn(f"Benchmark unavailable ({e}); charts will be drawn without Nifty/RS lines")
        return None


def load_portfolio_data(main_file):
    """Load processed portfolio data from pickle file."""
    with open(main_file, "rb") as f:
        portfolio_data = pickle.load(f)
    return portfolio_data





# ---------- MAIN PIPELINE ----------

def main():
    print(f"📂 Reading file: {MAIN_FILE}")
    df = pd.read_excel(MAIN_FILE)

    print("🔧 Normalizing column names...")
    df = normalize_column_names(df)

    print("🔧 Splitting comma-separated values and converting to floats...")
    df = normalize_numeric_lists(df)

    print("🔧 Parsing date columns...")
    df = parse_dates_in_df(df, ["buy_date", "sold_date"])

    print("💾 Saving outputs...")
    save_dataframe(df, CSV_OUTPUT, PKL_OUTPUT)

    print("✅ Done!")

# print(load_stock_data())
if __name__ == "__main__":
    main()
