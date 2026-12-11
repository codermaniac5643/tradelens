import pandas as pd
import pytest

from post_analysis.app import export


def test_snap_daily_and_weekly():
    daily = pd.to_datetime(["2026-01-05", "2026-01-06", "2026-01-08"])
    assert export._snap("2026-01-07", daily, "D") == pd.Timestamp("2026-01-06")      # holiday -> earlier bar
    assert export._snap("2026-01-04", daily, "D") is None                           # before data
    weekly = pd.to_datetime(["2026-01-09", "2026-01-16"])
    assert export._snap("2026-01-12", weekly, "W") == pd.Timestamp("2026-01-16")     # bar that contains the date
    assert export._snap("2026-02-01", weekly, "W") is None


def test_parse_size():
    assert export._parse_size("12x8") == (12.0, 8.0)
    with pytest.raises(ValueError):
        export._parse_size("../etc")
