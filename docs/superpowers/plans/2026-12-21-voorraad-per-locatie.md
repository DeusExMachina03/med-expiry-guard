# Voorraad per locatie Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Store scanned medicine packs and loose units per location in SQLite, with move/take/check-out actions, overviews and an "expiring soon" list, usable from Python and a terminal command.

**Architecture:** One new module `inventory.py` holds an `Inventory` class over a `sqlite3` connection (tables: locations, products, packs, loose_units, events). It uses `gs1.parse` to read codes. A thin `cli.py` (argparse) maps subcommands onto `Inventory` methods.

**Tech Stack:** Python 3.10+, standard library only (`sqlite3`, `argparse`, `dataclasses`), pytest.

**Spec:** `docs/superpowers/specs/2026-12-21-voorraad-per-locatie-design.md`

## Global Constraints

- No new runtime dependencies (`dependencies = []` stays empty).
- Code, comments, user-facing messages and commit messages in English; README in Dutch.
- All test and example data is made up. Made-up GTINs with valid check digits: `08712345000011`, `08712345000028`, `08712345000035`.
- Default locations in a new database: `dokterstas`, `spoedkast`, `koelkast`.
- Default "expiring soon" window: 42 days, includes already expired items.
- No commits until Luka asks; no `Co-Authored-By` lines ever.

## Review Focus

1. Scanning a pack that was already checked out (used/discarded) again → refused as already checked in, not silently re-added.
2. Taking exactly all remaining units → pack status `empty`, disappears from `stock()`, loose units still listed.
3. Taking/moving/checking out with count 0 or negative → refused with `InventoryError`.
4. Unknown location name in any action → refused with `InventoryError`, database unchanged.
5. Terminal: any `ValueError` (parse error or inventory error) → message on stderr and exit code 1, no traceback.

Each has a test in the task that owns the code.

---

### Task 1: Inventory storage and pack actions

**Files:**
- Create: `src/med_expiry_guard/inventory.py`
- Modify: `src/med_expiry_guard/__init__.py` (export `Inventory`, `InventoryError`, `UnknownProductError`, `StockLine`, `Event`)
- Test: `tests/test_inventory.py`

**Interfaces:**
- Consumes: `gs1.parse(raw) -> ScanResult`, `gs1.is_valid_gtin`.
- Produces:
  - `class InventoryError(ValueError)`, `class UnknownProductError(InventoryError)`
  - `@dataclass(frozen=True) StockLine(kind: str  # "pack" | "loose", id: int, gtin: str, name: str, batch: str | None, serial: str, expiry: date, location: str, units: int, units_per_pack: int)` with `opened` property (pack with `units < units_per_pack`) and `days_until_expiry(today: date | None = None) -> int`
  - `@dataclass(frozen=True) Event(at: datetime, action: str, location: str | None, units: int | None)`
  - `Inventory(path: str | Path = "voorraad.db")`, context manager, `close()`
  - `locations() -> list[str]`, `add_location(name: str) -> None`
  - `set_product(gtin: str, name: str, units_per_pack: int) -> None`
  - `check_in(code: str, location: str, *, name: str | None = None, units_per_pack: int | None = None, now: datetime | None = None) -> StockLine`
  - `move_pack(code: str, location: str, *, now=None) -> StockLine`
  - `take_units(code: str, count: int, location: str, *, now=None) -> StockLine` (returns the loose line)
  - `move_loose(loose_id: int, count: int, location: str, *, now=None) -> StockLine` (returns target line)
  - `check_out(code: str, reason: str, *, now=None) -> None` (`reason` in `{"used", "discarded"}`)
  - `check_out_loose(loose_id: int, count: int, reason: str, *, now=None) -> None`
  - `history(code: str) -> list[Event]` (oldest first; actions: `check_in`, `move`, `take`, `move_loose`, `check_out`, `check_out_loose`)
  - pack status values: `in_stock`, `empty`, `used`, `discarded`

- [ ] **Step 1: Write failing tests** in `tests/test_inventory.py` (fixture `inv` = `Inventory(tmp_path / "t.db")` with product `08712345000011` "Adrenaline 1 mg/ml", 10 per pack; code helper `code(serial, exp="271231", batch="B1", gtin=...)` returns bracketed form):
  - `test_new_database_has_default_locations` → `["dokterstas", "koelkast", "spoedkast"]` (sorted)
  - `test_add_location` / `test_add_duplicate_location_is_refused`
  - `test_check_in_known_product` → kind "pack", units 10, expiry `date(2027,12,31)`, location "spoedkast"
  - `test_check_in_unknown_product_needs_name_and_units` → `UnknownProductError`; with `name=`, `units_per_pack=` it succeeds and the product is remembered
  - `test_same_pack_twice_is_refused`, `test_pack_checked_out_cannot_come_back`
  - `test_code_without_serial_is_refused`, `test_code_without_expiry_is_refused`
  - `test_unknown_location_is_refused`
  - `test_move_pack`, `test_move_to_same_location_is_refused`
  - `test_take_units_creates_loose_line_and_counts_down` → loose units 2 in "dokterstas", batch/expiry from pack; pack units 8 and `opened`
  - `test_take_twice_to_same_location_adds_up` → one loose line with 3
  - `test_take_more_than_left_is_refused`, `test_take_zero_is_refused`
  - `test_take_all_units_empties_pack`
  - `test_move_loose_partial` → source 1, target 1
  - `test_check_out_pack_used` / `test_check_out_with_bad_reason_is_refused`
  - `test_check_out_loose`
  - `test_history_records_actions` → actions `["check_in", "take", "check_out"]`, timestamps from `now=`

- [ ] **Step 2: Run** `pytest tests/test_inventory.py -v` → FAIL (module missing)
- [ ] **Step 3: Implement** `inventory.py`. Schema created with `CREATE TABLE IF NOT EXISTS`; `PRAGMA foreign_keys = ON`; `UNIQUE(gtin, serial)` on packs; `UNIQUE(pack_id, location_id)` on loose_units; dates as ISO text. Each public action runs in one transaction (`with self._db:`) so a refused action changes nothing. Loose lines with 0 units stay in the table but are filtered out.
- [ ] **Step 4: Run** `pytest -v` → all pass (old parser tests too)

### Task 2: Overviews

**Files:** Modify `src/med_expiry_guard/inventory.py`, `tests/test_inventory.py`

**Interfaces:**
- Produces: `stock(location: str | None = None) -> list[StockLine]` (packs with status `in_stock` and loose lines with units > 0, sorted by expiry then name then kind), `expiring(within_days: int = 42, today: date | None = None) -> list[StockLine]` (lines with `expiry <= today + within_days`).

- [ ] **Step 1: Tests:** `test_stock_sorted_by_expiry_and_mixes_packs_and_loose`, `test_stock_per_location`, `test_stock_hides_checked_out_and_empty`, `test_expiring_default_42_days` (today 2027-01-01: expiry 2027-02-12 in, 2027-02-13 out), `test_expiring_includes_expired`
- [ ] **Step 2: Run** → FAIL
- [ ] **Step 3: Implement** both as one SQL query each (UNION of packs and loose lines) mapped to `StockLine`.
- [ ] **Step 4: Run** `pytest -v` → all pass

### Task 3: Terminal command

**Files:**
- Modify: `src/med_expiry_guard/cli.py` (new), `pyproject.toml` (`[project.scripts] med-expiry-guard = "med_expiry_guard.cli:main"`)
- Test: `tests/test_cli.py`

**Interfaces:**
- Consumes: everything from Tasks 1–2.
- Produces: `main(argv: list[str] | None = None) -> int`. Global option `--db PATH` (default `voorraad.db`). Subcommands: `locations`, `add-location NAME`, `check-in CODE LOCATION [--name N] [--units-per-pack K]`, `move CODE LOCATION`, `take CODE COUNT LOCATION`, `move-loose ID COUNT LOCATION`, `check-out CODE --reason {used,discarded}`, `check-out-loose ID COUNT --reason {used,discarded}`, `list [LOCATION]`, `expiring [--days N]`, `history CODE`. A stock row shows days left, expiry, name, units (`8/10` for packs), batch, location and `pack #id` / `loose #id`.

- [ ] **Step 1: Tests** (use `capsys`, `tmp_path`): `test_check_in_and_list`, `test_unknown_product_message_mentions_flags`, `test_take_and_move_loose`, `test_expiring_days_option`, `test_error_goes_to_stderr_with_exit_code_1`, `test_history`
- [ ] **Step 2: Run** → FAIL
- [ ] **Step 3: Implement** `cli.py`; catch `ValueError` around the dispatch, print `error: <message>` to stderr, return 1.
- [ ] **Step 4: Run** `pytest -v` → all pass; `med-expiry-guard --help` works after `pip install -e .`

### Task 4: README

- [ ] Tick "Voorraad per locatie opslaan"; add a Dutch section "Zo werkt de voorraad" with a short terminal example (made-up codes) and one line on loose ampoules.
- [ ] Run `pytest -v` once more → all pass.
