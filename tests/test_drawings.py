import json

import pytest

from post_analysis.app import drawings


def _d(**kw):
    base = {"id": "a1", "type": "trend", "points": [{"t": "2026-01-02", "p": 100}, {"t": "2026-02-02", "p": 120.5}],
            "style": {"color": "#2b3fd6", "width": 2, "dash": 1, "junk": "x"}}
    base.update(kw)
    return base


def test_validate_cleans_style_and_points():
    out = drawings.validate([_d()])
    assert out == [{"id": "a1", "type": "trend", "points": [{"t": "2026-01-02", "p": 100.0}, {"t": "2026-02-02", "p": 120.5}],
                    "style": {"color": "#2b3fd6", "width": 2, "dash": 1}, "locked": False, "hidden": False}]


def test_validate_bounds_style_values():
    out = drawings.validate([_d(type="text", points=[{"t": "2026-01-02", "p": 5}],
                                style={"color": "red", "width": 99, "dash": 7, "text": "x" * 900, "fontSize": 3})])
    st = out[0]["style"]
    assert "color" not in st and st["width"] == 1 and st["dash"] == 0 and len(st["text"]) == drawings.MAX_TEXT
    assert "fontSize" not in st


@pytest.mark.parametrize("bad", [
    "x", [{"type": "nope", "id": "a"}], [_d(id="../x")], [_d(), _d()], [_d(points=[{"t": "2026-01-02", "p": 1}])],
    [_d(points=[{"t": "02-01-2026", "p": 1}, {"t": "2026-01-02", "p": 1}])],
    [_d(points=[{"t": "2026-01-02", "p": -1}, {"t": "2026-01-02", "p": 1}])],
    [_d(points=[{"t": "2026-01-02", "p": float("nan")}, {"t": "2026-01-02", "p": 1}])],
    [_d(points=[{"t": "2026-01-02", "p": True}, {"t": "2026-01-02", "p": 1}])],
])
def test_validate_rejects(bad):
    with pytest.raises(ValueError):
        drawings.validate(bad)


def test_save_and_load_roundtrip(tmp_path, monkeypatch):
    monkeypatch.setattr(drawings, "FILE", tmp_path / "drawings.json")
    monkeypatch.setattr(drawings.md, "list_symbols", lambda m: {"HAL": {}} if m == "stocks" else {})
    drawings.save("stocks", "HAL", [_d()])
    assert drawings.load("stocks", "HAL")[0]["id"] == "a1"
    assert drawings.load("crypto", "HAL") == []
    drawings.save("stocks", "HAL", [])                       # empty list removes the key
    assert json.loads((tmp_path / "drawings.json").read_text()) == {}
    with pytest.raises(LookupError):
        drawings.save("stocks", "NOPE", [_d()])


def test_validate_keeps_custom_fib_levels():
    keep = drawings.validate([_d(type="fib", style={"levels": [0, 0.5, 1.272]})])[0]["style"]
    assert keep["levels"] == [0, 0.5, 1.272]
    for bad in ([1], [0, "a"], [0, 99], [0] * 30, "0,1"):
        assert "levels" not in drawings.validate([_d(type="fib", style={"levels": bad})])[0]["style"]
