/* Indicator registry, the user's indicator template and chart settings (both saved in localStorage).
   The DEFAULT template is the frozen MarketSmith design from /api/design: "Reset to default" always returns to it. */
"use strict";

// ---------- registry ----------
// pane: "price" draws on the price chart; "own" gets its own pane under volume.
// plots: [{key, label, color, style: "line"|"hist"|"dots"}], levels: horizontal guide lines in the pane.
const SRC = ["close", "open", "high", "low", "hl2", "hlc3", "ohlc4"];
const STUDY_TYPES = {
  ma: {
    name: "Moving average (SMA / EMA)", pane: "price",
    inputs: [{ key: "kind", label: "Type", options: ["SMA", "EMA"] }, { key: "period", label: "Length", min: 1, max: 1000 },
             { key: "source", label: "Source", options: SRC }],
    defaults: { kind: "SMA", period: 50, source: "close" }, plots: [{ key: "ma", label: "MA", color: "#2962ff" }],
    label: (s) => `${s.inputs.kind} ${s.inputs.period}${s.inputs.source !== "close" ? " " + s.inputs.source : ""}`,
    compute: (P, i) => {
      const key = i.kind + i.period;                              // the design's own MAs come from the server
      if (i.source === "close" && P.ma && P.ma[key]) return { ma: P.ma[key] };
      return { ma: (i.kind === "EMA" ? TA.ema : TA.sma)(TA.source(P, i.source), i.period) };
    },
  },
  bb: {
    name: "Bollinger Bands", pane: "price",
    inputs: [{ key: "period", label: "Length", min: 2, max: 500 }, { key: "mult", label: "StdDev", min: 0.1, max: 10, step: 0.1 }],
    defaults: { period: 20, mult: 2 }, fill: ["upper", "lower"],
    plots: [{ key: "upper", label: "Upper", color: "#2962ff" }, { key: "basis", label: "Basis", color: "#ff6d00" }, { key: "lower", label: "Lower", color: "#2962ff" }],
    label: (s) => `BB ${s.inputs.period} ${s.inputs.mult}`, compute: (P, i) => TA.bollinger(P.close, i.period, i.mult),
  },
  donchian: {
    name: "Donchian channel", pane: "price", inputs: [{ key: "period", label: "Length", min: 2, max: 500 }], defaults: { period: 20 },
    plots: [{ key: "upper", label: "Upper", color: "#089981" }, { key: "mid", label: "Basis", color: "#9598a1" }, { key: "lower", label: "Lower", color: "#089981" }],
    label: (s) => `DC ${s.inputs.period}`, compute: (P, i) => TA.donchian(P, i.period),
  },
  keltner: {
    name: "Keltner channel", pane: "price",
    inputs: [{ key: "period", label: "EMA length", min: 2, max: 500 }, { key: "mult", label: "ATR multiplier", min: 0.1, max: 10, step: 0.1 },
             { key: "atr", label: "ATR length", min: 1, max: 500 }],
    defaults: { period: 20, mult: 2, atr: 10 },
    plots: [{ key: "upper", label: "Upper", color: "#7e57c2" }, { key: "basis", label: "Basis", color: "#9598a1" }, { key: "lower", label: "Lower", color: "#7e57c2" }],
    label: (s) => `KC ${s.inputs.period} ${s.inputs.mult}`, compute: (P, i) => TA.keltner(P, i.period, i.mult, i.atr),
  },
  supertrend: {
    name: "SuperTrend", pane: "price",
    inputs: [{ key: "period", label: "ATR length", min: 1, max: 200 }, { key: "mult", label: "Factor", min: 0.1, max: 20, step: 0.1 }],
    defaults: { period: 10, mult: 3 },
    plots: [{ key: "up", label: "Up trend", color: "#089981", style: "dots" }, { key: "down", label: "Down trend", color: "#f23645", style: "dots" }],
    label: (s) => `SuperTrend ${s.inputs.period} ${s.inputs.mult}`, compute: (P, i) => TA.supertrend(P, i.period, i.mult),
  },
  rsi: {
    name: "RSI", pane: "own", inputs: [{ key: "period", label: "Length", min: 2, max: 200 }], defaults: { period: 14 },
    plots: [{ key: "rsi", label: "RSI", color: "#7e57c2" }], levels: [70, 30], range: [0, 100],
    label: (s) => `RSI ${s.inputs.period}`, compute: (P, i) => TA.rsi(P.close, i.period),
  },
  macd: {
    name: "MACD", pane: "own",
    inputs: [{ key: "fast", label: "Fast", min: 1, max: 200 }, { key: "slow", label: "Slow", min: 2, max: 400 }, { key: "signal", label: "Signal", min: 1, max: 200 }],
    defaults: { fast: 12, slow: 26, signal: 9 }, levels: [0],
    plots: [{ key: "hist", label: "Histogram", color: "#26a69a", style: "hist" }, { key: "macd", label: "MACD", color: "#2962ff" }, { key: "signal", label: "Signal", color: "#ff6d00" }],
    label: (s) => `MACD ${s.inputs.fast} ${s.inputs.slow} ${s.inputs.signal}`, compute: (P, i) => TA.macd(P.close, i.fast, i.slow, i.signal),
  },
  stoch: {
    name: "Stochastic", pane: "own",
    inputs: [{ key: "k", label: "%K length", min: 1, max: 200 }, { key: "smooth", label: "%K smoothing", min: 1, max: 50 }, { key: "d", label: "%D smoothing", min: 1, max: 50 }],
    defaults: { k: 14, smooth: 3, d: 3 }, levels: [80, 20], range: [0, 100],
    plots: [{ key: "k", label: "%K", color: "#2962ff" }, { key: "d", label: "%D", color: "#ff6d00" }],
    label: (s) => `Stoch ${s.inputs.k} ${s.inputs.smooth} ${s.inputs.d}`, compute: (P, i) => TA.stoch(P, i.k, i.smooth, i.d),
  },
  atr: {
    name: "ATR (Average True Range)", pane: "own", inputs: [{ key: "period", label: "Length", min: 1, max: 200 }], defaults: { period: 14 },
    plots: [{ key: "atr", label: "ATR", color: "#b71c1c" }], label: (s) => `ATR ${s.inputs.period}`, compute: (P, i) => TA.atr(P, i.period),
  },
  adx: {
    name: "ADX / DMI", pane: "own", inputs: [{ key: "period", label: "Length", min: 2, max: 200 }], defaults: { period: 14 }, levels: [25],
    plots: [{ key: "adx", label: "ADX", color: "#ff6d00" }, { key: "plus", label: "+DI", color: "#2962ff" }, { key: "minus", label: "-DI", color: "#f23645" }],
    label: (s) => `ADX ${s.inputs.period}`, compute: (P, i) => TA.adx(P, i.period),
  },
  obv: {
    name: "On-Balance Volume", pane: "own", inputs: [], defaults: {}, plots: [{ key: "obv", label: "OBV", color: "#2962ff" }],
    label: () => "OBV", compute: (P) => TA.obv(P),
  },
  roc: {
    name: "Rate of change", pane: "own", inputs: [{ key: "period", label: "Length", min: 1, max: 500 }], defaults: { period: 12 }, levels: [0],
    plots: [{ key: "roc", label: "ROC", color: "#2962ff" }], label: (s) => `ROC ${s.inputs.period}`, compute: (P, i) => TA.roc(P.close, i.period),
  },
  // Built-ins from the design (drawn by app.js with the design's own code)
  benchmark: { name: "Benchmark line (Nifty 50 / BTC)", pane: "price", builtin: true, inputs: [], defaults: {}, plots: [], label: () => "Benchmark" },
  rs: { name: "Relative Strength line", pane: "price", builtin: true, inputs: [], defaults: {}, plots: [], label: () => "Relative Strength" },
  volume: {
    name: "Volume", pane: "volume", builtin: true, inputs: [{ key: "avg55", label: "Show 55-bar average", bool: true }], defaults: { avg55: true },
    plots: [], label: () => "Volume",
  },
};

// ---------- the user's template ----------
let SID = 0;
const newId = () => "s" + Date.now().toString(36) + (SID++).toString(36);

function makeStudy(type, over = {}) {
  const T = STUDY_TYPES[type];
  return {
    id: newId(), type, on: true, width: 1,
    inputs: { ...T.defaults, ...(over.inputs || {}) },
    colors: Object.fromEntries(T.plots.map((p) => [p.key, p.color])), ...(over.colors ? { colors: over.colors } : {}),
    ...(T.levels ? { levels: [...T.levels] } : {}),
  };
}
function defaultStudies() {
  return [
    ...D.movingAverages.map((m) => makeStudy("ma", { inputs: { kind: m.kind, period: m.period, source: "close" }, colors: { ma: m.color } })),
    makeStudy("benchmark"), makeStudy("rs"), makeStudy("volume"),
  ];
}
let STUDIES = [];
function loadStudies() {
  try {
    const s = JSON.parse(localStorage.getItem("chart.studies") || "null");
    if (Array.isArray(s) && s.every((x) => STUDY_TYPES[x.type])) {
      STUDIES = s.map((x) => ({ ...makeStudy(x.type), ...x, inputs: { ...STUDY_TYPES[x.type].defaults, ...x.inputs } }));
      return;
    }
  } catch (e) { /* fall through to the default */ }
  STUDIES = defaultStudies();
}
const saveStudies = () => localStorage.setItem("chart.studies", JSON.stringify(STUDIES));
const studyOn = (type) => STUDIES.some((s) => s.type === type && s.on);
const studyLabel = (s) => STUDY_TYPES[s.type].label(s);

// ---------- chart settings ----------
const DEFAULT_SETTINGS = {
  chartType: "ohlc",        // ohlc | candles | heikin | line | area
  scale: "log",             // log | linear | percent
  fixedWindow: true,        // the design's price window [0.8 x low, 1.06 x high]
  grid: true, tipPos: "header", crosshair: "normal", rightOffset: 4, theme: "light",
  show: { header: true, legend: true, tooltip: true, logLabels: true, trades: true, tradePanel: true },
};
let SET = structuredClone(DEFAULT_SETTINGS);
function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem("chart.settings") || "{}");
    SET = { ...structuredClone(DEFAULT_SETTINGS), ...s, show: { ...DEFAULT_SETTINGS.show, ...(s.show || {}) } };
  } catch (e) { SET = structuredClone(DEFAULT_SETTINGS); }
}
const saveSettings = () => localStorage.setItem("chart.settings", JSON.stringify(SET));

// Only the chart's surroundings change with the theme: bar, MA and arrow colours always come from the design.
function themeColors() {
  return SET.theme === "dark"
    ? { bg: "#131722", text: "#d1d4dc", grid: "#2a2e39", axis: "#434651", tag: "#d1d4dc", fg: "#e6e6e6", muted: "#9598a1" }
    : { bg: "#ffffff", text: D.colors.axis, grid: D.colors.grid, axis: D.colors.axis, tag: "#000000", fg: "#000000", muted: D.colors.mutedText };
}
