#!/usr/bin/env python3
"""
Processor:
- Loads cleaned portfolio.pkl
- Calculates per-trade P&L
- Aggregates quantities and average prices
- Saves processed file for analysis & plotting
"""

import pickle
from pathlib import Path
import pandas as pd
import numpy as np


# ---------- CONFIG ----------
try:
    from .config import PORTFOLIO_PKL as PKL_INPUT, PROCESSED_PKL, PROCESSED_CSV
except ImportError:  # run as a plain script
    from config import PORTFOLIO_PKL as PKL_INPUT, PROCESSED_PKL, PROCESSED_CSV


# ---------- FUNCTIONS ----------

def calculate_pnl(entry, exit, quantity):
    """
    Calculate PnL given entry price, exit price, and quantity.
    Handles both scalars and lists.
    """
    entry = np.array(entry, dtype=float)
    exit = np.array(exit, dtype=float)
    quantity = np.array(quantity, dtype=float)
    return ((exit - entry) * quantity).sum()


def compute_pnl_rows(trades_df):
    """
    Compute PnL for each row in a trades DataFrame without aggregating duplicates.
    """
    pnl_list = []

    for _, row in trades_df.iterrows():
        exit_point = row["exit_point"]

        # Skip open positions (no exit)
        if isinstance(exit_point, list):
            if all(pd.isna(x) for x in exit_point):
                pnl_list.append(np.nan)
                continue
        elif pd.isna(exit_point):
            pnl_list.append(np.nan)
            continue

        entry = row.get("avr_buy_price", row["entry_price"])
        exit_ = row.get("avr_sell_price", row["exit_point"])
        qty = row["quantity"]

        pnl = calculate_pnl(entry, exit_, qty)
        pnl_list.append(pnl)

    trades_df = trades_df.copy()
    trades_df["pnl"] = pnl_list
    return trades_df


def save_processed_data(df: pd.DataFrame):
    """
    Save processed data to pickle and CSV using config paths.
    """
    # Ensure parent directory exists
    PROCESSED_PKL.parent.mkdir(parents=True, exist_ok=True)

    df.to_pickle(PROCESSED_PKL)
    df.to_csv(PROCESSED_CSV, index=False)
    print(f"✅ Saved processed data:\n  - Pickle: {PROCESSED_PKL}\n  - CSV: {PROCESSED_CSV}")


# ---------- MAIN PIPELINE ----------

if __name__ == "__main__":
    print(f"📂 Loading cleaned data: {PKL_INPUT}")
    with open(PKL_INPUT, "rb") as f:
        trades_df = pickle.load(f)

    print("🔧 Computing PnL per trade...")
    df_with_pnl = compute_pnl_rows(trades_df)

    # Print summary (optional)
    print(df_with_pnl[
        ["buy_date", "symbol", "entry_price", "inr_invested",
         "sold_date", "exit_point", "inr_sold", "quantity", "pnl"]
    ])
    print("\nTotal PnL (closed trades only):", df_with_pnl["pnl"].sum(skipna=True))

    print("💾 Saving processed data...")
    save_processed_data(df_with_pnl)

    print("✅ Processing complete!")
