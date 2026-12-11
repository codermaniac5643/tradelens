from datetime import datetime
from zoneinfo import ZoneInfo

import pandas as pd

from post_analysis.app import upstox

IST = ZoneInfo("Asia/Kolkata")


def test_cutoff_before_and_after_close():
    assert str(upstox.last_final_day(datetime(2026, 12, 8, 15, 0, tzinfo=IST))) == "2026-12-07"
    assert str(upstox.last_final_day(datetime(2026, 12, 8, 16, 30, tzinfo=IST))) == "2026-12-08"
    assert str(upstox.last_final_day(datetime(2026, 12, 7, 10, 0, tzinfo=IST))) == "2026-12-04"  # Monday morning
    assert str(upstox.last_final_day(datetime(2026, 12, 6, 20, 0, tzinfo=IST))) == "2026-12-04"  # Sunday


def test_parse_candles_sorted_and_dates():
    p = {"data": {"candles": [["2026-12-07T00:00:00+05:30", 2, 3, 1, 2.5, 10, 0], ["2026-12-04T00:00:00+05:30", 1, 2, 1, 1.5, 5, 0]]}}
    df = upstox.parse_candles(p)
    assert list(df.index.strftime("%Y-%m-%d")) == ["2026-12-04", "2026-12-07"]
    assert df["Close"].tolist() == [1.5, 2.5]


def test_overlap_mismatch_blocks_merge():
    cached = pd.DataFrame({"Close": [100.0]}, index=pd.DatetimeIndex(["2026-12-04"]))
    fetched = pd.DataFrame({"Close": [50.0, 51.0]}, index=pd.DatetimeIndex(["2026-12-04", "2026-12-07"]))
    new, err = upstox._new_bars(cached, fetched, datetime(2026, 12, 7).date())
    assert new is None and "differs" in err
