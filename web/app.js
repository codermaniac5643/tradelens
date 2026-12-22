/* Chart UI. Every colour / size / band comes from /api/design (src/post_analysis/indicators.py),
   the same constants the printable matplotlib render uses. Do not hard-code design values here. */
"use strict";
const LW = LightweightCharts;
const $ = (id) => document.getElementById(id);

let D = null;            // design
let chart = null, S = {}; // chart + series
let P = null;            // current payload (the replay slice while replaying)
let PF = null;           // full payload of the current symbol
let COLOR_BY_IDX = [];
let TRADES = [];           // enriched trades from /api/trades
let MARKERS = [];          // [{idx, side, qty, price, tradeId}] for the current symbol/timeframe
let SELECTED = null;       // selected trade id (others are dimmed)
const state = { market: "stocks", symbol: "", tf: "D" };
const TF_NAME = { D: "Daily", W: "Weekly", M: "Monthly" };

// ---------- number formatting (ports of indicators.num / price_text / humanize_volume) ----------
const num = (v, sig = 6) => v === 0 ? "0" : Number(v).toLocaleString("en-US", { maximumSignificantDigits: sig, useGrouping: false });
const priceText = (v) => Math.abs(v) >= 1 ? Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : num(v, 4);
function humanize(v, kind) {
  const units = kind === "crypto" ? [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "k"]] : [[1e7, "Cr"], [1e5, "L"], [1e3, "k"]];
  for (const [d, s] of units) if (v >= d) return num(v / d, 3) + s;
  return num(v);
}
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmtDate = (t) => `${MON[+t.slice(5, 7) - 1]} ${t.slice(8, 10)}`;

// ---------- custom volume series: thin bars on a log scale, coloured like the price bars ----------
class VolumeRenderer {
  update(data, opts) { this.d = data; this.o = opts; }
  draw(target, conv) {
    target.useBitmapCoordinateSpace(({ context: c, horizontalPixelRatio: hr, verticalPixelRatio: vr, bitmapSize }) => {
      const { bars, barSpacing, visibleRange } = this.d;
      if (!bars.length || !visibleRange) return;
      const w = Math.max(1, Math.round((barSpacing * D.sizes.volumeBarWidth + 1.1) * hr));
      for (let i = visibleRange.from; i < visibleRange.to; i++) {
        const b = bars[i], v = b.originalData.volume;
        if (!(v > 0)) continue;
        const y = conv(v);
        if (y === null) continue;
        c.fillStyle = COLOR_BY_IDX[i] || D.colors.up;
        const top = Math.round(y * vr);
        c.fillRect(Math.round(b.x * hr - w / 2), top, w, bitmapSize.height - top);
      }
    });
  }
}
class VolumeView {
  constructor() { this._r = new VolumeRenderer(); }
  renderer() { return this._r; }
  update(data, opts) { this._r.update(data, opts); }
  priceValueBuilder(d) { return [d.volume || 0]; }
  isWhitespace(d) { return d.volume === undefined; }
  defaultOptions() { return { lastValueVisible: false, priceLineVisible: false }; }
}

// ---------- custom price bars: OHLC with a minimum on-screen thickness so they stay bold on white ----------
const BAR_MIN_PX = 1.8, BAR_MAX_PX = 3.6, BAR_WIDTH_FRAC = 0.42, TICK_FRAC = 0.5;
class OhlcRenderer {
  update(data, opts) { this.d = data; this.o = opts; }
  draw(target, conv) {
    target.useBitmapCoordinateSpace(({ context: c, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
      const { bars, barSpacing, visibleRange } = this.d;
      if (!bars.length || !visibleRange) return;
      const lw = Math.max(BAR_MIN_PX, Math.min(BAR_MAX_PX, barSpacing * BAR_WIDTH_FRAC)) * hr;
      const tick = Math.min(Math.max(barSpacing * TICK_FRAC, 2), 12) * hr;
      c.lineWidth = lw; c.lineCap = "butt";
      for (let i = visibleRange.from; i < visibleRange.to; i++) {
        const b = bars[i], d = b.originalData;
        const yh = conv(d.high), yl = conv(d.low), yo = conv(d.open), yc = conv(d.close);
        if (yh === null || yl === null) continue;
        const x = Math.round(b.x * hr), half = (Math.round(lw) % 2) / 2;
        c.strokeStyle = COLOR_BY_IDX[i] || D.colors.up;
        c.beginPath();
        c.moveTo(x + half, yh * vr); c.lineTo(x + half, yl * vr);
        c.moveTo(x - tick, Math.round(yo * vr) + half); c.lineTo(x, Math.round(yo * vr) + half);
        c.moveTo(x, Math.round(yc * vr) + half); c.lineTo(x + tick, Math.round(yc * vr) + half);
        c.stroke();
      }
    });
  }
}
class OhlcView {
  constructor() { this._r = new OhlcRenderer(); }
  renderer() { return this._r; }
  update(data, opts) { this._r.update(data, opts); }
  priceValueBuilder(d) { return [d.high, d.low, d.close]; }
  isWhitespace(d) { return d.close === undefined; }
  defaultOptions() { return { lastValueVisible: false, priceLineVisible: false }; }
}

// ---------- trade arrows: a primitive on the price series, so they show with every chart type ----------
class TradeArrows {
  constructor() {
    this._view = { zOrder: () => "normal", renderer: () => ({ draw: (t) => t.useBitmapCoordinateSpace((sc) => this.draw(sc)) }) };
  }
  attached({ requestUpdate }) { this._req = requestUpdate; }
  detached() { this._req = null; }
  updateAllViews() {}
  paneViews() { return [this._view]; }
  update() { this._req && this._req(); }
  draw({ context: c, horizontalPixelRatio: hr, verticalPixelRatio: vr }) {
    if (!P || !SET.show.trades || !MARKERS.length) return;
    const ts = chart.timeScale(), r = ts.getVisibleLogicalRange();
    if (!r) return;
    const size = D.sizes.arrow * 1.45 * hr;          // ARROW_SIZE is in points; ~1.45 px per point on screen
    const byBar = new Map();
    for (const m of MARKERS) (byBar.get(m.idx) || byBar.set(m.idx, []).get(m.idx)).push(m);
    for (const [idx, list] of byBar) {
      if (idx < r.from - 1 || idx > r.to + 1) continue;
      const xm = ts.logicalToCoordinate(idx), y0 = S.main.priceToCoordinate(P.low[idx] * 0.985);
      if (xm === null || y0 === null) continue;
      const x = Math.round(xm * hr);
      ["buy", "sell"].forEach((side) => {
        const group = list.filter((m) => m.side === side);
        if (!group.length) return;
        const dim = SELECTED !== null && !group.some((m) => m.tradeId === SELECTED);
        const y = y0 * vr + size * 0.15 + (side === "sell" && list.some((m) => m.side === "buy") ? size * 1.25 : 0);
        c.globalAlpha = dim ? 0.25 : 1;
        c.fillStyle = side === "buy" ? D.colors.buy : D.colors.sell;
        c.beginPath(); c.moveTo(x, y); c.lineTo(x - size / 2, y + size * 0.9); c.lineTo(x + size / 2, y + size * 0.9); c.closePath(); c.fill();
        c.globalAlpha = 1;
      });
    }
  }
}

// ---------- chart construction (driven by SET + STUDIES; defaults = the frozen design) ----------
let TRADE_PRIM = null, PANE = {}, STUDY_SERIES = {}, STUDY_OUT = {};
const VOL_AVG55_COLOR = "#f08a00"; // the colour of the 55 price average
const fmtStudy = (v) => (Math.abs(v) >= 1e5 ? humanize(Math.abs(v), P ? P.kind : "stock").replace(/^/, v < 0 ? "-" : "") : Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(2));

function buildChart() {
  const keep = chart && P ? chart.timeScale().getVisibleLogicalRange() : null;
  if (chart) { chart.remove(); chart = null; }
  const c = D.colors, th = themeColors();
  document.body.classList.toggle("dark", SET.theme === "dark");
  if ($("ctype")) $("ctype").value = SET.chartType;
  const mode = { log: LW.PriceScaleMode.Logarithmic, linear: LW.PriceScaleMode.Normal, percent: LW.PriceScaleMode.Percentage }[SET.scale];
  const gridLine = { visible: SET.grid, color: th.grid, style: LW.LineStyle.Dotted };
  chart = LW.createChart($("chart"), {
    autoSize: true,
    layout: { background: { color: th.bg }, textColor: th.text, fontSize: 11,
              panes: { separatorColor: th.axis, separatorHoverColor: th.axis, enableResize: true } },
    grid: { vertLines: gridLine, horzLines: gridLine },
    rightPriceScale: { borderColor: th.axis, mode },
    timeScale: { borderColor: th.axis, rightOffset: SET.rightOffset, tickMarkFormatter: (t) => fmtDate(typeof t === "string" ? t : "") || "" },
    crosshair: { mode: SET.crosshair === "magnet" ? LW.CrosshairMode.Magnet : LW.CrosshairMode.Normal },
  });
  S = {}; STUDY_SERIES = {}; PANE = {};
  // The matplotlib render zooms the price axis to [lowest low x0.8, highest high x1.06] of the window
  const priceRange = (orig) => {
    if (!SET.fixedWindow) return orig();
    const r = chart.timeScale().getVisibleLogicalRange();
    if (!r || !P) return null;
    const a = Math.max(0, Math.floor(r.from)), b = Math.min(P.time.length - 1, Math.ceil(r.to));
    let lo = Infinity, hi = -Infinity;
    for (let i = a; i <= b; i++) { lo = Math.min(lo, P.low[i]); hi = Math.max(hi, P.high[i]); }
    return isFinite(lo) ? { priceRange: { minValue: lo * 0.8, maxValue: hi * 1.06 } } : null;
  };
  const main = { autoscaleInfoProvider: priceRange, priceFormat: { type: "custom", formatter: (v) => num(v), minMove: 0.01 },
                 lastValueVisible: false, priceLineVisible: false };
  switch (SET.chartType) {
    case "candles": case "heikin":
      S.main = chart.addSeries(LW.CandlestickSeries, { ...main, upColor: c.up, downColor: c.down, borderUpColor: c.up, borderDownColor: c.down,
                                                       wickUpColor: c.up, wickDownColor: c.down }, 0); break;
    case "line": S.main = chart.addSeries(LW.LineSeries, { ...main, color: c.up, lineWidth: 2, crosshairMarkerVisible: false }, 0); break;
    case "area": S.main = chart.addSeries(LW.AreaSeries, { ...main, lineColor: c.up, topColor: c.up + "40", bottomColor: c.up + "05", lineWidth: 2,
                                                          crosshairMarkerVisible: false }, 0); break;
    default: S.main = chart.addCustomSeries(new OhlcView(), main, 0);
  }
  S.bars = S.main;
  // Benchmark (top band) and RS (bottom band): own hidden log scales, like the inset axes in the JPG
  const overlay = (id, color, width, band) => {
    const s = chart.addSeries(LW.LineSeries, {
      priceScaleId: id, color, lineWidth: width, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
    }, 0);
    chart.priceScale(id, 0).applyOptions({ visible: false, mode: LW.PriceScaleMode.Logarithmic,
      scaleMargins: { top: 1 - band[1], bottom: band[0] } });
    return s;
  };
  const lineOpts = (color, width, extra = {}) => ({ color, lineWidth: width, lastValueVisible: false, priceLineVisible: false,
                                                     crosshairMarkerVisible: false, ...extra });
  for (const s of STUDIES) {
    if (!s.on) continue;
    const T = STUDY_TYPES[s.type];
    if (s.type === "benchmark") S.bench = overlay("bench", c.benchmark, Math.max(1, Math.round(D.sizes.benchLineWidth)), D.bands.benchmark);
    else if (s.type === "rs") S.rs = overlay("rs", c.rs, Math.max(1, Math.round(D.sizes.rsLineWidth)), D.bands.rs);
    else if (T.pane === "price")
      STUDY_SERIES[s.id] = T.plots.map((p) => chart.addSeries(LW.LineSeries, lineOpts(s.colors[p.key], s.width, {
        autoscaleInfoProvider: () => null, ...(p.style === "dots" ? { lineType: LW.LineType.WithSteps, lineWidth: Math.max(2, s.width) } : {}) }), 0));
  }
  const tag = (pane, fmt) => chart.addSeries(LW.LineSeries, { color: th.tag, lineVisible: false, lastValueVisible: true,
    priceLineVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null, ...(fmt ? { priceFormat: fmt } : {}) }, pane);
  S.priceTag = tag(0);

  let pane = 1;
  const vol = STUDIES.find((s) => s.type === "volume" && s.on);
  if (vol) {
    PANE.volume = pane;
    const volFmt = { type: "custom", formatter: (v) => humanize(v, P ? P.kind : "stock"), minMove: 1 };
    S.vol = chart.addCustomSeries(new VolumeView(), {
      priceFormat: volFmt,
      autoscaleInfoProvider: () => {
        const r = chart.timeScale().getVisibleLogicalRange();
        if (!r || !P) return null;
        const a = Math.max(0, Math.floor(r.from)), b = Math.min(P.time.length - 1, Math.ceil(r.to));
        let lo = Infinity, hi = 0;
        for (let i = a; i <= b; i++) { const v = P.volume[i]; if (v > 0) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }
        return isFinite(lo) ? { priceRange: { minValue: Math.max(lo * 0.6, 1), maxValue: hi * 1.3 } } : null;
      },
    }, pane);
    if (vol.inputs.avg55) S.volAvg55 = chart.addSeries(LW.LineSeries, lineOpts(VOL_AVG55_COLOR, 1, { autoscaleInfoProvider: () => null, priceFormat: volFmt }), pane);
    S.volTag = tag(pane, volFmt);
    chart.priceScale("right", pane).applyOptions({ mode: LW.PriceScaleMode.Logarithmic, borderColor: th.axis });
    pane++;
  }
  const studyFmt = { type: "custom", formatter: (v) => fmtStudy(v), minMove: 0.01 };
  for (const s of STUDIES) {
    const T = STUDY_TYPES[s.type];
    if (!s.on || T.pane !== "own") continue;
    PANE[s.id] = pane;
    STUDY_SERIES[s.id] = T.plots.map((p, k) => {
      const range = k === 0 && T.range ? { autoscaleInfoProvider: () => ({ priceRange: { minValue: T.range[0], maxValue: T.range[1] } }) } : {};
      return p.style === "hist"
        ? chart.addSeries(LW.HistogramSeries, { color: s.colors[p.key], priceLineVisible: false, lastValueVisible: false, priceFormat: studyFmt, ...range }, pane)
        : chart.addSeries(LW.LineSeries, lineOpts(s.colors[p.key], s.width, { priceFormat: studyFmt, lastValueVisible: true, ...range }), pane);
    });
    for (const lv of s.levels || [])
      STUDY_SERIES[s.id][0].createPriceLine({ price: lv, color: th.muted, lineStyle: LW.LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false });
    chart.priceScale("right", pane).applyOptions({ mode: LW.PriceScaleMode.Normal, borderColor: th.axis, scaleMargins: { top: 0.12, bottom: 0.08 } });
    pane++;
  }
  const panes = chart.panes();
  panes[0].setStretchFactor(3.2 + Math.max(0, panes.length - 2) * 0.8);   // keep the price pane dominant as oscillators are added
  for (let k = 1; k < panes.length; k++) panes[k].setStretchFactor(1);

  TRADE_PRIM = new TradeArrows();
  S.main.attachPrimitive(TRADE_PRIM);
  DRAW.attach(S.main);
  chart.timeScale().subscribeVisibleLogicalRangeChange(updateHeader);
  chart.subscribeCrosshairMove(onCrosshair);
  chart.subscribeClick(onChartClick);
  if (keep && P) { applyData(); chart.timeScale().setVisibleLogicalRange(keep); }
}

// ---------- data -> series ----------
const series = (arr) => P.time.map((t, i) => ({ time: t, value: arr[i] })).filter((p) => p.value !== null && p.value !== undefined);

function placeLog() {
  $("logp").hidden = !(SET.show.logLabels && SET.scale === "log");
  const vp = PANE.volume !== undefined && chart.panes()[PANE.volume];
  const el = vp && vp.getHTMLElement();
  $("logv").hidden = !(el && SET.show.logLabels);
  if (el) $("logv").style.top = (el.getBoundingClientRect().top - $("chartwrap").getBoundingClientRect().top + 4) + "px";
  renderPaneLegends(LAST_HOVER);
}

// Daily: the leg's own bar (or the last bar before it). Weekly/monthly: the bar that contains the date.
function barIndexFor(date) {
  const t = P.time; let lo = 0, hi = t.length - 1, ans = -1;
  if (P.tf === "D") { while (lo <= hi) { const m = (lo + hi) >> 1; if (t[m] <= date) { ans = m; lo = m + 1; } else hi = m - 1; } return ans; }
  while (lo <= hi) { const m = (lo + hi) >> 1; if (t[m] >= date) { ans = m; hi = m - 1; } else lo = m + 1; }
  return ans;
}
function placeMarkers() {
  MARKERS = [];
  if (!P) return;
  const end = P.time[P.time.length - 1];
  for (const tr of TRADES.filter((x) => x.ticker === P.symbol && x.market === P.market))
    for (const m of tr.markers) {
      if (m.hidden) continue;
      if (REPLAY.on && m.date > end) continue;          // replay: a trade appears only once its bar is revealed
      const idx = barIndexFor(m.date);
      if (idx >= 0) MARKERS.push({ idx, side: m.side, qty: m.qty, price: m.price, tradeId: tr.id, fut: tr.is_fut });
    }
  TRADE_PRIM && TRADE_PRIM.update();
}

function mainBars() {
  const up = (i) => P.open[i] < P.close[i];
  switch (SET.chartType) {
    case "heikin": {
      const h = TA.heikinAshi(P);
      return P.time.map((t, i) => ({ time: t, open: h.open[i], high: h.high[i], low: h.low[i], close: h.close[i] }));
    }
    case "line": case "area": return P.time.map((t, i) => ({ time: t, value: P.close[i] }));
    default: return P.time.map((t, i) => ({ time: t, open: P.open[i], high: P.high[i], low: P.low[i], close: P.close[i],
                                            color: up(i) ? D.colors.up : D.colors.down }));
  }
}

// Push P (the full payload, or the replay slice) into every series. Keeps the visible range.
function applyData() {
  const n0 = P.time.length;
  const up = (i) => P.open[i] < P.close[i];
  COLOR_BY_IDX = P.time.map((t, i) => (up(i) ? D.colors.up : D.colors.down));
  S.main.setData(mainBars());
  S.priceTag.setData([{ time: P.time[n0 - 1], value: P.close[n0 - 1] }]);
  STUDY_OUT = {};
  for (const s of STUDIES) {
    const ser = STUDY_SERIES[s.id];
    if (!ser) continue;
    const T = STUDY_TYPES[s.type], out = T.compute(P, s.inputs);
    STUDY_OUT[s.id] = out;
    T.plots.forEach((p, k) => ser[k].setData(p.style === "hist"
      ? P.time.map((t, i) => (TA.isNum(out[p.key][i]) ? { time: t, value: out[p.key][i], color: out[p.key][i] >= 0 ? s.colors[p.key] : "#ef5350" } : { time: t }))
      : P.time.map((t, i) => (TA.isNum(out[p.key][i]) ? { time: t, value: out[p.key][i] } : { time: t }))));
  }
  if (S.vol) {
    S.vol.setData(P.time.map((t, i) => ({ time: t, volume: P.volume[i], color: up(i) ? D.colors.up : D.colors.down })));
    P.volAvg55 = TA.sma(P.volume, 55);
    S.volAvg55 && S.volAvg55.setData(series(P.volAvg55));
    S.volTag.setData([{ time: P.time[n0 - 1], value: S.volAvg55 && P.volAvg55[n0 - 1] != null ? P.volAvg55[n0 - 1] : P.volume[n0 - 1] }]);
  }
  const b = P.benchmark;
  S.bench && S.bench.setData(b ? series(b.smooth) : []);
  S.rs && S.rs.setData(b ? series(b.rs) : []);
  placeMarkers();
  updateHeader();
  placeLog();
  renderHoverBar();
  updateLegendValues(LAST_HOVER);
}
// Re-fit the price axis to the bars now in view. Without this, a price axis the user dragged (or the previous
// symbol's range) stays in force and the new stock's bars sit off-screen above or below.
function fitPrice() {
  const go = () => { try { for (let i = 0; i < chart.panes().length; i++) chart.priceScale("right", i).applyOptions({ autoScale: true }); } catch (e) { /* pane gone */ } };
  go(); requestAnimationFrame(go);
}
const showRange = (r) => { chart.timeScale().setVisibleLogicalRange(r); fitPrice(); };
function setData() {
  applyData();
  const n = P.time.length;
  showRange({ from: Math.max(0, n - 520), to: n + 3 });
}
// Rebuild the chart after a settings / indicator change, keeping the window.
const applyLayout = () => document.body.classList.toggle("notrades", !SET.show.tradePanel);
function rebuild() { applyLayout(); buildChart(); if (P && !chart.timeScale().getVisibleLogicalRange()) setData(); if (typeof OBJ !== "undefined") OBJ.render(); renderHoverBar(); }

// ---------- legends ----------
const ctl = (s) => `<em class="ctl"><b data-act="eye" data-id="${s.id}" title="${s.on ? "Hide" : "Show"}">${s.on ? "◉" : "○"}</b>` +
  (STUDY_TYPES[s.type].inputs.length || STUDY_TYPES[s.type].plots.length ? `<b data-act="gear" data-id="${s.id}" title="Settings">⚙</b>` : "") +
  `<b data-act="del" data-id="${s.id}" title="Remove">×</b></em>`;
function buildLegend(a, b) {
  const box = $("legend");
  box.hidden = !SET.show.legend;
  if (!SET.show.legend) return;
  const items = [];
  for (const s of STUDIES) {
    const T = STUDY_TYPES[s.type];
    if (T.pane !== "price") continue;
    const off = s.on ? "" : "off";
    if (s.type === "benchmark") {
      const bm = P.benchmark;
      if (!bm) continue;
      const raw = bm.raw.slice(a, b + 1).filter((v) => v !== null);
      let txt = bm.name;
      if (raw.length) { const b0 = raw[0], b1 = raw[raw.length - 1], pct = (b1 / b0 - 1) * 100; txt = `${bm.name} ${priceText(b0)} → ${priceText(b1)} (${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%)`; }
      items.push(`<span class="${off}"><i style="border-color:${D.colors.benchmark}"></i>${txt}${ctl(s)}</span>`);
    } else if (s.type === "rs") {
      if (P.benchmark) items.push(`<span class="${off}"><i style="border-color:${D.colors.rs}"></i>Relative Strength${ctl(s)}</span>`);
    } else items.push(`<span class="${off}" data-sid="${esc(s.id)}"><i style="border-color:${s.colors[T.plots[0].key]}"></i>${esc(studyLabel(s))}<em class="lv"></em>${ctl(s)}</span>`);
  }
  box.innerHTML = items.join("");
  updateLegendValues(LAST_HOVER);
}
let LAST_HOVER = null;
function renderPaneLegends(i = null) {
  const box = $("panelegends");
  if (!chart || !P) return;
  const panes = chart.panes(), top0 = $("chartwrap").getBoundingClientRect().top, n = P.time.length;
  const idx = i === null || i >= n ? n - 1 : i;
  let html = "";
  for (const s of STUDIES) {
    const pi = PANE[s.id], el = pi !== undefined && panes[pi] && panes[pi].getHTMLElement();
    if (!el) continue;
    const out = STUDY_OUT[s.id] || {};
    const vals = STUDY_TYPES[s.type].plots.map((p) => {
      const v = out[p.key] ? out[p.key][idx] : null;
      return `<span style="color:${s.colors[p.key]}">${TA.isNum(v) ? fmtStudy(v) : "–"}</span>`;
    }).join(" ");
    html += `<div class="plegend" style="top:${el.getBoundingClientRect().top - top0 + 3}px">${esc(studyLabel(s))} ${vals}${ctl(s)}</div>`;
  }
  // the volume pane gets the same hover controls (hide / settings / remove) as the other panes
  const vol = STUDIES.find((s) => s.type === "volume" && s.on);
  const volEl = vol && panes[PANE.volume] && panes[PANE.volume].getHTMLElement();
  if (volEl) {
    const avg = (on, arr, color) => (on && arr && TA.isNum(arr[idx]) ? ` <span style="color:${color}">${humanize(arr[idx], P.kind)}</span>` : "");
    html += `<div class="plegend" style="top:${volEl.getBoundingClientRect().top - top0 + 3}px">Volume ${humanize(P.volume[idx], P.kind)}` +
      `${avg(vol.inputs.avg55, P.volAvg55, VOL_AVG55_COLOR)}${ctl(vol)}</div>`;
  }
  box.innerHTML = html;
}

// ---------- header (same fields and layout as the JPG) ----------
function updateHeader() {
  if (!P) return;
  placeLog();
  $("header").hidden = !SET.show.header;
  const s = P.stats, c = D.colors, th = themeColors(), up = s.change >= 0, col = up ? c.up : c.down;
  const r = chart.timeScale().getVisibleLogicalRange();
  const n = P.time.length;
  const a = r ? Math.max(0, Math.floor(r.from)) : 0, b = r ? Math.min(n - 1, Math.ceil(r.to)) : n - 1;
  let hi = -Infinity, lo = Infinity;
  for (let i = a; i <= b; i++) { hi = Math.max(hi, P.high[i]); lo = Math.min(lo, P.low[i]); }
  buildLegend(a, b);
  const oh = (s.last / hi - 1) * 100, ol = (s.last / lo - 1) * 100;
  const sign = (v) => (v >= 0 ? "+" : "") + v.toFixed(2);
  const t = (cls, style, html) => `<div class="abs" style="${style}">${html}</div>`;
  $("header").innerHTML =
    t("", "left:0;top:4px;font-size:15px;font-weight:700", P.symbol + (REPLAY.on ? ' <span class="rpl">REPLAY</span>' : "")) +
    t("", `left:0;top:26px;font-size:10px;color:${th.muted}`, TF_NAME[P.tf] + (REPLAY.on ? " · " + P.time[n - 1] : "")) +
    [["50-Day Avg Volume", humanize(s.avgVolume, P.kind), th.fg],
     ["Off 52-Week High", sign(s.offHigh) + " %", s.offHigh < 0 ? c.down : th.fg],
     ["52-Week Hi-Lo", `${priceText(s.yearHigh)} - ${priceText(s.yearLow)}`, th.fg]]
      .map(([k, v, vc], i) => t("", `left:40%;top:${2 + i * 14}px;font-size:10px;font-weight:700;width:12em`, k) +
        t("", `left:40%;top:${2 + i * 14}px;font-size:10px;width:21%;text-align:right;color:${vc}`, v)).join("") +
    t("", `left:67%;top:2px;font-size:10px;font-weight:700;color:${c.down}`, `OH ${sign(oh)}%`) +
    t("", `left:67%;top:16px;font-size:10px;font-weight:700;color:${c.down}`, `OL ${sign(ol)}%`) +
    t("", "right:9%;top:6px;font-size:15px;font-weight:700", priceText(s.last)) +
    t("", `right:0;top:3px;font-size:12px;font-weight:700;color:${col}`, (up ? "+" : "-") + priceText(Math.abs(s.change))) +
    t("", `right:0;top:20px;font-size:12px;font-weight:700;color:${col}`, sign(s.changePct) + "%");
}

// ---------- crosshair tooltip ----------
// Value of an overlay indicator on bar i, shown inside its legend chip (latest bar when i is null).
function studyValue(s, i) {
  const T = STUDY_TYPES[s.type], out = STUDY_OUT[s.id];
  if (!out || !P) return "";
  const f = (v) => v === null || v === undefined || Number.isNaN(v) ? "–" : priceText(v);
  if (s.type === "ma") { const v = out.ma[i]; return `<b>${f(v)}</b>${v ? ` <small>${((P.close[i] / v - 1) * 100).toFixed(1)}%</small>` : ""}`; }
  return T.plots.map((pl) => `<b style="color:${s.colors[pl.key]}">${f(out[pl.key][i])}</b>`).join(" ");
}
function updateLegendValues(i = null) {
  if (!P) return;
  const k = i === null || i < 0 || i >= P.time.length ? P.time.length - 1 : i;
  document.querySelectorAll("#legend [data-sid]").forEach((el) => {
    const s = STUDIES.find((x) => x.id === el.dataset.sid);
    const v = el.querySelector(".lv");
    if (s && v) v.innerHTML = SET.show.tooltip ? studyValue(s, k) : "";
  });
}
// The hover readout for bar i, as pieces (date, OHLC, volume, one entry per overlay indicator, trade legs).
function hoverParts(i) {
  const prev = i > 0 ? P.close[i - 1] : P.open[i], chg = P.close[i] - prev;
  const col = P.open[i] < P.close[i] ? D.colors.up : D.colors.down;
  const f = (v) => v === null || v === undefined ? "–" : priceText(v);
  const legs = MARKERS.filter((m) => m.idx === i).map((m) => `<span style="color:${m.side === 'buy' ? D.colors.buy : D.colors.sell}"><b>${m.side.toUpperCase()}</b> ${num(m.qty, 6)} @ ${priceText(m.price)}${m.fut ? ' (FUT)' : ''}</span>`);
  const rows = STUDIES.filter((s) => STUDY_OUT[s.id] && STUDY_TYPES[s.type].pane === "price").map((s) => {
    const T = STUDY_TYPES[s.type], out = STUDY_OUT[s.id];
    if (s.type === "ma") {
      const v = out.ma[i];
      return `<span style="color:${s.colors.ma}">${esc(studyLabel(s))}: <b>${f(v)}</b>${v ? ` (${((P.close[i] / v - 1) * 100).toFixed(1)}%)` : ""}</span>`;
    }
    return `<span>${esc(studyLabel(s))}: ${T.plots.map((pl) => `<b style="color:${s.colors[pl.key]}">${f(out[pl.key][i])}</b>`).join(" ")}</span>`;
  });
  return {
    date: P.time[i],
    ohlc: `<span class="kv">O <b>${f(P.open[i])}</b></span><span class="kv">H <b>${f(P.high[i])}</b></span><span class="kv">L <b>${f(P.low[i])}</b></span><span class="kv">C <b style="color:${col}">${f(P.close[i])}</b></span><span class="kv" style="color:${col}">${chg >= 0 ? "+" : ""}${(chg / prev * 100).toFixed(2)}%</span>`,
    vol: `Vol <b>${humanize(P.volume[i], P.kind)}</b>${P.volAvg[i] ? ` (${(P.volume[i] / P.volAvg[i] * 100).toFixed(0)}% of avg)` : ""}`,
    rows, legs,
  };
}
// "Header" mode: the same readout as a slim strip under the header; shows the latest bar when the mouse is off the chart.
function renderHoverBar(i = null) {
  const bar = $("hoverbar");
  if (!bar) return;
  const on = P && SET.show.tooltip && SET.tipPos === "header";
  bar.hidden = !on;
  if (!on) return;
  const k = i === null || i < 0 || i >= P.time.length ? P.time.length - 1 : i;
  const h = hoverParts(k);
  bar.innerHTML = `<b>${h.date}</b><span>${h.ohlc}</span><span>${h.vol}</span>${h.legs.join("")}`;   // indicator values sit in the legend chips
}
function onCrosshair(p) {
  const tip = $("tip");
  const i = P && p.time ? P.time.indexOf(p.time) : -1;
  if (i !== LAST_HOVER) { LAST_HOVER = i < 0 ? null : i; renderPaneLegends(LAST_HOVER); updateLegendValues(LAST_HOVER); }
  const pos = SET.tipPos || "tr";
  if (pos === "header") { tip.hidden = true; renderHoverBar(P && p.time && p.point && p.point.x >= 0 ? i : null); return; }
  if (!P || !p.time || !p.point || p.point.x < 0 || i < 0 || !SET.show.tooltip) { tip.hidden = true; return; }
  const h = hoverParts(i);
  tip.innerHTML = `<b>${h.date}</b><br>${h.ohlc}<br>${h.vol}${h.rows.map((r) => `<div>${r}</div>`).join("")}${h.legs.map((r) => `<div>${r}</div>`).join("")}`;
  tip.hidden = false;
  const w = $("chartwrap").clientWidth;
  tip.style.right = tip.style.bottom = "auto";
  if (pos === "follow") { tip.style.left = Math.min(p.point.x + 16, w - tip.offsetWidth - 70) + "px"; tip.style.top = "26px"; return; }
  // docked in a corner so it never covers the bars under the cursor
  const bottom = pos[0] === "b", right = pos[1] === "r";
  tip.style.left = right ? Math.max(4, w - tip.offsetWidth - 70) + "px" : "10px";
  tip.style.top = bottom ? Math.max(4, $("chartwrap").clientHeight - tip.offsetHeight - 40) + "px" : "34px";
}

// ---------- loading ----------
async function api(path) {
  const r = await fetch(path);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
  return r.json();
}
let loadSeq = 0;
async function load() {
  if (!state.symbol) return;
  const mine = ++loadSeq, want = `${state.market}/${state.symbol}/${state.tf}`;
  $("status").textContent = `loading ${state.symbol}…`;
  $("chartwrap").style.opacity = "0.55";
  try {
    const data = await api(`/api/bars/${state.market}/${encodeURIComponent(state.symbol)}?tf=${state.tf}`);
    if (mine !== loadSeq) return;                 // a newer click already replaced this request
    const sameView = PF && PF.market === data.market && PF.symbol === data.symbol && PF.tf === data.tf;
    if (REPLAY.on && !sameView) exitReplay(false);
    PF = data;
    P = REPLAY.on ? sliceP(PF, REPLAY.idx) : PF;
    if (sameView) applyData(); else setData();
    DRAW.load(P.market, P.symbol);
    renderTrades();
    $("status").textContent = `data to ${P.lastDate} · ${P.time.length} ${TF_NAME[state.tf].toLowerCase()} bars`;
    localStorage.setItem("chart.state", JSON.stringify(state));
  } catch (e) {
    if (mine !== loadSeq) return;
    console.error("load failed", want, e);
    $("status").textContent = `could not load ${state.symbol}: ${e.message || e}`;
    toast(`Could not load ${state.symbol}: ${e.message || e}`, 9000);
  } finally {
    if (mine === loadSeq) $("chartwrap").style.opacity = "";
  }
}
const KNOWN_FALLBACK = { stocks: "ETERNAL", crypto: "BTCUSDT" };

// Central way to show a symbol (search, watchlist, chips, trade rows all use it)
async function openSymbol(market, symbol, { remember = true } = {}) {
  closeStarMenu();
  state.market = market; state.symbol = symbol; SELECTED = null;
  $("symbol").value = symbol;
  $("mkt").textContent = market === "crypto" ? "crypto" : "NSE";
  if (remember) pushRecent(market, symbol);
  await load();
  renderSide(); updateStar();
}

// ---------- search with suggestions ----------
const recent = () => JSON.parse(localStorage.getItem("chart.recent") || "[]");
function pushRecent(market, symbol) {
  const r = [{ market, symbol }, ...recent().filter((x) => !(x.market === market && x.symbol === symbol))].slice(0, 8);
  localStorage.setItem("chart.recent", JSON.stringify(r));
}
let sugItems = [], sugIdx = -1, sugTimer = null;
function showSuggest(items, head) {
  sugItems = items; sugIdx = items.length ? 0 : -1;
  const box = $("suggest");
  box.hidden = false;
  box.innerHTML = (head ? `<div class="head">${head}</div>` : "") +
    (items.length ? items.map((s, k) => `<div data-k="${k}" class="${k === sugIdx ? "act" : ""}"><span>${esc(s.symbol)}</span><small>${s.market === "crypto" ? "crypto" : "NSE"}${s.last ? " · " + s.last : ""}</small></div>`).join("") : '<div class="head">no match</div>');
  box.querySelectorAll("div[data-k]").forEach((d) => (d.onmousedown = (e) => { e.preventDefault(); chooseSuggest(+d.dataset.k); }));
}
function chooseSuggest(k) {
  const s = sugItems[k];
  if (!s) return;
  $("suggest").hidden = true; $("symbol").blur();
  openSymbol(s.market, s.symbol);
}
function moveSuggest(d) {
  if (!sugItems.length) return;
  sugIdx = (sugIdx + d + sugItems.length) % sugItems.length;
  [...$("suggest").querySelectorAll("div[data-k]")].forEach((el, k) => el.classList.toggle("act", k === sugIdx));
  $("suggest").querySelector("div.act")?.scrollIntoView({ block: "nearest" });
}
function initSearch() {
  const input = $("symbol");
  input.onfocus = () => { input.select(); if (!input.value || input.value === state.symbol) showSuggest(recent(), recent().length ? "Recent" : ""); };
  input.oninput = () => {
    clearTimeout(sugTimer);
    const q = input.value.trim();
    if (!q) return showSuggest(recent(), "Recent");
    sugTimer = setTimeout(async () => { try { if (input.value.trim() === q) showSuggest(await api(`/api/search?q=${encodeURIComponent(q)}&limit=15`)); } catch (e) { $("status").textContent = String(e.message || e); } }, 120);
  };
  input.onkeydown = (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); moveSuggest(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); moveSuggest(-1); }
    else if (e.key === "Enter") { e.preventDefault(); chooseSuggest(Math.max(sugIdx, 0)); }
    else if (e.key === "Escape") { $("suggest").hidden = true; input.value = state.symbol; input.blur(); }
  };
  input.onblur = () => { $("suggest").hidden = true; input.value = state.symbol; };
}

// ---------- watchlists ----------
const TRADED = "Traded (auto)";
const isAuto = (n) => n === TRADED;
let WL = { lists: {} }, listName = localStorage.getItem("chart.list") || TRADED;

async function loadWatchlists() {
  try { WL = await api("/api/watchlists"); } catch (e) { WL = { lists: { "My list": [] } }; }
  if (!isAuto(listName) && !WL.lists[listName]) listName = TRADED;
  renderSide();
}
async function saveWatchlists() {
  const r = await fetch("/api/watchlists", { method: "PUT", body: JSON.stringify(WL) });
  const data = await r.json();
  if (!r.ok) return toast("Could not save watchlist: " + (data.detail || r.statusText));
  WL = data;
}
function tradedItems() {
  const seen = new Map();
  for (const t of TRADES) if (t.ticker) { const k = t.market + "|" + t.ticker; seen.set(k, { market: t.market, symbol: t.ticker, open: (seen.get(k)?.open) || t.is_open }); }
  return [...seen.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
}
const currentItems = () => (listName === TRADED ? tradedItems() : WL.lists[listName] || []);
const hasSymbol = (name) => (WL.lists[name] || []).some((i) => i.market === state.market && i.symbol === state.symbol);
const inList = () => Object.keys(WL.lists).some(hasSymbol);

function renderSide() {
  const sel = $("listSel");
  sel.innerHTML = [TRADED, ...Object.keys(WL.lists)].map((n) => `<option ${n === listName ? "selected" : ""}>${esc(n)}</option>`).join("");
  const auto = isAuto(listName);
  $("listRename").classList.toggle("off", auto);
  const items = currentItems();
  const empty = auto ? "Import trades to fill this list." : "Empty. Search a symbol and press ☆ to add it.";
  $("listItems").innerHTML = (items.length ? items.map((i, k) =>
    `<div data-k="${k}" class="${i.market === state.market && i.symbol === state.symbol ? "cur" : ""}"><span class="sym">${i.open ? '<span class="dot" title="open position">●</span>' : ""}${esc(i.symbol)}${i.market === "crypto" ? " <small>crypto</small>" : ""}</span>${auto ? "" : '<span class="x" title="remove">×</span>'}</div>`).join("")
    : `<span class="empty">${empty}</span>`);
  $("listItems").querySelectorAll("div[data-k]").forEach((d) => {
    const it = items[+d.dataset.k];
    d.onclick = (e) => {
      const go = e.target.classList.contains("x") ? removeFromList(it) : openSymbol(it.market, it.symbol);
      Promise.resolve(go).catch((err) => { console.error(err); toast(`Could not open ${it.symbol}: ${err.message || err}`, 9000); });
    };
  });
  updateStar();
}
function updateStar() { const on = inList(); $("starBtn").textContent = on ? "★" : "☆"; $("starBtn").classList.toggle("on", on); }
async function removeFromList(it) {
  WL.lists[listName] = WL.lists[listName].filter((x) => !(x.market === it.market && x.symbol === it.symbol));
  await saveWatchlists(); renderSide();
}
// ☆ lists every watchlist: tick the ones this symbol belongs in
function toggleStar(e) {
  e?.stopPropagation();
  if ($("starMenu")) return closeStarMenu();
  const m = document.createElement("div"); m.id = "starMenu";
  const r = $("starBtn").getBoundingClientRect();
  m.style.cssText = `left:${Math.max(4, Math.min(r.left, innerWidth - 230))}px;top:${r.bottom + 4}px`;
  document.body.appendChild(m);
  fillStarMenu(m);
  m.onclick = async (ev) => {
    ev.stopPropagation();
    const b = ev.target.closest("button"); if (!b) return;
    let name = b.dataset.list;
    if (b.dataset.new) {
      name = (prompt("Name of the new watchlist:") || "").trim().slice(0, 40);
      if (!name || isAuto(name) || WL.lists[name]) return name && toast("That name is taken");
      WL.lists[name] = [];
    }
    const symbol = state.symbol, market = state.market, had = hasSymbol(name);
    WL.lists[name] = had ? WL.lists[name].filter((x) => !(x.market === market && x.symbol === symbol)) : [...WL.lists[name], { market, symbol }];
    await saveWatchlists(); renderSide(); fillStarMenu(m);
    toast(`${symbol} ${had ? "removed from" : "added to"} “${name}”`, 2500);
  };
  document.addEventListener("click", closeStarMenu);
  document.addEventListener("keydown", starMenuKey, true);
}
function fillStarMenu(m) {
  m.innerHTML = `<div class="head">Add ${esc(state.symbol)} to</div>`
    + Object.keys(WL.lists).map((n) => `<button data-list="${esc(n)}" aria-pressed="${hasSymbol(n)}"><span>${hasSymbol(n) ? "✓" : ""}</span>${esc(n)}</button>`).join("")
    + `<button data-new="1"><span>+</span>New watchlist…</button>`;
}
function starMenuKey(e) { if (e.key === "Escape") { e.stopPropagation(); closeStarMenu(); } }
function closeStarMenu() {
  $("starMenu")?.remove();
  document.removeEventListener("click", closeStarMenu);
  document.removeEventListener("keydown", starMenuKey, true);
}
function stepSymbol(d) {
  const items = currentItems();
  if (!items.length) return toast("The selected list is empty", 2500);
  const k = items.findIndex((i) => i.market === state.market && i.symbol === state.symbol);
  const n = items[(k + d + items.length) % items.length];
  openSymbol(n.market, n.symbol);
}
function initWatchlists() {
  $("listSel").onchange = (e) => { listName = e.target.value; localStorage.setItem("chart.list", listName); renderSide(); };
  $("starBtn").onclick = toggleStar;
  $("prevBtn").onclick = () => stepSymbol(-1);
  $("nextBtn").onclick = () => stepSymbol(1);
  $("listNew").onclick = async () => {
    const name = (prompt("Name of the new watchlist:") || "").trim().slice(0, 40);
    if (!name || isAuto(name) || WL.lists[name]) return name && toast("That name is taken");
    WL.lists[name] = []; listName = name; localStorage.setItem("chart.list", name); await saveWatchlists(); renderSide();
  };
  $("listRename").onclick = async () => {
    if (isAuto(listName)) return toast(`“${listName}” is built automatically and can't be renamed.`);
    const name = (prompt("Rename watchlist:", listName) || "").trim().slice(0, 40);
    if (!name || name === listName || isAuto(name) || WL.lists[name]) return;
    WL.lists = Object.fromEntries(Object.entries(WL.lists).map(([k, v]) => [k === listName ? name : k, v]));
    listName = name; localStorage.setItem("chart.list", name); await saveWatchlists(); renderSide();
  };
  $("listDel").onclick = (e) => {
    e.stopPropagation();
    if (listName === TRADED) {
      if (!TRADES.length) return toast("The Traded list is already empty.");
      if (!confirm(`Clear the Traded list?\n\nThis deletes all ${TRADES.length} imported trades from TradeLens (your journal files are not touched). Re-import to bring them back.`)) return;
      Promise.all(TRADES.map((t) => fetch("/api/trades/" + encodeURIComponent(t.id), { method: "DELETE" })))
        .then(() => loadTrades()).then(() => toast("Traded list cleared.")).catch((err) => toast("Could not clear: " + (err.message || err), 9000));
      return;
    }
    document.getElementById("listMenu")?.remove();
    const m = document.createElement("div"); m.id = "listMenu";
    const r = $("listDel").getBoundingClientRect();
    m.style.cssText = `position:fixed;left:${Math.max(4, r.right - 190)}px;top:${r.bottom + 4}px;z-index:50;background:#fff;color:#222;border:1px solid #ccc;border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,.18);padding:4px;display:flex;flex-direction:column;min-width:190px`;
    m.innerHTML = `<button data-a="clear">Clear all symbols</button><button data-a="del">Delete the list</button>`;
    m.querySelectorAll("button").forEach((b) => (b.style.cssText = "text-align:left;padding:7px 10px;border:0;background:none;cursor:pointer;font:inherit;border-radius:6px"));
    document.body.appendChild(m);
    const close = () => { m.remove(); document.removeEventListener("click", close); };
    setTimeout(() => document.addEventListener("click", close), 0);
    m.onclick = async (ev) => {
      const a = ev.target.dataset?.a; if (!a) return;
      if (a === "clear") {
        const n = (WL.lists[listName] || []).length;
        if (!n || !confirm(`Remove all ${n} symbols from “${listName}”? The list itself stays.`)) return;
        WL.lists[listName] = [];
      } else {
        if (!confirm(`Delete the watchlist “${listName}” and its symbols?`)) return;
        delete WL.lists[listName];
        if (!Object.keys(WL.lists).length) WL.lists["My list"] = [];
        listName = TRADED;
      }
      await saveWatchlists(); renderSide();
    };
  };
  loadWatchlists();
}

// ---------- refresh data ----------
function initRefresh() {
  const btn = $("refreshBtn");
  const poll = async () => {
    const s = await api("/api/refresh/status");
    if (s.running) { toast("Refreshing data… " + (s.message || ""), 4000); return setTimeout(poll, 1500); }
    btn.disabled = false;
    if (s.error) return toast("Refresh failed: " + s.error, 12000);
    const r = s.report || {}, st = r.stocks || {}, cr = r.crypto || {};
    const probs = [...(r.stocks_problems || []), ...(r.crypto_problems || [])];
    const fmt = (c) => Object.entries(c || {}).map(([k, n]) => `${n} ${k.replace(/_/g, " ")}`).join(", ") || "none";
    toast(`Data refreshed. Stocks: ${fmt(st)} · Crypto: ${fmt(cr)}` + (probs.length ? ` · ${probs.length} problem(s): ${probs.map((p) => p.symbol).slice(0, 5).join(", ")}` : ""), 14000);
    await load();
  };
  btn.onclick = async () => {
    btn.disabled = true; toast("Refreshing data…", 4000);
    try { await fetch("/api/refresh", { method: "POST" }); poll(); } catch (e) { btn.disabled = false; toast("Refresh failed: " + e); }
  };
}

// The watchlist folds away (the toolbar's first button) and its right edge drags to resize; both are remembered.
function initSide() {
  const showSide = (on) => {
    document.body.classList.toggle("noside", !on);
    $("sideToggle").setAttribute("aria-expanded", String(on));
    $("sideToggle").classList.toggle("on", on);
    localStorage.setItem("chart.side", on ? "1" : "0");
  };
  showSide(localStorage.getItem("chart.side") !== "0");
  $("sideToggle").onclick = () => showSide(document.body.classList.contains("noside"));
  const side = $("side"), grip = $("sideGrip");
  const setWidth = (w) => {
    const px = Math.round(Math.max(150, Math.min(w, 440, window.innerWidth * 0.5)));
    side.style.width = px + "px";
    grip.setAttribute("aria-valuenow", String(px));
    localStorage.setItem("chart.sideWidth", String(px));
  };
  const saved = Number(localStorage.getItem("chart.sideWidth"));
  if (saved) setWidth(saved);
  grip.onpointerdown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const start = e.clientX, from = side.offsetWidth;
    document.body.classList.add("resizing");
    grip.onpointermove = (m) => setWidth(from + m.clientX - start);
    grip.onlostpointercapture = () => { grip.onpointermove = null; document.body.classList.remove("resizing"); };
  };
  grip.ondblclick = () => { side.style.width = ""; grip.removeAttribute("aria-valuenow"); localStorage.removeItem("chart.sideWidth"); };
  grip.onkeydown = (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault(); e.stopPropagation();
    setWidth(side.offsetWidth + (e.key === "ArrowRight" ? 16 : -16));
  };
}

async function init() {
  Object.assign(state, JSON.parse(localStorage.getItem("chart.state") || "{}"));
  const q = new URLSearchParams(location.search);
  if (q.get("market")) state.market = q.get("market").toLowerCase();
  if (q.get("symbol")) state.symbol = q.get("symbol").toUpperCase();
  if (q.get("tf")) state.tf = q.get("tf").toUpperCase();
  D = await api("/api/design");
  loadSettings(); loadStudies(); applyLayout();
  initSide();
  DRAW.initToolbar(); initUI();
  buildChart();
  if (!state.symbol) state.symbol = KNOWN_FALLBACK[state.market] || "ETERNAL";
  $("symbol").value = state.symbol;
  $("mkt").textContent = state.market === "crypto" ? "crypto" : "NSE";
  document.querySelectorAll("#tfs button").forEach((b) => b.classList.toggle("on", b.dataset.tf === state.tf));
  initSearch(); initWatchlists(); initRefresh();
  await load();
  if (!P) await openSymbol("stocks", "ETERNAL", { remember: false });   // saved symbol no longer exists
  document.querySelectorAll("#tfs button").forEach((b) => b.onclick = () => {
    state.tf = b.dataset.tf;
    document.querySelectorAll("#tfs button").forEach((x) => x.classList.toggle("on", x === b));
    load();
  });
}
const INIT = init();

// ---------- trades panel ----------
const money = (v, market = "stocks") => (v === null || v === undefined ? "–" : (v < 0 ? "-" : "") + (market === "crypto"
  ? "$" + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  : "₹" + Math.abs(v).toLocaleString("en-IN", { maximumFractionDigits: 0 })));
const cls = (v) => (v > 0 ? "pos" : v < 0 ? "neg" : "");
const esc = (x) => String(x).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
const COLS = ["Symbol", "Setup", "Status", "Entry", "Exit", "Avg buy", "Avg sell", "Qty", "P&L", "P&L %", "R", ""];

async function loadTrades() {
  TRADES = await api("/api/trades");
  const months = [...new Set(TRADES.map((t) => (t.last_date || "").slice(0, 7)).filter(Boolean))].sort().reverse();
  const cur = $("fMonth").value;
  $("fMonth").innerHTML = '<option value="">All months</option>' + months.map((m) => `<option>${m}</option>`).join("");
  $("fMonth").value = months.includes(cur) ? cur : "";
  renderSide();
  $("tradeCount").textContent = TRADES.length ? `${TRADES.length} trades loaded` : "no trades loaded";
  renderTrades();
  placeMarkers();
}

function toast(msg, ms = 6000) {
  const t = $("toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => (t.hidden = true), ms);
}

function visibleTrades() {
  const st = $("fStatus").value, mo = $("fMonth").value, only = $("fSymbol").checked;
  const q = $("fText").value.trim().toLowerCase();
  return TRADES.filter((t) => (!q || `${t.symbol} ${t.ticker || ""} ${t.setup}`.toLowerCase().includes(q)) && (!st || (st === "open") === t.is_open) && (!mo || (t.last_date || "").startsWith(mo))
    && (!only || (P && t.ticker === P.symbol)));
}

function renderTrades() {
  const list = visibleTrades();
  $("tradeEmpty").hidden = TRADES.length > 0;
  $("tradetable").hidden = TRADES.length === 0;
  document.querySelector("#tradetable thead").innerHTML = "<tr>" + COLS.map((c) => `<th>${c}</th>`).join("") + "</tr>";
  document.querySelector("#tradetable tbody").innerHTML = list.map((t) => {
    const pnl = t.is_open ? t.realised_net + t.unrealised : t.realised_net;
    const warn = t.warnings.length ? `<span class="warn" title="${esc(t.warnings.join("\n"))}">⚠ ${t.warnings.length}</span>` : "";
    const sym = t.ticker ? esc(t.symbol) : `<span class="nodata" title="no price data">${esc(t.symbol)} ✕</span>`;
    return `<tr data-id="${esc(t.id)}" class="${t.id === SELECTED ? "sel" : ""}">
      <td>${sym}${t.is_fut ? '<span class="tag">FUT</span>' : ""}${t.direction === "short" ? '<span class="tag">SHORT</span>' : ""}</td>
      <td>${esc(t.setup || "")}</td><td>${t.is_open ? "open" : "closed"}</td>
      <td>${t.entry_date || "–"}</td><td>${t.exit_date || "–"}</td>
      <td>${t.avg_in ? priceText(t.avg_in) : "–"}</td><td>${t.avg_out ? priceText(t.avg_out) : "–"}</td>
      <td>${num(t.qty_in, 6)}</td>
      <td class="${cls(pnl)}" title="gross ${money(t.realised_gross, t.market)}, charges ${money(t.charges, t.market)}${t.is_open ? ", unrealised " + money(t.unrealised, t.market) : ""}">${money(pnl, t.market)}</td>
      <td class="${cls(t.realised_pct)}">${t.realised_pct === null ? "–" : t.realised_pct.toFixed(2) + "%"}</td>
      <td>${t.r_multiple === null ? "–" : t.r_multiple.toFixed(2)}</td><td>${warn}</td></tr>`;
  }).join("");
  document.querySelectorAll("#tradetable tbody tr").forEach((tr) => (tr.onclick = () => selectTrade(tr.dataset.id)));
  const done = list.filter((t) => t.qty_out > 0), wins = done.filter((t) => t.realised_net > 0).length;
  const sums = (mk) => { const l = list.filter((t) => t.market === mk); return { n: l.length, re: l.reduce((x, t) => x + t.realised_net, 0), un: l.reduce((x, t) => x + t.unrealised, 0) }; };
  const part = (mk, label) => { const s = sums(mk); return s.n ? `${label} realised <span class="${cls(s.re)}">${money(s.re, mk)}</span> · unrealised <span class="${cls(s.un)}">${money(s.un, mk)}</span>` : ""; };
  $("totals").innerHTML = TRADES.length
    ? `${list.length} trades · ` + [part("stocks", "stocks"), part("crypto", "crypto")].filter(Boolean).join(" · ") + ` · win rate ${done.length ? Math.round((wins / done.length) * 100) + "%" : "–"}`
    : "";
}

async function selectTrade(id) {
  const t = TRADES.find((x) => x.id === id);
  if (!t) return;
  SELECTED = id;
  if (t.ticker && (state.symbol !== t.ticker || state.market !== t.market)) {
    await openSymbol(t.market, t.ticker);
    SELECTED = id;
    placeMarkers();
  } else placeMarkers();
  if (t.ticker && P) zoomToTrade(t);
  renderTrades();
  document.querySelector("#tradetable tr.sel")?.scrollIntoView({ block: "nearest" });
  const w = t.warnings.length ? " · ⚠ " + t.warnings.join(" · ") : "";
  $("status").textContent = `trade ${t.id}${w}`;
}

function zoomToTrade(t) {
  const a = barIndexFor(t.first_date), b = barIndexFor(t.last_date);
  if (a < 0) return;
  const hi = b < 0 ? P.time.length - 1 : b, pad = Math.max(20, Math.round((hi - a) * 0.6));
  showRange({ from: Math.max(-2, a - pad), to: Math.min(P.time.length + 3, hi + pad) });
}

function showReport(rep) {
  $("importResult").innerHTML = `<b>Imported ${rep.imported}, updated ${rep.updated}, skipped ${rep.skipped.length}</b>, dropped ${rep.dropped_legs} empty legs`
    + rep.skipped.map((s) => `<div class="w">skipped ${esc(s.id)}: ${esc(s.reason)}</div>`).join("")
    + rep.warnings.map((w) => `<div class="w">${esc(w.symbol)} (${esc(w.id)}): ${esc(w.message)}</div>`).join("");
  $("status").textContent = `imported ${rep.imported}, updated ${rep.updated}, skipped ${rep.skipped.length}, ${rep.warnings.length} warnings`;
}

async function doImport(request) {
  $("importResult").textContent = "importing…";
  try {
    const r = await request;
    const rep = await r.json();
    if (!r.ok) throw new Error(rep.detail || r.statusText);
    showReport(rep);
    await loadTrades();
    toast(`Imported ${rep.imported + rep.updated} trades (${rep.imported} new, ${rep.updated} updated)` + (rep.skipped.length ? `, ${rep.skipped.length} skipped` : ""));
    const first = TRADES.find((t) => t.ticker);
    if (first) await selectTrade(first.id);
    $("importOverlay").hidden = true;
  } catch (e) { $("importResult").innerHTML = `<span class="w">Import failed: ${esc(e.message || e)}</span>`; }
}
const SHEET_RE = /\.(xlsx|xlsm|xlsb|xls|ods|csv|tsv|txt)$/i;
async function importSheet(file) {                 // Excel / CSV with a Symbol column -> a new watchlist named after the file
  toast(`Reading ${file.name}…`, 3000);
  const r = await fetch("/api/sheet/symbols?name=" + encodeURIComponent(file.name), { method: "POST", body: file });
  const rep = await r.json().catch(() => ({}));
  if (!r.ok) return toast(`${file.name}: ${rep.detail || r.statusText}`, 9000);
  if (!rep.symbols.length) return toast(`${file.name}: none of its ${rep.unmatched.length} symbols match your price data`, 9000);
  let name = file.name.replace(/\.[^.]+$/, "").slice(0, 40) || "Imported", n = 2; const base = name;
  while (WL.lists[name] || isAuto(name)) name = `${base} (${n++})`;
  WL.lists[name] = rep.symbols; listName = name; localStorage.setItem("chart.list", name);
  await saveWatchlists(); renderSide();
  document.body.classList.remove("noside");
  toast(`Watchlist “${name}”: ${rep.symbols.length} stocks` + (rep.unmatched.length ? `, ${rep.unmatched.length} not in your price data (${rep.unmatched.slice(0, 5).join(", ")}${rep.unmatched.length > 5 ? "…" : ""})` : ""), 7000);
}
const importFile = async (file) => SHEET_RE.test(file.name) ? importSheet(file) : doImport(fetch("/api/trades/import", { method: "POST", body: await file.text() }));

async function openImport() {
  $("importOverlay").hidden = false;
  try {
    const files = await api("/api/trades/files");
    $("fileList").innerHTML = files.length
      ? files.map((f) => `<button data-n="${esc(f.name)}">${esc(f.name)} <small>(${Math.round(f.size / 1024)} KB)</small></button>`).join("")
      : "<i>none found (put a trades*.json in the project folder or data/trades/inbox)</i>";
    $("fileList").querySelectorAll("button").forEach((b) => (b.onclick = () => doImport(fetch("/api/trades/import-file?name=" + encodeURIComponent(b.dataset.n), { method: "POST" }))));
  } catch (e) { $("fileList").textContent = "could not list files: " + (e.message || e); }
}

// ---------- print / export (pixel-exact matplotlib render from the server) ----------
function exportUrl(fmt, download) {
  const r = chart.timeScale().getVisibleLogicalRange(), n = P.time.length;
  const a = Math.max(0, Math.ceil(r.from)), b = Math.min(n - 1, Math.floor(r.to));
  const q = new URLSearchParams({ tf: state.tf, fmt, size: "a4", start: P.time[a], end: P.time[b] });
  if (download) q.set("download", "true");
  return `/api/export/${state.market}/${encodeURIComponent(state.symbol)}?${q}`;
}

// ---------- export dialog ----------
const xv = (name) => document.querySelector(`input[name="${name}"]:checked`).value;
let xCandidates = [];

function xBuildCandidates() {
  const seen = new Map();
  const add = (market, symbol, extra = {}) => { const k = market + "|" + symbol; seen.set(k, { ...(seen.get(k) || {}), market, symbol, ...extra }); };
  for (const t of TRADES) if (t.ticker) add(t.market, t.ticker, { traded: true, open: (seen.get(t.market + "|" + t.ticker)?.open) || t.is_open });
  for (const items of Object.values(WL.lists)) for (const it of items) add(it.market, it.symbol, { watch: true });
  if (P) add(P.market, P.symbol);
  xCandidates = [...seen.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
}
function xRenderList() {
  const f = $("xFilter").value.trim().toUpperCase();
  const listKeys = new Set(currentItems().map((i) => i.market + "|" + i.symbol));
  $("xList").innerHTML = xCandidates.filter((c) => !f || c.symbol.includes(f)).map((c) =>
    `<label><input type="checkbox" data-k="${esc(c.market + "|" + c.symbol)}" ${c.checked ? "checked" : ""}> ${esc(c.symbol)}${c.open ? " ●" : ""}${c.market === "crypto" ? " <small>crypto</small>" : ""}</label>`).join("")
    || '<span style="color:#888">No symbols yet: import trades or add symbols to a watchlist (☆).</span>';
  $("xList").querySelectorAll("input").forEach((el) => (el.onchange = () => { xCandidates.find((c) => c.market + "|" + c.symbol === el.dataset.k).checked = el.checked; xCount(); }));
  xCount();
}
const xCount = () => ($("xCount").textContent = `${xCandidates.filter((c) => c.checked).length} selected`);
function xPreset(p) {
  const listKeys = new Set(currentItems().map((i) => i.market + "|" + i.symbol));
  const f = $("xFilter").value.trim().toUpperCase();
  for (const c of xCandidates) {
    const shown = !f || c.symbol.includes(f);
    if (p === "none") c.checked = false;
    else if (p === "all") c.checked = shown;
    else c.checked = p === "traded" ? !!c.traded : p === "open" ? !!c.open : listKeys.has(c.market + "|" + c.symbol);
  }
  xRenderList();
}
function xSync() {
  const many = xv("xwhat") === "many";
  $("xMany").hidden = !many;
  $("xCombineRow").style.display = xv("xfmt") === "pdf" ? "" : "none";
  $("xMonthsWrap").style.display = $("xWindow").value === "trade" ? "" : "none";
}
function openExport() {
  if (!P) return;
  $("xCur").textContent = P.symbol;
  document.querySelector(`input[name="xtf"][value="${state.tf}"]`).checked = true;
  xBuildCandidates();
  if (!xCandidates.some((c) => c.checked)) xCandidates.forEach((c) => (c.checked = P && c.market === P.market && c.symbol === P.symbol));
  xRenderList(); xSync();
  $("xMsg").textContent = "";
  $("exportOverlay").hidden = false;
}
function saveBlob(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
async function runExport() {
  const fmt = xv("xfmt"), size = xv("xsize"), tf = xv("xtf"), many = xv("xwhat") === "many", save = xv("xout") === "save";
  const btn = $("xGo"); btn.disabled = true; $("xMsg").textContent = "exporting… (a few seconds per 10 charts)";
  try {
    let r, name;
    if (!many) {
      if (save) throw new Error("Saving to the folder is for several stocks: choose “Several stocks”, or use Download.");
      const q = new URLSearchParams({ tf, fmt, size });
      if (tf === state.tf) { const v = chart.timeScale().getVisibleLogicalRange(), n = P.time.length;
        q.set("start", P.time[Math.max(0, Math.ceil(v.from))]); q.set("end", P.time[Math.min(n - 1, Math.floor(v.to))]); }
      r = await fetch(`/api/export/${state.market}/${encodeURIComponent(state.symbol)}?${q}`);
      name = `${state.symbol}_chart.${fmt}`;
    } else {
      const items = xCandidates.filter((c) => c.checked).map((c) => ({ market: c.market, symbol: c.symbol }));
      if (!items.length) throw new Error("Tick at least one stock.");
      r = await fetch("/api/export/bulk" + (save ? "?save=true" : ""), { method: "POST", body: JSON.stringify({
        items, tf, fmt, size, window: $("xWindow").value, months_before: +$("xMonths").value || 9, combine_pdf: $("xCombine").checked && fmt === "pdf" }) });
    }
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
    if (save) {
      const rep = await r.json();
      $("xMsg").textContent = `Saved ${rep.files.length} file(s) to ${rep.folder}` + (rep.failed.length ? ` · failed: ${rep.failed.map((f) => f.symbol).join(", ")}` : "");
    } else {
      const cd = r.headers.get("Content-Disposition") || "", fromHeader = /filename="([^"]+)"/.exec(cd);
      saveBlob(await r.blob(), fromHeader ? fromHeader[1] : name);
      let note = "Downloaded.";
      try { const rep = JSON.parse(r.headers.get("X-Export-Report") || "{}"); if (rep.saved) note = `Downloaded ${rep.saved} chart(s)` + (rep.failed?.length ? ` · failed: ${rep.failed.map((f) => f.symbol).join(", ")}` : ""); } catch (e) { /* header is optional */ }
      $("xMsg").textContent = note;
    }
  } catch (e) { $("xMsg").textContent = "Export failed: " + (e.message || e); }
  btn.disabled = false;
}

function initExport() {
  $("printBtn").onclick = () => { if (P && !window.open(exportUrl("pdf"), "_blank")) location.href = exportUrl("pdf"); };
  $("exportBtn").onclick = openExport;
  $("xClose").onclick = () => ($("exportOverlay").hidden = true);
  $("exportOverlay").onclick = (e) => { if (e.target.id === "exportOverlay") $("exportOverlay").hidden = true; };
  document.querySelectorAll('#exportDlg input[type=radio]').forEach((r) => (r.onchange = xSync));
  $("xWindow").onchange = xSync;
  $("xFilter").oninput = xRenderList;
  document.querySelectorAll("#exportDlg [data-pre]").forEach((b) => (b.onclick = () => xPreset(b.dataset.pre)));
  $("xGo").onclick = runExport;
}

function initTrades() {
  initExport();
  $("importClose").onclick = () => ($("importOverlay").hidden = true);
  $("importOverlay").onclick = (e) => { if (e.target.id === "importOverlay") $("importOverlay").hidden = true; };
  api("/api/version").then((v) => ($("build").textContent = "build " + v.build)).catch(() => ($("build").textContent = "server is OLD: restart it"));
  $("importPaste").onclick = () => $("importText").value.trim() && doImport(fetch("/api/trades/import", { method: "POST", body: $("importText").value }));
  addEventListener("dragover", (e) => e.preventDefault());
  addEventListener("drop", (e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) importFile(f); });
  $("importFile").onchange = (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) { if (!SHEET_RE.test(f.name)) openImport(); importFile(f); } };
  ["fStatus", "fMonth", "fSymbol"].forEach((id) => ($(id).onchange = renderTrades));
  $("fText").oninput = renderTrades;
  $("panelToggle").onclick = () => { $("panel").classList.toggle("collapsed"); $("panelToggle").textContent = $("panel").classList.contains("collapsed") ? "▸" : "▾"; };
  Promise.all([INIT, loadTrades()]).then(() => {
    const id = new URLSearchParams(location.search).get("trade");   // deep link: ?trade=420
    if (id) selectTrade(id);
  });
}
initTrades();
