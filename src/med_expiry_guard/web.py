"""Bridge between the web page and Inventory.

The web page runs this Python code in the browser with Pyodide. JavaScript
and Python talk through one function, `WebApp.handle`, which takes a JSON
request such as {"action": "take", "code": "...", "count": 2, "location":
"dokterstas"} and returns a JSON answer: {"ok": true, "result": ...} or
{"ok": false, "error": "<message in Dutch>"}.

This module adds no rules of its own. It only turns Inventory's answers into
plain data for the page, translates refusals into Dutch, and provides made-up
example data for the demo.
"""

from __future__ import annotations

import json
import os
import sqlite3
from datetime import date, timedelta

from .gs1 import GS1ParseError, parse
from .inventory import Inventory, InventoryError, StockLine

# Made-up products for the demo (valid check digits, not real medicines' codes)
_ADRENALINE = ("08712345000011", "Adrenaline 1 mg/ml ampul", 10)
_DICLOFENAC = ("08712345000028", "Diclofenac 75 mg/3 ml ampul", 5)
_INSULIN = ("08712345000035", "Insuline pen 100 E/ml", 5)
_GLUCAGON = ("08712345000042", "Glucagon 1 mg injectie", 1)

_STATUS_NL = {"empty": "leeg", "used": "gebruikt", "discarded": "weggegooid", "in_stock": "op voorraad"}

_MESSAGES_NL = {
    "location_name_empty": "Geef de ruimte een naam.",
    "location_exists": "De ruimte {name} bestaat al.",
    "invalid_gtin": "{gtin} is geen geldige productcode.",
    "product_name_empty": "Geef het product een naam.",
    "count_invalid": "Het aantal moet 1 of meer zijn.",
    "no_serial": "Deze code heeft geen serienummer. Alleen dozen met een serienummer kunnen worden ingeboekt.",
    "no_expiry": "Deze code heeft geen vervaldatum.",
    "unknown_product": "Dit product kennen we nog niet. Vul de naam en het aantal stuks per doos in.",
    "already_checked_in": "Deze doos (serienummer {serial}) is al eerder ingeboekt.",
    "unknown_location": "De ruimte {location} bestaat niet.",
    "same_location": "Dit ligt al in {location}.",
    "not_enough_units": "Er zijn nog maar {left} stuks over.",
    "not_checked_in": "Deze doos is nog niet ingeboekt.",
    "not_in_stock": "Deze doos is niet meer op voorraad ({status}).",
    "unknown_loose": "Deze losse stuks bestaan niet (meer).",
    "expired": "Niet gebruiken: deze doos is verlopen sinds {expiry}.",
    "wrong_pack": "Deze losse stuks horen niet bij deze doos.",
    "bad_reason": "Kies gebruikt of weggegooid.",
    "negative_days": "Het aantal dagen kan niet negatief zijn.",
    "sample_not_empty": "De voorbeeldvoorraad kan alleen in een lege voorraad.",
    "unknown_action": "Onbekende actie.",
}


class WebApp:
    """What the web page talks to. One instance per open database file."""

    def __init__(self, path: str):
        self.inventory = Inventory(path)
        self._today: date | None = None

    def close(self) -> None:
        self.inventory.close()

    def handle(self, request_json: str) -> str:
        """Run one action. Never raises: errors come back as a Dutch message."""
        try:
            request = json.loads(request_json)
            args = {k: v for k, v in request.items() if k not in ("action", "today")}
            self._today = date.fromisoformat(request["today"]) if request.get("today") else None
            action = getattr(self, "_do_" + str(request.get("action")), None)
            if action is None:
                raise InventoryError("Unknown action", "unknown_action")
            return json.dumps({"ok": True, "result": action(**args)})
        except InventoryError as exc:
            message = _MESSAGES_NL.get(exc.code, str(exc))
            details = dict(exc.details)
            if "status" in details:
                details["status"] = _STATUS_NL.get(details["status"], details["status"])
            if "expiry" in details:  # 2026-12-31 -> 31-12-2026
                details["expiry"] = date.fromisoformat(details["expiry"]).strftime("%d-%m-%Y")
            return json.dumps({"ok": False, "error": message.format(**details)})
        except GS1ParseError:
            return json.dumps({"ok": False, "error": "Deze code kunnen we niet lezen als medicijncode."})
        except Exception as exc:  # keep the page working whatever happens
            return json.dumps({"ok": False, "error": f"Er ging iets mis: {type(exc).__name__}"})

    # --- actions (called through handle) ---------------------------------------

    def _do_lookup(self, code: str) -> dict:
        scan = parse(code)
        product = self.inventory.product(scan.gtin)
        line = self.inventory.pack_line(code) if scan.serial else None
        return {
            "scan": {
                "gtin": scan.gtin,
                "expiry": scan.expiry.isoformat() if scan.expiry else None,
                "batch": scan.batch,
                "serial": scan.serial,
            },
            "status": (self.inventory.pack_status(code) if scan.serial else None) or "new",
            "product": {"name": product.name, "units_per_pack": product.units_per_pack} if product else None,
            "line": self._line(line) if line else None,
            "places": self._places(code) if scan.serial else [],
        }

    def _do_check_in(self, code, location, name=None, units_per_pack=None) -> dict:
        return self._line(self.inventory.check_in(code, location, name=name, units_per_pack=units_per_pack))

    def _do_move(self, code, location) -> dict:
        return self._line(self.inventory.move_pack(code, location))

    def _do_take(self, code, count, location) -> dict:
        return self._line(self.inventory.take_units(code, count, location))

    def _do_move_loose(self, id, count, location) -> dict:
        return self._line(self.inventory.move_loose(id, count, location))

    def _do_use(self, code, count, loose_id=None) -> list[dict]:
        self.inventory.use(code, count, loose_id=loose_id, today=self._today)
        return self._places(code)

    def _places(self, code) -> list[dict]:
        try:
            return [self._line(line) for line in self.inventory.places(code)]
        except InventoryError:  # never checked in: nothing to show
            return []

    def _do_check_out(self, code, reason) -> None:
        self.inventory.check_out(code, reason)

    def _do_check_out_loose(self, id, count, reason) -> None:
        self.inventory.check_out_loose(id, count, reason)

    def _do_add_location(self, name) -> None:
        self.inventory.add_location(name)

    def _do_overview(self) -> dict:
        lines = self.inventory.stock()
        locations = self.inventory.locations()
        return {
            "locations": locations,
            "expiring": [self._line(l) for l in self.inventory.expiring(today=self._today)],
            "by_location": [
                {"name": name, "lines": [self._line(l) for l in lines if l.location == name]}
                for name in locations
            ],
            "empty": not lines,
        }

    def _do_sample_codes(self) -> list[dict]:
        """A few made-up codes to click, for visitors without a medicine box at hand."""
        today = self._today or date.today()
        stamp = today.strftime("%y%m%d")
        samples = [
            ("Doos adrenaline, verloopt over 30 dagen", _ADRENALINE, 30),
            ("Insulinepennen, verloopt over 200 dagen", _INSULIN, 200),
            ("Doos diclofenac, verloopt over 400 dagen", _DICLOFENAC, 400),
        ]
        return [
            {
                "label": label,
                "code": _code(gtin, today + timedelta(days=days), f"LOT{i}", f"VB{stamp}{i}"),
                "name": name,
                "units_per_pack": units,
            }
            for i, (label, (gtin, name, units), days) in enumerate(samples, start=1)
        ]

    def _do_load_sample(self) -> None:
        """Fill an empty inventory with made-up stock, including one expired box."""
        inv = self.inventory
        if inv.stock():
            raise InventoryError("Stock is not empty", "sample_not_empty")
        today = self._today or date.today()
        for gtin, name, units in (_ADRENALINE, _DICLOFENAC, _INSULIN, _GLUCAGON):
            inv.set_product(gtin, name, units)
        # A number that differs every time, so serials never clash with earlier demo packs
        run = inv._db.execute("SELECT COUNT(*) FROM packs").fetchone()[0]

        def pack(product, days, location, n):
            code = _code(product[0], today + timedelta(days=days), f"DEMO{n}", f"DEMO{run}-{n}")
            inv.check_in(code, location)
            return code

        first = pack(_ADRENALINE, 20, "spoedkast", 1)
        inv.take_units(first, 2, "dokterstas")
        pack(_ADRENALINE, 300, "spoedkast", 2)
        pack(_DICLOFENAC, -5, "dokterstas", 3)
        pack(_GLUCAGON, 60, "koelkast", 4)
        pack(_INSULIN, 150, "koelkast", 5)

    # --- helpers ---------------------------------------------------------------

    def _line(self, line: StockLine) -> dict:
        return {
            "kind": line.kind,
            "id": line.id,
            "gtin": line.gtin,
            "name": line.name,
            "batch": line.batch,
            "serial": line.serial,
            "expiry": line.expiry.isoformat(),
            "days": line.days_until_expiry(self._today),
            "location": line.location,
            "units": line.units,
            "units_per_pack": line.units_per_pack,
            "opened": line.opened,
        }


def is_valid_database(path: str) -> bool:
    """True if the file is a med-expiry-guard database (used before importing)."""
    if not os.path.isfile(path):
        return False
    with open(path, "rb") as f:
        if f.read(16) != b"SQLite format 3\x00":
            return False
    try:
        db = sqlite3.connect(path)
        try:
            tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        finally:
            db.close()
    except sqlite3.DatabaseError:
        return False
    return {"packs", "products", "locations"} <= tables


def _code(gtin: str, expiry: date, batch: str, serial: str) -> str:
    return f"(01){gtin}(17){expiry:%y%m%d}(10){batch}(21){serial}"
