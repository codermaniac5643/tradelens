"""Tiny HTTP helper (stdlib only): JSON/bytes GET with retry + backoff on 429/5xx and network errors."""
from __future__ import annotations

import json
import socket
import time
import urllib.error
import urllib.request

RETRY_STATUS = (429, 500, 502, 503, 504)


class HttpError(Exception):
    def __init__(self, status: int | None, body: str = ""):
        super().__init__(f"HTTP {status}: {body[:200]}")
        self.status = status
        self.body = body


def get_bytes(url: str, headers: dict | None = None, *, timeout: float = 30, retries: int = 4,
              backoff: float = 1.5, sleep=time.sleep) -> bytes:
    req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "Mozilla/5.0",
                                               **(headers or {})})
    for attempt in range(retries + 1):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "replace") if hasattr(e, "read") else ""
            if e.code in RETRY_STATUS and attempt < retries:
                sleep(backoff * 2 ** attempt)
                continue
            raise HttpError(e.code, body) from None
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            dns = isinstance(getattr(e, "reason", None), socket.gaierror)    # host can't be resolved: offline, fail fast
            if attempt < (min(retries, 1) if dns else retries):
                sleep(backoff * 2 ** attempt)
                continue
            raise HttpError(None, str(e)) from None
    raise HttpError(None, "unreachable")


def get_json(url: str, headers: dict | None = None, **kw):
    return json.loads(get_bytes(url, headers, **kw))
