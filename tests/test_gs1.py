from datetime import date

import pytest

from med_expiry_guard import GS1ParseError, is_valid_gtin, parse

GS = "\x1d"
GTIN = "09506000134352"  # example GTIN from GS1 with a valid check digit


def test_raw_scanner_output():
    raw = f"]d201{GTIN}17271231 10ABC123{GS}21XYZ987".replace(" ", "")
    result = parse(raw)
    assert result.gtin == GTIN
    assert result.expiry == date(2027, 12, 31)
    assert result.batch == "ABC123"
    assert result.serial == "XYZ987"


def test_fields_in_other_order():
    raw = f"01{GTIN}21SER1{GS}10LOT9{GS}17280615"
    result = parse(raw)
    assert result.serial == "SER1"
    assert result.batch == "LOT9"
    assert result.expiry == date(2028, 6, 15)


def test_bracketed_human_readable_form():
    result = parse(f"(01){GTIN}(17)270300(10)B42")
    assert result.batch == "B42"
    # Day 00 means the last day of the month
    assert result.expiry == date(2027, 3, 31)


def test_gs_written_as_text():
    result = parse(f"01{GTIN}10LOT1<GS>21S1")
    assert result.batch == "LOT1"
    assert result.serial == "S1"


def test_national_number_is_kept():
    result = parse(f"01{GTIN}714NHRN123{GS}17270101")
    assert result.fields["714"] == "NHRN123"
    assert result.expiry == date(2027, 1, 1)


def test_days_until_expiry():
    result = parse(f"01{GTIN}17270110")
    assert result.days_until_expiry(today=date(2027, 1, 1)) == 9
    assert result.days_until_expiry(today=date(2027, 1, 20)) == -10


def test_wrong_check_digit_is_rejected():
    with pytest.raises(GS1ParseError):
        parse("010950600013435917271231")


def test_missing_product_code_is_rejected():
    with pytest.raises(GS1ParseError):
        parse("17271231")


def test_impossible_date_is_rejected():
    with pytest.raises(GS1ParseError):
        parse(f"01{GTIN}17271340")


def test_unknown_field_is_rejected():
    with pytest.raises(GS1ParseError):
        parse(f"01{GTIN}99foo")


@pytest.mark.parametrize(
    "gtin, ok",
    [(GTIN, True), ("4006381333931", True), ("4006381333932", False), ("abc", False)],
)
def test_gtin_check_digit(gtin, ok):
    assert is_valid_gtin(gtin) is ok
