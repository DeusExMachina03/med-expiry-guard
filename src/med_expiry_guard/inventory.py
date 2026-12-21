"""Keep track of which medicine packs are where, and when they expire.

A GP practice keeps medicine in a few places: the doctor's bag, the
emergency cupboard, the fridge. This module stores, in one small SQLite
file, every scanned pack and the room it is in.

Two kinds of stock are tracked:

* a **pack**: one physical box, recognised by its product code (GTIN) plus
  its serial number. Since 2019 that pair is unique for every prescription
  medicine box in the EU, so the same box can never be checked in twice.
* **loose units**: ampoules (or other single units) taken out of a scanned
  box. They have no code of their own, so they inherit the expiry date and
  batch number of the box they came from. The box counts down.

Every action is written to a history table, and every action runs in one
database transaction: if something is refused, nothing is changed.
"""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path

from .gs1 import is_valid_gtin, parse

DEFAULT_LOCATIONS = ("dokterstas", "spoedkast", "koelkast")
REASONS = ("used", "discarded")
DEFAULT_WARNING_DAYS = 42

_SCHEMA = """
CREATE TABLE IF NOT EXISTS locations (
    id   INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS products (
    gtin           TEXT PRIMARY KEY,
    name           TEXT NOT NULL,
    units_per_pack INTEGER NOT NULL CHECK (units_per_pack > 0)
);
CREATE TABLE IF NOT EXISTS packs (
    id          INTEGER PRIMARY KEY,
    gtin        TEXT NOT NULL REFERENCES products (gtin),
    serial      TEXT NOT NULL,
    batch       TEXT,
    expiry      TEXT NOT NULL,
    location_id INTEGER NOT NULL REFERENCES locations (id),
    units_left  INTEGER NOT NULL CHECK (units_left >= 0),
    -- in_stock, empty, used or discarded
    status      TEXT NOT NULL DEFAULT 'in_stock',
    UNIQUE (gtin, serial)
);
CREATE TABLE IF NOT EXISTS loose_units (
    id          INTEGER PRIMARY KEY,
    pack_id     INTEGER NOT NULL REFERENCES packs (id),
    location_id INTEGER NOT NULL REFERENCES locations (id),
    units       INTEGER NOT NULL CHECK (units >= 0),
    UNIQUE (pack_id, location_id)
);
CREATE TABLE IF NOT EXISTS events (
    id       INTEGER PRIMARY KEY,
    at       TEXT NOT NULL,
    action   TEXT NOT NULL,
    pack_id  INTEGER NOT NULL REFERENCES packs (id),
    location TEXT,
    units    INTEGER,
    reason   TEXT
);
"""

# Everything that is in stock right now: whole packs and loose units,
# in one list with the same columns.
_STOCK_SQL = """
SELECT 'pack' AS kind, p.id, p.gtin, pr.name, p.batch, p.serial, p.expiry,
       l.name AS location, p.units_left AS units, pr.units_per_pack
FROM packs p
JOIN products pr ON pr.gtin = p.gtin
JOIN locations l ON l.id = p.location_id
WHERE p.status = 'in_stock'
UNION ALL
SELECT 'loose', u.id, p.gtin, pr.name, p.batch, p.serial, p.expiry,
       l.name, u.units, pr.units_per_pack
FROM loose_units u
JOIN packs p ON p.id = u.pack_id
JOIN products pr ON pr.gtin = p.gtin
JOIN locations l ON l.id = u.location_id
WHERE u.units > 0
"""
_STOCK_ORDER = " ORDER BY expiry, name, kind DESC, location, id"


class InventoryError(ValueError):
    """Raised when an action is refused. Nothing is changed when this happens.

    `code` is a short fixed name for the kind of refusal (for example
    "not_enough_units") and `details` holds the numbers or names that go
    with it. The web page uses them to show the message in Dutch.
    """

    def __init__(self, message: str, code: str = "error", **details):
        super().__init__(message)
        self.code = code
        self.details = details


class UnknownProductError(InventoryError):
    """A product code we have not seen before: we need its name and pack size."""

    def __init__(self, message: str, **details):
        super().__init__(message, "unknown_product", **details)


@dataclass(frozen=True)
class Product:
    gtin: str
    name: str
    units_per_pack: int


@dataclass(frozen=True)
class StockLine:
    """One line in the stock overview: a whole pack, or loose units from one."""

    kind: str  # "pack" or "loose"
    id: int
    gtin: str
    name: str
    batch: str | None
    serial: str
    expiry: date
    location: str
    units: int
    units_per_pack: int

    @property
    def opened(self) -> bool:
        """True for a pack that has had units taken out of it."""
        return self.kind == "pack" and self.units < self.units_per_pack

    def days_until_expiry(self, today: date | None = None) -> int:
        """How many days are left. Negative means it has already expired."""
        return (self.expiry - (today or date.today())).days


@dataclass(frozen=True)
class Event:
    """One thing that happened to a pack."""

    at: datetime
    action: str
    location: str | None
    units: int | None
    reason: str | None = None


class Inventory:
    """The practice's stock, stored in one SQLite file."""

    def __init__(self, path: str | Path = "voorraad.db"):
        self._db = sqlite3.connect(path)
        self._db.row_factory = sqlite3.Row
        self._db.execute("PRAGMA foreign_keys = ON")
        with self._db:
            self._db.executescript(_SCHEMA)
            if self._db.execute("SELECT COUNT(*) FROM locations").fetchone()[0] == 0:
                self._db.executemany(
                    "INSERT INTO locations (name) VALUES (?)",
                    [(name,) for name in DEFAULT_LOCATIONS],
                )

    def close(self) -> None:
        self._db.close()

    def __enter__(self) -> Inventory:
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    # --- locations and products ---------------------------------------------

    def locations(self) -> list[str]:
        rows = self._db.execute("SELECT name FROM locations ORDER BY name")
        return [row["name"] for row in rows]

    def add_location(self, name: str) -> None:
        name = name.strip()
        if not name:
            raise InventoryError("A location needs a name", "location_name_empty")
        with self._db:
            try:
                self._db.execute("INSERT INTO locations (name) VALUES (?)", (name,))
            except sqlite3.IntegrityError:
                raise InventoryError(
                    f"Location {name!r} already exists", "location_exists", name=name
                ) from None

    def set_product(self, gtin: str, name: str, units_per_pack: int) -> None:
        """Remember the name and pack size for a product code."""
        with self._db:
            self._save_product(gtin, name, units_per_pack)

    def product(self, gtin: str) -> Product | None:
        """The remembered name and pack size for a product code, if any."""
        row = self._product(gtin)
        if row is None:
            return None
        return Product(row["gtin"], row["name"], row["units_per_pack"])

    def pack_status(self, code: str) -> str | None:
        """in_stock, empty, used or discarded; None if this pack was never checked in."""
        scan = parse(code)
        row = self._db.execute(
            "SELECT status FROM packs WHERE gtin = ? AND serial = ?", (scan.gtin, scan.serial)
        ).fetchone()
        return row["status"] if row else None

    def pack_line(self, code: str) -> StockLine | None:
        """The stock line for this pack, or None if it is not in stock."""
        scan = parse(code)
        row = self._db.execute(
            "SELECT id FROM packs WHERE gtin = ? AND serial = ? AND status = 'in_stock'",
            (scan.gtin, scan.serial),
        ).fetchone()
        return self._line("pack", row["id"]) if row else None

    # --- packs ---------------------------------------------------------------

    def check_in(
        self,
        code: str,
        location: str,
        *,
        name: str | None = None,
        units_per_pack: int | None = None,
        now: datetime | None = None,
    ) -> StockLine:
        """Add a scanned pack to a location.

        For a product code we have not seen before, give its name and how
        many units are in one pack; after that they are remembered.
        """
        scan = parse(code)
        if not scan.serial:
            raise InventoryError(
                "This code has no serial number (AI 21); only packs with a serial number can be checked in",
                "no_serial",
            )
        if scan.expiry is None:
            raise InventoryError("This code has no expiry date (AI 17)", "no_expiry")

        with self._db:
            location_id = self._location_id(location)
            product = self._product(scan.gtin)
            if product is None:
                if name is None or units_per_pack is None:
                    raise UnknownProductError(
                        f"Unknown product {scan.gtin}: give its name and the number of units per pack",
                        gtin=scan.gtin,
                    )
                self._save_product(scan.gtin, name, units_per_pack)
                product = self._product(scan.gtin)

            known = self._db.execute(
                "SELECT 1 FROM packs WHERE gtin = ? AND serial = ?", (scan.gtin, scan.serial)
            ).fetchone()
            if known:
                raise InventoryError(
                    f"This pack (serial {scan.serial}) was already checked in",
                    "already_checked_in",
                    serial=scan.serial,
                )

            cursor = self._db.execute(
                "INSERT INTO packs (gtin, serial, batch, expiry, location_id, units_left)"
                " VALUES (?, ?, ?, ?, ?, ?)",
                (
                    scan.gtin,
                    scan.serial,
                    scan.batch,
                    scan.expiry.isoformat(),
                    location_id,
                    product["units_per_pack"],
                ),
            )
            pack_id = cursor.lastrowid
            self._log(now, "check_in", pack_id, location, product["units_per_pack"])
        return self._line("pack", pack_id)

    def move_pack(self, code: str, location: str, *, now: datetime | None = None) -> StockLine:
        """Move a whole pack (opened or not) to another location."""
        with self._db:
            pack = self._pack_in_stock(code)
            location_id = self._location_id(location)
            if location_id == pack["location_id"]:
                raise InventoryError(
                    f"This pack is already in {location}", "same_location", location=location
                )
            self._db.execute("UPDATE packs SET location_id = ? WHERE id = ?", (location_id, pack["id"]))
            self._log(now, "move", pack["id"], location, pack["units_left"])
        return self._line("pack", pack["id"])

    def take_units(
        self, code: str, count: int, location: str, *, now: datetime | None = None
    ) -> StockLine:
        """Take loose units out of a scanned pack and put them in a location.

        Returns the line for the loose units. A pack that reaches zero is
        marked empty and drops out of the overview.
        """
        count = _positive(count)
        with self._db:
            pack = self._pack_in_stock(code)
            location_id = self._location_id(location)
            if count > pack["units_left"]:
                raise InventoryError(
                    f"Only {pack['units_left']} units left in this pack",
                    "not_enough_units",
                    left=pack["units_left"],
                )
            left = pack["units_left"] - count
            self._db.execute(
                "UPDATE packs SET units_left = ?, status = ? WHERE id = ?",
                (left, "in_stock" if left else "empty", pack["id"]),
            )
            loose_id = self._add_loose(pack["id"], location_id, count)
            self._log(now, "take", pack["id"], location, count)
        return self._line("loose", loose_id)

    def check_out(self, code: str, reason: str, *, now: datetime | None = None) -> None:
        """Remove a whole pack from stock: it was used or thrown away."""
        reason = _reason(reason)
        with self._db:
            pack = self._pack_in_stock(code)
            self._db.execute("UPDATE packs SET status = ? WHERE id = ?", (reason, pack["id"]))
            self._log(now, "check_out", pack["id"], pack["location"], pack["units_left"], reason)

    # --- loose units -----------------------------------------------------------

    def move_loose(
        self, loose_id: int, count: int, location: str, *, now: datetime | None = None
    ) -> StockLine:
        """Move some loose units to another location. Returns the target line."""
        count = _positive(count)
        with self._db:
            loose = self._loose(loose_id)
            location_id = self._location_id(location)
            if location_id == loose["location_id"]:
                raise InventoryError(
                    f"These units are already in {location}", "same_location", location=location
                )
            if count > loose["units"]:
                raise InventoryError(
                    f"Only {loose['units']} loose units here", "not_enough_units", left=loose["units"]
                )
            self._db.execute("UPDATE loose_units SET units = units - ? WHERE id = ?", (count, loose_id))
            target_id = self._add_loose(loose["pack_id"], location_id, count)
            self._log(now, "move_loose", loose["pack_id"], location, count)
        return self._line("loose", target_id)

    def check_out_loose(
        self, loose_id: int, count: int, reason: str, *, now: datetime | None = None
    ) -> None:
        """Remove loose units from stock: they were used or thrown away."""
        count = _positive(count)
        reason = _reason(reason)
        with self._db:
            loose = self._loose(loose_id)
            if count > loose["units"]:
                raise InventoryError(
                    f"Only {loose['units']} loose units here", "not_enough_units", left=loose["units"]
                )
            self._db.execute("UPDATE loose_units SET units = units - ? WHERE id = ?", (count, loose_id))
            self._log(now, "check_out_loose", loose["pack_id"], loose["location"], count, reason)

    # --- using a pack right before giving it --------------------------------------

    def places(self, code: str) -> list[StockLine]:
        """Where units of this scanned pack are: in the pack itself and/or loose.

        Works for a pack that is empty or booked out too, because its loose
        units can still be lying in a bag or cupboard.
        """
        pack = self._pack(code)
        rows = self._db.execute(
            f"SELECT * FROM ({_STOCK_SQL}) WHERE gtin = ? AND serial = ?"
            " ORDER BY kind DESC, location, id",
            (pack["gtin"], pack["serial"]),
        )
        return [_to_line(row) for row in rows]

    def use(
        self,
        code: str,
        count: int,
        *,
        loose_id: int | None = None,
        today: date | None = None,
        now: datetime | None = None,
    ) -> None:
        """Book units out as used, right before they are given.

        Takes them from the pack itself, or from its loose units with
        `loose_id`. Refuses an expired pack: on the expiry date itself it can
        still be used, from the next day on it cannot.
        """
        count = _positive(count)
        with self._db:
            pack = self._pack(code)
            if date.fromisoformat(pack["expiry"]) < (today or date.today()):
                raise InventoryError(
                    f"This pack expired on {pack['expiry']}", "expired", expiry=pack["expiry"]
                )
            if loose_id is None:
                pack = self._pack_in_stock(code)
                if count > pack["units_left"]:
                    raise InventoryError(
                        f"Only {pack['units_left']} units left in this pack",
                        "not_enough_units",
                        left=pack["units_left"],
                    )
                left = pack["units_left"] - count
                self._db.execute(
                    "UPDATE packs SET units_left = ?, status = ? WHERE id = ?",
                    (left, "in_stock" if left else "empty", pack["id"]),
                )
                location = pack["location"]
            else:
                loose = self._loose(loose_id)
                if loose["pack_id"] != pack["id"]:
                    raise InventoryError("These loose units belong to another pack", "wrong_pack")
                if count > loose["units"]:
                    raise InventoryError(
                        f"Only {loose['units']} loose units here", "not_enough_units", left=loose["units"]
                    )
                self._db.execute("UPDATE loose_units SET units = units - ? WHERE id = ?", (count, loose_id))
                location = loose["location"]
            self._log(now, "use", pack["id"], location, count, "used")

    # --- overviews -------------------------------------------------------------

    def stock(self, location: str | None = None) -> list[StockLine]:
        """Everything in stock, soonest expiry first. Optionally for one location."""
        if location is None:
            rows = self._db.execute(f"SELECT * FROM ({_STOCK_SQL})" + _STOCK_ORDER)
        else:
            self._location_id(location)
            rows = self._db.execute(
                f"SELECT * FROM ({_STOCK_SQL}) WHERE location = ?" + _STOCK_ORDER, (location,)
            )
        return [_to_line(row) for row in rows]

    def expiring(
        self, within_days: int = DEFAULT_WARNING_DAYS, today: date | None = None
    ) -> list[StockLine]:
        """Everything that expires within the given number of days, or already has."""
        if within_days < 0:
            raise InventoryError("The number of days cannot be negative", "negative_days")
        limit = (today or date.today()) + timedelta(days=within_days)
        rows = self._db.execute(
            f"SELECT * FROM ({_STOCK_SQL}) WHERE expiry <= ?" + _STOCK_ORDER, (limit.isoformat(),)
        )
        return [_to_line(row) for row in rows]

    def history(self, code: str) -> list[Event]:
        """Everything that happened to one pack (and its loose units), oldest first."""
        scan = parse(code)
        pack = self._db.execute(
            "SELECT id FROM packs WHERE gtin = ? AND serial = ?", (scan.gtin, scan.serial)
        ).fetchone()
        if pack is None:
            raise InventoryError("This pack was never checked in", "not_checked_in")
        rows = self._db.execute(
            "SELECT at, action, location, units, reason FROM events WHERE pack_id = ? ORDER BY id",
            (pack["id"],),
        )
        return [
            Event(datetime.fromisoformat(r["at"]), r["action"], r["location"], r["units"], r["reason"])
            for r in rows
        ]

    # --- helpers ---------------------------------------------------------------

    def _save_product(self, gtin: str, name: str, units_per_pack: int) -> None:
        if not is_valid_gtin(gtin):
            raise InventoryError(f"{gtin!r} is not a valid product code", "invalid_gtin", gtin=gtin)
        name = name.strip()
        if not name:
            raise InventoryError("A product needs a name", "product_name_empty")
        units_per_pack = _positive(units_per_pack)
        self._db.execute(
            "INSERT INTO products (gtin, name, units_per_pack) VALUES (?, ?, ?)"
            " ON CONFLICT (gtin) DO UPDATE SET name = excluded.name,"
            " units_per_pack = excluded.units_per_pack",
            (gtin, name, units_per_pack),
        )

    def _product(self, gtin: str) -> sqlite3.Row | None:
        return self._db.execute("SELECT * FROM products WHERE gtin = ?", (gtin,)).fetchone()

    def _location_id(self, name: str) -> int:
        row = self._db.execute("SELECT id FROM locations WHERE name = ?", (name.strip(),)).fetchone()
        if row is None:
            known = ", ".join(self.locations())
            raise InventoryError(
                f"Unknown location {name!r} (known: {known})", "unknown_location", location=name
            )
        return row["id"]

    def _pack(self, code: str) -> sqlite3.Row:
        """The scanned pack, whatever its status."""
        scan = parse(code)
        pack = self._db.execute(
            "SELECT p.*, l.name AS location FROM packs p JOIN locations l ON l.id = p.location_id"
            " WHERE p.gtin = ? AND p.serial = ?",
            (scan.gtin, scan.serial),
        ).fetchone()
        if pack is None:
            raise InventoryError("This pack was never checked in", "not_checked_in")
        return pack

    def _pack_in_stock(self, code: str) -> sqlite3.Row:
        scan = parse(code)
        pack = self._db.execute(
            "SELECT p.*, l.name AS location FROM packs p JOIN locations l ON l.id = p.location_id"
            " WHERE p.gtin = ? AND p.serial = ?",
            (scan.gtin, scan.serial),
        ).fetchone()
        if pack is None:
            raise InventoryError("This pack was never checked in", "not_checked_in")
        if pack["status"] != "in_stock":
            raise InventoryError(
                f"This pack is no longer in stock ({pack['status']})",
                "not_in_stock",
                status=pack["status"],
            )
        return pack

    def _loose(self, loose_id: int) -> sqlite3.Row:
        row = self._db.execute(
            "SELECT u.*, l.name AS location FROM loose_units u JOIN locations l ON l.id = u.location_id"
            " WHERE u.id = ? AND u.units > 0",
            (loose_id,),
        ).fetchone()
        if row is None:
            raise InventoryError(f"No loose units with id {loose_id}", "unknown_loose", id=loose_id)
        return row

    def _add_loose(self, pack_id: int, location_id: int, count: int) -> int:
        # Units from the same pack in the same location share one line.
        self._db.execute(
            "INSERT INTO loose_units (pack_id, location_id, units) VALUES (?, ?, ?)"
            " ON CONFLICT (pack_id, location_id) DO UPDATE SET units = units + excluded.units",
            (pack_id, location_id, count),
        )
        row = self._db.execute(
            "SELECT id FROM loose_units WHERE pack_id = ? AND location_id = ?", (pack_id, location_id)
        ).fetchone()
        return row["id"]

    def _line(self, kind: str, line_id: int) -> StockLine:
        row = self._db.execute(
            f"SELECT * FROM ({_STOCK_SQL}) WHERE kind = ? AND id = ?", (kind, line_id)
        ).fetchone()
        return _to_line(row)

    def _log(
        self,
        now: datetime | None,
        action: str,
        pack_id: int,
        location: str | None,
        units: int | None,
        reason: str | None = None,
    ) -> None:
        at = now or datetime.now().replace(microsecond=0)
        self._db.execute(
            "INSERT INTO events (at, action, pack_id, location, units, reason) VALUES (?, ?, ?, ?, ?, ?)",
            (at.isoformat(), action, pack_id, location, units, reason),
        )


def _to_line(row: sqlite3.Row) -> StockLine:
    return StockLine(
        kind=row["kind"],
        id=row["id"],
        gtin=row["gtin"],
        name=row["name"],
        batch=row["batch"],
        serial=row["serial"],
        expiry=date.fromisoformat(row["expiry"]),
        location=row["location"],
        units=row["units"],
        units_per_pack=row["units_per_pack"],
    )


def _positive(count: int) -> int:
    if isinstance(count, bool) or not isinstance(count, int) or count < 1:
        raise InventoryError(
            f"The number of units must be 1 or more, got {count!r}", "count_invalid"
        )
    return count


def _reason(reason: str) -> str:
    if reason not in REASONS:
        raise InventoryError(
            f"Reason must be one of {', '.join(REASONS)}, got {reason!r}", "bad_reason"
        )
    return reason
