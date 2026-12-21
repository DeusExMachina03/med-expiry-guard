# Camerascanner in de browser Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A static web page on Netlify (`voorraad.curavix.nl`) that scans GS1 DataMatrix codes with the camera and runs the existing Python inventory in the browser via Pyodide, storing the database on the device.

**Architecture:** The page (plain HTML/CSS/JS, no build step) loads Pyodide from jsDelivr, writes the package's `.py` files into Pyodide's file system and talks to one new Python module, `web.py`, through JSON strings. The SQLite file lives in Pyodide's memory file system and is copied to IndexedDB after every change. zxing-wasm reads the codes from camera frames.

**Tech Stack:** Python 3.10+ (Pyodide 314.0.8 = Python 3.14), zxing-wasm 3.1.9 (`reader` build), IndexedDB, Netlify static hosting.

**Spec:** `docs/superpowers/specs/2026-12-21-camerascanner-browser-design.md`

## Global Constraints

- No data leaves the device: no server calls except loading Pyodide/zxing from `cdn.jsdelivr.net`; no analytics.
- One copy of the rules: the page never re-implements inventory logic in JavaScript.
- Page copy in Dutch, Curavix company voice ("wij"), clearly marked as demo; no "student" wording.
- Curavix style: navy `#12294A`, electric `#2F6FEB`, paper `#F4F6FA`, error `#B42318`, font Manrope (self-hosted woff2 copied from the Curavix site, with `OFL.txt`).
- Code/comments in English. No new Python runtime dependencies. No commits until Luka asks; no `Co-Authored-By`.

## Review Focus

1. Unreadable or random scan text → Dutch error on the card, nothing saved.
2. Importing a file that is not a SQLite database → refused, current stock untouched.
3. Reload after actions → stock is still there (IndexedDB round trip).
4. Camera permission denied / no camera → clear message, typing the code still works.
5. A Python error that is not an `InventoryError` → generic Dutch message, page keeps working.

---

### Task 1: Error codes and lookups in `Inventory`

**Files:** Modify `src/med_expiry_guard/inventory.py`, `tests/test_inventory.py`

**Interfaces — Produces:**
- `InventoryError(message: str, code: str = "error", **details)` with attributes `code: str`, `details: dict`. Codes: `location_name_empty`, `location_exists`, `invalid_gtin`, `product_name_empty`, `count_invalid`, `no_serial`, `no_expiry`, `unknown_product`, `already_checked_in`, `unknown_location`, `same_location`, `not_enough_units`, `not_checked_in`, `not_in_stock`, `unknown_loose`, `bad_reason`, `negative_days`.
- `@dataclass(frozen=True) Product(gtin: str, name: str, units_per_pack: int)`; `Inventory.product(gtin) -> Product | None`
- `Inventory.pack_status(code) -> str | None` (None = never checked in)
- `Inventory.pack_line(code) -> StockLine | None` (only when in stock)

- [ ] Tests: `test_errors_carry_a_code` (parametrized over a few refusals), `test_not_enough_units_details` (`details == {"left": 8}`), `test_product_lookup`, `test_pack_status_and_line`
- [ ] Run → FAIL; implement; run full suite → PASS

### Task 2: Browser bridge `web.py`

**Files:** Create `src/med_expiry_guard/web.py`, `tests/test_web.py`

**Interfaces — Produces:** `class WebApp(path: str)` with `handle(request_json: str) -> str` and `close()`; `is_valid_database(path) -> bool`.
Request: `{"action": ..., ...args}`. Response: `{"ok": true, "result": ...}` or `{"ok": false, "error": "<Dutch message>"}`.
Actions → result:
- `lookup {code}` → `{"scan": {gtin, expiry, batch, serial}, "status": "new"|"in_stock"|"empty"|"used"|"discarded", "product": {name, units_per_pack} | null, "line": line | null}`
- `check_in {code, location, name?, units_per_pack?}`, `move {code, location}`, `take {code, count, location}`, `move_loose {id, count, location}` → `line`
- `check_out {code, reason}`, `check_out_loose {id, count, reason}`, `add_location {name}` → `null`
- `overview {today?}` → `{"locations": [names], "expiring": [line], "by_location": [{"name", "lines": [line]}], "empty": bool}`
- `sample_codes {today?}` → `[{"label", "code"}]` (3 made-up boxes, expiry relative to today)
- `load_sample {today?}` → `null`; refused when stock is not empty
`line` = `{kind, id, gtin, name, batch, serial, expiry (ISO), days, location, units, units_per_pack, opened}`.
Dutch messages: one template per error code using `details`; `GS1ParseError` → "Deze code kunnen we niet lezen als medicijncode."; any other exception → "Er ging iets mis: <type>".

- [ ] Tests: `test_lookup_new_and_in_stock`, `test_check_in_unknown_product_dutch_error`, `test_take_and_overview`, `test_errors_are_dutch_and_not_ok`, `test_unreadable_code`, `test_unknown_action`, `test_sample_codes_are_valid_and_checkin_works`, `test_load_sample_only_when_empty`, `test_overview_expiring_uses_today`, `test_is_valid_database` (SQLite file → True, text file → False)
- [ ] Run → FAIL; implement; run full suite → PASS

### Task 3: Web page

**Files:** Create `web/index.html`, `web/app.js`, `web/style.css`, `web/manifest.webmanifest`, `web/icon.svg`, `web/icon-192.png`, `web/fonts/*`, `web/_headers`, `tools/serve.py`, `.claude/launch.json`; modify `.gitignore` (`web/py/`).

- `tools/serve.py`: copies `src/med_expiry_guard/*.py` to `web/py/med_expiry_guard/`, serves `web/` on port 8137 with the headers from `web/_headers` applied (so CSP is tested locally).
- `app.js` modules: storage (IndexedDB `med-expiry-guard`/`files`, key `voorraad.db`), python (load Pyodide, write files to `/home/pyodide/med_expiry_guard/`, open `WebApp("/home/pyodide/voorraad.db")`, `call(action, args)`, save after every successful mutating action), scanner (getUserMedia rear camera → canvas frames every 250 ms → `readBarcodes(imageData, {formats: ["DataMatrix"], tryHarder: true})`, stop on first hit), ui (tabs, scan card, overview, dialogs, export/import/sample).
- `_headers`: CSP `default-src 'self'; script-src 'self' https://cdn.jsdelivr.net 'wasm-unsafe-eval'; connect-src 'self' https://cdn.jsdelivr.net; img-src 'self' data: blob:; style-src 'self'; font-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'` (+ `'unsafe-eval'` only if Pyodide proves to need it), `Permissions-Policy: camera=(self)`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.

- [ ] Verify in the built-in browser via `tools/serve.py`: loads without console/CSP errors; typing a sample code → card → check in → take 2 → overview shows pack 8/10 + 2 loose; reload keeps it; export downloads; import of a non-database is refused; sample stock loads.

### Task 4: Netlify and subdomain

**Files:** Create `netlify.toml` (`[build] command = "mkdir -p web/py && cp -r src/med_expiry_guard web/py/"`, `publish = "web"`).

- [ ] Luka (or Claude in the browser, with Luka) creates a Netlify site from the GitHub repo; first deploy succeeds.
- [ ] Domain `voorraad.curavix.nl` added in Netlify; CNAME `voorraad` → `<site>.netlify.app.` at TransIP (Luka); HTTPS active.
- [ ] Luka tests camera scanning on a phone.

### Task 5: README

- [ ] Tick "Scannen via de camera in de browser" with the link and a short Dutch section; run `pytest`.
