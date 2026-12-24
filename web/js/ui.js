/* Toolbar extras: indicator + chart-settings dialogs, range buttons, go-to-date, bar replay, snapshot, focus mode, help. */
"use strict";

// ---------- generic dialog ----------
function openDialog(title, html, { wide = false, onClose = null } = {}) {
  const ov = $("dlgOverlay"), box = $("dlg");
  box.className = wide ? "wide" : "";
  box.innerHTML = `<div class="dlghead"><h3>${title}</h3><button class="x" title="Close (Esc)">×</button></div><div class="dlgbody">${html}</div>`;
  ov.hidden = false;
  const close = () => { ov.hidden = true; box.innerHTML = ""; onClose && onClose(); };
  box.querySelector(".x").onclick = close;
  ov.onclick = (e) => { if (e.target === ov) close(); };
  return { box: box.querySelector(".dlgbody"), close };
}

// ---------- indicators ----------
// the drawing toolbar's "hide / remove indicators": everything except volume and its average
window.INDICATOR_CTL = {
  others: () => STUDIES.filter((s) => s.type !== "volume"),
  hidden() { const o = this.others(); return o.length > 0 && o.every((s) => !s.on); },
  toggle() {
    const o = this.others();
    if (this.hidden()) {
      const back = o.some((s) => s.bulkHidden) ? o.filter((s) => s.bulkHidden) : o;   // only what this button hid
      back.forEach((s) => { s.on = true; delete s.bulkHidden; });
    } else o.filter((s) => s.on).forEach((s) => { s.on = false; s.bulkHidden = true; });
    saveStudies(); rebuild();
  },
  removeAll() {
    if (!this.others().length || !confirm("Remove every indicator except volume? Their settings are lost. “Reset to the default” in ƒx Indicators brings back the standard set.")) return;
    STUDIES = STUDIES.filter((s) => s.type === "volume");
    saveStudies(); rebuild();
  },
};
const MA_COLORS = ["#2962ff", "#ff6d00", "#9c27b0", "#00897b", "#f23645", "#795548", "#607d8b"];
function addStudy(type) {
  const s = makeStudy(type);
  if (type === "ma") {
    const used = STUDIES.filter((x) => x.type === "ma").length;
    s.colors.ma = MA_COLORS[used % MA_COLORS.length];
  }
  if (STUDY_TYPES[type].builtin) { const old = STUDIES.find((x) => x.type === type); if (old) { old.on = true; saveStudies(); return rebuild(); } }
  STUDIES.push(s); saveStudies(); rebuild();
  return s;
}
function studyAction(act, id) {
  const s = STUDIES.find((x) => x.id === id);
  if (!s) return;
  if (act === "eye") s.on = !s.on;
  else if (act === "del") STUDIES = STUDIES.filter((x) => x.id !== id);
  else if (act === "gear") return openStudySettings(s);
  saveStudies(); rebuild();
  if (!$("dlgOverlay").hidden && $("dlg").dataset.kind === "studies") renderStudiesDialog();
}
function openIndicators() {
  openDialog("Indicators", '<input id="stQ" placeholder="Search indicators…" autocomplete="off"><div id="stBody"></div>', { wide: true });
  $("dlg").dataset.kind = "studies";
  $("stQ").oninput = renderStudiesDialog;
  $("stQ").focus();
  renderStudiesDialog();
}
function renderStudiesDialog() {
  const q = ($("stQ")?.value || "").trim().toLowerCase();
  const active = STUDIES.map((s) => `<div class="strow ${s.on ? "" : "off"}"><span class="sw" style="background:${STUDY_TYPES[s.type].plots[0] ? s.colors[STUDY_TYPES[s.type].plots[0].key] : D.colors[s.type === "rs" ? "rs" : s.type === "benchmark" ? "benchmark" : "up"]}"></span>
    <span class="nm">${esc(studyLabel(s))}</span>${ctl(s)}</div>`).join("") || '<div class="hint">No indicators on the chart.</div>';
  const group = (title, pred) => {
    const items = Object.entries(STUDY_TYPES).filter(([k, T]) => pred(T) && (!q || T.name.toLowerCase().includes(q) || k.includes(q)));
    return items.length ? `<h4>${title}</h4>` + items.map(([k, T]) => `<button class="add" data-add="${k}">${esc(T.name)}<small>${T.builtin ? "design" : T.pane === "price" ? "on price" : "own pane"}</small></button>`).join("") : "";
  };
  $("stBody").innerHTML = `<div class="stcols"><div><h4>On this chart</h4><div id="stActive">${active}</div>
      <button id="stReset" class="link">Reset to the default (MarketSmith design)</button></div>
    <div>${group("Overlays", (T) => T.pane === "price" && !T.builtin)}${group("Oscillators (own pane)", (T) => T.pane === "own")}${group("Design built-ins", (T) => T.builtin)}</div></div>`;
  $("stBody").querySelectorAll("[data-add]").forEach((b) => (b.onclick = () => {
    const s = addStudy(b.dataset.add);
    renderStudiesDialog();
    if (s && STUDY_TYPES[s.type].inputs.length) toast(`${studyLabel(s)} added. Use ⚙ to change its settings.`, 2500);
  }));
  $("stActive").querySelectorAll("[data-act]").forEach((b) => (b.onclick = () => studyAction(b.dataset.act, b.dataset.id)));
  $("stReset").onclick = () => { STUDIES = defaultStudies(); saveStudies(); rebuild(); renderStudiesDialog(); };
}
function openStudySettings(s) {
  const T = STUDY_TYPES[s.type];
  const field = (inp) => {
    const v = s.inputs[inp.key];
    if (inp.bool) return `<label class="f"><span>${inp.label}</span><input type="checkbox" data-in="${inp.key}" ${v ? "checked" : ""}></label>`;
    if (inp.options) return `<label class="f"><span>${inp.label}</span><select data-in="${inp.key}">${inp.options.map((o) => `<option ${o === v ? "selected" : ""}>${o}</option>`).join("")}</select></label>`;
    return `<label class="f"><span>${inp.label}</span><input type="number" data-in="${inp.key}" value="${v}" min="${inp.min}" max="${inp.max}" step="${inp.step || 1}"></label>`;
  };
  const html = (T.inputs.length ? "<h4>Inputs</h4>" + T.inputs.map(field).join("") : "") +
    (T.plots.length ? "<h4>Style</h4>" + T.plots.map((p) => `<label class="f"><span>${p.label}</span><input type="color" data-col="${p.key}" value="${s.colors[p.key]}"></label>`).join("") +
      `<label class="f"><span>Line width</span><select data-w>${[1, 2, 3, 4].map((w) => `<option ${w === s.width ? "selected" : ""}>${w}</option>`).join("")}</select></label>` : "") +
    (T.levels ? `<label class="f"><span>Levels</span><input data-lv value="${(s.levels || []).join(", ")}" placeholder="e.g. 70, 30"></label>` : "") +
    '<div class="dlgbtns"><button id="ssDefault">Defaults</button><button id="ssOk" class="primary">Done</button></div>';
  const { box, close } = openDialog(`${esc(T.name)}`, html);
  $("dlg").dataset.kind = "study";
  const apply = () => {
    box.querySelectorAll("[data-in]").forEach((el) => {
      const inp = T.inputs.find((x) => x.key === el.dataset.in);
      if (inp.bool) s.inputs[inp.key] = el.checked;
      else if (inp.options) s.inputs[inp.key] = el.value;
      else { const v = Number(el.value); if (Number.isFinite(v)) s.inputs[inp.key] = Math.min(inp.max, Math.max(inp.min, inp.step ? v : Math.round(v))); }
    });
    box.querySelectorAll("[data-col]").forEach((el) => (s.colors[el.dataset.col] = el.value));
    const w = box.querySelector("[data-w]"); if (w) s.width = +w.value;
    const lv = box.querySelector("[data-lv]"); if (lv) s.levels = lv.value.split(/[,\s]+/).map(Number).filter(Number.isFinite).slice(0, 8);
    saveStudies(); rebuild();
  };
  box.querySelectorAll("input, select").forEach((el) => (el.onchange = apply));
  $("ssOk").onclick = close;
  $("ssDefault").onclick = () => { const d = makeStudy(s.type); Object.assign(s, { inputs: d.inputs, colors: d.colors, width: 1, levels: d.levels }); saveStudies(); rebuild(); close(); openStudySettings(s); };
}

// ---------- chart settings ----------
function openSettings() {
  const radio = (name, opts) => opts.map(([v, l]) => `<label><input type="radio" name="cs_${name}" value="${v}" ${SET[name] === v ? "checked" : ""}> ${l}</label>`).join("");
  const check = (path, l) => { const [a, b] = path.split("."); const v = b ? SET[a][b] : SET[a]; return `<label><input type="checkbox" data-chk="${path}" ${v ? "checked" : ""}> ${l}</label>`; };
  const html = `
    <div class="row"><span class="k">Chart type</span>${radio("chartType", [["ohlc", "OHLC bars (design)"], ["candles", "Candles"], ["heikin", "Heikin Ashi"], ["line", "Line"], ["area", "Area"]])}</div>
    <div class="row"><span class="k">Price scale</span>${radio("scale", [["log", "Log (design)"], ["linear", "Linear"], ["percent", "Percent"]])}</div>
    <div class="row"><span class="k">Price window</span>${check("fixedWindow", "Design window (0.8 × low to 1.06 × high of the visible bars)")}</div>
    <div class="row"><span class="k">Hover info</span>${radio("tipPos", [["header", "Under the header"], ["tr", "Top right"], ["tl", "Top left"], ["br", "Bottom right"], ["bl", "Bottom left"], ["follow", "Follow cursor"]])}${check("show.tooltip", "Show")}</div>
    <div class="row"><span class="k">Crosshair</span>${radio("crosshair", [["normal", "Free"], ["magnet", "Magnet to close"]])}</div>
    <div class="row"><span class="k">Theme</span>${radio("theme", [["light", "Light (design)"], ["dark", "Dark"]])}</div>
    <div class="row"><span class="k">Right margin</span><input type="number" id="csOffset" min="0" max="200" value="${SET.rightOffset}" style="width:60px"> bars</div>
    <div class="row"><span class="k">Show</span>${check("grid", "Grid")}${check("show.header", "Header stats")}${check("show.legend", "Legend")}${check("show.logLabels", "LOG labels")}${check("show.trades", "Trade arrows")}${check("show.tradePanel", "Trades table")}</div>
    <div class="row"><span class="k">Keyboard</span><button id="csKeys">Customize keyboard shortcuts…</button></div>
    <div class="dlgbtns"><button id="csReset">Reset to default (design)</button><button id="csOk" class="primary">Done</button></div>`;
  const { box, close } = openDialog("Chart settings", html, { wide: true });
  $("dlg").dataset.kind = "settings";
  const apply = () => {
    for (const k of ["chartType", "scale", "crosshair", "theme", "tipPos"]) SET[k] = box.querySelector(`input[name="cs_${k}"]:checked`).value;
    box.querySelectorAll("[data-chk]").forEach((el) => { const [a, b] = el.dataset.chk.split("."); if (b) SET[a][b] = el.checked; else SET[a] = el.checked; });
    SET.rightOffset = Math.max(0, Math.min(200, +$("csOffset").value || 0));
    saveSettings(); syncChartTypeSelect(); rebuild();
  };
  box.querySelectorAll("input").forEach((el) => (el.onchange = apply));
  $("csOk").onclick = close;
  $("csKeys").onclick = () => { close(); openHelp(); };
  $("csReset").onclick = () => { SET = structuredClone(DEFAULT_SETTINGS); saveSettings(); syncChartTypeSelect(); rebuild(); close(); openSettings(); };
}
function syncChartTypeSelect() { $("ctype").value = SET.chartType; }

// ---------- ranges and go-to-date ----------
function setRange(code) {
  if (!P) return;
  const n = P.time.length, last = new Date(P.time[n - 1] + "T00:00:00Z");
  let from = 0;
  if (code !== "ALL") {
    const d = new Date(last);
    if (code === "YTD") { d.setUTCMonth(0, 1); }
    else { const [k, u] = [parseInt(code), code.slice(-1)]; if (u === "M") d.setUTCMonth(d.getUTCMonth() - k); else d.setUTCFullYear(d.getUTCFullYear() - k); }
    const iso = d.toISOString().slice(0, 10);
    from = P.time.findIndex((t) => t >= iso);
    if (from < 0) from = 0;
  }
  showRange({ from: from - 0.5, to: n - 1 + SET.rightOffset });
}
function goToDate() {
  if (!P) return;
  const d = (prompt("Go to date (YYYY-MM-DD):", P.time[Math.max(0, P.time.length - 120)]) || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return d && toast("Use the format YYYY-MM-DD");
  const i = Math.max(0, barIndexFor(d)), r = chart.timeScale().getVisibleLogicalRange(), w = r ? (r.to - r.from) / 2 : 100;
  showRange({ from: i - w, to: i + w });
  setTimeout(() => chart.setCrosshairPosition(P.close[i], P.time[i], S.main), 50);
}

// ---------- bar replay ----------
const REPLAY = { on: false, picking: false, idx: 0, timer: null, speed: 2 };
const SPEEDS = [0.5, 1, 2, 4, 8, 16];

// The payload cut at bar `end` (inclusive), with header stats recomputed for that day.
function sliceP(F, end) {
  const n = end + 1, cut = (a) => a.slice(0, n);
  const out = { ...F, time: cut(F.time), open: cut(F.open), high: cut(F.high), low: cut(F.low), close: cut(F.close),
                volume: cut(F.volume), volAvg: cut(F.volAvg), ma: Object.fromEntries(Object.entries(F.ma).map(([k, v]) => [k, cut(v)])) };
  if (F.benchmark) out.benchmark = { ...F.benchmark, smooth: cut(F.benchmark.smooth), raw: cut(F.benchmark.raw), rs: cut(F.benchmark.rs) };
  const yb = F.tf === "D" ? D.yearBars[F.kind] : F.tf === "W" ? 52 : 12, a = Math.max(0, n - yb);
  const last = out.close[n - 1], prev = n > 1 ? out.close[n - 2] : NaN;
  const yh = Math.max(...out.high.slice(a)), yl = Math.min(...out.low.slice(a));
  out.stats = { last, change: last - prev, changePct: (last / prev - 1) * 100, avgVolume: out.volAvg[n - 1] || 0,
                offHigh: (last / yh - 1) * 100, yearHigh: yh, yearLow: yl };
  out.lastDate = out.time[n - 1];
  return out;
}
function replayStart() {
  if (!PF) return;
  if (REPLAY.on) return exitReplay();
  REPLAY.picking = true;
  $("replaybar").hidden = false;
  document.body.classList.add("picking");
  renderReplayBar();
  toast("Click a bar on the chart to start the replay there", 3500);
}
function replayAt(idx) {
  stopPlay();
  REPLAY.picking = false; document.body.classList.remove("picking");
  REPLAY.on = true;
  REPLAY.idx = Math.max(1, Math.min(PF.time.length - 1, Math.round(idx)));
  P = sliceP(PF, REPLAY.idx);
  applyData();
  const r = chart.timeScale().getVisibleLogicalRange(), w = r ? r.to - r.from : 200;
  showRange({ from: REPLAY.idx - w * 0.75, to: REPLAY.idx + w * 0.25 });
  renderReplayBar();
}
function replayStep(d) {
  if (!REPLAY.on) return;
  const next = Math.max(1, Math.min(PF.time.length - 1, REPLAY.idx + d));
  if (next === REPLAY.idx) { stopPlay(); return; }
  REPLAY.idx = next;
  const r = chart.timeScale().getVisibleLogicalRange();
  P = sliceP(PF, REPLAY.idx);
  applyData();
  if (r && REPLAY.idx > r.to - 3) chart.timeScale().setVisibleLogicalRange({ from: r.from + d, to: r.to + d });
  renderReplayBar();
  if (REPLAY.idx >= PF.time.length - 1) stopPlay();
}
function stopPlay() { clearInterval(REPLAY.timer); REPLAY.timer = null; renderReplayBar(); }
function togglePlay() {
  if (!REPLAY.on) return;
  if (REPLAY.timer) return stopPlay();
  REPLAY.timer = setInterval(() => replayStep(1), 1000 / REPLAY.speed);
  renderReplayBar();
}
function exitReplay(redraw = true) {
  stopPlay();
  REPLAY.on = false; REPLAY.picking = false; document.body.classList.remove("picking");
  $("replaybar").hidden = true;
  if (redraw && PF) { P = PF; applyData(); }
}
function replayTrade() {
  const t = TRADES.find((x) => x.id === SELECTED);
  if (!t || !PF) return toast("Select a trade in the trade panel first", 3000);
  const saved = P; P = PF; const i = barIndexFor(t.first_date); P = saved;
  replayAt(Math.max(1, i - 15));
}
function renderReplayBar() {
  const b = $("replaybar");
  if (b.hidden) return;
  const n = PF ? PF.time.length : 0;
  b.innerHTML = `<b>Replay</b>` +
    (REPLAY.picking && !REPLAY.on ? '<span class="hint">click a bar to start…</span>' : "") +
    `<button data-r="pick" title="Choose a new start bar">⇤ Start bar</button>` +
    `<button data-r="trade" title="Start 15 bars before the selected trade's entry">Selected trade</button>` +
    `<button data-r="back" ${REPLAY.on ? "" : "disabled"} title="Step back (←)">◀</button>` +
    `<button data-r="play" ${REPLAY.on ? "" : "disabled"} title="Play / pause (Space)">${REPLAY.timer ? "❚❚" : "▶"}</button>` +
    `<button data-r="fwd" ${REPLAY.on ? "" : "disabled"} title="Step forward (→)">▶|</button>` +
    `<select data-r="speed" title="Bars per second">${SPEEDS.map((s) => `<option value="${s}" ${s === REPLAY.speed ? "selected" : ""}>${s}×</option>`).join("")}</select>` +
    (REPLAY.on ? `<span class="pos">${P.time[P.time.length - 1]} · bar ${REPLAY.idx + 1} / ${n}</span>` : "") +
    `<button data-r="exit" class="exit">Exit replay</button>`;
  b.querySelectorAll("button").forEach((x) => (x.onclick = () => ({
    pick: () => { REPLAY.picking = true; document.body.classList.add("picking"); toast("Click a bar to restart the replay there", 2500); },
    trade: replayTrade, back: () => replayStep(-1), fwd: () => replayStep(1), play: togglePlay, exit: () => exitReplay(),
  })[x.dataset.r]()));
  b.querySelector("select").onchange = (e) => { REPLAY.speed = +e.target.value; if (REPLAY.timer) { stopPlay(); togglePlay(); } };
}
function onChartClick(p) {
  if (!REPLAY.picking || !PF || p.logical === undefined || p.logical === null) return;
  if (REPLAY.on) { P = PF; }
  replayAt(Math.min(p.logical, PF.time.length - 1));
}

// ---------- snapshot (the on-screen chart, drawings included) ----------
async function snapshot(copy = false) {
  if (!chart || !P) return;
  const shot = chart.takeScreenshot(), dpr = shot.width / $("chart").clientWidth, th = themeColors();
  const head = Math.round(34 * dpr), out = document.createElement("canvas");
  out.width = shot.width; out.height = shot.height + head;
  const c = out.getContext("2d");
  c.fillStyle = th.bg; c.fillRect(0, 0, out.width, out.height);
  c.drawImage(shot, 0, head);
  const n = P.time.length, s = P.stats, col = s.change >= 0 ? D.colors.up : D.colors.down;
  c.textBaseline = "middle";
  c.font = `700 ${15 * dpr}px -apple-system, "Helvetica Neue", Arial, sans-serif`; c.fillStyle = th.fg;
  const title = `${P.symbol}  ·  ${TF_NAME[P.tf]}  ·  ${P.time[n - 1]}`;
  c.fillText(title, 8 * dpr, head / 2);
  let x = 8 * dpr + c.measureText(title).width + 16 * dpr;
  c.font = `${12 * dpr}px -apple-system, "Helvetica Neue", Arial, sans-serif`;
  const ohlc = `O ${priceText(P.open[n - 1])}  H ${priceText(P.high[n - 1])}  L ${priceText(P.low[n - 1])}  C ${priceText(P.close[n - 1])}`;
  c.fillText(ohlc, x, head / 2); x += c.measureText(ohlc).width + 10 * dpr;
  c.fillStyle = col; c.fillText(`${s.change >= 0 ? "+" : ""}${s.changePct.toFixed(2)}%`, x, head / 2);
  c.fillStyle = th.muted; c.textAlign = "right"; c.fillText("TradeLens", out.width - 8 * dpr, head / 2);
  const legend = STUDIES.filter((st) => st.on && STUDY_TYPES[st.type].plots.length).map((st) => studyLabel(st)).join("   ");
  if (legend) { c.textAlign = "left"; c.font = `${10 * dpr}px -apple-system, sans-serif`; c.fillText(legend, 8 * dpr, head + 10 * dpr); }
  const blob = await new Promise((res) => out.toBlob(res, "image/png"));
  if (copy && navigator.clipboard && window.ClipboardItem) {
    try { await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]); return toast("Chart image copied to the clipboard", 2500); }
    catch (e) { console.warn("clipboard", e); }
  }
  saveBlob(blob, `${P.symbol}_${P.tf}_${P.time[n - 1]}.png`);
}

// ---------- help ----------
function openHelp() {
  const fixed = [
    ["← / → · Space", "Replay: step back / forward · play or pause (while replay is on)"], ["Esc", "Cancel drawing · deselect · close dialog"],
    ...DRAW.TOOLS.filter((t) => t.code).map((t) => [`Alt+${t.code.slice(3)}`, t.label.replace(/ \(.*\)/, "")]),
    ["Del / ⌫", "Delete the selected drawing"], ["⌘/Ctrl+Z · ⌘/Ctrl+Shift+Z", "Undo · redo drawing changes"],
    ["Shift+click", "Measure price, % and bars"], ["Right-click", "Cancel a measurement or half-drawn shape"], ["Shift while drawing", "Keep a line horizontal"], ["Double-click a note", "Edit its text"],
  ];
  const { box } = openDialog("Keyboard shortcuts", "", { wide: true });
  let capturing = null;
  const stop = () => { capturing = null; removeEventListener("keydown", onKey, true); };
  function onKey(e) {
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.key === "Escape") { stop(); return render(); }
    const c = KEYS.combo(e);
    if (!c) { if (!["Shift", "Control", "Alt", "Meta"].includes(e.key)) toast("Ctrl / Cmd / Alt combos are reserved for drawing tools and undo", 3000); return; }
    const id = capturing; stop(); KEYS.assign(id, c); render();
  }
  function render() {
    box.innerHTML = `<p class="keyhint">Click <b>+</b> to add a key to an action, <b>×</b> to remove one. A key can belong to only one action. Changes save automatically.</p>
      <table class="keys">${KEYS.ACTIONS.map((a) => `<tr><td>${a.label}</td><td class="kb">${KEYS.keysOf(a).map((c) => `<kbd>${KEYS.pretty(c)}<b class="kx" data-id="${a.id}" data-c="${c}" title="Remove">×</b></kbd>`).join("")}` +
        `<button class="kadd ${capturing === a.id ? "on" : ""}" data-id="${a.id}">${capturing === a.id ? "Press a key… (Esc cancels)" : "+"}</button></td></tr>`).join("")}</table>
      <div class="dlgbtns"><button id="keyReset">Reset to defaults</button></div>
      <h4 class="keyfixed">Fixed shortcuts</h4><table class="keys">${fixed.map(([k, v]) => `<tr><td>${v}</td><td class="kb"><kbd>${k}</kbd></td></tr>`).join("")}</table>`;
    box.querySelectorAll(".kx").forEach((x) => (x.onclick = () => { KEYS.unassign(x.dataset.id, x.dataset.c); render(); }));
    box.querySelectorAll(".kadd").forEach((x) => (x.onclick = () => { stop(); capturing = x.dataset.id; addEventListener("keydown", onKey, true); render(); }));
    $("keyReset").onclick = () => { stop(); KEYS.reset(); render(); };
  }
  $("dlg").querySelector(".x").addEventListener("click", stop);
  render();
}

// ---------- wiring ----------
function initUI() {
  $("ctype").value = SET.chartType;
  $("ctype").onchange = (e) => { SET.chartType = e.target.value; saveSettings(); rebuild(); };
  $("indBtn").onclick = openIndicators;
  $("setBtn").onclick = openSettings;
  $("replayBtn").onclick = replayStart;
  $("snapBtn").onclick = (e) => snapshot(e.shiftKey);
  $("focusBtn").onclick = () => document.body.classList.toggle("focus");
  $("helpBtn").onclick = openHelp;
  $("rangebar").innerHTML = ["1M", "3M", "6M", "YTD", "1Y", "2Y", "5Y", "ALL"].map((r) => `<button data-range="${r}">${r === "ALL" ? "All" : r}</button>`).join("") +
    '<button id="gotoBtn" title="Go to date (G)">Go to date…</button>';
  $("rangebar").querySelectorAll("[data-range]").forEach((b) => (b.onclick = () => setRange(b.dataset.range)));
  $("gotoBtn").onclick = goToDate;
  // legend controls (eye / gear / ×) for overlays and pane indicators
  $("chartwrap").addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (b && b.closest("#legend, #panelegends")) { e.stopPropagation(); studyAction(b.dataset.act, b.dataset.id); }
  });
  addEventListener("keydown", (e) => {
    if (!$("dlgOverlay").hidden) { if (e.key === "Escape") { e.stopImmediatePropagation(); $("dlg").querySelector(".x")?.click(); } return; }
    if (e.key === "Escape" && REPLAY.picking && !REPLAY.on) { exitReplay(false); return; }
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (REPLAY.on && e.key === "ArrowRight") { e.preventDefault(); return replayStep(1); }
    if (REPLAY.on && e.key === "ArrowLeft") { e.preventDefault(); return replayStep(-1); }
    if (REPLAY.on && e.key === " ") { e.preventDefault(); return togglePlay(); }
    const act = KEYS.find(e);
    if (!act) return;
    if (document.activeElement?.tagName === "BUTTON") document.activeElement.blur();   // so Space doesn't also click a focused button
    act.run();
    e.preventDefault();
  });
  OBJ.init();
  KEYS.applyTitles();
  new ResizeObserver(() => P && placeLog()).observe($("chartwrap"));
}
