# Scan Before Use Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A doctor scans a box right before use; the app checks it is not expired and books the used units out of the right place in one tap.

**Architecture:** Two new `Inventory` methods hold the rules (`places`, `use`); the web bridge and CLI only pass them through. The page gets a mode switch on the Scan tab and a "use" card.

**Tech Stack:** Python 3.10+, sqlite3, pytest; plain HTML/CSS/JS with Pyodide.

**Spec:** `docs/superpowers/specs/2026-12-21-scannen-voor-gebruik-design.md`

## Global Constraints

- Code, comments, commit messages in English; page text in Dutch; README in Dutch.
- Commits in Luka's name, no Co-Authored-By or other mention of Claude. Commit only when Luka asks.
- All sample data made up. No patient data is stored.
- "Expired" for use = expiry date before today. On the expiry date itself use is allowed.
- Every action is one transaction: refused means nothing changed.

## Review Focus

- A pack with status `empty` (all units taken out loose) must still be usable through its loose units → `places` and `use` work on it.
- A pack that was booked out as `used`/`discarded` may still have loose units elsewhere → those stay usable.
- `loose_id` belonging to a different pack than the scanned code → refused (`wrong_pack`), so a scan cannot book out someone else's units.
- Expired pack via the bridge or CLI (bypassing the page) → refused with `expired`.
- Using the last unit of a pack → pack becomes `empty` and leaves the overview.

---

### Task 1: `places` and `use` in Inventory

**Files:** Modify `src/med_expiry_guard/inventory.py`; Test `tests/test_inventory.py`

**Interfaces — Produces:**
- `Inventory.places(code: str) -> list[StockLine]`: the pack line (if status `in_stock` and units > 0) plus every loose line of this pack with units > 0, pack first, then loose by location name. Raises `InventoryError("not_checked_in")` for an unknown pack.
- `Inventory.use(code: str, count: int, *, loose_id: int | None = None, today: date | None = None, now: datetime | None = None) -> None`. With `loose_id=None` it takes from the pack itself (pack must be `in_stock`, else `not_in_stock`). Refuses `expired` (details: `expiry` ISO string) when `expiry < today`, `wrong_pack` when the loose line belongs to another pack, `not_enough_units` (details `left`). Logs event action `use`, reason `used`, with the place's location and count. Pack reaching 0 → status `empty`.

- [ ] Tests: `test_places_lists_pack_and_loose`, `test_places_of_empty_pack_still_lists_loose`, `test_places_unknown_pack_refused`, `test_use_from_pack`, `test_use_last_unit_empties_pack`, `test_use_from_loose`, `test_use_loose_of_other_pack_refused`, `test_use_expired_refused_and_nothing_changes`, `test_use_on_expiry_day_allowed`, `test_use_more_than_place_has_refused`, `test_use_is_logged`. Run: `pytest tests/test_inventory.py -q` → new tests FAIL.
- [ ] Implement both methods. Run → PASS.

### Task 2: Bridge and CLI

**Files:** Modify `src/med_expiry_guard/web.py`, `src/med_expiry_guard/cli.py`; Test `tests/test_web.py`, `tests/test_cli.py`

**Interfaces — Consumes:** Task 1. **Produces:**
- `lookup` result gets `"places": [line dict, ...]` (empty list when the pack is unknown or has no serial).
- Action `use(code, count, loose_id=None)` → returns the new `places` list; passes the request's `today`.
- Dutch messages: `"expired": "Niet gebruiken: deze doos is verlopen sinds {expiry}."` (date shown as DD-MM-YYYY), `"wrong_pack": "Deze losse stuks horen niet bij deze doos."`.
- CLI: `use CODE [--count N] [--loose-id ID]` prints `Used N unit(s)`.

- [ ] Tests: `test_lookup_returns_places`, `test_use_action`, `test_use_expired_dutch_message`, CLI `test_use_command` and `test_use_expired_fails`. Run → FAIL; implement; run full `pytest -q` → PASS.

### Task 3: The page

**Files:** Modify `web/index.html`, `web/app.js`, `web/style.css`

- [ ] Mode switch above the camera (segmented, two buttons with `aria-pressed`): "Inboeken en beheren" / "Gebruiken"; stored in `localStorage` key `scan-mode`.
- [ ] In use mode `showCode` renders `useCard(code, info)`: banner (ok / soon / expired / none, using the existing colour tokens), name, batch, places as radio buttons (first preselected), count field (max = chosen place's units), primary "Gebruikt" button → `call("use", …)`, toast "N stuk(s) afgeboekt als gebruikt", re-render. Expired: no "Gebruikt"; each place gets a "Weggooien" button (`check_out` for the pack, `check_out_loose` with all its units for loose).
- [ ] Verify in the browser: use from pack, from loose, last unit, expired box shows red and offers Weggooien, mode survives reload, phone width, no console errors. Run `21st check` on the changed files.

### Task 4: README and publish

- [ ] README: add "Scannen vóór gebruik" under the scanner section and in Status (ticked). Run `pytest -q`.
- [ ] Ask Luka to commit and push.
