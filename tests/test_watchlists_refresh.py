import json

import pytest

from post_analysis.app import refresh, watchlists


def test_validate_filters_dedupes(monkeypatch):
    monkeypatch.setattr(watchlists.md, "list_symbols", lambda m: {"HAL": {}, "MCX": {}} if m == "stocks" else {"BTCUSDT": {}})
    out = watchlists.validate({"lists": {"A": [{"market": "stocks", "symbol": "hal"}, {"market": "stocks", "symbol": "HAL"},
                                               {"market": "stocks", "symbol": "../etc"}, {"market": "crypto", "symbol": "BTCUSDT"},
                                               {"market": "x", "symbol": "HAL"}, "junk"]}})
    assert out == {"lists": {"A": [{"market": "stocks", "symbol": "HAL"}, {"market": "crypto", "symbol": "BTCUSDT"}]}}


def test_validate_rejects_bad_shape():
    for bad in ({}, {"lists": {}}, {"lists": {"": []}}, {"lists": {"A": "x"}}, []):
        with pytest.raises(ValueError):
            watchlists.validate(bad)


def test_refresh_stops_when_offline(monkeypatch):
    calls = []

    def fake(sym, now=None):
        calls.append(sym)
        return {"symbol": sym, "status": "error", "error": "HTTP None: dns"}

    monkeypatch.setattr(refresh.binance, "refresh_symbol", fake)
    monkeypatch.setattr(refresh.time, "sleep", lambda s: None)
    res = refresh.refresh_crypto(["A", "B", "C", "D"], progress=lambda *_: None)
    assert calls == ["A", "B"] and [r["status"] for r in res] == ["error", "error", "skipped_offline", "skipped_offline"]


def test_lock_from_dead_process_is_cleared(tmp_path, monkeypatch):
    lock = tmp_path / ".lock"
    lock.write_text("999999999")                       # no such pid
    monkeypatch.setattr(refresh, "LOCK_FILE", lock)
    monkeypatch.setattr(refresh.C, "CACHE_DIR", tmp_path)
    refresh._acquire_lock()
    assert lock.read_text() == str(__import__("os").getpid())
    refresh._release_lock()
    assert not lock.exists()
