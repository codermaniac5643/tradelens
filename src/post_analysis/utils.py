"""Utility helpers."""
from datetime import datetime

def parse_date(date_str: str):
    return datetime.strptime(date_str, "%Y-%m-%d")
