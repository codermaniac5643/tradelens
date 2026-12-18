# Plan: turn the chart view into a full charting tool

## Status
Built, plus a keyboard-shortcut system (every action rebindable, shown in hover tooltips), a docked hover-info box with a position setting, and an option to hide the trades table. Left out: anchored VWAP and a *Lock all* button (single drawings can still be locked).
The Bollinger Bands area between the bands is not shaded.

## Goal
Make the on-screen chart a complete charting workspace, close to TradingView, while it **opens looking exactly like
today's MarketSmith design**. Everything new is an option layered on top. Defaults still come from `/api/design`
(`indicators.py`), and the printable matplotlib export is unchanged.

## Rules kept from the original plan
- The default view is the frozen design: OHLC bars, SMA 21/55/100, EMA 26/61, a log scale, volume with its 50-bar average,
  the benchmark and RS bands, and the trade arrows. *Reset to default* in Settings always brings it back.
- Default moving averages still use the server-computed values (`P.ma`). Indicators the user adds are computed in the
  browser with the same formulas (EMA `adjust=False`, warm-up NaN until `period` bars).
- Print A4 and Export… stay the matplotlib render. A new *Snapshot* exports the on-screen chart, drawings included, as PNG.

## Features

### 1. Drawing tools (left toolbar)
| Tool | Key |
|---|---|
| Cursor / select | Esc |
| Trend line | Alt+T |
| Ray (extends to the right) | |
| Extended line (both directions) | |
| Horizontal line | Alt+H |
| Horizontal ray | |
| Vertical line | Alt+V |
| Rectangle | Alt+R |
| Parallel channel | |
| Fibonacci retracement | Alt+F |
| Price range / measure (Δ price, %, bars) | Alt+M |
| Arrow | |
| Text note | Alt+N |

- Drawings are pane primitives on the price series, so they draw on the chart canvas, show up in Snapshot, and follow
  zoom, scroll and the log scale.
- Anchors are stored as **(date, price)**, so a line drawn on Daily appears in the same place on Weekly and Monthly.
  Points to the right of the last bar store an estimated future date.
- Editing: click to select, drag a handle to move one point, drag the body to move the whole drawing. Del removes it.
  A floating property bar sets colour, width, line style, extend and text, plus lock, clone and delete.
- Magnet mode snaps points to the nearest O/H/L/C. Shift keeps a line horizontal.
- Undo and redo with Ctrl/⌘+Z and Ctrl/⌘+Shift+Z. There are also *Hide all*, *Lock all* and *Remove all* (for this symbol).
- Drawings are stored per symbol on the server in `data/app/drawings.json` (`GET/PUT /api/drawings/{market}/{symbol}`),
  validated and size-limited the same way watchlists are.

### 2. Indicators (the *Indicators* button, plus a legend that can be edited)
- **Overlays:** SMA and EMA (any period and colour, any number of them), Bollinger Bands, Donchian channel, Keltner channel,
  VWAP (anchored at the first visible bar), SuperTrend.
- **Lower panes:** RSI, MACD (line, signal, histogram), Stochastic, ATR, ADX/DI, OBV, Rate of change.
- **Built-ins** that can be toggled: Volume pane, Volume average, Benchmark line, RS line, Trade arrows.
- Each legend row has controls to hide/show (eye), open settings (gear) and remove (×). Settings cover inputs, colours,
  line width, and levels for RSI and Stochastic.
- The indicator set is saved as a template in localStorage and applies to every symbol. *Reset to default* restores the
  design's MA set.

### 3. Chart settings (gear button)
- Chart type: **OHLC bars (default)**, candles, Heikin Ashi, line, area.
- Price scale: log (default), linear, or percent. Auto-scale, or the design's fixed `[0.8×low, 1.06×high]` window (default).
- Grid on or off. Crosshair: normal or magnet. Right margin in bars.
- Theme: light (default, the design) or dark. Dark changes only the background, grid and text colours. Bar and line colours stay.
- Visibility: header stats, legend, LOG labels, tooltip, trade arrows.
- *Reset to default*.

### 4. Extras
- Range buttons: 1M 3M 6M YTD 1Y 2Y 5Y All, plus *Go to date…*.
- **Bar replay:** choose a start bar, then step (→), play or pause at a chosen speed, and exit. It is useful for replaying
  how a trade developed. Trade arrows only appear once their bar is revealed.
- Data window: the existing hover tooltip gains rows for the added indicators.
- Snapshot: a PNG of the current chart with a title line, for download or copying to the clipboard.
- Focus mode (F): hides the sidebar and trade panel.
- The shortcut help sheet opens with `?`.

## Code layout (no build step, plain scripts)
```
web/js/ta.js        indicator maths (pure functions)
web/js/settings.js  settings + indicator template state, persistence, defaults
web/js/drawings.js  drawing primitive, tools, hit-testing, editing, undo/redo, persistence
web/js/ui.js        dialogs: indicators, indicator settings, chart settings, shortcuts, replay bar, ranges, snapshot
web/app.js          existing app; chart build reads settings; indicator series and panes managed here
src/post_analysis/app/drawings.py   load/validate/save drawings
```
Server: the new `drawings` endpoints, and versioned URLs for `js/*.js` in `index()`. Tests: `tests/test_drawings.py`.

## Verification
- pytest (the existing suite plus the drawings tests).
- A headless browser (Playwright from npx) loads the app, checks there are no console errors, and screenshots the
  default view (to confirm parity with today), plus views with indicators, drawings, the dark theme and replay.
