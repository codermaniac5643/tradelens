"""Run the chart app:  PYTHONPATH=src .venv/bin/python -m post_analysis.app [--port 8000] [--no-browser]"""
import argparse
import threading
import webbrowser

import uvicorn


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, default=8000)
    p.add_argument("--no-browser", action="store_true")
    a = p.parse_args()
    url = f"http://127.0.0.1:{a.port}/"
    if not a.no_browser:
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()
    uvicorn.run("post_analysis.app.server:app", host="127.0.0.1", port=a.port, log_level="info")


if __name__ == "__main__":
    main()
