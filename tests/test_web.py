import json
import sqlite3
from datetime import date, timedelta

import pytest

from med_expiry_guard.web import WebApp, is_valid_database

GTIN = "08712345000011"  # made up, valid check digit
TODAY = date(2027, 1, 1)


def code(serial, exp="271231"):
    return f"(01){GTIN}(17){exp}(10)B1(21){serial}"


@pytest.fixture
def app(tmp_path):
    web = WebApp(str(tmp_path / "web.db"))
    yield web
    web.close()


def call(app, action, **args):
    return json.loads(app.handle(json.dumps({"action": action, **args})))


def ok(app, action, **args):
    response = call(app, action, **args)
    assert response["ok"], response
    return response["result"]


def check_in(app, serial="S1", location="spoedkast"):
    return ok(
        app, "check_in", code=code(serial), location=location,
        name="Adrenaline 1 mg/ml", units_per_pack=10,
    )


def test_lookup_new_and_in_stock(app):
    result = ok(app, "lookup", code=code("S1"))
    assert result["status"] == "new"
    assert result["product"] is None
    assert result["line"] is None
    assert result["scan"] == {"gtin": GTIN, "expiry": "2027-12-31", "batch": "B1", "serial": "S1"}

    check_in(app)
    result = ok(app, "lookup", code=code("S1"), today="2027-12-01")
    assert result["status"] == "in_stock"
    assert result["product"] == {"name": "Adrenaline 1 mg/ml", "units_per_pack": 10}
    assert result["line"]["location"] == "spoedkast"
    assert result["line"]["days"] == 30


def test_check_in_returns_line(app):
    line = check_in(app)
    assert line["kind"] == "pack"
    assert line["units"] == 10
    assert line["expiry"] == "2027-12-31"
    assert line["opened"] is False


def test_check_in_unknown_product_dutch_error(app):
    response = call(app, "check_in", code=code("S1"), location="spoedkast")
    assert response == {
        "ok": False,
        "error": "Dit product kennen we nog niet. Vul de naam en het aantal stuks per doos in.",
    }


def test_take_and_overview(app):
    check_in(app)
    loose = ok(app, "take", code=code("S1"), count=2, location="dokterstas")
    assert loose["kind"] == "loose"
    assert loose["units"] == 2

    overview = ok(app, "overview", today="2027-12-01")
    assert overview["locations"] == ["dokterstas", "koelkast", "spoedkast"]
    assert overview["empty"] is False
    by_location = {group["name"]: group["lines"] for group in overview["by_location"]}
    assert [line["units"] for line in by_location["spoedkast"]] == [8]
    assert [line["kind"] for line in by_location["dokterstas"]] == ["loose"]
    assert by_location["koelkast"] == []
    # 2027-12-31 is 30 days after 2027-12-01: within the 42-day window
    assert len(overview["expiring"]) == 2


def test_move_loose_and_check_out(app):
    check_in(app)
    loose = ok(app, "take", code=code("S1"), count=2, location="dokterstas")
    moved = ok(app, "move_loose", id=loose["id"], count=1, location="koelkast")
    assert moved["location"] == "koelkast"
    assert ok(app, "check_out_loose", id=moved["id"], count=1, reason="used") is None
    assert ok(app, "move", code=code("S1"), location="koelkast")["location"] == "koelkast"
    assert ok(app, "check_out", code=code("S1"), reason="discarded") is None
    assert ok(app, "lookup", code=code("S1"))["status"] == "discarded"


@pytest.mark.parametrize(
    "action, args, message",
    [
        ("add_location", {"name": "koelkast"}, "De ruimte koelkast bestaat al."),
        ("take", {"code": code("S1"), "count": 11, "location": "dokterstas"},
         "Er zijn nog maar 10 stuks over."),
        ("take", {"code": code("S1"), "count": 0, "location": "dokterstas"},
         "Het aantal moet 1 of meer zijn."),
        ("check_in", {"code": code("S1"), "location": "spoedkast"},
         "Deze doos (serienummer S1) is al eerder ingeboekt."),
        ("move", {"code": code("S1"), "location": "kelder"}, "De ruimte kelder bestaat niet."),
        ("move", {"code": code("S2"), "location": "koelkast"}, "Deze doos is nog niet ingeboekt."),
    ],
)
def test_errors_are_dutch_and_not_ok(app, action, args, message):
    check_in(app)
    assert call(app, action, **args) == {"ok": False, "error": message}


def test_pack_no_longer_in_stock_message(app):
    check_in(app)
    ok(app, "check_out", code=code("S1"), reason="used")
    response = call(app, "move", code=code("S1"), location="koelkast")
    assert response["error"] == "Deze doos is niet meer op voorraad (gebruikt)."


def test_unreadable_code(app):
    response = call(app, "lookup", code="hello world")
    assert response == {"ok": False, "error": "Deze code kunnen we niet lezen als medicijncode."}


def test_unknown_action(app):
    assert call(app, "fly")["ok"] is False


def test_missing_argument_is_not_a_crash(app):
    response = call(app, "take", code=code("S1"))
    assert response["ok"] is False
    assert response["error"].startswith("Er ging iets mis")


def test_sample_codes_are_valid_and_checkin_works(app):
    samples = ok(app, "sample_codes", today=TODAY.isoformat())
    assert len(samples) == 3
    for sample in samples:
        assert sample["label"]
        assert sample["name"]
        assert sample["units_per_pack"] >= 1
        assert ok(app, "lookup", code=sample["code"])["status"] == "new"
    first = samples[0]
    line = ok(
        app, "check_in", code=first["code"], location="spoedkast",
        name=first["name"], units_per_pack=first["units_per_pack"],
    )
    assert date.fromisoformat(line["expiry"]) > TODAY


def test_load_sample_only_when_empty(app):
    assert ok(app, "overview")["empty"] is True
    assert ok(app, "load_sample", today=TODAY.isoformat()) is None
    overview = ok(app, "overview", today=TODAY.isoformat())
    assert overview["empty"] is False
    kinds = {line["kind"] for group in overview["by_location"] for line in group["lines"]}
    assert kinds == {"pack", "loose"}
    # At least one item is already expired, to show the red warning
    assert any(line["days"] < 0 for line in overview["expiring"])

    response = call(app, "load_sample", today=TODAY.isoformat())
    assert response == {"ok": False, "error": "De voorbeeldvoorraad kan alleen in een lege voorraad."}


def test_overview_expiring_uses_today(app):
    check_in(app)  # expires 2027-12-31
    far = ok(app, "overview", today="2027-01-01")
    near = ok(app, "overview", today=(date(2027, 12, 31) - timedelta(days=42)).isoformat())
    assert far["expiring"] == []
    assert len(near["expiring"]) == 1


def test_is_valid_database(tmp_path):
    exported = tmp_path / "export.db"
    WebApp(str(exported)).close()
    assert is_valid_database(str(exported)) is True

    text = tmp_path / "notes.txt"
    text.write_text("not a database")
    assert is_valid_database(str(text)) is False

    other = tmp_path / "other.db"
    db = sqlite3.connect(other)
    db.execute("CREATE TABLE something (x)")
    db.commit()
    db.close()
    assert is_valid_database(str(other)) is False

    assert is_valid_database(str(tmp_path / "missing.db")) is False


# --- scan before use ----------------------------------------------------------


def test_lookup_returns_places(app):
    check_in(app)
    ok(app, "take", code=code("S1"), count=2, location="dokterstas")
    places = ok(app, "lookup", code=code("S1"))["places"]
    assert [(p["kind"], p["location"], p["units"]) for p in places] == [
        ("pack", "spoedkast", 8), ("loose", "dokterstas", 2),
    ]
    assert ok(app, "lookup", code=code("NEW"))["places"] == []


def test_use_action(app):
    check_in(app)
    loose = ok(app, "take", code=code("S1"), count=2, location="dokterstas")
    places = ok(app, "use", code=code("S1"), count=1, loose_id=loose["id"], today=TODAY.isoformat())
    assert [p["units"] for p in places] == [8, 1]
    places = ok(app, "use", code=code("S1"), count=8, today=TODAY.isoformat())
    assert [(p["kind"], p["units"]) for p in places] == [("loose", 1)]


def test_use_expired_dutch_message(app):
    old = code("OLD", exp="261231")
    ok(app, "check_in", code=old, location="spoedkast", name="Adrenaline 1 mg/ml", units_per_pack=10)
    response = call(app, "use", code=old, count=1, today=TODAY.isoformat())
    assert response == {"ok": False, "error": "Niet gebruiken: deze doos is verlopen sinds 31-12-2026."}
