/* Drawing tools: trend lines, rays, horizontal/vertical lines, rectangles, channels, Fibonacci, price range, arrows, notes.
   Drawings are a pane primitive on the price series, so they render into the chart canvas (and into Snapshot),
   follow zoom/scroll/log scale, and are anchored by (date, price) so they line up on D, W and M.
   Saved per symbol on the server: GET/PUT /api/drawings/{market}/{symbol}. */
"use strict";
const DRAW = (() => {
  const I = (d, extra = "") => `<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" ${extra}>${d}</svg>`;
  const dot = (x, y) => `<circle cx="${x}" cy="${y}" r="1.8" fill="currentColor"/>`;
  const TOOLS = [
    { id: "cursor", label: "Cursor (Esc)", icon: I('<path d="M5 3l10 7-4.5 1L13 16l-2 1-2.5-5L5 14z" fill="currentColor" stroke="none"/>') },
    { id: "trend", n: 2, label: "Trend line (Alt+T)", code: "KeyT", icon: I(`<path d="M4 16L16 4"/>${dot(4, 16)}${dot(16, 4)}`) },
    { id: "ray", n: 2, label: "Ray", icon: I(`<path d="M4 15L18 5"/>${dot(4, 15)}${dot(10, 10.7)}`) },
    { id: "extended", n: 2, label: "Extended line", icon: I(`<path d="M1 17L19 3"/>${dot(7, 12.3)}${dot(13, 7.7)}`) },
    { id: "hline", n: 1, label: "Horizontal line (Alt+H)", code: "KeyH", icon: I(`<path d="M2 10h16"/>${dot(10, 10)}`) },
    { id: "hray", n: 1, label: "Horizontal ray", icon: I(`<path d="M5 10h13"/>${dot(5, 10)}`) },
    { id: "vline", n: 1, label: "Vertical line (Alt+V)", code: "KeyV", icon: I(`<path d="M10 2v16"/>${dot(10, 10)}`) },
    { id: "rect", n: 2, label: "Rectangle (Alt+R)", code: "KeyR", icon: I('<rect x="3.5" y="5.5" width="13" height="9"/>') },
    { id: "channel", n: 3, label: "Parallel channel", icon: I('<path d="M3 12L13 4M7 17L17 9"/><path d="M5 14.5L15 6.5" stroke-dasharray="1.5 2"/>') },
    { id: "fib", n: 2, label: "Fibonacci retracement (Alt+F)", code: "KeyF", icon: I('<path d="M3 4h14M3 8h14M3 11h14M3 16h14"/><path d="M4 16L16 4" stroke-dasharray="1.5 2"/>') },
    { id: "range", n: 2, label: "Measure: price / % / bars (Alt+M)", code: "KeyM", icon: I('<rect x="4" y="3.5" width="12" height="13" stroke-dasharray="2 1.5"/><path d="M10 6v8M8 8l2-2 2 2M8 12l2 2 2-2"/>') },
    { id: "arrow", n: 2, label: "Arrow", icon: I('<path d="M4 16L16 4M10 4h6v6"/>') },
    { id: "text", n: 1, label: "Text note (Alt+N)", code: "KeyN", icon: I('<path d="M5 5h10M10 5v11"/>', 'stroke-width="1.8"') },
  ];
  const NPTS = Object.fromEntries(TOOLS.filter((t) => t.n).map((t) => [t.id, t.n]));
  const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618];
  const FIB_COLORS = ["#787b86", "#f23645", "#ff9800", "#4caf50", "#089981", "#00bcd4", "#787b86", "#2962ff"];
  const DEFAULT_COLOR = { fib: "#787b86", range: "#2962ff", rect: "#2962ff", channel: "#2962ff" };

  let list = [], key = null, tool = "cursor", magnet = false, hideAll = false, onChange = null;
  let selected = null, draft = null, drag = null, hoverId = null;
  let measured = null;   // a finished Shift+click measurement: on screen until the next click, never saved
  let undoStack = [], redoStack = [];
  let prim = null, saveTimer = null, loadSeq = 0;

  // ---------- (date, price) <-> chart coordinates ----------
  const DAY = 86400000;
  const dnum = (t) => Date.parse(t + "T00:00:00Z") / DAY;
  const dstr = (n) => new Date(Math.round(n) * DAY).toISOString().slice(0, 10);
  const stepDays = () => (P.tf === "W" ? 7 : P.tf === "M" ? 30.44 : P.kind === "crypto" ? 1 : 7 / 5);
  function toLogical(t) {
    const T = P.time, n = T.length, x = dnum(t), last = dnum(T[n - 1]), first = dnum(T[0]);
    if (x > last) return n - 1 + Math.round((x - last) / stepDays());
    if (x < first) return Math.round((x - first) / stepDays());
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (T[m] <= t) lo = m; else hi = m; }
    if (T[lo] === t) return lo;
    if (T[hi] === t) return hi;
    if (P.tf !== "D") return hi;                                   // W/M bars are dated at the period's end: the bar that contains t
    return lo + (x - dnum(T[lo])) / (dnum(T[hi]) - dnum(T[lo]));     // holiday on a daily chart
  }
  function logicalToTime(l) {
    const n = P.time.length, r = Math.round(l);
    if (r >= 0 && r < n) return P.time[r];
    return r >= n ? dstr(dnum(P.time[n - 1]) + (r - (n - 1)) * stepDays()) : dstr(dnum(P.time[0]) + r * stepDays());
  }
  function toXY(pt) {
    const x = chart.timeScale().logicalToCoordinate(toLogical(pt.t)), y = S.main.priceToCoordinate(pt.p);
    return x === null || y === null ? null : { x, y };
  }
  function fromXY(x, y, snap = true) {
    let l = chart.timeScale().coordinateToLogical(x), p = S.main.coordinateToPrice(y);
    if (l === null || p === null) return null;
    l = Math.round(l);
    if (snap && magnet && l >= 0 && l < P.time.length) {
      let best = null;
      for (const v of [P.open[l], P.high[l], P.low[l], P.close[l]]) {
        const d = Math.abs(S.main.priceToCoordinate(v) - y);
        if (best === null || d < best[0]) best = [d, v];
      }
      p = best[1];
    }
    return { t: logicalToTime(l), p: Math.max(p, 1e-9) };
  }

  // ---------- geometry ----------
  const st = (d) => d.style || {};
  const colorOf = (d) => st(d).color || (d.type === "text" ? themeColors().fg : DEFAULT_COLOR[d.type] || D.colors.up);
  const withAlpha = (hex, a) => hex.slice(0, 7) + Math.round(a * 255).toString(16).padStart(2, "0");
  function extend(a, b, left, right, W, H) {
    const dx = b.x - a.x, dy = b.y - a.y;
    if (Math.abs(dx) < 1e-6) return [left ? { x: a.x, y: dy > 0 ? -H : 2 * H } : a, right ? { x: b.x, y: dy > 0 ? 2 * H : -H } : b];
    const k = dy / dx, at = (x) => ({ x, y: a.y + k * (x - a.x) });
    return [left ? at(dx > 0 ? -10 : W + 10) : a, right ? at(dx > 0 ? W + 10 : -10) : b];
  }
  function segDist(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L)) : 0;
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  }
  const lineExt = (d) => ({ left: d.type === "extended" || !!st(d).extendLeft, right: d.type === "ray" || d.type === "extended" || !!st(d).extendRight });
  function fibLevels(d, pts) {
    const [A, B] = d.points;
    return (st(d).levels || FIB).map((lv, i) => ({ lv, k: FIB.includes(lv) ? FIB.indexOf(lv) : i % FIB_COLORS.length, price: B.p + (A.p - B.p) * lv, y: S.main.priceToCoordinate(B.p + (A.p - B.p) * lv) })).filter((x) => x.y !== null);
  }
  function savedFibLevels() {
    try { const v = JSON.parse(localStorage.getItem("chart.fibLevels")); return Array.isArray(v) && v.length ? v : null; }
    catch (e) { return null; }
  }
  function editLevels() {
    const d = sel(); if (!d) return;
    const text = prompt("Fibonacci levels, separated by commas (e.g. 0, 0.382, 0.618, 1):", (st(d).levels || FIB).join(", "));
    if (text === null) return;
    const levels = [...new Set(text.split(/[,\s]+/).filter(Boolean).map(Number))].sort((a, b) => a - b);
    if (levels.length < 2 || levels.length > 20 || !levels.every((v) => Number.isFinite(v) && v >= -10 && v <= 10))
      return toast("Enter 2 to 20 ratios between -10 and 10, such as 0.618 (not 61.8).", 6000);
    localStorage.setItem("chart.fibLevels", JSON.stringify(levels));
    update((x) => { x.style.levels = levels; });
  }
  function channelGeom(pts) {
    const [a, b, c] = pts;
    const yOn = b.x === a.x ? a.y : a.y + ((b.y - a.y) * (c.x - a.x)) / (b.x - a.x);
    const off = c.y - yOn;
    return { a, b, a2: { x: a.x, y: a.y + off }, b2: { x: b.x, y: b.y + off } };
  }
  function textBox(ctx, d, p) {
    const fs = st(d).fontSize || 13, lines = String(st(d).text || "Text").split("\n");
    ctx.font = `${fs}px -apple-system, "Helvetica Neue", Arial, sans-serif`;
    const w = Math.max(...lines.map((l) => ctx.measureText(l).width));
    return { x: p.x, y: p.y - fs - 2, w: w + 8, h: lines.length * (fs + 3) + 4, fs, lines };
  }
  let measureCtx = null;
  const mctx = () => (measureCtx ||= document.createElement("canvas").getContext("2d"));

  // ---------- rendering ----------
  function setLine(ctx, d, sel) {
    ctx.strokeStyle = colorOf(d);
    ctx.lineWidth = (st(d).width || 1) + (sel ? 0.5 : 0);
    ctx.setLineDash(st(d).dash === 1 ? [6, 4] : st(d).dash === 2 ? [2, 3] : []);
  }
  function line(ctx, a, b) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
  function label(ctx, text, x, y, color, align = "left", bg = null) {
    ctx.font = '11px -apple-system, "Helvetica Neue", Arial, sans-serif';
    ctx.textAlign = align; ctx.textBaseline = "middle";
    if (bg) {
      const w = ctx.measureText(text).width + 8, x0 = align === "center" ? x - w / 2 : align === "right" ? x - w : x;
      ctx.fillStyle = bg; ctx.beginPath(); ctx.roundRect(x0, y - 9, w, 18, 3); ctx.fill();
      ctx.fillStyle = "#fff"; ctx.fillText(text, align === "center" ? x : align === "right" ? x - 4 : x + 4, y);
    } else { ctx.fillStyle = color; ctx.fillText(text, x, y); }
  }
  function render(ctx, W, H, d, sel) {
    const pts = d.points.map(toXY);
    if (pts.some((p) => !p)) return;
    const c = colorOf(d);
    setLine(ctx, d, sel || d.id === hoverId);
    switch (d.type) {
      case "trend": case "ray": case "extended": {
        const e = lineExt(d), [a, b] = extend(pts[0], pts[1], e.left, e.right, W, H);
        line(ctx, a, b);
        if (st(d).showLabels) {
          const p0 = d.points[0].p, p1 = d.points[1].p, pct = (p1 / p0 - 1) * 100;
          label(ctx, `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`, pts[1].x + 6, pts[1].y, c);
        }
        break;
      }
      case "arrow": {
        const [a, b] = pts; line(ctx, a, b);
        const ang = Math.atan2(b.y - a.y, b.x - a.x), s = 7 + (st(d).width || 1) * 2;
        ctx.setLineDash([]); ctx.fillStyle = c; ctx.beginPath();
        ctx.moveTo(b.x, b.y); ctx.lineTo(b.x - s * Math.cos(ang - 0.45), b.y - s * Math.sin(ang - 0.45));
        ctx.lineTo(b.x - s * Math.cos(ang + 0.45), b.y - s * Math.sin(ang + 0.45)); ctx.closePath(); ctx.fill();
        break;
      }
      case "hline": line(ctx, { x: 0, y: pts[0].y }, { x: W, y: pts[0].y }); break;
      case "hray": line(ctx, pts[0], { x: W, y: pts[0].y }); break;
      case "vline": line(ctx, { x: pts[0].x, y: 0 }, { x: pts[0].x, y: H }); break;
      case "rect": {
        const x = Math.min(pts[0].x, pts[1].x), y = Math.min(pts[0].y, pts[1].y), w = Math.abs(pts[1].x - pts[0].x), h = Math.abs(pts[1].y - pts[0].y);
        ctx.fillStyle = st(d).fill || withAlpha(c, 0.12); ctx.fillRect(x, y, w, h); ctx.strokeRect(x, y, w, h);
        if (st(d).text) label(ctx, st(d).text, x + 4, y + 10, c);
        break;
      }
      case "channel": {
        if (pts.length < 3) { line(ctx, pts[0], pts[1]); break; }
        const g = channelGeom(pts);
        ctx.fillStyle = withAlpha(c, 0.1); ctx.beginPath();
        ctx.moveTo(g.a.x, g.a.y); ctx.lineTo(g.b.x, g.b.y); ctx.lineTo(g.b2.x, g.b2.y); ctx.lineTo(g.a2.x, g.a2.y); ctx.closePath(); ctx.fill();
        line(ctx, g.a, g.b); line(ctx, g.a2, g.b2);
        ctx.setLineDash([4, 4]); line(ctx, { x: g.a.x, y: (g.a.y + g.a2.y) / 2 }, { x: g.b.x, y: (g.b.y + g.b2.y) / 2 });
        break;
      }
      case "fib": {
        const x0 = Math.min(pts[0].x, pts[1].x), x1 = st(d).extendRight ? W : Math.max(pts[0].x, pts[1].x);
        const lv = fibLevels(d, pts);
        for (let k = 0; k < lv.length - 1; k++) {
          ctx.fillStyle = withAlpha(FIB_COLORS[lv[k].k], 0.07);
          ctx.fillRect(x0, Math.min(lv[k].y, lv[k + 1].y), x1 - x0, Math.abs(lv[k + 1].y - lv[k].y));
        }
        for (const l of lv) {
          ctx.strokeStyle = st(d).color || FIB_COLORS[l.k]; line(ctx, { x: x0, y: l.y }, { x: x1, y: l.y });
          label(ctx, `${l.lv} (${priceText(l.price)})`, x0 - 4, l.y, st(d).color || FIB_COLORS[l.k], "right");
        }
        ctx.strokeStyle = c; ctx.setLineDash([3, 3]); line(ctx, pts[0], pts[1]);
        break;
      }
      case "range": {
        const [A, B] = d.points, up = B.p >= A.p, col = st(d).color || (up ? D.colors.up : D.colors.down);
        const x = Math.min(pts[0].x, pts[1].x), y = Math.min(pts[0].y, pts[1].y), w = Math.abs(pts[1].x - pts[0].x), h = Math.abs(pts[1].y - pts[0].y);
        ctx.fillStyle = withAlpha(col, 0.13); ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = col; ctx.setLineDash([]);
        const xm = (pts[0].x + pts[1].x) / 2; line(ctx, { x: xm, y: pts[0].y }, { x: xm, y: pts[1].y });
        const yh = pts[1].y, s = 6 * (up ? 1 : -1);
        ctx.beginPath(); ctx.moveTo(xm - 5, yh + s); ctx.lineTo(xm, yh); ctx.lineTo(xm + 5, yh + s); ctx.stroke();
        const bars = Math.round(toLogical(B.t) - toLogical(A.t)), days = Math.round(dnum(B.t) - dnum(A.t)), diff = B.p - A.p;
        const txt = `${diff >= 0 ? "+" : "-"}${priceText(Math.abs(diff))} (${diff >= 0 ? "+" : ""}${((B.p / A.p - 1) * 100).toFixed(2)}%) · ${bars} bars, ${days}d`;
        label(ctx, txt, xm, up ? y - 13 : y + h + 13, col, "center", col);
        break;
      }
      case "text": {
        const b = textBox(ctx, d, pts[0]);
        if (sel || d.id === hoverId) { ctx.setLineDash([3, 3]); ctx.lineWidth = 1; ctx.strokeStyle = c; ctx.strokeRect(b.x - 2, b.y - 2, b.w, b.h); }
        ctx.fillStyle = c; ctx.textAlign = "left"; ctx.textBaseline = "top";
        b.lines.forEach((l, k) => ctx.fillText(l, b.x + 2, b.y + 2 + k * (b.fs + 3)));
        break;
      }
    }
    if (sel) {
      ctx.setLineDash([]);
      for (const p of pts) {
        ctx.beginPath(); ctx.arc(p.x, p.y, 4.5, 0, 2 * Math.PI);
        ctx.fillStyle = SET.theme === "dark" ? "#131722" : "#fff"; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = d.locked ? "#999" : c; ctx.stroke();
      }
    }
  }
  function drawAll(ctx, size) {
    if (!P) return;
    const W = size.width, H = size.height;
    ctx.save();
    const end = REPLAY.on ? P.time[P.time.length - 1] : null;      // replay: no drawings from the future
    if (!hideAll) for (const d of list) if (!d.hidden && !(end && d.points.some((p) => p.t > end))) { render(ctx, W, H, d, d.id === selected); ctx.setLineDash([]); }
    if (measured) render(ctx, W, H, measured, false);
    if (draft) render(ctx, W, H, draft, true);
    ctx.restore();
  }

  // ---------- the primitive ----------
  class Primitive {
    constructor() {
      this._view = { zOrder: () => "normal", renderer: () => ({ draw: (t) => t.useMediaCoordinateSpace(({ context, mediaSize }) => drawAll(context, mediaSize)) }) };
    }
    attached({ requestUpdate }) { this._req = requestUpdate; }
    detached() { this._req = null; }
    updateAllViews() {}
    paneViews() { return [this._view]; }
    priceAxisViews() {   // price tags on the axis for horizontal lines (and the selected drawing's points)
      if (!P || hideAll) return [];
      const out = [];
      const tag = (p, col) => out.push({ coordinate: () => S.main.priceToCoordinate(p) ?? -100, text: () => priceText(p),
        textColor: () => "#fff", backColor: () => col, visible: () => true, tickVisible: () => true });
      for (const d of list) {
        if (d.hidden) continue;
        if (d.type === "hline" || d.type === "hray") tag(d.points[0].p, colorOf(d));
        else if (d.id === selected) d.points.forEach((p) => tag(p.p, colorOf(d)));
      }
      return out;
    }
    update() { this._req && this._req(); }
  }
  const repaint = () => prim && prim.update();

  // ---------- hit testing ----------
  function hit(d, m, W, H) {
    const pts = d.points.map(toXY);
    if (pts.some((p) => !p)) return null;
    const near = 6;
    for (let k = 0; k < pts.length; k++) if (d.id === selected && Math.hypot(m.x - pts[k].x, m.y - pts[k].y) <= 7) return { handle: k };
    const inBox = (a, b) => m.x >= Math.min(a.x, b.x) && m.x <= Math.max(a.x, b.x) && m.y >= Math.min(a.y, b.y) && m.y <= Math.max(a.y, b.y);
    switch (d.type) {
      case "trend": case "ray": case "extended": case "arrow": {
        const e = d.type === "arrow" ? { left: false, right: false } : lineExt(d);
        const [a, b] = extend(pts[0], pts[1], e.left, e.right, W, H);
        return segDist(m, a, b) <= near ? { body: true } : null;
      }
      case "hline": return Math.abs(m.y - pts[0].y) <= near ? { body: true } : null;
      case "hray": return Math.abs(m.y - pts[0].y) <= near && m.x >= pts[0].x - near ? { body: true } : null;
      case "vline": return Math.abs(m.x - pts[0].x) <= near ? { body: true } : null;
      case "rect": case "range": return inBox(pts[0], pts[1]) ? { body: true } : null;
      case "channel": {
        if (pts.length < 3) return null;
        const g = channelGeom(pts);
        if (segDist(m, g.a, g.b) <= near || segDist(m, g.a2, g.b2) <= near) return { body: true };
        const t = (m.x - g.a.x) / (g.b.x - g.a.x || 1), y1 = g.a.y + t * (g.b.y - g.a.y), y2 = g.a2.y + t * (g.b2.y - g.a2.y);
        return t >= 0 && t <= 1 && m.y >= Math.min(y1, y2) && m.y <= Math.max(y1, y2) ? { body: true } : null;
      }
      case "fib": {
        const x0 = Math.min(pts[0].x, pts[1].x), x1 = st(d).extendRight ? W : Math.max(pts[0].x, pts[1].x);
        if (m.x < x0 - near || m.x > x1 + near) return null;
        return fibLevels(d, pts).some((l) => Math.abs(m.y - l.y) <= near) || segDist(m, pts[0], pts[1]) <= near ? { body: true } : null;
      }
      case "text": { const b = textBox(mctx(), d, pts[0]); return m.x >= b.x - 3 && m.x <= b.x + b.w && m.y >= b.y - 3 && m.y <= b.y + b.h ? { body: true } : null; }
    }
    return null;
  }
  function hitAll(m) {
    if (hideAll) return null;
    const { W, H } = paneSize();
    const order = [...list].reverse();
    if (selected) order.sort((a, b) => (b.id === selected) - (a.id === selected));
    for (const d of order) { if (d.hidden) continue; const h = hit(d, m, W, H); if (h) return { d, ...h }; }
    return null;
  }

  // ---------- state changes, undo, persistence ----------
  const snapshot = () => JSON.stringify(list);
  function pushUndo() { undoStack.push(snapshot()); if (undoStack.length > 100) undoStack.shift(); redoStack = []; }
  function changed() { repaint(); renderBar(); scheduleSave(); }
  // Never save a symbol whose stored drawings have not been read yet (or failed to read): that would replace
  // them with whatever is on screen. `loadedKey` is the symbol whose saved drawings are safely in `list`.
  let loadedKey = null;
  function scheduleSave() {
    const k = key, data = JSON.parse(JSON.stringify(list));
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      saveTimer = null;
      if (!k || loadedKey !== k) return;
      const [m, s] = k.split("|");
      try {
        const r = await fetch(`/api/drawings/${m}/${encodeURIComponent(s)}`, { method: "PUT", body: JSON.stringify(data) });
        if (!r.ok) toast("Could not save drawings: " + ((await r.json().catch(() => ({}))).detail || r.statusText), 8000);
      } catch (e) { toast("Could not save drawings: " + (e.message || e), 8000); }
    }, 400);
  }
  async function load(market, symbol) {
    const k = market + "|" + symbol;
    if (k === key) return;
    flush();
    key = k; loadedKey = null; list = []; selected = null; draft = null; measured = null; undoStack = []; redoStack = [];
    const mine = ++loadSeq;
    repaint(); renderBar();
    for (let attempt = 0; attempt < 3 && mine === loadSeq; attempt++) {
      try {
        const data = await api(`/api/drawings/${market}/${encodeURIComponent(symbol)}`);
        if (mine !== loadSeq) return;
        const drawnMeanwhile = list;                    // anything drawn while the load was in flight is kept too
        list = [...data, ...drawnMeanwhile.filter((d) => !data.some((x) => x.id === d.id))];
        loadedKey = k; repaint(); onChange && onChange();
        if (drawnMeanwhile.length) scheduleSave();
        return;
      } catch (e) { console.warn("drawings", e); await new Promise((r) => setTimeout(r, 800 * (attempt + 1))); }
    }
    if (mine === loadSeq) toast(`Could not load the saved drawings for ${symbol}. They are untouched on disk; reload to retry.`, 9000);
  }
  function flush() {   // save a pending change right away (before switching symbol)
    if (!saveTimer) return;
    clearTimeout(saveTimer); saveTimer = null;
    const [m, s] = (key || "|").split("|");
    if (m && loadedKey === key) fetch(`/api/drawings/${m}/${encodeURIComponent(s)}`, { method: "PUT", body: JSON.stringify(list), keepalive: true });
  }
  const newId = () => "d" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const sel = () => list.find((d) => d.id === selected);
  function undo() { if (!undoStack.length) return; redoStack.push(snapshot()); list = JSON.parse(undoStack.pop()); if (!sel()) selected = null; changed(); }
  function redo() { if (!redoStack.length) return; undoStack.push(snapshot()); list = JSON.parse(redoStack.pop()); if (!sel()) selected = null; changed(); }
  function remove(id = selected) { if (!id) return; pushUndo(); list = list.filter((d) => d.id !== id); if (selected === id) selected = null; changed(); }
  function update(fn) { const d = sel(); if (!d) return; pushUndo(); fn(d); changed(); }

  // ---------- mouse ----------
  function paneSize() {
    const el = $("chart"), w = chart.timeScale().width(), p0 = chart.panes()[0].getHTMLElement();
    return { W: w, H: p0 ? p0.getBoundingClientRect().height : el.clientHeight };
  }
  function mousePos(e) {
    const r = $("chart").getBoundingClientRect(), p0 = chart.panes()[0].getHTMLElement().getBoundingClientRect();
    const lw = chart.priceScale("left").width();
    const m = { x: e.clientX - r.left - lw, y: e.clientY - p0.top };
    const { W, H } = paneSize();
    m.inside = m.x >= 0 && m.x <= W && m.y >= 0 && m.y <= H;
    return m;
  }
  function setTool(t) {
    tool = t; draft = null; measured = null;
    document.querySelectorAll("#tools [data-tool]").forEach((b) => b.classList.toggle("on", b.dataset.tool === t));
    $("chart").style.cursor = t === "cursor" ? "" : "crosshair";
    repaint();
  }
  function finishDraft() {
    const d = draft; draft = null;
    if (d.temp) { measured = d; repaint(); return; }
    if (d.type === "text") {
      const txt = prompt("Note text:", "");
      if (!txt) { repaint(); return setTool("cursor"); }
      d.style.text = txt.slice(0, 500);
    }
    pushUndo(); list.push(d); selected = d.id;
    setTool("cursor"); changed();
  }
  function onDown(e) {
    if (e.button !== 0 || !P || !S.main) return;
    const m = mousePos(e);
    if (!m.inside) return;
    if (typeof REPLAY !== "undefined" && REPLAY.picking) return;   // replay start picker owns this click
    if (measured) { measured = null; repaint(); }
    const measure = tool === "cursor" && e.shiftKey && !draft;     // as in TradingView
    if (tool !== "cursor" || draft || measure) {
      e.stopPropagation(); e.preventDefault();
      const p = fromXY(m.x, m.y);
      if (!p) return;
      if (measure) {
        draft = { id: newId(), type: "range", temp: true, points: [{ ...p }, { ...p }], style: { width: 1, dash: 0 }, _stage: 1, _down: m };
        repaint();
      } else if (!draft) {
        const n = NPTS[tool];
        draft = { id: newId(), type: tool, points: Array(n === 3 ? 2 : n).fill(0).map(() => ({ ...p })), style: { ...(tool === "text" ? {} : { color: DEFAULT_COLOR[tool] || D.colors.up }), width: 1, dash: 0 }, locked: false, hidden: false };
        if (tool === "text") draft.style.fontSize = 13;
        if (tool === "fib" && savedFibLevels()) draft.style.levels = savedFibLevels();
        if (n === 1) return finishDraft();
        draft._stage = 1; draft._down = m;
        repaint();
      } else advanceDraft(p);
      return;
    }
    const h = hitAll(m);
    if (!h) { if (selected) { selected = null; repaint(); renderBar(); } return; }
    e.stopPropagation(); e.preventDefault();
    selected = h.d.id; renderBar(); repaint();
    if (h.d.locked) return;
    drag = { id: h.d.id, handle: h.handle, start: m, orig: h.d.points.map((p) => ({ ...p })), origXY: h.d.points.map(toXY), before: snapshot(), moved: false };
  }
  function advanceDraft(p) {
    const n = NPTS[draft.type];
    if (n === 3 && draft._stage === 1) { draft.points.push({ ...p }); draft._stage = 2; repaint(); return; }
    finishDraft();
  }
  function onMove(e) {
    if (!P || !S.main || !chart) return;
    const m = mousePos(e);
    if (draft) {
      const p = fromXY(m.x, m.y);
      if (!p) return;
      const k = draft.points.length - 1;
      if (e.shiftKey && k > 0 && ["trend", "ray", "extended", "arrow"].includes(draft.type)) p.p = draft.points[0].p;
      draft.points[k] = p;
      repaint(); return;
    }
    if (drag) {
      const d = list.find((x) => x.id === drag.id);
      if (!d) { drag = null; return; }
      const dx = m.x - drag.start.x, dy = m.y - drag.start.y;
      if (!drag.moved && Math.hypot(dx, dy) < 2) return;
      drag.moved = true;
      if (drag.handle !== undefined) { const p = fromXY(m.x, m.y); if (p) d.points[drag.handle] = p; }
      else d.points = drag.origXY.map((o, k) => (o ? fromXY(o.x + dx, o.y + dy, false) : null) || drag.orig[k]);
      repaint(); return;
    }
    if (tool === "cursor" && m.inside && !e.buttons) {
      const h = hitAll(m), id = h ? h.d.id : null;
      $("chart").style.cursor = h ? (h.handle !== undefined ? "grab" : "pointer") : "";
      if (id !== hoverId) { hoverId = id; repaint(); }
    }
  }
  function onUp(e) {
    if (draft && draft._down) {   // press-drag-release draws in one gesture
      const m = mousePos(e), moved = Math.hypot(m.x - draft._down.x, m.y - draft._down.y) > 6;
      draft._down = null;
      if (moved) { const p = fromXY(m.x, m.y); if (p) advanceDraft(p); }
      return;
    }
    if (drag) {
      if (drag.moved) { undoStack.push(drag.before); redoStack = []; changed(); }
      drag = null;
    }
  }
  // right-click drops a measurement or a half-drawn shape; otherwise the browser menu opens as usual
  function onContext(e) {
    if (!draft && !measured) return;
    e.stopPropagation(); e.preventDefault();
    setTool("cursor");
  }
  function onDbl(e) {
    const m = mousePos(e), h = m.inside && tool === "cursor" ? hitAll(m) : null;
    if (!h) return;
    e.stopPropagation(); e.preventDefault();
    if (h.d.type === "text" || h.d.type === "rect") editText();
  }
  function editText() {
    const d = sel(); if (!d) return;
    const t = prompt(d.type === "text" ? "Note text:" : "Label:", st(d).text || "");
    if (t === null) return;
    update((x) => { x.style.text = t.slice(0, 500); });
  }

  // ---------- property bar (shown while a drawing is selected) ----------
  function renderBar() {
    onChange && onChange();
    const bar = $("drawbar"), d = sel();
    if (!d) { bar.hidden = true; return; }
    const isLine = ["trend", "ray", "extended"].includes(d.type);
    const c = colorOf(d);
    bar.hidden = false;
    bar.innerHTML =
      `<span class="dname">${TOOLS.find((t) => t.id === d.type).label.replace(/ \(.*\)/, "")}</span>` +
      `<input type="color" data-a="color" value="${c.slice(0, 7)}" title="Colour">` +
      (d.type === "text" ? `<select data-a="fontSize" title="Font size">${[10, 11, 12, 13, 14, 16, 18, 22, 28].map((v) => `<option ${v === (st(d).fontSize || 13) ? "selected" : ""}>${v}</option>`).join("")}</select>`
        : `<select data-a="width" title="Line width">${[1, 2, 3, 4].map((v) => `<option value="${v}" ${v === (st(d).width || 1) ? "selected" : ""}>${v}px</option>`).join("")}</select>` +
          `<select data-a="dash" title="Line style"><option value="0">──</option><option value="1" ${st(d).dash === 1 ? "selected" : ""}>- - -</option><option value="2" ${st(d).dash === 2 ? "selected" : ""}>·····</option></select>`) +
      (isLine ? `<button data-a="extendLeft" class="${st(d).extendLeft ? "on" : ""}" title="Extend left">⟵</button><button data-a="extendRight" class="${st(d).extendRight ? "on" : ""}" title="Extend right">⟶</button><button data-a="showLabels" class="${st(d).showLabels ? "on" : ""}" title="Show % change">%</button>` : "") +
      (d.type === "fib" ? `<button data-a="extendRight" class="${st(d).extendRight ? "on" : ""}" title="Extend levels right">⟶</button><button data-a="levels" title="Change the Fibonacci levels">Levels</button>` : "") +
      (d.type === "text" || d.type === "rect" ? `<button data-a="text" title="Edit text">✎ text</button>` : "") +
      `<button data-a="lock" class="${d.locked ? "on" : ""}" title="Lock (can't be moved)">${d.locked ? "🔒" : "🔓"}</button>` +
      `<button data-a="clone" title="Clone">⧉</button><button data-a="delete" title="Delete (Del)">🗑</button>`;
    bar.querySelector('[data-a="color"]').oninput = (e) => { const x = sel(); if (x) { x.style.color = e.target.value; repaint(); } };
    bar.querySelector('[data-a="color"]').onchange = (e) => update((x) => { x.style.color = e.target.value; });
    bar.querySelectorAll("select").forEach((s) => (s.onchange = () => update((x) => { x.style[s.dataset.a] = +s.value; })));
    bar.querySelectorAll("button").forEach((b) => (b.onclick = () => {
      const a = b.dataset.a;
      if (a === "delete") return remove();
      if (a === "text") return editText();
      if (a === "levels") return editLevels();
      if (a === "lock") return update((x) => { x.locked = !x.locked; });
      if (a === "clone") {
        const x = sel(); pushUndo();
        const cp = JSON.parse(JSON.stringify(x)); cp.id = newId(); cp.locked = false;
        const o = cp.points.map(toXY);
        cp.points = cp.points.map((p, k) => (o[k] && fromXY(o[k].x + 20, o[k].y + 20, false)) || p);
        list.push(cp); selected = cp.id; return changed();
      }
      update((x) => { x.style[a] = !x.style[a]; });
    }));
  }

  // ---------- toolbar + keyboard ----------
  // hide and trash act on drawings or on indicators; window.INDICATOR_CTL comes from the app (volume and its average stay)
  let menu = null, menuListeners = null;
  function closeMenu() { menuListeners?.abort(); menu?.remove(); menu = null; }
  function openMenu(btn, items) {
    const again = menu?.dataset.for === btn.id;
    closeMenu();
    if (again) return;
    menu = document.createElement("div"); menu.id = "toolMenu"; menu.dataset.for = btn.id;
    for (const [name, run] of items) {
      const b = document.createElement("button");
      b.textContent = name; b.onclick = () => { closeMenu(); run(); };
      menu.appendChild(b);
    }
    const r = btn.getBoundingClientRect();
    menu.style.left = `${r.right + 6}px`; menu.style.top = `${r.top}px`;
    document.body.appendChild(menu);
    const tip = document.getElementById("toolTip"); if (tip) tip.hidden = true;
    menuListeners = new AbortController();
    const opts = { capture: true, signal: menuListeners.signal };
    addEventListener("mousedown", (e) => { if (!menu.contains(e.target) && !btn.contains(e.target)) closeMenu(); }, opts);
    addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); }, opts);
  }
  function initToolbar() {
    const box = $("tools");
    box.innerHTML = TOOLS.map((t) => `<button data-tool="${t.id}" title="${t.label}" class="${t.id === tool ? "on" : ""}">${t.icon}</button>`).join("") +
      '<div class="sep"></div>' +
      `<button id="dMagnet" title="Magnet: snap points to open/high/low/close">${I('<path d="M5 3v7a5 5 0 0010 0V3h-3v7a2 2 0 01-4 0V3z"/>')}</button>` +
      `<button id="dHide" title="Hide / show drawings or indicators">${I('<path d="M2 10s3-5 8-5 8 5 8 5-3 5-8 5-8-5-8-5z"/><circle cx="10" cy="10" r="2"/>')}</button>` +
      `<button id="dClear" title="Remove drawings or indicators">${I('<path d="M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11"/>')}</button>` +
      '<div class="sep"></div>' +
      `<button id="dUndo" title="Undo (⌘/Ctrl+Z)">${I('<path d="M7 5L3 9l4 4M3 9h9a5 5 0 010 10H9"/>')}</button>` +
      `<button id="dRedo" title="Redo (⌘/Ctrl+Shift+Z)">${I('<path d="M13 5l4 4-4 4M17 9H8a5 5 0 000 10h3"/>')}</button>`;
    box.querySelectorAll("[data-tool]").forEach((b) => (b.onclick = () => setTool(b.dataset.tool === tool ? "cursor" : b.dataset.tool)));
    $("dMagnet").onclick = () => { magnet = !magnet; $("dMagnet").classList.toggle("on", magnet); localStorage.setItem("chart.magnet", magnet ? "1" : ""); };
    magnet = !!localStorage.getItem("chart.magnet"); $("dMagnet").classList.toggle("on", magnet);
    const toggleDrawings = () => { hideAll = !hideAll; $("dHide").classList.toggle("on", hideAll); selected = null; renderBar(); repaint(); };
    const clearDrawings = () => { if (list.length && confirm(`Remove all ${list.length} drawing(s) on ${state.symbol}?`)) { pushUndo(); list = []; selected = null; changed(); } };
    $("dHide").onclick = () => openMenu($("dHide"), [
      [hideAll ? "Show drawings" : "Hide drawings", toggleDrawings],
      [window.INDICATOR_CTL.hidden() ? "Show indicators" : "Hide indicators", () => window.INDICATOR_CTL.toggle()],
    ]);
    $("dClear").onclick = () => openMenu($("dClear"), [["Remove drawings", clearDrawings], ["Remove indicators", () => window.INDICATOR_CTL.removeAll()]]);
    $("dUndo").onclick = undo; $("dRedo").onclick = redo;

    // show a tool's name as soon as it is pointed at (the browser's own title tooltip is slow)
    const tip = document.createElement("div");
    tip.id = "toolTip"; tip.hidden = true; document.body.appendChild(tip);
    box.querySelectorAll("button").forEach((b) => {
      const name = b.title;
      b.setAttribute("aria-label", name); b.removeAttribute("title");
      b.onmouseenter = b.onfocus = () => {
        const r = b.getBoundingClientRect();
        tip.textContent = name; tip.style.left = `${r.right + 6}px`; tip.style.top = `${r.top + r.height / 2}px`; tip.hidden = false;
      };
      b.onmouseleave = b.onblur = () => { tip.hidden = true; };
    });

    const el = $("chart");
    el.addEventListener("mousedown", onDown, true);
    el.addEventListener("dblclick", onDbl, true);
    el.addEventListener("contextmenu", onContext, true);
    addEventListener("mousemove", onMove, true);
    addEventListener("mouseup", onUp, true);
    addEventListener("beforeunload", flush);
    addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(); });
    addEventListener("keydown", (e) => {
      if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName) || !$("dlgOverlay").hidden) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.code === "KeyZ") { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
      if (mod && e.code === "KeyY") { e.preventDefault(); return redo(); }
      if (e.key === "Escape") { if (draft || measured || tool !== "cursor") setTool("cursor"); else if (selected) { selected = null; renderBar(); repaint(); } return; }
      if ((e.key === "Delete" || e.key === "Backspace") && selected) { e.preventDefault(); return remove(); }
      if (e.altKey && !mod) { const t = TOOLS.find((x) => x.code === e.code); if (t) { e.preventDefault(); setTool(t.id); } }
    });
  }

  return {
    TOOLS, initToolbar, load, flush, undo, redo, setTool,
    attach(series) { prim = new Primitive(); series.attachPrimitive(prim); },
    repaint, count: () => list.length,
    // used by the Objects panel
    on(fn) { onChange = fn; },
    objects: () => list.map((d) => ({ id: d.id, type: d.type, hidden: !!d.hidden, locked: !!d.locked, selected: d.id === selected, points: d.points, text: d.style?.text || "" })),
    allHidden: () => hideAll,
    toggleAllHidden() { hideAll = !hideAll; $("dHide")?.classList.toggle("on", hideAll); selected = null; renderBar(); repaint(); },
    toggleHidden(id) { const d = list.find((x) => x.id === id); if (!d) return; pushUndo(); d.hidden = !d.hidden; if (d.hidden && selected === id) selected = null; changed(); },
    toggleLocked(id) { const d = list.find((x) => x.id === id); if (!d) return; pushUndo(); d.locked = !d.locked; changed(); },
    removeId: (id) => remove(id),
    clearAll() { if (list.length && confirm(`Remove all ${list.length} drawing(s) on ${state.symbol}?`)) { pushUndo(); list = []; selected = null; changed(); } },
    select(id) { const d = list.find((x) => x.id === id); if (!d) return; hideAll = false; $("dHide")?.classList.remove("on"); d.hidden = false; selected = id; renderBar(); repaint(); },
    _debug: () => ({ list, selected, tool, key }),
  };
})();
