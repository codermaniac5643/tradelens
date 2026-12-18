import pandas as pd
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
    other = tmp_path / "notes.pdf"
    other.write_text("x")
    with pytest.raises(ValueError):
        screener.resolve(str(other))


def _stub(monkeypatch):
    monkeypatch.setattr(screener.md, "list_symbols", lambda m: {"HAL": {}, "MCX": {}})
    monkeypatch.setattr(screener.md, "resolve_symbol", lambda s, known, isin=None: (s if s in known else None, "exact"))


def test_symbol_column_is_required(tmp_path, monkeypatch):
    _stub(monkeypatch)
    f = tmp_path / "a.csv"
    f.write_text("Ticker,RS\nHAL,90\n")
    with pytest.raises(ValueError, match="Symbol"):
        screener.read(screener.resolve(str(f)))


def test_excel_with_title_rows_and_later_sheet(tmp_path, monkeypatch):
    _stub(monkeypatch)
    f = tmp_path / "b.xlsx"
    with pd.ExcelWriter(f) as w:
        pd.DataFrame([["notes only"]]).to_excel(w, sheet_name="Info", header=False, index=False)
        pd.DataFrame([["Screen of 2026-12-01", None], [None, None], [" symbol ", "RS"], ["NSE:HAL,", 90], ["MCX", 80]]).to_excel(w, sheet_name="Data", header=False, index=False)
    out = screener.read(screener.resolve(str(f)))
    assert [r["symbol"] for r in out["rows"]] == ["HAL", "MCX"] and out["columns"] == ["RS"]


def test_tsv_and_semicolon_and_cp1252(tmp_path, monkeypatch):
    _stub(monkeypatch)
    f = tmp_path / "c.tsv"
    f.write_bytes("Symbol\tNote\nHAL\tcaf\xe9\n".encode("cp1252"))
    assert [r["symbol"] for r in screener.read(screener.resolve(str(f)))["rows"]] == ["HAL"]
    g = tmp_path / "d.csv"
    g.write_text("Symbol;RS\nMCX;5\n")
    assert screener.read(screener.resolve(str(g)))["rows"][0]["symbol"] == "MCX"


def test_upload_rejects_missing_symbol_and_keeps_nothing(tmp_path, monkeypatch):
    _stub(monkeypatch)
    monkeypatch.setattr(screener, "UPLOAD_DIR", tmp_path / "up")
    with pytest.raises(ValueError, match="Symbol"):
        screener.save_upload("x.csv", b"Name,RS\nHAL,1\n")
    assert not (tmp_path / "up" / "x.csv").exists()


def test_parse_bytes_reads_without_keeping(monkeypatch):
    _stub(monkeypatch)
    out = screener.parse_bytes("My Picks.csv", b"Symbol,RS\nHAL,9\nXYZ,1\n")
    assert [r["ticker"] for r in out["rows"]] == ["HAL", None] and out["unmatched"] == ["XYZ"]
    with pytest.raises(ValueError, match="Symbol"):
        screener.parse_bytes("x.csv", b"Name\nHAL\n")
