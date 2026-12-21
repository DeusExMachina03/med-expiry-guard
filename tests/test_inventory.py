from datetime import date, datetime

import pytest

from med_expiry_guard import Inventory, InventoryError, UnknownProductError

# Made-up product codes with valid check digits
ADRENALINE = "08712345000011"
DICLOFENAC = "08712345000028"
INSULIN = "08712345000035"


def code(serial, exp="271231", batch="B1", gtin=ADRENALINE):
    """The human readable form printed under a DataMatrix code."""
    return f"(01){gtin}(17){exp}(10){batch}(21){serial}"


@pytest.fixture
def inv(tmp_path):
    inventory = Inventory(tmp_path / "test.db")
    inventory.set_product(ADRENALINE, "Adrenaline 1 mg/ml", 10)
    yield inventory
    inventory.close()


# --- locations ---------------------------------------------------------------


def test_new_database_has_default_locations(inv):
    assert inv.locations() == ["dokterstas", "koelkast", "spoedkast"]


def test_add_location(inv):
    inv.add_location("visitetas 2")
    assert "visitetas 2" in inv.locations()


def test_add_duplicate_location_is_refused(inv):
    with pytest.raises(InventoryError):
        inv.add_location("koelkast")


def test_empty_location_name_is_refused(inv):
    with pytest.raises(InventoryError):
        inv.add_location("  ")


# --- checking packs in -------------------------------------------------------


def test_check_in_known_product(inv):
    line = inv.check_in(code("S1"), "spoedkast")
    assert line.kind == "pack"
    assert line.name == "Adrenaline 1 mg/ml"
    assert line.units == 10
    assert line.units_per_pack == 10
    assert line.expiry == date(2027, 12, 31)
    assert line.batch == "B1"
    assert line.serial == "S1"
    assert line.location == "spoedkast"
    assert not line.opened


def test_check_in_unknown_product_needs_name_and_units(inv):
    with pytest.raises(UnknownProductError):
        inv.check_in(code("S1", gtin=DICLOFENAC), "spoedkast")

    line = inv.check_in(
        code("S1", gtin=DICLOFENAC), "spoedkast", name="Diclofenac 75 mg/3 ml", units_per_pack=5
    )
    assert line.units == 5
    # The product is remembered for the next pack
    second = inv.check_in(code("S2", gtin=DICLOFENAC), "dokterstas")
    assert second.name == "Diclofenac 75 mg/3 ml"


def test_same_pack_twice_is_refused(inv):
    inv.check_in(code("S1"), "spoedkast")
    with pytest.raises(InventoryError):
        inv.check_in(code("S1"), "koelkast")


def test_pack_checked_out_cannot_come_back(inv):
    inv.check_in(code("S1"), "spoedkast")
    inv.check_out(code("S1"), "used")
    with pytest.raises(InventoryError):
        inv.check_in(code("S1"), "spoedkast")


def test_code_without_serial_is_refused(inv):
    with pytest.raises(InventoryError):
        inv.check_in(f"(01){ADRENALINE}(17)271231(10)B1", "spoedkast")


def test_code_without_expiry_is_refused(inv):
    with pytest.raises(InventoryError):
        inv.check_in(f"(01){ADRENALINE}(10)B1(21)S1", "spoedkast")


def test_unknown_location_is_refused(inv):
    with pytest.raises(InventoryError):
        inv.check_in(code("S1"), "kelder")
    assert inv.stock() == []


# --- moving packs ------------------------------------------------------------


def test_move_pack(inv):
    inv.check_in(code("S1"), "spoedkast")
    line = inv.move_pack(code("S1"), "koelkast")
    assert line.location == "koelkast"


def test_move_to_same_location_is_refused(inv):
    inv.check_in(code("S1"), "spoedkast")
    with pytest.raises(InventoryError):
        inv.move_pack(code("S1"), "spoedkast")


def test_move_unknown_pack_is_refused(inv):
    with pytest.raises(InventoryError):
        inv.move_pack(code("NOPE"), "koelkast")


# --- loose units -------------------------------------------------------------


def test_take_units_creates_loose_line_and_counts_down(inv):
    inv.check_in(code("S1", batch="LOT7"), "spoedkast")
    loose = inv.take_units(code("S1", batch="LOT7"), 2, "dokterstas")
    assert loose.kind == "loose"
    assert loose.units == 2
    assert loose.location == "dokterstas"
    assert loose.batch == "LOT7"
    assert loose.expiry == date(2027, 12, 31)

    pack = next(line for line in inv.stock() if line.kind == "pack")
    assert pack.units == 8
    assert pack.opened


def test_take_twice_to_same_location_adds_up(inv):
    inv.check_in(code("S1"), "spoedkast")
    inv.take_units(code("S1"), 1, "dokterstas")
    loose = inv.take_units(code("S1"), 2, "dokterstas")
    assert loose.units == 3
    assert len([line for line in inv.stock() if line.kind == "loose"]) == 1


def test_take_more_than_left_is_refused(inv):
    inv.check_in(code("S1"), "spoedkast")
    with pytest.raises(InventoryError):
        inv.take_units(code("S1"), 11, "dokterstas")


@pytest.mark.parametrize("count", [0, -1])
def test_take_zero_or_negative_is_refused(inv, count):
    inv.check_in(code("S1"), "spoedkast")
    with pytest.raises(InventoryError):
        inv.take_units(code("S1"), count, "dokterstas")


def test_take_all_units_empties_pack(inv):
    inv.check_in(code("S1"), "spoedkast")
    inv.take_units(code("S1"), 10, "dokterstas")
    kinds = [line.kind for line in inv.stock()]
    assert kinds == ["loose"]
    # An empty pack cannot be used any more
    with pytest.raises(InventoryError):
        inv.take_units(code("S1"), 1, "dokterstas")


def test_move_loose_partial(inv):
    inv.check_in(code("S1"), "spoedkast")
    loose = inv.take_units(code("S1"), 2, "dokterstas")
    target = inv.move_loose(loose.id, 1, "koelkast")
    assert target.location == "koelkast"
    assert target.units == 1
    by_location = {line.location: line.units for line in inv.stock() if line.kind == "loose"}
    assert by_location == {"dokterstas": 1, "koelkast": 1}


def test_move_loose_more_than_there_is_refused(inv):
    inv.check_in(code("S1"), "spoedkast")
    loose = inv.take_units(code("S1"), 2, "dokterstas")
    with pytest.raises(InventoryError):
        inv.move_loose(loose.id, 3, "koelkast")


def test_move_loose_to_same_location_is_refused(inv):
    inv.check_in(code("S1"), "spoedkast")
    loose = inv.take_units(code("S1"), 2, "dokterstas")
    with pytest.raises(InventoryError):
        inv.move_loose(loose.id, 1, "dokterstas")


# --- checking out ------------------------------------------------------------


def test_check_out_pack_used(inv):
    inv.check_in(code("S1"), "spoedkast")
    inv.check_out(code("S1"), "used")
    assert inv.stock() == []


def test_check_out_with_bad_reason_is_refused(inv):
    inv.check_in(code("S1"), "spoedkast")
    with pytest.raises(InventoryError):
        inv.check_out(code("S1"), "lost")


def test_check_out_loose(inv):
    inv.check_in(code("S1"), "spoedkast")
    loose = inv.take_units(code("S1"), 2, "dokterstas")
    inv.check_out_loose(loose.id, 1, "used")
    remaining = [line for line in inv.stock() if line.kind == "loose"]
    assert remaining[0].units == 1
    inv.check_out_loose(loose.id, 1, "discarded")
    assert [line.kind for line in inv.stock()] == ["pack"]


def test_check_out_loose_unknown_id_is_refused(inv):
    with pytest.raises(InventoryError):
        inv.check_out_loose(999, 1, "used")


# --- overviews ---------------------------------------------------------------


@pytest.fixture
def stocked(inv):
    inv.set_product(INSULIN, "Insulin pen", 5)
    inv.check_in(code("LATE", exp="280101"), "spoedkast")
    inv.check_in(code("SOON", exp="270212"), "spoedkast")
    inv.check_in(code("PEN", exp="270213", gtin=INSULIN), "koelkast")
    inv.take_units(code("SOON", exp="270212"), 2, "dokterstas")
    return inv


def test_stock_sorted_by_expiry_and_mixes_packs_and_loose(stocked):
    lines = [(line.serial, line.kind, line.location) for line in stocked.stock()]
    assert lines == [
        ("SOON", "pack", "spoedkast"),
        ("SOON", "loose", "dokterstas"),
        ("PEN", "pack", "koelkast"),
        ("LATE", "pack", "spoedkast"),
    ]


def test_stock_per_location(stocked):
    assert [line.serial for line in stocked.stock("spoedkast")] == ["SOON", "LATE"]
    assert [line.kind for line in stocked.stock("dokterstas")] == ["loose"]


def test_stock_for_unknown_location_is_refused(stocked):
    with pytest.raises(InventoryError):
        stocked.stock("kelder")


def test_stock_hides_checked_out_and_empty(stocked):
    stocked.check_out(code("LATE", exp="280101"), "discarded")
    stocked.take_units(code("PEN", exp="270213", gtin=INSULIN), 5, "koelkast")
    lines = [(line.serial, line.kind) for line in stocked.stock()]
    assert ("LATE", "pack") not in lines
    assert ("PEN", "pack") not in lines
    assert ("PEN", "loose") in lines


def test_expiring_default_42_days(stocked):
    # 2027-01-01 + 42 days = 2027-02-12
    lines = stocked.expiring(today=date(2027, 1, 1))
    assert {line.serial for line in lines} == {"SOON"}
    assert {line.kind for line in lines} == {"pack", "loose"}


def test_expiring_custom_window(stocked):
    lines = stocked.expiring(within_days=43, today=date(2027, 1, 1))
    assert {line.serial for line in lines} == {"SOON", "PEN"}


def test_expiring_includes_expired(stocked):
    lines = stocked.expiring(within_days=0, today=date(2027, 3, 1))
    assert {line.serial for line in lines} == {"SOON", "PEN"}
    assert all(line.days_until_expiry(date(2027, 3, 1)) < 0 for line in lines)


def test_expiring_negative_days_is_refused(stocked):
    with pytest.raises(InventoryError):
        stocked.expiring(within_days=-1)


# --- history -----------------------------------------------------------------


def test_history_records_actions(inv):
    t1, t2, t3 = datetime(2027, 1, 1, 9), datetime(2027, 1, 2, 10), datetime(2027, 1, 3, 11)
    inv.check_in(code("S1"), "spoedkast", now=t1)
    inv.take_units(code("S1"), 2, "dokterstas", now=t2)
    inv.check_out(code("S1"), "discarded", now=t3)

    events = inv.history(code("S1"))
    assert [e.action for e in events] == ["check_in", "take", "check_out"]
    assert [e.at for e in events] == [t1, t2, t3]
    assert events[1].location == "dokterstas"
    assert events[1].units == 2
    assert events[2].units == 8


# --- error codes and lookups (used by the web page) --------------------------


@pytest.mark.parametrize(
    "action, expected_code",
    [
        (lambda inv: inv.add_location("koelkast"), "location_exists"),
        (lambda inv: inv.check_in(code("S9"), "kelder"), "unknown_location"),
        (lambda inv: inv.check_in(code("S1"), "spoedkast"), "already_checked_in"),
        (lambda inv: inv.check_in(code("S1", gtin=DICLOFENAC), "spoedkast"), "unknown_product"),
        (lambda inv: inv.take_units(code("S1"), 0, "dokterstas"), "count_invalid"),
        (lambda inv: inv.move_pack(code("NOPE"), "koelkast"), "not_checked_in"),
        (lambda inv: inv.check_out(code("S1"), "lost"), "bad_reason"),
        (lambda inv: inv.check_out_loose(999, 1, "used"), "unknown_loose"),
    ],
)
def test_errors_carry_a_code(inv, action, expected_code):
    inv.check_in(code("S1"), "spoedkast")
    with pytest.raises(InventoryError) as info:
        action(inv)
    assert info.value.code == expected_code


def test_not_enough_units_details(inv):
    inv.check_in(code("S1"), "spoedkast")
    inv.take_units(code("S1"), 2, "dokterstas")
    with pytest.raises(InventoryError) as info:
        inv.take_units(code("S1"), 9, "dokterstas")
    assert info.value.code == "not_enough_units"
    assert info.value.details == {"left": 8}


def test_product_lookup(inv):
    product = inv.product(ADRENALINE)
    assert product.name == "Adrenaline 1 mg/ml"
    assert product.units_per_pack == 10
    assert inv.product(DICLOFENAC) is None


def test_pack_status_and_line(inv):
    assert inv.pack_status(code("S1")) is None
    assert inv.pack_line(code("S1")) is None

    inv.check_in(code("S1"), "spoedkast")
    assert inv.pack_status(code("S1")) == "in_stock"
    assert inv.pack_line(code("S1")).location == "spoedkast"

    inv.check_out(code("S1"), "discarded")
    assert inv.pack_status(code("S1")) == "discarded"
    assert inv.pack_line(code("S1")) is None


def test_data_survives_reopening(tmp_path):
    path = tmp_path / "keep.db"
    with Inventory(path) as first:
        first.set_product(ADRENALINE, "Adrenaline 1 mg/ml", 10)
        first.check_in(code("S1"), "koelkast")
    with Inventory(path) as second:
        assert [line.serial for line in second.stock()] == ["S1"]


# --- using a pack right before giving it (scan before use) --------------------


def test_places_lists_pack_and_loose(inv):
    inv.check_in(code("S1"), "spoedkast")
    inv.take_units(code("S1"), 2, "dokterstas")
    places = inv.places(code("S1"))
    assert [(p.kind, p.location, p.units) for p in places] == [
        ("pack", "spoedkast", 8),
        ("loose", "dokterstas", 2),
    ]


def test_places_of_empty_pack_still_lists_loose(inv):
    inv.check_in(code("S1"), "spoedkast")
    inv.take_units(code("S1"), 10, "dokterstas")
    assert inv.pack_status(code("S1")) == "empty"
    assert [(p.kind, p.units) for p in inv.places(code("S1"))] == [("loose", 10)]


def test_places_unknown_pack_refused(inv):
    with pytest.raises(InventoryError) as exc:
        inv.places(code("NOPE"))
    assert exc.value.code == "not_checked_in"


def test_use_from_pack(inv):
    inv.check_in(code("S1"), "spoedkast")
    inv.use(code("S1"), 1, today=date(2027, 1, 1))
    assert inv.pack_line(code("S1")).units == 9


def test_use_last_unit_empties_pack(inv):
    inv.set_product(DICLOFENAC, "Diclofenac", 1)
    inv.check_in(code("S1", gtin=DICLOFENAC), "spoedkast")
    inv.use(code("S1", gtin=DICLOFENAC), 1, today=date(2027, 1, 1))
    assert inv.pack_status(code("S1", gtin=DICLOFENAC)) == "empty"
    assert inv.stock() == []


def test_use_from_loose(inv):
    inv.check_in(code("S1"), "spoedkast")
    loose = inv.take_units(code("S1"), 2, "dokterstas")
    inv.use(code("S1"), 1, loose_id=loose.id, today=date(2027, 1, 1))
    assert [(p.kind, p.units) for p in inv.places(code("S1"))] == [("pack", 8), ("loose", 1)]


def test_use_loose_of_other_pack_refused(inv):
    inv.check_in(code("S1"), "spoedkast")
    inv.check_in(code("S2"), "spoedkast")
    other = inv.take_units(code("S2"), 2, "dokterstas")
    with pytest.raises(InventoryError) as exc:
        inv.use(code("S1"), 1, loose_id=other.id, today=date(2027, 1, 1))
    assert exc.value.code == "wrong_pack"
    assert inv.places(code("S2"))[1].units == 2


def test_use_expired_refused_and_nothing_changes(inv):
    inv.check_in(code("S1", exp="261231"), "spoedkast")
    loose = inv.take_units(code("S1", exp="261231"), 2, "dokterstas")
    for loose_id in (None, loose.id):
        with pytest.raises(InventoryError) as exc:
            inv.use(code("S1", exp="261231"), 1, loose_id=loose_id, today=date(2027, 1, 1))
        assert exc.value.code == "expired"
        assert exc.value.details == {"expiry": "2026-12-31"}
    assert [p.units for p in inv.places(code("S1", exp="261231"))] == [8, 2]


def test_use_on_expiry_day_allowed(inv):
    inv.check_in(code("S1", exp="261231"), "spoedkast")
    inv.use(code("S1", exp="261231"), 1, today=date(2026, 12, 31))
    assert inv.pack_line(code("S1", exp="261231")).units == 9


def test_use_more_than_place_has_refused(inv):
    inv.check_in(code("S1"), "spoedkast")
    loose = inv.take_units(code("S1"), 2, "dokterstas")
    with pytest.raises(InventoryError) as exc:
        inv.use(code("S1"), 3, loose_id=loose.id, today=date(2027, 1, 1))
    assert exc.value.code == "not_enough_units"
    assert exc.value.details == {"left": 2}


def test_use_from_pack_that_is_no_longer_in_stock_refused(inv):
    inv.check_in(code("S1"), "spoedkast")
    inv.take_units(code("S1"), 10, "dokterstas")
    with pytest.raises(InventoryError) as exc:
        inv.use(code("S1"), 1, today=date(2027, 1, 1))
    assert exc.value.code == "not_in_stock"


def test_use_is_logged(inv):
    inv.check_in(code("S1"), "spoedkast")
    loose = inv.take_units(code("S1"), 2, "dokterstas")
    inv.use(code("S1"), 2, loose_id=loose.id, today=date(2027, 1, 1), now=datetime(2027, 1, 1, 9, 30))
    last = inv.history(code("S1"))[-1]
    assert (last.at, last.action, last.location, last.units, last.reason) == (
        datetime(2027, 1, 1, 9, 30), "use", "dokterstas", 2, "used"
    )
