"""Terminal command: `med-expiry-guard`.

A thin layer over Inventory: every subcommand is one Inventory action.
Codes can be given in the human readable form printed under the
DataMatrix code, e.g. "(01)08712345000011(17)271231(10)B1(21)S1",
because the invisible separator in the raw scanner text is hard to type.
"""

from __future__ import annotations

import argparse
import sys
from datetime import date

from .inventory import (
    DEFAULT_WARNING_DAYS,
    REASONS,
    Inventory,
    StockLine,
    UnknownProductError,
)


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        with Inventory(args.db) as inv:
            args.handler(inv, args)
    except ValueError as exc:  # parse errors and refused actions
        print(f"error: {exc}", file=sys.stderr)
        return 1
    return 0


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="med-expiry-guard",
        description="Keep track of medicine stock per location and what expires soon.",
    )
    parser.add_argument("--db", default="voorraad.db", help="database file (default: voorraad.db)")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("locations", help="list the locations")
    p.set_defaults(handler=_locations)

    p = sub.add_parser("add-location", help="add a location")
    p.add_argument("name")
    p.set_defaults(handler=_add_location)

    p = sub.add_parser("check-in", help="add a scanned pack to a location")
    p.add_argument("code")
    p.add_argument("location")
    p.add_argument("--name", help="product name (needed the first time a product is seen)")
    p.add_argument("--units-per-pack", type=int, help="units in one pack (needed the first time)")
    p.set_defaults(handler=_check_in)

    p = sub.add_parser("move", help="move a whole pack to another location")
    p.add_argument("code")
    p.add_argument("location")
    p.set_defaults(handler=_move)

    p = sub.add_parser("take", help="take loose units out of a pack")
    p.add_argument("code")
    p.add_argument("count", type=int)
    p.add_argument("location")
    p.set_defaults(handler=_take)

    p = sub.add_parser("move-loose", help="move loose units to another location")
    p.add_argument("id", type=int, help="the loose #id shown in the list")
    p.add_argument("count", type=int)
    p.add_argument("location")
    p.set_defaults(handler=_move_loose)

    p = sub.add_parser("use", help="book units out as used, right before giving them")
    p.add_argument("code")
    p.add_argument("--count", type=int, default=1, help="how many units (default 1)")
    p.add_argument("--loose-id", type=int, help="take them from these loose units instead of the pack")
    p.set_defaults(handler=_use)

    p = sub.add_parser("check-out", help="remove a whole pack (used or discarded)")
    p.add_argument("code")
    p.add_argument("--reason", choices=REASONS, required=True)
    p.set_defaults(handler=_check_out)

    p = sub.add_parser("check-out-loose", help="remove loose units (used or discarded)")
    p.add_argument("id", type=int)
    p.add_argument("count", type=int)
    p.add_argument("--reason", choices=REASONS, required=True)
    p.set_defaults(handler=_check_out_loose)

    p = sub.add_parser("list", help="show stock, soonest expiry first")
    p.add_argument("location", nargs="?")
    p.set_defaults(handler=_list)

    p = sub.add_parser("expiring", help="show what expires soon (or already has)")
    p.add_argument("--days", type=int, default=DEFAULT_WARNING_DAYS)
    p.set_defaults(handler=_expiring)

    p = sub.add_parser("history", help="show everything that happened to a pack")
    p.add_argument("code")
    p.set_defaults(handler=_history)

    return parser


# --- handlers ----------------------------------------------------------------


def _locations(inv: Inventory, args) -> None:
    for name in inv.locations():
        print(name)


def _add_location(inv: Inventory, args) -> None:
    inv.add_location(args.name)
    print(f"Added location {args.name.strip()}")


def _check_in(inv: Inventory, args) -> None:
    try:
        line = inv.check_in(args.code, args.location, name=args.name, units_per_pack=args.units_per_pack)
    except UnknownProductError as exc:
        raise UnknownProductError(f"{exc} (use --name and --units-per-pack)") from None
    print("Checked in:", _format(line))


def _move(inv: Inventory, args) -> None:
    print("Moved:", _format(inv.move_pack(args.code, args.location)))


def _take(inv: Inventory, args) -> None:
    print("Taken:", _format(inv.take_units(args.code, args.count, args.location)))


def _move_loose(inv: Inventory, args) -> None:
    print("Moved:", _format(inv.move_loose(args.id, args.count, args.location)))


def _use(inv: Inventory, args) -> None:
    inv.use(args.code, args.count, loose_id=args.loose_id)
    print(f"Used {args.count} unit(s)")


def _check_out(inv: Inventory, args) -> None:
    inv.check_out(args.code, args.reason)
    print(f"Checked out ({args.reason})")


def _check_out_loose(inv: Inventory, args) -> None:
    inv.check_out_loose(args.id, args.count, args.reason)
    print(f"Checked out {args.count} loose unit(s) ({args.reason})")


def _list(inv: Inventory, args) -> None:
    _print_lines(inv.stock(args.location), "Nothing in stock.")


def _expiring(inv: Inventory, args) -> None:
    _print_lines(inv.expiring(args.days), f"Nothing expires within {args.days} days.")


def _history(inv: Inventory, args) -> None:
    for event in inv.history(args.code):
        parts = [event.at.isoformat(sep=" "), event.action]
        if event.location:
            parts.append(event.location)
        if event.units is not None:
            parts.append(f"{event.units} unit(s)")
        if event.reason:
            parts.append(event.reason)
        print("  ".join(parts))


# --- output ------------------------------------------------------------------


def _print_lines(lines: list[StockLine], empty_message: str) -> None:
    if not lines:
        print(empty_message)
    for line in lines:
        print(_format(line))


def _format(line: StockLine, today: date | None = None) -> str:
    days = line.days_until_expiry(today)
    when = f"EXPIRED {-days}d ago" if days < 0 else f"{days}d left"
    units = f"{line.units}/{line.units_per_pack}" if line.kind == "pack" else f"{line.units} loose"
    return (
        f"{when:>16}  {line.expiry}  {line.name}  {units}  "
        f"batch {line.batch or '-'}  serial {line.serial}  {line.location}  {line.kind} #{line.id}"
    )
