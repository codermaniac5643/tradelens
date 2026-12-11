import pandas as pd

from post_analysis.app import series


def test_resample_weekly_ohlcv():
    idx = pd.bdate_range("2026-01-05", periods=10)   # Mon..Fri x2
    df = pd.DataFrame({"Open": range(1, 11), "High": range(2, 12), "Low": range(0, 10), "Close": range(1, 11),
                       "Volume": 1.0}, index=idx, dtype=float)
    w = series.resample(df, "W")
    assert len(w) == 2
    assert w["Open"].iloc[0] == 1 and w["Close"].iloc[0] == 5 and w["Volume"].iloc[0] == 5
    assert w["High"].iloc[0] == 6 and w["Low"].iloc[0] == 0


def test_clean_nan_to_none():
    assert series._clean([1, float("nan"), float("inf")]) == [1.0, None, None]
