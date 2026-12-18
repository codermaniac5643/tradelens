/* Objects panel: one list of everything on the chart (indicators, trade arrows, drawings) with hide / lock / settings / delete. */
const OBJ = (() => {
  const eye = (on) => `<b class="oeye ${on ? "" : "off"}" data-a="eye" title="${on ? "Hide" : "Show"}">${on ? "◉" : "○"}</b>`;
  const x = `<b data-a="del" title="Delete">×</b>`;
  const toolName = (t) => (DRAW.TOOLS.find((k) => k.id === t)?.label || t).replace(/ \(.*\)/, "");
  const open = () => !$("objtree").hidden;

  function render() {
    const box = $("objtree");
    if (!box || box.hidden || typeof STUDIES === "undefined") return;
    const studies = STUDIES.map((s) => {
      const T = STUDY_TYPES[s.type], pl = T.plots[0], col = (pl && s.colors && s.colors[pl.key]) || "#888";
      return `<div class="orow ${s.on ? "" : "dim"}" data-k="study" data-id="${esc(s.id)}"><i style="background:${col}"></i><span class="on">${esc(studyLabel(s))}</span>${eye(s.on)}${T.inputs.length || T.plots.length ? '<b data-a="gear" title="Settings">⚙</b>' : ""}${x}</div>`;
    }).join("");
    const draws = DRAW.objects().map((d) => {
      const p = d.points[0], where = p ? `${p.t} · ${priceText(p.p)}` : "";
      return `<div class="orow ${d.hidden ? "dim" : ""} ${d.selected ? "sel" : ""}" data-k="draw" data-id="${esc(d.id)}"><span class="on" title="${esc(where)}">${esc(toolName(d.type))}${d.text ? ` “${esc(d.text.slice(0, 18))}”` : ""} <small>${esc(where)}</small></span>${eye(!d.hidden)}<b class="olock ${d.locked ? "" : "off"}" data-a="lock" title="${d.locked ? "Unlock" : "Lock"}">${d.locked ? "🔒" : "🔓"}</b>${x}</div>`;
    }).join("");
    box.innerHTML = `<div class="ohead"><b>Objects</b><span class="ox" data-a="close" title="Close (O)">×</span></div>
      <div class="osec">Indicators <small>${STUDIES.length}</small></div>${studies || '<div class="oempty">None</div>'}
      <div class="osec">Trades</div><div class="orow ${SET.show.trades ? "" : "dim"}" data-k="trades"><span class="on">Buy / sell arrows</span>${eye(SET.show.trades)}</div>
      <div class="osec">Drawings <small>${DRAW.count()}</small><span class="oall"><b data-a="hideall" title="Hide / show all drawings">${DRAW.allHidden() ? "Show all" : "Hide all"}</b><b data-a="clearall" title="Delete every drawing on this symbol">Delete all</b></span></div>
      ${draws || '<div class="oempty">No drawings on this symbol</div>'}`;
  }

  function init() {
    const box = $("objtree");
    box.onclick = (e) => {
      const a = e.target.closest("[data-a]")?.dataset.a, row = e.target.closest(".orow");
      if (a === "close") return toggle(false);
      if (a === "hideall") return DRAW.toggleAllHidden();
      if (a === "clearall") return DRAW.clearAll();
      if (!row) return;
      const id = row.dataset.id;
      if (row.dataset.k === "trades") { SET.show.trades = !SET.show.trades; saveSettings(); rebuild(); return render(); }
      if (row.dataset.k === "study") { if (a === "eye" || a === "gear" || a === "del") studyAction(a, id); else if (!a) studyAction("gear", id); return render(); }
      if (a === "eye") DRAW.toggleHidden(id); else if (a === "lock") DRAW.toggleLocked(id); else if (a === "del") DRAW.removeId(id); else DRAW.select(id);
    };
    DRAW.on(render);
    $("objBtn").onclick = () => toggle();
    toggle(localStorage.getItem("chart.objects") === "1");
  }
  function toggle(on = !open()) { $("objtree").hidden = !on; localStorage.setItem("chart.objects", on ? "1" : ""); $("objBtn").classList.toggle("on", on); render(); }
  return { init, render, toggle };
})();
