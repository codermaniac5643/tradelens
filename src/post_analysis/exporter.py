"""Export annotated portfolio charts as A4-landscape JPGs.

Run from anywhere:
    PYTHONPATH=src python -m post_analysis.exporter [--asset stock|crypto] [--start-date YYYY-MM-DD] [--end-date YYYY-MM-DD]
    (crypto uses BTC as the benchmark; stocks use Nifty 50)
"""

import argparse
from pathlib import Path

import pandas as pd

import matplotlib
matplotlib.use("Agg")  # headless: never open windows during batch export
import matplotlib.pyplot as plt

try:
    from .config import PROCESSED_PKL, OUTPUT_CHARTS_DIR, CRYPTO_SYMBOLS, CRYPTO_BENCHMARK
    from .plotter_annotater import plot_symbol_chart, normalize_date_lists, A4_LANDSCAPE
    from .data_loader import load_stock_data, load_portfolio_data, load_benchmark
except ImportError:  # run as a plain script from src/post_analysis
    from config import PROCESSED_PKL, OUTPUT_CHARTS_DIR, CRYPTO_SYMBOLS, CRYPTO_BENCHMARK
    from plotter_annotater import plot_symbol_chart, normalize_date_lists, A4_LANDSCAPE
    from data_loader import load_stock_data, load_portfolio_data, load_benchmark


def save_portfolio_charts(portfolio_data, all_symbols, start_date="2025-05-15",
                          save_path=OUTPUT_CHARTS_DIR, chart_style="classic",
                          figsize=A4_LANDSCAPE, benchmark=None, benchmark_name="Nifty 50",
                          benchmark_symbol=None, end_date=None, market="stock"):
    """Plot and save each symbol's chart as an A4-landscape JPG in save_path."""
    save_path.mkdir(parents=True, exist_ok=True)

    for symbol in portfolio_data["symbol"].unique():
        if symbol not in all_symbols:
            print(f"⚠️ Skipping {symbol}: no price data found")
            continue

        symbol_data = portfolio_data[portfolio_data["symbol"] == symbol].copy()
        symbol_data = normalize_date_lists(symbol_data)

        fig = plot_symbol_chart(
            symbol=symbol,
            price_data=all_symbols[symbol],
            symbol_data=symbol_data,
            start_date=start_date,
            chart_style=chart_style,
            figsize=figsize,
            # a symbol is never benchmarked against itself (its RS line would be flat)
            benchmark=None if symbol == benchmark_symbol else benchmark,
            benchmark_name=benchmark_name,
            end_date=end_date,
            market=market,
        )

        filename = save_path / f"{symbol}_chart.jpg"
        fig.savefig(filename, format="jpg", bbox_inches="tight", dpi=200)
        plt.close(fig)

        print(f"✅ Saved chart: {filename}")


def parse_size(text):
    text = text.lower()
    if text == "a4":
        return A4_LANDSCAPE
    if text == "screen":
        return (19.2, 9.0)
    w, h = text.split("x")
    return (float(w), float(h))


def main():
    parser = argparse.ArgumentParser(description="Export portfolio charts")
    parser.add_argument("--asset", choices=["stock", "crypto"], default="stock")
    parser.add_argument("--start-date", default="2025-05-15")
    parser.add_argument("--end-date", default=None, help="Last date to plot (default: end of data)")
    parser.add_argument("--style", choices=["classic", "marketsmith"], default="classic")
    parser.add_argument("--size", default="a4",
                        help='"a4" (A4 landscape, for printing), "screen" (wide, 19.2x9) or WIDTHxHEIGHT in inches e.g. 22x10')
    parser.add_argument("--no-benchmark", action="store_true", help="Skip benchmark (Nifty 50 / BTC) and relative-strength lines")
    parser.add_argument("--out", type=Path, default=OUTPUT_CHARTS_DIR, help="Output folder")
    args = parser.parse_args()

    all_symbols = load_stock_data(f"{args.asset}_data")
    use_bench = args.style == "marketsmith" and not args.no_benchmark

    if args.asset == "crypto":
        # No crypto trade log: chart the default symbols without buy/sell arrows
        portfolio_data = pd.DataFrame({"symbol": CRYPTO_SYMBOLS, "buy_date": float("nan"), "sold_date": float("nan")})
        benchmark = all_symbols[CRYPTO_BENCHMARK]["Close"] if use_bench and CRYPTO_BENCHMARK in all_symbols else None
        extra = dict(benchmark_name="BTC", benchmark_symbol=CRYPTO_BENCHMARK, market="crypto")
    else:
        portfolio_data = load_portfolio_data(PROCESSED_PKL)
        # Prefer the Nifty 50 column already in the stock price files; download only if it's missing
        if use_bench and "NIFTY" in all_symbols:
            benchmark = all_symbols["NIFTY"]["Close"]
        else:
            benchmark = load_benchmark() if use_bench else None
        extra = dict(benchmark_name="Nifty 50", market="stock")

    save_portfolio_charts(portfolio_data, all_symbols, start_date=args.start_date, end_date=args.end_date,
                          save_path=args.out, chart_style=args.style,
                          figsize=parse_size(args.size), benchmark=benchmark, **extra)

if __name__ == "__main__":
    main()
