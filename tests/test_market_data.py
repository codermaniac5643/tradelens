import pandas as pd

from post_analysis.app import market_data as md


def test_clean_ohlc_repairs_and_drops():
    df = pd.DataFrame(
        {"Open": [10, 10, 0], "High": [9, 12, 5], "Low": [11, 9, 4], "Close": [10, 11, 5], "Volume": [1, None, 1]},
        index=pd.date_range("2024-01-01", periods=3),
    )
    out, stats = md.clean_ohlc(df)
    assert len(out) == 2 and stats["non_positive_dropped"] == 1
    assert (out["High"] >= out[["Open", "Close"]].max(axis=1)).all()
    assert (out["Low"] <= out[["Open", "Close"]].min(axis=1)).all()
    assert out["Volume"].notna().all()


def test_find_gaps():
    df = pd.DataFrame({"Close": [100, 101, 50, 51]}, index=pd.date_range("2024-01-01", periods=4))
    assert [g["date"] for g in md.find_gaps(df)] == ["2024-01-03"]
