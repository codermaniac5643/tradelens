import pytest

from post_analysis.app import screener


def test_clean_symbol():
    assert screener._clean_symbol("CUPID,") == "CUPID"
    assert screener._clean_symbol(" nse:hal ") == "HAL"


def test_read_csv_matches_and_passes_columns(tmp_path, monkeypatch):
    monkeypatch.setattr(screener.md, "list_symbols", lambda m: {"HAL": {}, "MCX": {}})
    monkeypatch.setattr(screener.md, "resolve_symbol", lambda s, known, isin=None: (s if s in known else None, "exact"))
    f = tmp_path / "scr.csv"
    f.write_text("Symbol,RS_Rating,Strong_Blue_Dot\nHAL,,True\nHAL,99,True\nMCX,95,False\nNOPE,80,False\n")
    out = screener.read(screener.resolve(str(f)))
    assert [r["symbol"] for r in out["rows"]] == ["HAL", "MCX", "NOPE"]          # duplicates dropped, order kept
    assert out["unmatched"] == ["NOPE"] and out["rows"][1]["values"]["RS_Rating"] == 95
    assert out["columns"] == ["RS_Rating", "Strong_Blue_Dot"]


def test_resolve_rejects_non_sheets(tmp_path):
    with pytest.raises(ValueError):
        screener.resolve(str(tmp_path / "missing.xlsx"))
    other = tmp_path / "notes.txt"
    other.write_text("x")
    with pytest.raises(ValueError):
        screener.resolve(str(other))
