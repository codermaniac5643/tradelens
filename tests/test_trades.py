import json

import pandas as pd
import pytest

from post_analysis.app import trades

KNOWN = {"stocks": {"ABC", "NEWSYM"}, "crypto": {"BTCUSDT"}}


def raw(**kw):
    base = {"id": 1, "market": "stocks", "symbol": "ABC", "direction": "long", "status": "closed", "trade_type": "none",
            "stop_loss": "90",
            "buy_legs": [{"date": "2026-01-05", "price": "100", "quantity": "10", "charges": 1}],
            "sell_legs": [{"date": "2026-01-07", "price": 110, "quantity": 10, "charges": "1.5"}],
            "summary": {"pl": "100.00"}}
    base.update(kw)
    return base


def bars():
    idx = pd.to_datetime(["2026-01-05", "2026-01-06", "2026-01-07"])
    return pd.DataFrame({"Open": 100.0, "High": 112.0, "Low": 99.0, "Close": [101.0, 105.0, 111.0], "Volume": 1.0}, index=idx)


def test_to_num():
    assert trades.to_num("6.0000") == 6 and trades.to_num("") is None and trades.to_num(None) is None
    assert trades.to_num("x") != trades.to_num("x")        # NaN


def test_normalise_drops_placeholder_and_keeps_undated():
    r = raw(sell_legs=[{"date": "", "price": "", "quantity": 0}, {"date": "", "price": "110", "quantity": "10"}])
    t, _ = trades.normalise(r, KNOWN)
    assert t["dropped_legs"] == 1 and len(t["legs"]) == 2
    assert any("no date" in w for w in t["import_warnings"])


def test_rejects_unusable():
    assert trades.normalise({"id": 1}, KNOWN)[0] is None
    assert trades.normalise(raw(buy_legs=[], sell_legs=[]), KNOWN)[0] is None


def test_enrich_pnl_matches_summary():
    t, _ = trades.normalise(raw(), KNOWN)
    e = trades.enrich(t, bars())
    assert e["realised_gross"] == pytest.approx(100) and e["realised_net"] == pytest.approx(97.5)
    assert e["r_multiple"] == pytest.approx(1.0) and not e["is_open"]
    assert not any("differs" in w for w in e["warnings"])


def test_open_trade_unrealised_and_price_warning():
    r = raw(status="open", sell_legs=[], buy_legs=[{"date": "2026-01-05", "price": "150", "quantity": "10"}])
    e = trades.enrich(trades.normalise(r, KNOWN)[0], bars())
    assert e["is_open"] and e["unrealised"] == pytest.approx((111 - 150) * 10)
    assert any("outside" in w for w in e["warnings"])


def test_futures_skip_price_check_and_short_flips_sign():
    r = raw(trade_type="futures", buy_legs=[{"date": "2026-01-05", "price": "150", "quantity": "10"}])
    assert not any("outside" in w for w in trades.enrich(trades.normalise(r, KNOWN)[0], bars())["warnings"])
    s = raw(direction="short", buy_legs=[{"date": "2026-01-07", "price": "90", "quantity": "10"}],
            sell_legs=[{"date": "2026-01-05", "price": "100", "quantity": "10"}])
    assert trades.enrich(trades.normalise(s, KNOWN)[0], bars())["realised_gross"] == pytest.approx(100)


def test_import_rejects_bad_json(tmp_path, monkeypatch):
    monkeypatch.setattr(trades, "STORE", tmp_path / "t.json")
    monkeypatch.setattr(trades, "IMPORTS", tmp_path / "imp")
    with pytest.raises(ValueError):
        trades.import_trades(b"{nope")
    with pytest.raises(ValueError):
        trades.import_trades(json.dumps({"a": 1}).encode())


def test_quantity_derived_from_capital():
    r = raw(buy_legs=[{"date": "2026-01-05", "price": "100", "quantity": "", "capital": "1000"}],
            sell_legs=[{"date": "2026-01-07", "price": "110", "quantity": "", "capital": "1100"}], summary={"pl": "100"})
    e = trades.enrich(trades.normalise(r, KNOWN)[0], bars())
    assert e["qty_in"] == pytest.approx(10) and e["realised_gross"] == pytest.approx(100)
