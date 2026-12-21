// Voorraadscanner: the web page around the Python code.
//
// The rules live in Python (src/med_expiry_guard). This file only:
//   1. loads Python in the browser (Pyodide) and our .py files,
//   2. keeps the SQLite database file in the browser's own storage (IndexedDB),
//   3. reads DataMatrix codes from the camera (zxing-wasm),
//   4. draws the page ("werkplek": rooms, overview, scanner) and sends every
//      action to Python as JSON.
// Nothing is ever sent to a server.

const PYODIDE_URL = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";
const ZXING_URL = "https://cdn.jsdelivr.net/npm/zxing-wasm@3.1.9/dist/es/reader/index.js";
const PY_DIR = "/home/pyodide";
const DB_PATH = `${PY_DIR}/voorraad.db`;
const IMPORT_PATH = `${PY_DIR}/import.db`;
const PY_FILES = ["__init__.py", "gs1.py", "inventory.py", "web.py"];
const CHANGES = new Set([
  "check_in", "move", "take", "move_loose", "check_out", "check_out_loose", "add_location", "load_sample", "use",
]);

const $ = (id) => document.getElementById(id);
let py = null;       // Pyodide
let app = null;      // the Python WebApp object
let locations = [];  // names of the rooms, from the last overview
let sampleInfo = new Map(); // sample code -> {name, units_per_pack}, to pre-fill the form

// What the overview shows
const view = {
  overview: null,   // last answer of the "overview" action
  location: "",     // "" = all rooms
  status: "",       // "" | "expired" | "soon": filter from the stat cards
  query: "",        // search box
  recent: "",       // "kind:id" of the line changed last, marked "zojuist"
  code: "",         // code shown in the scanner right now
};

// ---------------------------------------------------------------------------
// Browser storage (IndexedDB): one record holding the database file
// ---------------------------------------------------------------------------

function idb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("med-expiry-guard", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("files");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function loadSavedDatabase() {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const request = db.transaction("files").objectStore("files").get("voorraad.db");
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

async function saveDatabase() {
  const bytes = py.FS.readFile(DB_PATH);
  const db = await idb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction("files", "readwrite");
    tx.objectStore("files").put(bytes, "voorraad.db");
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  // Ask the browser not to clear our storage when space runs low.
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}

// ---------------------------------------------------------------------------
// Python
// ---------------------------------------------------------------------------

async function startPython() {
  const { loadPyodide } = await import(PYODIDE_URL + "pyodide.mjs");
  py = await loadPyodide({ indexURL: PYODIDE_URL });
  try {
    py.runPython("import sqlite3");
  } catch {
    await py.loadPackage("sqlite3");
  }

  setLoading("Onze code wordt geladen…");
  py.FS.mkdirTree(`${PY_DIR}/med_expiry_guard`);
  for (const name of PY_FILES) {
    const response = await fetch(`py/med_expiry_guard/${name}`, { cache: "no-cache" });
    if (!response.ok) throw new Error(`${name} kon niet worden geladen (${response.status})`);
    py.FS.writeFile(`${PY_DIR}/med_expiry_guard/${name}`, await response.text());
  }

  setLoading("Je voorraad wordt geopend…");
  const saved = await loadSavedDatabase();
  if (saved) py.FS.writeFile(DB_PATH, saved);
  py.runPython(`
import sys
if "${PY_DIR}" not in sys.path:
    sys.path.insert(0, "${PY_DIR}")
from med_expiry_guard.web import WebApp, is_valid_database
`);
  openApp();
}

function openApp() {
  app = py.globals.get("WebApp")(DB_PATH);
}

function today() {
  // Local date as YYYY-MM-DD (not UTC, so "days left" matches the clock on the wall)
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Send one action to Python. Returns the result, or throws an Error with a Dutch message.
async function call(action, args = {}) {
  const answer = JSON.parse(app.handle(JSON.stringify({ action, today: today(), ...args })));
  if (!answer.ok) throw new Error(answer.error);
  if (CHANGES.has(action)) await saveDatabase();
  return answer.result;
}

// ---------------------------------------------------------------------------
// Small helpers for building the page safely (no innerHTML with data)
// ---------------------------------------------------------------------------

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "class") node.className = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const NL_DATE = new Intl.DateTimeFormat("nl-NL", { day: "2-digit", month: "2-digit", year: "numeric" });
const formatDate = (iso) => NL_DATE.format(new Date(`${iso}T12:00:00`));

const cap = (text) => (text ? text[0].toUpperCase() + text.slice(1) : text);

function daysUntil(iso) {
  const ms = new Date(`${iso}T12:00:00`) - new Date(`${today()}T12:00:00`);
  return Math.round(ms / 86400000);
}

function pluralUnits(count) {
  return `${count} ${count === 1 ? "stuk" : "stuks"}`;
}

function unitsLabel(line) {
  return line.kind === "pack" ? `${line.units}/${line.units_per_pack} in doos` : `${line.units} los`;
}

// expired: past the date. soon: today up to 42 days. fine: later.
// (On the expiry date itself a medicine may still be used, so day 0 is "soon".)
function expiryState(days) {
  if (days < 0) return "expired";
  return days <= 42 ? "soon" : "fine";
}

function expiryLabel(days) {
  if (days < 0) return "verlopen";
  if (days === 0) return "verloopt vandaag";
  return `nog ${days} ${days === 1 ? "dag" : "dagen"}`;
}

function countSummary(lines) {
  const packs = lines.filter((line) => line.kind === "pack").length;
  const loose = lines.filter((line) => line.kind === "loose").reduce((sum, line) => sum + line.units, 0);
  const parts = [];
  if (packs) parts.push(`${packs} ${packs === 1 ? "doos" : "dozen"}`);
  if (loose) parts.push(`${loose} los`);
  return parts.join(" · ");
}

function locationSelect(id, exclude) {
  return el("select", { id, class: "input" }, locations.filter((n) => n !== exclude).map((n) => el("option", { value: n }, cap(n))));
}

// ---------------------------------------------------------------------------
// Icons: 16px line icons in the style of the design
// ---------------------------------------------------------------------------

const ICONS = {
  pack: "M3.5 7.5 12 3l8.5 4.5v9L12 21l-8.5-4.5zM3.5 7.5 12 12l8.5-4.5M12 12v9",              // a closed box
  loose: "M10 3h4M10.5 3v3.5L8 10v9a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2v-9l-2.5-3.5V3M8 14h8",    // an ampoule
  expired: "M8 2.5h8l5.5 5.5v8L16 21.5H8L2.5 16V8zM8 12h8",                                  // stop sign
  soon: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2",                                  // clock
  fine: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12l3 3 5-6",                                // check
  all: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  bag: "M4 8h16v12H4zM9 8V5h6v3M12 11v6M9 14h6",
  fridge: "M6 3h12v18H6zM6 10h12M9 6v2M9 13v3",
  cabinet: "M4 4h16v16H4zM12 4v16M10 12h.01M14 12h.01",
  room: "M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21zM12 7.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
  plus: "M12 5v14M5 12h14",
};

function svgIcon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "i");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

function roomIcon(name) {
  const n = name.toLowerCase();
  if (n.includes("tas")) return "bag";
  if (n.includes("koel")) return "fridge";
  if (n.includes("kast")) return "cabinet";
  return "room";
}

function media(kind, state) {
  return el("span", { class: `media${state ? ` ${state}` : ""}` }, svgIcon(kind));
}

function expiryBadge(days) {
  const state = expiryState(days);
  return el("span", { class: `bdg ${state}` }, svgIcon(state), expiryLabel(days));
}

// Alerts, after the "Alert" component on 21st.dev (sean0205/alert-1, default solid
// look): a coloured row with a filled icon in front of one line of text.
// Icons are Remix Icon "fill" shapes (Apache-2.0), drawn here instead of loaded.
const ALERT_ICONS = {
  // checkbox-circle-fill: fine to use
  ok: "M12 22C17.5228 22 22 17.5228 22 12C22 6.47715 17.5228 2 12 2C6.47715 2 2 6.47715 2 12C2 17.5228 6.47715 22 12 22ZM17.4571 9.45711L11 15.9142L6.79289 11.7071L8.20711 10.2929L11 13.0858L16.0429 8.04289L17.4571 9.45711Z",
  // error-warning-fill: expires soon, or something went wrong
  soon: "M12 22C6.47715 22 2 17.5228 2 12C2 6.47715 6.47715 2 12 2C17.5228 2 22 6.47715 22 12C22 17.5228 17.5228 22 12 22ZM11 15V17H13V15H11ZM11 7V13H13V7H11Z",
  // spam-3-fill, a stop sign: do not use
  expired: "M15.936 2.50098L21.501 8.06595V15.936L15.936 21.501H8.06595L2.50098 15.936V8.06595L8.06595 2.50098H15.936ZM8.00024 11.0002V13.0002H16.0002V11.0002H8.00024Z",
  // information-fill: nothing to do here
  none: "M12 22C6.47715 22 2 17.5228 2 12C2 6.47715 6.47715 2 12 2C17.5228 2 22 6.47715 22 12C22 17.5228 17.5228 22 12 22ZM11 11V17H13V11H11ZM11 7V9H13V7H11Z",
};
ALERT_ICONS.error = ALERT_ICONS.soon;

// state: ok | soon | expired | error | none
function alertBox(state, text) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ALERT_ICONS[state]);
  svg.append(path);
  const urgent = state === "expired" || state === "error";
  return el("div", { class: `alert ${state}`, role: urgent ? "alert" : "status" },
    el("span", { class: "alert-icon" }, svg),
    el("span", { class: "alert-title" }, text),
  );
}

// ---------------------------------------------------------------------------
// Small page helpers
// ---------------------------------------------------------------------------

// toast("2 stuks naar dokterstas", "Adrenaline 1 mg/ml ampul, batch DEMO1")
function toast(title, sub = "", bad = false) {
  const t = $("toast");
  t.className = `card toast${bad ? " bad" : ""}`;
  t.replaceChildren(
    svgIcon(bad ? "expired" : "fine"),
    el("div", {}, el("div", { class: "toast-title" }, title), sub ? el("div", { class: "toast-sub" }, sub) : null),
  );
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 3500);
}

function setLoading(text) {
  $("loading-text").textContent = text;
}

// Run an action from a button; show errors inside the given container.
async function run(button, errorBox, work) {
  button.disabled = true;
  errorBox.replaceChildren();
  try {
    await work();
  } catch (error) {
    errorBox.replaceChildren(alertBox("error", error.message));
  } finally {
    button.disabled = false;
  }
}

// Rebuild a code from a stock line (packs are recognised by product code + serial).
function codeFor(line) {
  const [y, m, d] = line.expiry.split("-");
  return `(01)${line.gtin}(17)${y.slice(2)}${m}${d}(10)${line.batch || ""}(21)${line.serial}`;
}

const lineKey = (line) => `${line.kind}:${line.id}`;

// After a change: mark the changed line, redraw the overview, tell the user.
async function changed(line, title, sub) {
  if (line) view.recent = lineKey(line);
  await refreshOverview();
  toast(title, sub);
}

// ---------------------------------------------------------------------------
// Overview: rooms, stat cards, "Aandacht nodig" and the stock table
// ---------------------------------------------------------------------------

function allLines() {
  if (!view.overview) return [];
  return view.overview.by_location
    .flatMap((group) => group.lines)
    .sort((a, b) => a.expiry.localeCompare(b.expiry) || a.name.localeCompare(b.name) || (a.kind === b.kind ? 0 : a.kind === "pack" ? -1 : 1));
}

const inScope = (lines) => (view.location ? lines.filter((line) => line.location === view.location) : lines);

async function refreshOverview() {
  view.overview = await call("overview");
  locations = view.overview.locations;
  if (view.location && !locations.includes(view.location)) view.location = "";
  $("load-sample").disabled = !view.overview.empty;
  renderOverview();
  return view.overview;
}

function renderOverview() {
  const lines = allLines();
  renderLocations(lines);
  const scoped = inScope(lines);
  renderStats(scoped);
  renderAttention(scoped);
  renderTable(scoped);
}

function setLocation(name) {
  view.location = name;
  $("crumb-location").textContent = name ? cap(name) : "Alles";
  renderOverview();
}

function renderLocations(lines) {
  const count = (name) => (name ? lines.filter((line) => line.location === name).length : lines.length);
  const entries = [["", "Alles", "all"], ...locations.map((name) => [name, cap(name), roomIcon(name)])];

  // side bar (desktop)
  const side = entries.map(([name, label, iconName]) =>
    el("button", { type: "button", class: "nav", "aria-current": String(view.location === name), onclick: () => setLocation(name) },
      svgIcon(iconName), label, el("span", { class: "n" }, count(name))));
  const sideAdd = el("button", { type: "button", class: "nav mu", "aria-expanded": "false" }, svgIcon("plus"), "Ruimte toevoegen");
  const sideForm = addLocationForm("side-add", () => { sideForm.hidden = true; sideAdd.setAttribute("aria-expanded", "false"); });
  sideForm.hidden = true;
  sideAdd.addEventListener("click", () => {
    sideForm.hidden = !sideForm.hidden;
    sideAdd.setAttribute("aria-expanded", String(!sideForm.hidden));
    if (!sideForm.hidden) sideForm.querySelector("input").focus();
  });
  $("side-locations").replaceChildren(...side, sideAdd, sideForm);

  // chips (phone)
  const chips = entries.map(([name, label]) =>
    el("button", { type: "button", class: "btn", "aria-current": String(view.location === name), onclick: () => setLocation(name) },
      label, el("span", { class: "n" }, count(name))));
  const chipAdd = el("button", { type: "button", class: "btn square", "aria-label": "Ruimte toevoegen", "aria-expanded": "false" }, svgIcon("plus"));
  const chipForm = addLocationForm("chip-add", () => { chipForm.hidden = true; chipAdd.setAttribute("aria-expanded", "false"); });
  chipForm.hidden = true;
  chipAdd.addEventListener("click", () => {
    chipForm.hidden = !chipForm.hidden;
    chipAdd.setAttribute("aria-expanded", String(!chipForm.hidden));
    if (!chipForm.hidden) chipForm.querySelector("input").focus();
  });
  const wrap = $("chip-locations");
  wrap.replaceChildren(...chips, chipAdd);
  document.querySelectorAll(".chip-add").forEach((form) => form.remove());
  wrap.after(chipForm);
}

function addLocationForm(className, done) {
  const input = el("input", { class: "input", placeholder: "bijvoorbeeld visitetas 2", autocomplete: "off", "aria-label": "Naam van de ruimte" });
  const submit = el("button", { class: "btn" }, "Toevoegen");
  const form = el("form", { class: className }, input, submit);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await call("add_location", { name: input.value });
      const name = input.value.trim();
      done();
      await refreshOverview();
      toast(`Ruimte ${cap(name)} toegevoegd`);
    } catch (error) {
      toast(error.message, "", true);
    }
  });
  return form;
}

function renderStats(lines) {
  const expired = lines.filter((line) => line.days < 0);
  const soon = lines.filter((line) => line.days >= 0 && line.days <= 42);
  const rooms = new Set(lines.map((line) => line.location)).size;

  const statCard = ({ label, value, mark, foot, filter }) => {
    const attrs = { type: "button", class: "stat" };
    if (filter) {
      attrs["aria-pressed"] = String(view.status === filter);
      attrs.onclick = () => { view.status = view.status === filter ? "" : filter; renderOverview(); };
    } else {
      attrs.onclick = () => { view.status = ""; view.query = ""; $("search").value = ""; renderOverview(); };
    }
    return el("button", attrs,
      el("span", { class: "stat-label" }, label),
      el("span", { class: "stat-value" }, String(value), mark && value ? el("span", { class: `mark ${mark}` }, svgIcon(mark)) : null),
      el("span", { class: "stat-foot" }, foot),
    );
  };

  $("stats").replaceChildren(
    statCard({
      label: "Verlopen", value: expired.length, mark: "expired", filter: "expired",
      foot: expired.length
        ? [el("span", { class: "bdg expired" }, svgIcon("expired"), countSummary(expired)), el("span", { class: "mu" }, "nu weggooien")]
        : el("span", { class: "mu" }, "Niets verlopen"),
    }),
    statCard({
      label: "Verloopt binnen 42 dagen", value: soon.length, mark: "soon", filter: "soon",
      foot: soon.length
        ? el("span", { class: "bdg soon" }, svgIcon("soon"), countSummary(soon))
        : el("span", { class: "mu" }, "Niets binnenkort"),
    }),
    statCard({
      label: "Totaal op voorraad", value: lines.length,
      foot: lines.length
        ? [el("span", { class: "strong" }, countSummary(lines)),
           el("span", { class: "mu" }, view.location ? `in ${view.location}` : `in ${rooms} ${rooms === 1 ? "ruimte" : "ruimtes"}`)]
        : el("span", { class: "mu" }, "Nog leeg"),
    }),
  );
}

function renderAttention(lines) {
  const urgent = lines.filter((line) => line.days <= 42);
  const head = el("div", { class: "section-head" },
    el("h2", { id: "attention-title" }, "Aandacht nodig"),
    el("p", { class: "mu sub" }, "Verlopen of verloopt binnen 42 dagen"),
  );
  if (!urgent.length) {
    $("attention").replaceChildren(head, el("p", { class: "att-empty" }, svgIcon("fine"), "Niets dat binnen 42 dagen verloopt."));
    return;
  }
  const rows = urgent.map((line) => {
    const state = expiryState(line.days);
    const when = line.days < 0 ? `verlopen sinds ${formatDate(line.expiry)}` : expiryLabel(line.days);
    const amount = line.kind === "pack" ? `doos ${line.units}/${line.units_per_pack}` : `${line.units} los`;
    const button = line.days < 0
      ? el("button", { type: "button", class: "btn dan small-btn" }, "Weggooien")
      : el("button", { type: "button", class: "btn small-btn" }, "Gebruiken");
    // Both open the scanner in "Gebruiken" for this box: there the doctor picks the
    // place, and an expired box only offers "Weggooien".
    button.addEventListener("click", () => openCode(codeFor(line), "use"));
    return el("div", { class: "att-row" },
      media(state === "expired" ? "expired" : "soon", state),
      el("div", { class: "grow" },
        el("div", { class: "att-name" }, line.name),
        el("div", { class: "att-meta" }, `${cap(line.location)} · ${amount} · `, el("span", { class: state }, when)),
      ),
      button,
    );
  });
  $("attention").replaceChildren(head, ...rows);
}

function renderTable(scoped) {
  const query = view.query.trim().toLowerCase();
  let lines = scoped;
  if (view.status === "expired") lines = lines.filter((line) => line.days < 0);
  if (view.status === "soon") lines = lines.filter((line) => line.days >= 0 && line.days <= 42);
  if (query) lines = lines.filter((line) => [line.name, line.batch, line.serial].some((v) => (v || "").toLowerCase().includes(query)));

  const where = view.location ? cap(view.location) : "Alle ruimtes";
  const which = { expired: "alleen verlopen", soon: "alleen wat binnen 42 dagen verloopt" }[view.status];
  $("stock-sub").textContent = which ? `${where}, ${which}` : `${where}, eerst wat het snelst verloopt`;

  const box = $("stock");
  if (view.overview.empty) {
    box.replaceChildren(el("div", { class: "empty" },
      el("p", {}, "Nog geen voorraad. Scan een doos of laad de voorbeeldvoorraad."),
      el("button", { type: "button", class: "btn", onclick: loadSample }, "Voorbeeldvoorraad laden")));
    return;
  }
  if (!lines.length) {
    box.replaceChildren(el("p", { class: "empty" }, query ? "Niets gevonden." : "Niets in deze selectie."));
    return;
  }
  const body = el("tbody");
  for (const line of lines) body.append(...stockRows(line));
  box.replaceChildren(el("table", { class: "stock" },
    el("caption", { class: "visually-hidden" }, "Voorraad: product, locatie, aantal en houdbaarheid"),
    el("thead", {}, el("tr", {},
      el("th", { scope: "col" }, "Product"),
      el("th", { scope: "col", class: "col-location" }, "Locatie"),
      el("th", { scope: "col", class: "num" }, "Aantal"),
      el("th", { scope: "col", class: "num" }, "Houdbaar"),
    )),
    body,
  ));
}

function stockRows(line) {
  const errors = el("div");
  const area = el("div");
  const actions = el("div", { class: "row-actions" });
  if (line.kind === "pack") {
    actions.append(
      el("button", { type: "button", class: "btn small-btn", onclick: () => openCode(codeFor(line), "manage") }, "Openen in scanner"),
      el("button", { type: "button", class: "btn small-btn", onclick: () => openCode(codeFor(line), "use") }, "Gebruiken"),
    );
  } else {
    actions.append(
      el("button", { type: "button", class: "btn small-btn", onclick: () => area.replaceChildren(looseMoveForm(line, errors)) }, "Verplaatsen"),
      el("button", { type: "button", class: "btn dan small-btn", onclick: () => area.replaceChildren(looseCheckOutForm(line, errors)) }, "Afboeken"),
    );
  }
  const detail = el("tr", { class: "detail", hidden: true }, el("td", { colspan: "4" }, actions, area, errors));
  const toggle = el("button", { type: "button", class: "row-toggle", "aria-expanded": "false" }, line.name);
  toggle.addEventListener("click", () => {
    const open = detail.hidden;
    detail.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
  });
  const recent = view.recent === lineKey(line);
  const row = el("tr", { class: `item${recent ? " recent" : ""}` },
    el("td", {},
      el("div", { class: "product" },
        media(line.kind),
        el("div", {},
          el("div", {}, toggle, recent ? el("span", { class: "bdg new" }, "zojuist") : null),
          el("div", { class: "mono" }, line.batch || "–", el("span", { class: "loc-short" }, ` · ${line.location}`)),
        ),
      ),
    ),
    el("td", { class: "col-location" }, cap(line.location)),
    el("td", { class: "num" }, line.kind === "pack" ? `${line.units}/${line.units_per_pack}` : `${line.units} los`),
    el("td", { class: "num" },
      expiryBadge(line.days),
      el("div", { class: "mono date" }, line.days < 0 ? `sinds ${formatDate(line.expiry)}` : formatDate(line.expiry)),
    ),
  );
  return [row, detail];
}

function countField(max, value) {
  return el("label", {}, el("span", { class: "field-label" }, "Hoeveel stuks?"),
    el("input", { class: "input count", type: "number", min: "1", max: String(max), value: String(value), inputmode: "numeric" }));
}

function reasonField() {
  return el("label", {}, el("span", { class: "field-label" }, "Waarom?"),
    el("select", { class: "input reason" },
      el("option", { value: "used" }, "Gebruikt"),
      el("option", { value: "discarded" }, "Weggegooid (bijvoorbeeld verlopen)")));
}

function looseMoveForm(line, errors) {
  const submit = el("button", { class: "btn pri" }, "Verplaatsen");
  const form = el("form", {},
    countField(line.units, line.units),
    el("label", {}, el("span", { class: "field-label" }, "Naar welke ruimte?"), locationSelect(null, line.location)),
    submit,
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(submit, errors, async () => {
      const count = parseInt(form.querySelector(".count").value, 10);
      const location = form.querySelector("select").value;
      const moved = await call("move_loose", { id: line.id, count, location });
      await changed(moved, `${pluralUnits(count)} naar ${location}`, line.name);
    });
  });
  return form;
}

function looseCheckOutForm(line, errors) {
  const submit = el("button", { class: "btn dan" }, "Afboeken");
  const form = el("form", {}, countField(line.units, 1), reasonField(), submit);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(submit, errors, async () => {
      const count = parseInt(form.querySelector(".count").value, 10);
      await call("check_out_loose", { id: line.id, count, reason: form.querySelector(".reason").value });
      await changed(null, `${pluralUnits(count)} afgeboekt`, line.name);
    });
  });
  return form;
}

// ---------------------------------------------------------------------------
// Scanner: a column on desktop, a sheet from the bottom on a phone
// ---------------------------------------------------------------------------

const sheetQuery = window.matchMedia("(max-width: 1099px)");
const isSheet = () => sheetQuery.matches;

function openScanner({ start = false } = {}) {
  if (isSheet()) {
    document.body.classList.add("scanner-open");
    $("scanner-backdrop").hidden = false;
    const scanner = $("scanner");
    scanner.setAttribute("role", "dialog");
    scanner.setAttribute("aria-modal", "true");
    $("scanner-close").focus();
  } else {
    $("scanner").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  if (start && !stream) startCamera();
}

function closeScanner() {
  if (!document.body.classList.contains("scanner-open")) return;
  document.body.classList.remove("scanner-open");
  $("scanner-backdrop").hidden = true;
  const scanner = $("scanner");
  scanner.removeAttribute("role");
  scanner.removeAttribute("aria-modal");
  stopCamera();
  $("fab-scan").focus();
}

// Open the scanner on a box from the overview.
async function openCode(code, mode) {
  if (mode !== scanMode) setMode(mode, { keepResult: true });
  openScanner();
  await showCode(code);
}

let scanMode = readMode();

function readMode() {
  try {
    return localStorage.getItem("scan-mode") === "use" ? "use" : "manage";
  } catch {
    return "manage"; // storage blocked: start in the normal mode
  }
}

function setMode(mode, { keepResult = false } = {}) {
  scanMode = mode;
  try { localStorage.setItem("scan-mode", mode); } catch { /* not remembered, that is fine */ }
  $("mode-manage").setAttribute("aria-pressed", String(mode === "manage"));
  $("mode-use").setAttribute("aria-pressed", String(mode === "use"));
  $("mode-hint").textContent = mode === "use"
    ? "Scan de doos vlak voordat je het middel gebruikt. We controleren de houdbaarheid en boeken het af."
    : "Scan een doos om hem in te boeken, stuks eruit te halen, te verplaatsen of af te boeken.";
  if (!keepResult && view.code) showCode(view.code);
}

async function showCode(code) {
  code = code.trim();
  view.code = code;
  const result = $("result");
  let info;
  try {
    info = await call("lookup", { code });
  } catch (error) {
    view.code = "";
    result.replaceChildren(alertBox("error", error.message));
    return;
  }
  result.replaceChildren(scanMode === "use" ? useCard(code, info) : card(code, info));
}

// "Inboeken en beheren": the card for one box
function card(code, info) {
  const { scan, status, product, line } = info;
  const errors = el("div");
  const what = {
    new: "nog niet ingeboekt",
    empty: "leeg",
    used: "afgeboekt als gebruikt",
    discarded: "afgeboekt als weggegooid",
  };
  const where = line ? `${line.location} · ${unitsLabel(line)}` : what[status] || "niet op voorraad";
  const days = scan.expiry ? (line ? line.days : daysUntil(scan.expiry)) : null;
  const body = el("div", { class: "box" },
    el("div", { class: "box-head" },
      media(line && line.kind === "loose" ? "loose" : "pack"),
      el("div", { class: "grow" },
        el("div", { class: "box-name" }, product ? product.name : "Onbekend product"),
        el("div", { class: "mono" }, `${scan.batch || "–"} · ${where}`),
      ),
    ),
    el("div", { class: "box-line" },
      scan.expiry
        ? [el("span", { class: "mu" }, `Houdbaar tot ${formatDate(scan.expiry)}`), expiryBadge(days)]
        : el("span", { class: "mu" }, "Geen vervaldatum in de code"),
    ),
    el("div", { class: "mono" }, `Serienummer ${scan.serial || "–"} · product ${scan.gtin}`),
  );

  if (status === "new") body.append(checkInForm(code, product, errors));
  else if (status === "in_stock") body.append(...packActions(code, line, errors));
  else body.append(alertBox("none", `Deze doos is ${what[status] || "niet meer op voorraad"}.`));
  body.append(errors);
  return body;
}

function checkInForm(code, product, errors) {
  const sample = sampleInfo.get(code);
  const form = el("form", {},
    el("label", {}, el("span", { class: "field-label" }, "In welke ruimte leg je deze doos?"), locationSelect(null)),
  );
  let name = null;
  let units = null;
  if (!product) {
    name = el("input", { class: "input", required: true, value: sample?.name, placeholder: "bijvoorbeeld Adrenaline 1 mg/ml" });
    units = el("input", { class: "input", type: "number", min: "1", required: true, value: sample?.units_per_pack, inputmode: "numeric" });
    form.append(
      el("p", { class: "mu small" }, "Dit product kennen we nog niet. Vul het één keer in; daarna onthouden we het."),
      el("label", {}, el("span", { class: "field-label" }, "Naam"), name),
      el("label", {}, el("span", { class: "field-label" }, "Stuks per doos"), units),
    );
  }
  const submit = el("button", { class: "btn pri" }, "Inboeken");
  form.append(submit);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(submit, errors, async () => {
      const args = { code, location: form.querySelector("select").value };
      if (!product) {
        args.name = name.value;
        args.units_per_pack = parseInt(units.value, 10);
      }
      const line = await call("check_in", args);
      await changed(line, `Ingeboekt in ${args.location}`, line.name);
      await showCode(code);
    });
  });
  return form;
}

function packActions(code, line, errors) {
  const area = el("div");
  const show = (form) => area.replaceChildren(form);
  return [
    el("div", { class: "row-actions" },
      el("button", { type: "button", class: "btn pri", onclick: () => show(takeForm(code, line, errors)) }, "Stuks eruit"),
      el("button", { type: "button", class: "btn", onclick: () => show(moveForm(code, line, errors)) }, "Verplaatsen"),
      el("button", { type: "button", class: "btn dan", onclick: () => show(checkOutForm(code, line, errors)) }, "Afboeken"),
    ),
    area,
  ];
}

function takeForm(code, line, errors) {
  const count = el("input", { class: "input", type: "number", min: "1", max: String(line.units), value: "1", inputmode: "numeric" });
  const submit = el("button", { class: "btn pri" }, "Eruit halen");
  const form = el("form", {},
    el("label", {}, el("span", { class: "field-label" }, `Hoeveel stuks? (nog ${line.units} in de doos)`), count),
    el("label", {}, el("span", { class: "field-label" }, "Waar gaan ze heen?"), locationSelect(null)),
    submit,
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(submit, errors, async () => {
      const n = parseInt(count.value, 10);
      const location = form.querySelector("select").value;
      const loose = await call("take", { code, count: n, location });
      await changed(loose, `${pluralUnits(n)} naar ${location}`, `${line.name}, batch ${line.batch || "–"}`);
      await showCode(code);
    });
  });
  return form;
}

function moveForm(code, line, errors) {
  const submit = el("button", { class: "btn pri" }, "Verplaatsen");
  const form = el("form", {},
    el("label", {}, el("span", { class: "field-label" }, "Naar welke ruimte?"), locationSelect(null, line.location)),
    submit,
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(submit, errors, async () => {
      const location = form.querySelector("select").value;
      const moved = await call("move", { code, location });
      await changed(moved, `Verplaatst naar ${location}`, line.name);
      await showCode(code);
    });
  });
  return form;
}

function checkOutForm(code, line, errors) {
  const submit = el("button", { class: "btn dan" }, "Afboeken");
  const form = el("form", {},
    reasonField(),
    el("p", { class: "mu small" }, `De hele doos gaat uit de voorraad (${pluralUnits(line.units)}).`),
    submit,
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(submit, errors, async () => {
      await call("check_out", { code, reason: form.querySelector(".reason").value });
      await changed(null, "Doos afgeboekt", line.name);
      await showCode(code);
    });
  });
  return form;
}

// "Gebruiken": check a box right before use and book it out

function placeLabel(place) {
  return place.kind === "pack"
    ? `In de doos · ${place.location} · ${pluralUnits(place.units)}`
    : `Los · ${place.location} · ${pluralUnits(place.units)}`;
}

function useBanner(info) {
  const { scan, status, places } = info;
  if (status === "new") return ["none", "Deze doos is nog niet ingeboekt."];
  if (!places.length) return ["none", "Van deze doos is niets meer op voorraad."];
  const days = daysUntil(scan.expiry);
  if (days < 0) return ["expired", `Niet gebruiken: verlopen sinds ${formatDate(scan.expiry)}`];
  if (days === 0) return ["soon", "Verloopt vandaag: alleen vandaag nog te gebruiken"];
  if (days <= 42) return ["soon", `Goed te gebruiken · nog ${days} ${days === 1 ? "dag" : "dagen"}`];
  return ["ok", `Goed te gebruiken · nog ${days} dagen houdbaar`];
}

function useCard(code, info) {
  const { scan, status, product, places } = info;
  const errors = el("div");
  const [state, text] = useBanner(info);
  const body = el("div", { class: "box" },
    alertBox(state, text),
    el("div", {},
      el("div", { class: "use-name" }, product ? product.name : "Onbekend product"),
      el("div", { class: "mono" }, `${scan.batch || "–"} · houdbaar tot ${scan.expiry ? formatDate(scan.expiry) : "onbekend"}`),
    ),
  );
  if (status === "new") {
    body.append(el("div", { class: "row-actions" },
      el("button", { type: "button", class: "btn", onclick: () => setMode("manage") }, "Inboeken")));
  } else if (state === "expired") {
    body.append(discardList(code, places, product, errors));
  } else if (places.length) {
    body.append(useForm(code, places, product, errors));
  }
  body.append(errors);
  return body;
}

function useForm(code, places, product, errors) {
  const count = el("input", { id: "use-count", class: "input", type: "number", min: "1", max: String(places[0].units), value: "1", inputmode: "numeric" });
  const options = places.map((place, index) => {
    const radio = el("input", { type: "radio", name: "place", value: String(index), checked: index === 0 });
    radio.addEventListener("change", () => {
      count.max = String(place.units);
      if (parseInt(count.value, 10) > place.units) count.value = String(place.units);
    });
    return el("label", { class: "option" }, radio, el("span", {}, placeLabel(place)));
  });
  const submit = el("button", { class: "btn pri big" }, "Gebruikt");
  const form = el("form", {},
    el("fieldset", { class: "places" }, el("legend", {}, "Waar komt het vandaan?"), options),
    el("div", { class: "inline-row" }, el("label", { for: "use-count", class: "field-label" }, "Hoeveel stuks?"), count),
    submit,
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const place = places[parseInt(form.querySelector("input[name=place]:checked").value, 10)];
    const used = parseInt(count.value, 10);
    run(submit, errors, async () => {
      await call("use", { code, count: used, loose_id: place.kind === "loose" ? place.id : null });
      view.recent = place.units > used ? lineKey(place) : "";
      await changed(null, `${pluralUnits(used)} afgeboekt als gebruikt`, product ? product.name : "");
      await showCode(code);
    });
  });
  return form;
}

function discardList(code, places, product, errors) {
  return el("div", { class: "places" },
    el("p", { class: "mu small" }, "Gooi deze stuks weg volgens het protocol van de praktijk en boek ze hier af."),
    places.map((place) => {
      const button = el("button", { type: "button", class: "btn dan small-btn" }, "Weggooien");
      button.addEventListener("click", () => run(button, errors, async () => {
        if (place.kind === "pack") await call("check_out", { code, reason: "discarded" });
        else await call("check_out_loose", { id: place.id, count: place.units, reason: "discarded" });
        await changed(null, `${pluralUnits(place.units)} afgeboekt als weggegooid`, product ? product.name : "");
        await showCode(code);
      }));
      return el("div", { class: "discard-row" }, el("span", {}, placeLabel(place)), button);
    }),
  );
}

// ---------------------------------------------------------------------------
// Camera
// ---------------------------------------------------------------------------

let stream = null;
let scanTimer = null;
let zxing = null;

async function startCamera() {
  const message = $("camera-message");
  message.hidden = true;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    showCameraMessage("Deze browser geeft geen toegang tot de camera. Typ de code over of probeer een andere browser.");
    return;
  }
  $("camera-start").disabled = true;
  try {
    zxing = zxing || (await loadZxing());
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
  } catch (error) {
    $("camera-start").disabled = false;
    const denied = error && (error.name === "NotAllowedError" || error.name === "SecurityError");
    showCameraMessage(denied
      ? "We kregen geen toegang tot de camera. Sta de camera toe in je browser, of typ de code over."
      : "De camera kon niet worden gestart. Typ de code over of probeer het opnieuw.");
    return;
  }
  const video = $("video");
  video.srcObject = stream;
  await video.play();
  $("camera-idle").hidden = true;
  $("camera-stop").hidden = false;
  document.querySelector(".camera").classList.add("scanning");
  scanFrame();
}

// The reader fetches its .wasm file from fastly.jsdelivr.net by default; we point it
// at cdn.jsdelivr.net so the Content-Security-Policy only has to allow one host.
async function loadZxing() {
  const module = await import(ZXING_URL);
  const base = ZXING_URL.slice(0, ZXING_URL.indexOf("/dist/") + "/dist/".length);
  module.prepareZXingModule({
    overrides: {
      locateFile: (path, prefix) => {
        const match = path.match(/_(.+?)\.wasm$/);
        return match ? `${base}${match[1]}/${path}` : prefix + path;
      },
    },
  });
  return module;
}

function stopCamera() {
  clearTimeout(scanTimer);
  if (stream) stream.getTracks().forEach((track) => track.stop());
  stream = null;
  $("video").srcObject = null;
  $("camera-idle").hidden = false;
  $("camera-start").disabled = false;
  $("camera-stop").hidden = true;
  document.querySelector(".camera").classList.remove("scanning");
}

const canvas = document.createElement("canvas");
async function scanFrame() {
  if (!stream) return;
  const video = $("video");
  if (video.videoWidth) {
    const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    try {
      const results = await zxing.readBarcodes(ctx.getImageData(0, 0, canvas.width, canvas.height), {
        formats: ["DataMatrix"], tryHarder: true, maxNumberOfSymbols: 1,
      });
      const hit = results.find((r) => r.isValid && r.text);
      if (hit) {
        stopCamera();
        if (navigator.vibrate) navigator.vibrate(60);
        $("manual-code").value = hit.text.replace(/\x1d/g, "<GS>");
        await showCode(hit.text);
        return;
      }
    } catch (error) {
      console.warn("Reading the frame failed", error);
    }
  }
  scanTimer = setTimeout(scanFrame, 250);
}

function showCameraMessage(text) {
  const message = $("camera-message");
  message.replaceChildren(alertBox("soon", text));
  message.hidden = false;
}

// ---------------------------------------------------------------------------
// Export, import, sample stock (the menu under the practice name)
// ---------------------------------------------------------------------------

function exportDatabase() {
  const blob = new Blob([py.FS.readFile(DB_PATH)], { type: "application/vnd.sqlite3" });
  const link = el("a", { href: URL.createObjectURL(blob), download: `voorraad-${today()}.db` });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  toast("Voorraad geëxporteerd", "Bewaar het bestand op een veilige plek.");
}

async function importDatabase(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  py.FS.writeFile(IMPORT_PATH, bytes);
  const valid = py.globals.get("is_valid_database")(IMPORT_PATH);
  py.FS.unlink(IMPORT_PATH);
  if (!valid) {
    toast("Dit is geen voorraadbestand", "Kies een bestand dat met Exporteren is gemaakt.", true);
    return;
  }
  if (!confirm("Dit vervangt de huidige voorraad op dit apparaat. Doorgaan?")) return;
  app.close();
  py.FS.writeFile(DB_PATH, bytes);
  openApp();
  await saveDatabase();
  view.recent = "";
  view.code = "";
  await refreshOverview();
  $("result").replaceChildren();
  toast("Voorraad geïmporteerd");
}

async function loadSample() {
  try {
    await call("load_sample");
    view.recent = "";
    await refreshOverview();
    toast("Voorbeeldvoorraad geladen", "Verzonnen dozen in drie ruimtes.");
  } catch (error) {
    toast(error.message, "", true);
  }
}

async function showSampleCodes() {
  const samples = await call("sample_codes");
  sampleInfo = new Map(samples.map((s) => [s.code, s]));
  $("sample-codes").replaceChildren(
    ...samples.map((s) => el("button", { type: "button", class: "btn", onclick: () => { $("manual-code").value = s.code; showCode(s.code); } }, s.label)),
  );
}

// ---------------------------------------------------------------------------
// Menu, side bar and start-up
// ---------------------------------------------------------------------------

function setMenu(open) {
  $("practice-menu").hidden = !open;
  $("practice-button").setAttribute("aria-expanded", String(open));
  if (open) $("practice-menu").querySelector("[role=menuitem]:not(:disabled)")?.focus();
}

function wireMenu() {
  const button = $("practice-button");
  const menu = $("practice-menu");
  button.addEventListener("click", () => setMenu(menu.hidden));
  document.addEventListener("click", (event) => {
    if (!menu.hidden && !menu.contains(event.target) && !button.contains(event.target)) setMenu(false);
  });
  menu.addEventListener("keydown", (event) => {
    const items = [...menu.querySelectorAll("[role=menuitem]:not(:disabled)")];
    const at = items.indexOf(document.activeElement);
    if (event.key === "ArrowDown") { event.preventDefault(); items[(at + 1) % items.length]?.focus(); }
    if (event.key === "ArrowUp") { event.preventDefault(); items[(at - 1 + items.length) % items.length]?.focus(); }
  });
  $("export").addEventListener("click", () => { setMenu(false); exportDatabase(); });
  $("import").addEventListener("click", () => { setMenu(false); $("import-file").click(); });
  $("load-sample").addEventListener("click", () => { setMenu(false); loadSample(); });
  $("import-file").addEventListener("change", (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    if (file) importDatabase(file).catch((error) => toast(error.message, "", true));
  });
}

function wireLayout() {
  $("toggle-sidebar").addEventListener("click", () => {
    const collapsed = document.body.classList.toggle("side-collapsed");
    $("toggle-sidebar").setAttribute("aria-expanded", String(!collapsed));
  });
  $("side-search").addEventListener("click", () => $("search").focus());
  $("side-scan").addEventListener("click", () => openScanner({ start: true }));
  $("fab-scan").addEventListener("click", () => openScanner({ start: true }));
  $("scanner-close").addEventListener("click", closeScanner);
  $("scanner-backdrop").addEventListener("click", closeScanner);
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!$("practice-menu").hidden) { setMenu(false); $("practice-button").focus(); }
    else closeScanner();
  });
  // Going from phone to desktop width: the sheet becomes a column again.
  sheetQuery.addEventListener("change", (event) => {
    if (!event.matches && document.body.classList.contains("scanner-open")) {
      document.body.classList.remove("scanner-open");
      $("scanner-backdrop").hidden = true;
      $("scanner").removeAttribute("role");
      $("scanner").removeAttribute("aria-modal");
    }
  });
  $("search").addEventListener("input", (event) => {
    view.query = event.target.value;
    if (view.overview) renderTable(inScope(allLines()));
  });
}

async function main() {
  wireMenu();
  wireLayout();
  $("camera-start").addEventListener("click", startCamera);
  $("camera-stop").addEventListener("click", stopCamera);
  $("mode-manage").addEventListener("click", () => setMode("manage"));
  $("mode-use").addEventListener("click", () => setMode("use"));
  setMode(scanMode);
  $("manual").addEventListener("submit", (event) => {
    event.preventDefault();
    const code = $("manual-code").value;
    if (code.trim()) showCode(code);
  });

  try {
    setLoading("Python wordt geladen…");
    await startPython();
    await refreshOverview();
    await showSampleCodes();
    $("loading").hidden = true;
    $("dashboard").hidden = false;
  } catch (error) {
    console.error(error);
    $("loading").replaceChildren(
      alertBox("error", "De scanner kon niet starten. Controleer je internetverbinding en herlaad de pagina."),
      el("p", { class: "mu small" }, String(error.message || error)),
    );
  }
}

main();
