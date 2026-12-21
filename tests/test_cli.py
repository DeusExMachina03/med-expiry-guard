import pytest

from med_expiry_guard.cli import main

# Made-up product code with a valid check digit
GTIN = "08712345000011"


def code(serial, exp="271231"):
    return f"(01){GTIN}(17){exp}(10)B1(21){serial}"


@pytest.fixture
def run(tmp_path, capsys):
    db = str(tmp_path / "cli.db")

    def _run(*args):
        exit_code = main(["--db", db, *args])
        out, err = capsys.readouterr()
        return exit_code, out, err

    return _run


def checked_in(run, serial="S1", location="spoedkast", exp="271231"):
    exit_code, out, err = run(
        "check-in", code(serial, exp), location, "--name", "Adrenaline 1 mg/ml", "--units-per-pack", "10"
    )
    assert exit_code == 0, err
    return out


def test_locations(run):
    exit_code, out, _ = run("locations")
    assert exit_code == 0
    assert out.split() == ["dokterstas", "koelkast", "spoedkast"]


def test_add_location(run):
    assert run("add-location", "visitetas")[0] == 0
    assert "visitetas" in run("locations")[1]


def test_check_in_and_list(run):
    out = checked_in(run)
    assert "Adrenaline 1 mg/ml" in out
    exit_code, out, _ = run("list")
    assert exit_code == 0
    assert "Adrenaline 1 mg/ml" in out
    assert "10/10" in out
    assert "spoedkast" in out
    assert "2027-12-31" in out


def test_unknown_product_message_mentions_flags(run):
    exit_code, _, err = run("check-in", code("S1"), "spoedkast")
    assert exit_code == 1
    assert "--name" in err
    assert "--units-per-pack" in err


def test_take_and_move_loose(run):
    checked_in(run)
    exit_code, out, _ = run("take", code("S1"), "2", "dokterstas")
    assert exit_code == 0
    assert "loose #1" in out

    assert run("move-loose", "1", "1", "koelkast")[0] == 0
    _, out, _ = run("list", "koelkast")
    assert "loose #" in out
    _, out, _ = run("list", "spoedkast")
    assert "8/10" in out


def test_move_and_check_out(run):
    checked_in(run)
    assert run("move", code("S1"), "koelkast")[0] == 0
    assert "koelkast" in run("list")[1]
    assert run("check-out", code("S1"), "--reason", "used")[0] == 0
    assert "Adrenaline" not in run("list")[1]


def test_check_out_loose(run):
    checked_in(run)
    run("take", code("S1"), "2", "dokterstas")
    assert run("check-out-loose", "1", "2", "--reason", "discarded")[0] == 0
    assert "loose #" not in run("list")[1]


def test_expiring_days_option(run):
    checked_in(run, "OLD", exp="200101")  # long expired
    checked_in(run, "NEW", exp="991231")
    _, out, _ = run("expiring")
    assert "OLD" in out
    assert "NEW" not in out
    _, out, _ = run("expiring", "--days", "40000")
    assert "NEW" in out


def test_empty_list_says_so(run):
    exit_code, out, _ = run("list")
    assert exit_code == 0
    assert "Nothing" in out


def test_history(run):
    checked_in(run)
    run("take", code("S1"), "2", "dokterstas")
    exit_code, out, _ = run("history", code("S1"))
    assert exit_code == 0
    lines = out.strip().splitlines()
    assert "check_in" in lines[0]
    assert "take" in lines[1]


@pytest.mark.parametrize(
    "args",
    [
        ("check-in", "not a code", "spoedkast"),
        ("take", code("NOPE"), "1", "dokterstas"),
        ("list", "kelder"),
        ("take", code("S1"), "0", "dokterstas"),
    ],
)
def test_error_goes_to_stderr_with_exit_code_1(run, args):
    checked_in(run)
    exit_code, out, err = run(*args)
    assert exit_code == 1
    assert err.startswith("error: ")
    assert "Traceback" not in err


def test_use_command(run):
    checked_in(run)
    exit_code, out, err = run("use", code("S1"), "--count", "2")
    assert exit_code == 0, err
    assert "Used 2 unit(s)" in out
    _, out, _ = run("list")
    assert "8/10" in out


def test_use_expired_fails(run):
    checked_in(run, serial="OLD", exp="200101")
    exit_code, out, err = run("use", code("OLD", "200101"))
    assert exit_code == 1
    assert "expired" in err
