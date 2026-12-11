import pandas as pd

from post_analysis.app import binance

DAY = 86_400_000


def _row(open_ms, close=1.0):
    return [open_ms, "1", "2", "0.5", str(close), "10", open_ms + DAY - 1]


def test_parse_drops_unfinished_candle():
    t0 = int(pd.Timestamp("2026-12-06").timestamp() * 1000)
    df = binance.parse_klines([_row(t0), _row(t0 + DAY)], now_ms=t0 + DAY + 1000)
    assert list(df.index.strftime("%Y-%m-%d")) == ["2026-12-06"]
    assert df["Close"].iloc[0] == 1.0


def test_add_symbol_prefers_longer_history(monkeypatch, tmp_path):
    from post_analysis import config as C
    from post_analysis.app import market_data as md
    monkeypatch.setattr(C, "CRYPTO_CACHE_DIR", tmp_path / "crypto")
    monkeypatch.setattr(md, "update_manifest", lambda *a, **k: None)
    t0 = int(pd.Timestamp("2025-01-01").timestamp() * 1000)

    def fake_get(url, *a, **k):
        n = 400 if "fapi" in url else 20            # spot has little history, futures a lot
        return [_row(t0 + i * DAY) for i in range(n)]

    now = pd.Timestamp("2027-01-01", tz="UTC").to_pydatetime()
    out = binance.add_symbol("NEWUSDT", get=fake_get, now=now)
    assert out["status"] == "added" and out["source"] == "futures" and out["rows"] == 400
