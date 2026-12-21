"""Read the GS1 DataMatrix code printed on medicine packs.

Since 2019 every prescription medicine box in the EU carries a 2D DataMatrix
code (Falsified Medicines Directive). Inside that code is a short text made of
"Application Identifiers" (AIs): a number that says what comes next, followed
by the value. For example:

    01 09506000134352   -> product code (GTIN), always 14 digits
    17 271231           -> expiry date, YYMMDD
    10 ABC123           -> batch / lot number, variable length
    21 XYZ987           -> serial number, variable length

Fields with a variable length end with an invisible separator character
(ASCII 29, called "GS"), unless they are the last field in the code.

This module turns that raw text into a tidy Python object.
"""

from __future__ import annotations

import calendar
import re
from dataclasses import dataclass, field
from datetime import date

GS = "\x1d"  # the invisible "group separator" between variable-length fields

# AI -> (name, fixed length or None, max length)
# None as fixed length means: variable length, ends with GS or at the end.
KNOWN_AIS: dict[str, tuple[str, int | None, int]] = {
    "01": ("gtin", 14, 14),
    "10": ("batch", None, 20),
    "11": ("production_date", 6, 6),
    "17": ("expiry", 6, 6),
    "21": ("serial", None, 20),
    # National reimbursement numbers used in some EU countries
    "710": ("nhrn_de", None, 20),
    "711": ("nhrn_fr", None, 20),
    "712": ("nhrn_es", None, 20),
    "713": ("nhrn_br", None, 20),
    "714": ("nhrn_pt", None, 20),
}

# Prefixes that some barcode scanners put in front of the data to say
# which kind of barcode was read ("]d2" = GS1 DataMatrix).
SYMBOLOGY_PREFIXES = ("]d2", "]C1", "]Q3", "]e0")


class GS1ParseError(ValueError):
    """Raised when the scanned text is not a valid GS1 code."""


@dataclass
class ScanResult:
    """Everything we read from one barcode."""

    gtin: str
    expiry: date | None
    batch: str | None = None
    serial: str | None = None
    fields: dict[str, str] = field(default_factory=dict)

    def days_until_expiry(self, today: date | None = None) -> int | None:
        """How many days are left. Negative means it has already expired."""
        if self.expiry is None:
            return None
        today = today or date.today()
        return (self.expiry - today).days


def parse(raw: str) -> ScanResult:
    """Turn the text from a scanner into a ScanResult.

    Accepts both the raw scanner output and the human readable form
    printed under the code, like "(01)09506000134352(17)271231(10)ABC123".
    """
    text = _clean(raw)
    if text.startswith("("):
        values = _parse_bracketed(text)
    else:
        values = _parse_raw(text)

    if "01" not in values:
        raise GS1ParseError("No product code (AI 01) found")

    gtin = values["01"]
    if not is_valid_gtin(gtin):
        raise GS1ParseError(f"Product code {gtin} has a wrong check digit")

    expiry = parse_gs1_date(values["17"]) if "17" in values else None

    return ScanResult(
        gtin=gtin,
        expiry=expiry,
        batch=values.get("10"),
        serial=values.get("21"),
        fields=values,
    )


def _clean(raw: str) -> str:
    text = raw.strip()
    # Some tools show the invisible separator as "<GS>" or "{GS}"
    text = text.replace("<GS>", GS).replace("{GS}", GS)
    for prefix in SYMBOLOGY_PREFIXES:
        if text.startswith(prefix):
            text = text[len(prefix):]
            break
    # A separator at the very start is allowed (FNC1) but carries no data
    return text.lstrip(GS)


def _parse_bracketed(text: str) -> dict[str, str]:
    parts = re.findall(r"\((\d{2,4})\)([^(]*)", text)
    if not parts:
        raise GS1ParseError("Could not read the bracketed code")
    values = {}
    for ai, value in parts:
        _check_ai(ai, value.strip(GS))
        values[ai] = value.strip(GS)
    return values


def _parse_raw(text: str) -> dict[str, str]:
    values = {}
    pos = 0
    while pos < len(text):
        ai = _read_ai(text, pos)
        pos += len(ai)
        _, fixed_len, max_len = KNOWN_AIS[ai]

        if fixed_len is not None:
            value = text[pos:pos + fixed_len]
            pos += fixed_len
            # A separator after a fixed field is not needed, but allowed
            if pos < len(text) and text[pos] == GS:
                pos += 1
        else:
            end = text.find(GS, pos)
            if end == -1:
                end = len(text)
            value = text[pos:end]
            pos = end + 1

        _check_ai(ai, value)
        values[ai] = value
    return values


def _read_ai(text: str, pos: int) -> str:
    # AIs are 2, 3 or 4 digits. Try the shortest first.
    for length in (2, 3, 4):
        candidate = text[pos:pos + length]
        if candidate in KNOWN_AIS:
            return candidate
    raise GS1ParseError(f"Unknown field code at position {pos}: {text[pos:pos + 4]!r}")


def _check_ai(ai: str, value: str) -> None:
    if ai not in KNOWN_AIS:
        raise GS1ParseError(f"Unknown field code ({ai})")
    name, fixed_len, max_len = KNOWN_AIS[ai]
    if fixed_len is not None and len(value) != fixed_len:
        raise GS1ParseError(f"{name} should be {fixed_len} characters, got {value!r}")
    if not value or len(value) > max_len:
        raise GS1ParseError(f"{name} has a wrong length: {value!r}")


def is_valid_gtin(gtin: str) -> bool:
    """Check the last digit of a GTIN (the GS1 'mod 10' check digit)."""
    if not gtin.isdigit() or len(gtin) not in (8, 12, 13, 14):
        return False
    digits = [int(d) for d in gtin]
    body, check = digits[:-1], digits[-1]
    # From the right: weights 3, 1, 3, 1, ...
    total = sum(d * (3 if i % 2 == 0 else 1) for i, d in enumerate(reversed(body)))
    return (10 - total % 10) % 10 == check


def parse_gs1_date(value: str) -> date:
    """Turn YYMMDD into a date. Day 00 means the last day of that month."""
    if len(value) != 6 or not value.isdigit():
        raise GS1ParseError(f"Date should be YYMMDD, got {value!r}")
    year = 2000 + int(value[0:2])
    month = int(value[2:4])
    day = int(value[4:6])
    if not 1 <= month <= 12:
        raise GS1ParseError(f"Month {month} does not exist")
    if day == 0:
        day = calendar.monthrange(year, month)[1]
    try:
        return date(year, month, day)
    except ValueError as exc:
        raise GS1ParseError(f"Date {value} does not exist") from exc
