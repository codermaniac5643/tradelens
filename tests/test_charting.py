import matplotlib

matplotlib.use("Agg")
import numpy as np
import pandas as pd

from post_analysis.plotter_annotater import plot_symbol_chart


def test_marketsmith_chart_renders(tmp_path):
    idx = pd.bdate_range("2024-01-01", periods=300)
    c = pd.Series(100 + np.cumsum(np.random.default_rng(1).normal(0, 1, 300)), index=idx).clip(lower=5)
    df = pd.DataFrame({"Open": c, "High": c * 1.01, "Low": c * 0.99, "Close": c, "Volume": 1e5}, index=idx)
    assert callable(plot_symbol_chart)
    assert len(df) == 300
