// Voorraadscanner: the web page around the Python code.
//
// The rules live in Python (src/med_expiry_guard). This file only:
//   1. loads Python in the browser (Pyodide) and our .py files,
//   2. keeps the SQLite database file in the browser's own storage (IndexedDB),
//   3. reads DataMatrix codes from the camera (zxing-wasm),
//   4. draws the page and sends every action to Python as JSON.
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

function daysLabel(days) {
  if (days < 0) return el("span", { class: "days expired" }, `verlopen, ${-days} ${-days === 1 ? "dag" : "dagen"} geleden`);
  if (days === 0) return el("span", { class: "days expired" }, "verloopt vandaag");
  return el("span", { class: days <= 42 ? "days soon" : "days fine" }, `nog ${days} ${days === 1 ? "dag" : "dagen"}`);
}

function unitsLabel(line) {
  return line.kind === "pack" ? `${line.units}/${line.units_per_pack} in doos` : `${line.units} los`;
}

function locationSelect(id, exclude) {
  return el("select", { id }, locations.filter((n) => n !== exclude).map((n) => el("option", { value: n }, n)));
}

function toast(text) {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 3000);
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

// ---------------------------------------------------------------------------
// Scan tab: the card for one box
// ---------------------------------------------------------------------------

async function showCode(code) {
  const result = $("result");
  let info;
  try {
    info = await call("lookup", { code: code.trim() });
  } catch (error) {
    result.replaceChildren(el("div", { class: "card" }, alertBox("error", error.message)));
    return;
  }
  await refreshOverview(); // keeps the list of rooms current
  result.replaceChildren(scanMode === "use" ? useCard(code.trim(), info) : card(code.trim(), info));
  result.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function card(code, info) {
  const { scan, status, product, line } = info;
  const errors = el("div");
  const title = product ? product.name : "Onbekend product";
  const facts = el("dl", { class: "facts" },
    el("dt", {}, "Vervaldatum"), el("dd", {}, scan.expiry ? [formatDate(scan.expiry), " · ", daysLabel(line ? line.days : daysUntil(scan.expiry))] : "staat niet in de code"),
    el("dt", {}, "Batch"), el("dd", {}, scan.batch || "–"),
    el("dt", {}, "Serienummer"), el("dd", {}, scan.serial || "–"),
    el("dt", {}, "Productcode"), el("dd", {}, scan.gtin),
    line && [el("dt", {}, "Ligt in"), el("dd", {}, `${line.location} · ${unitsLabel(line)}`)],
  );
  const body = el("div", { class: "card" }, el("h2", {}, title), facts);

  if (status === "new") body.append(checkInForm(code, product, errors));
  else if (status === "in_stock") body.append(packActions(code, line, errors));
  else {
    const what = { empty: "Deze doos is leeg.", used: "Deze doos is afgeboekt als gebruikt.", discarded: "Deze doos is afgeboekt als weggegooid." };
    body.append(alertBox("none", what[status] || "Deze doos is niet meer op voorraad."));
  }
  body.append(errors);
  return body;
}

// ---------------------------------------------------------------------------
// Scan tab, "Gebruiken" mode: check a box right before use and book it out
// ---------------------------------------------------------------------------

let scanMode = readMode();

function readMode() {
  try {
    return localStorage.getItem("scan-mode") === "use" ? "use" : "manage";
  } catch {
    return "manage"; // storage blocked: start in the normal mode
  }
}

function setMode(mode) {
  scanMode = mode;
  try { localStorage.setItem("scan-mode", mode); } catch { /* not remembered, that is fine */ }
  $("mode-manage").setAttribute("aria-pressed", String(mode === "manage"));
  $("mode-use").setAttribute("aria-pressed", String(mode === "use"));
  $("mode-hint").textContent = mode === "use"
    ? "Scan de doos vlak voordat je het middel gebruikt. We controleren de houdbaarheid en boeken het af."
    : "Scan een doos om hem in te boeken, stuks eruit te halen, te verplaatsen of af te boeken.";
  $("result").replaceChildren();
}

function pluralUnits(count) {
  return `${count} ${count === 1 ? "stuk" : "stuks"}`;
}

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
  if (days <= 42) return ["soon", `Goed te gebruiken · verloopt over ${days} ${days === 1 ? "dag" : "dagen"}`];
  return ["ok", `Goed te gebruiken · nog ${days} dagen houdbaar`];
}

function useCard(code, info) {
  const { scan, status, product, places } = info;
  const errors = el("div");
  const [state, text] = useBanner(info);
  const body = el("div", { class: "card use-card" },
    alertBox(state, text),
    el("h2", {}, product ? product.name : "Onbekend product"),
    el("p", { class: "muted" }, `Batch ${scan.batch || "–"} · houdbaar tot ${scan.expiry ? formatDate(scan.expiry) : "onbekend"}`),
  );
  if (status === "new") {
    body.append(el("div", { class: "buttons" },
      el("button", { class: "ghost", onclick: () => { setMode("manage"); showCode(code); } }, "Inboeken")));
  } else if (state === "expired") {
    body.append(discardList(code, places, errors));
  } else if (places.length) {
    body.append(useForm(code, places, errors));
  }
  body.append(errors);
  return body;
}

function useForm(code, places, errors) {
  const count = el("input", { class: "count", type: "number", min: "1", max: String(places[0].units), value: "1", inputmode: "numeric" });
  const options = places.map((place, index) => {
    const radio = el("input", { type: "radio", name: "place", value: String(index), checked: index === 0 });
    radio.addEventListener("change", () => {
      count.max = String(place.units);
      if (parseInt(count.value, 10) > place.units) count.value = String(place.units);
    });
    return el("label", { class: "option" }, radio, el("span", {}, placeLabel(place)));
  });
  const submit = el("button", { class: "primary big" }, "Gebruikt");
  const form = el("form", { class: "inline-form" },
    el("fieldset", { class: "places" }, el("legend", {}, "Waar komt het vandaan?"), options),
    el("label", {}, "Hoeveel stuks?", count),
    submit,
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const place = places[parseInt(form.querySelector("input[name=place]:checked").value, 10)];
    const used = parseInt(count.value, 10);
    run(submit, errors, async () => {
      await call("use", { code, count: used, loose_id: place.kind === "loose" ? place.id : null });
      toast(`${pluralUnits(used)} afgeboekt als gebruikt`);
      await showCode(code);
    });
  });
  return form;
}

function discardList(code, places, errors) {
  return el("div", { class: "inline-form" },
    el("p", { class: "muted" }, "Gooi deze stuks weg volgens het protocol van de praktijk en boek ze hier af."),
    places.map((place) => {
      const button = el("button", { class: "danger" }, "Weggooien");
      button.addEventListener("click", () => run(button, errors, async () => {
        if (place.kind === "pack") await call("check_out", { code, reason: "discarded" });
        else await call("check_out_loose", { id: place.id, count: place.units, reason: "discarded" });
        toast(`${pluralUnits(place.units)} afgeboekt als weggegooid`);
        await showCode(code);
      }));
      return el("div", { class: "discard-row" }, el("span", {}, placeLabel(place)), button);
    }),
  );
}

function daysUntil(iso) {
  const ms = new Date(`${iso}T12:00:00`) - new Date(`${today()}T12:00:00`);
  return Math.round(ms / 86400000);
}

function checkInForm(code, product, errors) {
  const sample = sampleInfo.get(code);
  const form = el("form", { class: "inline-form" },
    el("div", {}, el("label", { for: "ci-location" }, "In welke ruimte leg je deze doos?"), locationSelect("ci-location")),
  );
  if (!product) {
    form.append(
      el("p", { class: "muted" }, "Dit product kennen we nog niet. Vul het één keer in; daarna onthouden we het."),
      el("div", {}, el("label", { for: "ci-name" }, "Naam"), el("input", { id: "ci-name", required: true, value: sample?.name, placeholder: "bijvoorbeeld Adrenaline 1 mg/ml" })),
      el("div", {}, el("label", { for: "ci-units" }, "Stuks per doos"), el("input", { id: "ci-units", type: "number", min: "1", required: true, value: sample?.units_per_pack, inputmode: "numeric" })),
    );
  }
  const submit = el("button", { class: "primary" }, "Inboeken");
  form.append(el("div", { class: "buttons" }, submit));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(submit, errors, async () => {
      const args = { code, location: form.querySelector("#ci-location").value };
      if (!product) {
        args.name = form.querySelector("#ci-name").value;
        args.units_per_pack = parseInt(form.querySelector("#ci-units").value, 10);
      }
      await call("check_in", args);
      toast(`Ingeboekt in ${args.location}`);
      await showCode(code);
    });
  });
  return form;
}

function packActions(code, line, errors) {
  const area = el("div");
  const show = (form) => area.replaceChildren(form);
  return el("div", {},
    el("div", { class: "buttons" },
      el("button", { class: "primary", onclick: () => show(takeForm(code, line, errors)) }, "Stuks eruit"),
      el("button", { class: "ghost", onclick: () => show(moveForm(code, line, errors)) }, "Verplaatsen"),
      el("button", { class: "danger", onclick: () => show(checkOutForm(code, line, errors)) }, "Afboeken"),
    ),
    area,
  );
}

function takeForm(code, line, errors) {
  const submit = el("button", { class: "primary" }, "Eruit halen");
  const form = el("form", { class: "inline-form" },
    el("div", {}, el("label", { for: "tk-count" }, `Hoeveel stuks? (nog ${line.units} in de doos)`),
      el("input", { id: "tk-count", type: "number", min: "1", max: String(line.units), value: "1", inputmode: "numeric" })),
    el("div", {}, el("label", { for: "tk-location" }, "Waar gaan ze heen?"), locationSelect("tk-location")),
    el("div", { class: "buttons" }, submit),
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(submit, errors, async () => {
      const count = parseInt(form.querySelector("#tk-count").value, 10);
      const location = form.querySelector("#tk-location").value;
      await call("take", { code, count, location });
      toast(`${count} stuks naar ${location}`);
      await showCode(code);
    });
  });
  return form;
}

function moveForm(code, line, errors) {
  const submit = el("button", { class: "primary" }, "Verplaatsen");
  const form = el("form", { class: "inline-form" },
    el("div", {}, el("label", { for: "mv-location" }, "Naar welke ruimte?"), locationSelect("mv-location", line.location)),
    el("div", { class: "buttons" }, submit),
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(submit, errors, async () => {
      const location = form.querySelector("#mv-location").value;
      await call("move", { code, location });
      toast(`Verplaatst naar ${location}`);
      await showCode(code);
    });
  });
  return form;
}

function reasonField(id) {
  // The <select> sits inside its <label>, so it is labelled even without an id.
  return el("label", {}, "Waarom?",
    el("select", { id, class: "reason" }, el("option", { value: "used" }, "Gebruikt"), el("option", { value: "discarded" }, "Weggegooid (bijvoorbeeld verlopen)")));
}

function countField(max, value) {
  return el("label", {}, "Hoeveel stuks?",
    el("input", { class: "count", type: "number", min: "1", max: String(max), value: String(value), inputmode: "numeric" }));
}

function checkOutForm(code, line, errors) {
  const submit = el("button", { class: "danger" }, "Afboeken");
  const form = el("form", { class: "inline-form" },
    reasonField("co-reason"),
    el("p", { class: "muted" }, `De hele doos gaat uit de voorraad (${line.units} stuks).`),
    el("div", { class: "buttons" }, submit),
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(submit, errors, async () => {
      await call("check_out", { code, reason: form.querySelector("#co-reason").value });
      toast("Afgeboekt");
      await showCode(code);
    });
  });
  return form;
}

// ---------------------------------------------------------------------------
// Stock tab
// ---------------------------------------------------------------------------

async function refreshOverview() {
  const overview = await call("overview");
  locations = overview.locations;
  $("load-sample").hidden = !overview.empty;
  $("stock").replaceChildren(
    stockTable({
      title: "Verloopt binnen 42 dagen",
      lines: overview.expiring,
      showLocation: true,
      warn: true,
      empty: overview.empty ? "Nog geen voorraad. Scan een doos of laad de voorbeeldvoorraad." : "Niets. Mooi zo.",
    }),
    ...overview.by_location.map((group) =>
      stockTable({ title: group.name, lines: group.lines, showLocation: false, empty: "Leeg." }),
    ),
  );
  return overview;
}

// Stock table. Structure adapted from the 21st.dev "Inventory Table"
// (https://21st.dev/@arihantcodes_1f7b8c4d/components/inventory-table):
// a product cell with an icon tile and a mono sub-line, a fill meter with a
// number, and a status dot with a label. Colours come from this page.

function expiryState(days) {
  if (days <= 0) return "expired";
  return days <= 42 ? "soon" : "fine";
}

function countSummary(lines) {
  const packs = lines.filter((line) => line.kind === "pack").length;
  const loose = lines.filter((line) => line.kind === "loose").reduce((sum, line) => sum + line.units, 0);
  const parts = [];
  if (packs) parts.push(`${packs} ${packs === 1 ? "doos" : "dozen"}`);
  if (loose) parts.push(`${loose} los`);
  return parts.join(" · ");
}

function stockTable({ title, lines, showLocation, warn = false, empty }) {
  const head = el("div", { class: "table-head" },
    el("h2", {}, title),
    lines.length ? el("span", { class: "count" }, countSummary(lines)) : null,
  );
  if (!lines.length) return el("section", { class: `card table-card${warn ? " expiring" : ""}` }, head, el("p", { class: "empty" }, empty));
  const body = el("tbody");
  for (const line of lines) body.append(...stockRows(line, showLocation));
  return el("section", { class: `card table-card${warn ? " expiring" : ""}` },
    head,
    el("div", { class: "table-scroll" },
      el("table", { class: "stock" },
        el("caption", { class: "visually-hidden" }, `${title}: product, aantal en houdbaarheid`),
        el("thead", {}, el("tr", {},
          el("th", { scope: "col" }, "Product"),
          el("th", { scope: "col", class: "num" }, "Aantal"),
          el("th", { scope: "col", class: "num" }, "Houdbaar"),
        )),
        body,
      ),
    ),
  );
}

const ICONS = {
  // a closed box, for a whole pack
  pack: "M3.5 7.5 12 3l8.5 4.5v9L12 21l-8.5-4.5zM3.5 7.5 12 12l8.5-4.5M12 12v9",
  // an ampoule, for loose units
  loose: "M10 3h4M10.5 3v3.5L8 10v9a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2v-9l-2.5-3.5V3M8 14h8",
};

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

function icon(kind) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ICONS[kind]);
  svg.append(path);
  return el("span", { class: "icon-tile" }, svg);
}

function meter(line) {
  const capacity = Math.max(1, line.units_per_pack);
  const percent = Math.min(100, Math.round((line.units / capacity) * 100));
  const fill = el("span");
  fill.style.width = `${percent}%`; // CSSOM, so the strict CSP (no inline style attributes) allows it
  const bar = el("span", { class: "meter", "aria-hidden": "true" }, fill);
  const text = line.kind === "pack" ? `${line.units}/${line.units_per_pack}` : `${line.units} los`;
  return el("span", { class: "amount" }, bar, el("span", { class: "tabular" }, text));
}

function statusCell(line) {
  const state = expiryState(line.days);
  // Short labels so the column fits on a phone; the date underneath gives the detail.
  let label;
  if (line.days < 0) label = "verlopen";
  else if (line.days === 0) label = "verloopt vandaag";
  else label = `nog ${line.days} ${line.days === 1 ? "dag" : "dagen"}`;
  return [
    el("span", { class: `status ${state}` }, el("span", { class: "dot", "aria-hidden": "true" }), label),
    el("span", { class: "sub tabular" }, line.days < 0 ? `sinds ${formatDate(line.expiry)}` : formatDate(line.expiry)),
  ];
}

function stockRows(line, showLocation) {
  const errors = el("div");
  const area = el("div");
  const actions = el("div", { class: "buttons" });
  if (line.kind === "pack") {
    actions.append(el("button", { class: "ghost", onclick: () => { setMode("manage"); selectTab("scan"); showCode(codeFor(line)); } }, "Details"));
  } else {
    actions.append(
      el("button", { class: "ghost", onclick: () => area.replaceChildren(looseMoveForm(line, errors)) }, "Verplaatsen"),
      el("button", { class: "danger", onclick: () => area.replaceChildren(looseCheckOutForm(line, errors)) }, "Afboeken"),
    );
  }
  const detail = el("tr", { class: "detail", hidden: true },
    el("td", { colspan: "3" }, actions, area, errors),
  );
  const toggle = el("button", { class: "row-toggle", "aria-expanded": "false" },
    el("span", { class: "name" }, line.name),
  );
  toggle.addEventListener("click", () => {
    const open = detail.hidden;
    detail.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    row.classList.toggle("open", open);
  });
  const meta = [line.batch ? `batch ${line.batch}` : null, showLocation ? line.location : null].filter(Boolean).join(" · ");
  const row = el("tr", { class: "item" },
    el("td", {},
      el("span", { class: "product" },
        icon(line.kind),
        el("span", { class: "product-text" }, toggle, el("span", { class: "sub mono" }, meta || "–")),
      ),
    ),
    el("td", { class: "num" }, meter(line)),
    el("td", { class: "num" }, statusCell(line)),
  );
  return [row, detail];
}

function looseMoveForm(line, errors) {
  const submit = el("button", { class: "primary" }, "Verplaatsen");
  const form = el("form", { class: "inline-form" },
    countField(line.units, line.units),
    el("label", {}, "Naar welke ruimte?", locationSelect(null, line.location)),
    el("div", { class: "buttons" }, submit),
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(submit, errors, async () => {
      await call("move_loose", { id: line.id, count: parseInt(form.querySelector(".count").value, 10), location: form.querySelector("select").value });
      toast("Verplaatst");
      await refreshOverview();
    });
  });
  return form;
}

function looseCheckOutForm(line, errors) {
  const submit = el("button", { class: "danger" }, "Afboeken");
  const form = el("form", { class: "inline-form" },
    countField(line.units, 1),
    reasonField(null),
    el("div", { class: "buttons" }, submit),
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(submit, errors, async () => {
      await call("check_out_loose", { id: line.id, count: parseInt(form.querySelector(".count").value, 10), reason: form.querySelector(".reason").value });
      toast("Afgeboekt");
      await refreshOverview();
    });
  });
  return form;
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
// Export, import, sample stock
// ---------------------------------------------------------------------------

function exportDatabase() {
  const blob = new Blob([py.FS.readFile(DB_PATH)], { type: "application/vnd.sqlite3" });
  const link = el("a", { href: URL.createObjectURL(blob), download: `voorraad-${today()}.db` });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  toast("Voorraad geëxporteerd");
}

async function importDatabase(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  py.FS.writeFile(IMPORT_PATH, bytes);
  const valid = py.globals.get("is_valid_database")(IMPORT_PATH);
  py.FS.unlink(IMPORT_PATH);
  if (!valid) {
    toast("Dit bestand is geen voorraadbestand van de scanner.");
    return;
  }
  if (!confirm("Dit vervangt de huidige voorraad op dit apparaat. Doorgaan?")) return;
  app.close();
  py.FS.writeFile(DB_PATH, bytes);
  openApp();
  await saveDatabase();
  await refreshOverview();
  $("result").replaceChildren();
  toast("Voorraad geïmporteerd");
}

async function loadSample() {
  try {
    await call("load_sample");
    await refreshOverview();
    selectTab("stock");
    toast("Voorbeeldvoorraad geladen");
  } catch (error) {
    toast(error.message);
  }
}

async function showSampleCodes() {
  const samples = await call("sample_codes");
  sampleInfo = new Map(samples.map((s) => [s.code, s]));
  $("sample-codes").replaceChildren(
    ...samples.map((s) => el("button", { class: "ghost", onclick: () => { $("manual-code").value = s.code; showCode(s.code); } }, s.label)),
  );
}

// ---------------------------------------------------------------------------
// Tabs and start-up
// ---------------------------------------------------------------------------

function selectTab(name) {
  for (const tab of ["scan", "stock"]) {
    $(`tab-${tab}`).setAttribute("aria-selected", String(tab === name));
    $(`panel-${tab}`).hidden = tab !== name;
  }
  if (name === "stock") refreshOverview().catch((error) => toast(error.message));
  else if (stream === null) {/* camera stays off until asked */}
  if (name !== "scan") stopCamera();
}

async function main() {
  $("tab-scan").addEventListener("click", () => selectTab("scan"));
  $("tab-stock").addEventListener("click", () => selectTab("stock"));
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
  $("add-location").addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = $("location-name");
    try {
      await call("add_location", { name: input.value });
      toast(`Ruimte ${input.value.trim()} toegevoegd`);
      input.value = "";
      await refreshOverview();
    } catch (error) {
      toast(error.message);
    }
  });
  $("export").addEventListener("click", exportDatabase);
  $("import-file").addEventListener("change", (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    if (file) importDatabase(file).catch((error) => toast(error.message));
  });
  $("load-sample").addEventListener("click", loadSample);

  try {
    setLoading("Python wordt geladen…");
    await startPython();
    await refreshOverview();
    await showSampleCodes();
    $("loading").hidden = true;
    selectTab("scan");
  } catch (error) {
    console.error(error);
    $("loading").replaceChildren(
      alertBox("error", "De scanner kon niet starten. Controleer je internetverbinding en herlaad de pagina."),
      el("p", { class: "muted" }, String(error.message || error)),
    );
  }
}

main();
