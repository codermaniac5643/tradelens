/* Keyboard shortcuts: one list of actions, default keys, and the user's own bindings (saved in localStorage).
   A binding is a string such as "ArrowDown", "Space", "I", "Shift+S". Ctrl/Cmd/Alt combos are reserved
   (drawing tools use Alt, undo/redo use Ctrl/Cmd), so they can't be assigned here. */
const KEYS = (() => {
  const click = (sel) => () => document.querySelector(sel)?.click();
  const ACTIONS = [
    { id: "prev",     label: "Previous symbol in the list", keys: ["ArrowUp"],              tip: "Previous symbol in the list", el: "#prevBtn",   run: click("#prevBtn") },
    { id: "next",     label: "Next symbol in the list",     keys: ["ArrowDown", "Space"],   tip: "Next symbol in the list",     el: "#nextBtn",   run: click("#nextBtn") },
    { id: "search",   label: "Search a symbol",             keys: ["/"],                    tip: "Search stock or crypto",      el: "#symbol",    run: () => $("symbol").focus() },
    { id: "side",     label: "Show / hide the watchlist",   keys: ["L"],                    tip: "Hide or show the watchlist",  el: "#sideToggle", run: click("#sideToggle") },
    { id: "star",     label: "Add / remove symbol in list", keys: ["A"],                    tip: "Add / remove this symbol in the selected watchlist", el: "#starBtn", run: click("#starBtn") },
    { id: "tfD",      label: "Daily chart",                 keys: ["D"],                    tip: "Daily",   el: '#tfs [data-tf="D"]', run: click('#tfs [data-tf="D"]') },
    { id: "tfW",      label: "Weekly chart",                keys: ["W"],                    tip: "Weekly",  el: '#tfs [data-tf="W"]', run: click('#tfs [data-tf="W"]') },
    { id: "tfM",      label: "Monthly chart",               keys: ["M"],                    tip: "Monthly", el: '#tfs [data-tf="M"]', run: click('#tfs [data-tf="M"]') },
    { id: "ind",      label: "Indicators",                  keys: ["I"],                    tip: "Indicators",     el: "#indBtn",    run: click("#indBtn") },
    { id: "objects", label: "Objects panel (hide / delete items)", keys: ["O"], tip: "Objects: everything on the chart", el: "#objBtn", run: () => OBJ.toggle() },
    { id: "settings", label: "Chart settings",              keys: [","],                    tip: "Chart settings", el: "#setBtn",    run: click("#setBtn") },
    { id: "replay",   label: "Bar replay on / off",         keys: ["R"],                    tip: "Bar replay",     el: "#replayBtn", run: click("#replayBtn") },
    { id: "snap",     label: "Snapshot (PNG download)",     keys: ["S"],                    tip: "Snapshot: PNG of the chart on screen, drawings included", el: "#snapBtn", run: () => snapshot(false) },
    { id: "snapCopy", label: "Snapshot copied to clipboard", keys: ["Shift+S"],             tip: null, run: () => snapshot(true) },
    { id: "focus",    label: "Focus mode",                  keys: ["F"],                    tip: "Focus mode: hide the sidebar and trade panel", el: "#focusBtn", run: click("#focusBtn") },
    { id: "tradePanel", label: "Show / hide the trades table", keys: ["T"], tip: null, run: () => { SET.show.tradePanel = !SET.show.tradePanel; saveSettings(); rebuild(); } },
    { id: "goto",     label: "Go to date",                  keys: ["G"],                    tip: "Go to date",     el: "#gotoBtn",   run: click("#gotoBtn") },
    { id: "help",     label: "Keyboard shortcuts",          keys: ["?"],                    tip: "Keyboard shortcuts", el: "#helpBtn", run: click("#helpBtn") },
  ];
  const load = () => { try { return JSON.parse(localStorage.getItem("chart.keys") || "{}"); } catch { return {}; } };
  let custom = load();
  const save = () => localStorage.setItem("chart.keys", JSON.stringify(custom));
  const keysOf = (a) => (custom[a.id] ? custom[a.id] : a.keys);

  const NAMES = { ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Space: "Space", Escape: "Esc", Enter: "Enter", Tab: "Tab", Backspace: "⌫", Delete: "Del" };
  const pretty = (c) => c.split("+").map((p) => NAMES[p] || p).join("+");

  // The binding string for a key event, or null for a bare modifier press / reserved combo.
  function combo(e) {
    let k = e.key;
    if (["Shift", "Control", "Alt", "Meta", "Dead", "Unidentified"].includes(k)) return null;
    if (e.ctrlKey || e.metaKey || e.altKey) return null;
    if (k === " ") k = "Space"; else if (k.length === 1) k = k.toUpperCase();
    const shiftable = k.length > 1 || (k >= "A" && k <= "Z");      // Shift matters for letters and named keys, not for "?"
    return (e.shiftKey && shiftable ? "Shift+" : "") + k;
  }
  const find = (e) => { const c = combo(e); return c && ACTIONS.find((a) => keysOf(a).includes(c)); };

  function assign(id, c) {                       // add a key to an action, taking it from any other action
    for (const a of ACTIONS) if (a.id !== id && keysOf(a).includes(c)) custom[a.id] = keysOf(a).filter((x) => x !== c);
    const me = ACTIONS.find((a) => a.id === id);
    custom[id] = [...new Set([...keysOf(me), c])];
    save(); applyTitles();
  }
  function unassign(id, c) { const me = ACTIONS.find((a) => a.id === id); custom[id] = keysOf(me).filter((x) => x !== c); save(); applyTitles(); }
  function reset() { custom = {}; save(); applyTitles(); }

  // Hovering a button shows what it does and which key triggers it.
  function applyTitles() {
    for (const a of ACTIONS) {
      if (!a.el || !a.tip) continue;
      const el = document.querySelector(a.el); if (!el) continue;
      const ks = keysOf(a).map(pretty).join(" / ");
      el.title = ks ? `${a.tip} (${ks})` : a.tip;
    }
  }
  return { ACTIONS, keysOf, pretty, combo, find, assign, unassign, reset, applyTitles };
})();
