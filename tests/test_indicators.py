import pandas as pd

from post_analysis.indicators import add_marketsmith_indicators, moving_average


def test_ma_warmup():
    s = pd.Series(range(1, 31), dtype=float)
    assert moving_average(s, "SMA", 21, warm=True).iloc[:20].isna().all()
    assert moving_average(s, "SMA", 21, warm=True).iloc[20] == s.iloc[:21].mean()
    assert moving_average(s, "EMA", 26, warm=True).iloc[:25].isna().all()
    assert not moving_average(s, "SMA", 21).isna().any()


def test_indicator_columns():
    df = pd.DataFrame({"Close": range(1, 121), "Volume": 1.0}, dtype=float)
    out = add_marketsmith_indicators(df, warm=True)
    for col in ("SMA21", "EMA26", "SMA55", "EMA61", "SMA100", "VolAvg"):
        assert col in out
    assert out["SMA100"].isna().sum() == 99
