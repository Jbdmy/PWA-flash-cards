"""Import CLI : création, mise à jour par id, erreurs sans aucune écriture."""

import json
import sqlite3

import pytest

from server.cli import main as cli_main


def run(tmp_path, db_file, content, email="alice@example.com"):
    path = tmp_path / "cards.json"
    path.write_text(content if isinstance(content, str) else json.dumps(content), encoding="utf-8")
    return cli_main(["import", str(path), "--email", email, "--db", str(db_file)])


def card_count(db_file):
    conn = sqlite3.connect(db_file)
    try:
        return conn.execute("SELECT COUNT(*) FROM cards").fetchone()[0]
    finally:
        conn.close()


def get(db_file, card_id):
    conn = sqlite3.connect(db_file)
    conn.row_factory = sqlite3.Row
    try:
        return dict(conn.execute("SELECT * FROM cards WHERE id = ?", (card_id,)).fetchone())
    finally:
        conn.close()


@pytest.fixture
def account(register, db_file):
    register("alice@example.com")
    return card_count(db_file)


def test_creation_avec_id_genere_et_mise_a_jour_par_id(tmp_path, db_file, account, capsys):
    cards = [
        {"question": "Sans id", "answer": "R", "theme": "T"},
        {"id": "demo-py-1", "question": "Q modifiée", "answer": "R", "theme": "Python", "type": "code"},
    ]
    assert run(tmp_path, db_file, cards, email="Alice@Example.com") == 0
    assert card_count(db_file) == account + 1
    updated = get(db_file, "demo-py-1")
    assert updated["question"] == "Q modifiée"
    assert "1 carte(s) créée(s), 1 mise(s) à jour" in capsys.readouterr().out


def test_reimport_identique_ne_change_rien(tmp_path, db_file, account, capsys):
    card = [{"id": "x", "question": "Q", "answer": "R", "theme": "T"}]
    assert run(tmp_path, db_file, card) == 0
    rev = get(db_file, "x")["rev"]
    assert run(tmp_path, db_file, card) == 0
    assert get(db_file, "x")["rev"] == rev
    assert "0 carte(s) créée(s), 0 mise(s) à jour" in capsys.readouterr().out


@pytest.mark.parametrize(
    ("content", "message"),
    [
        ("{pas du json", "JSON invalide"),
        ({"question": "Q"}, "liste de cartes"),
        ([{"question": "Q", "answer": "R", "theme": "T"}, {"question": "Q", "answer": "R"}], "theme"),
        ([{"question": "Q", "answer": "", "theme": "T"}], "answer"),
        ([{"id": 3, "question": "Q", "answer": "R", "theme": "T"}], "id"),
        ([{"id": "a", "question": "Q", "answer": "R", "theme": "T"}] * 2, "double"),
    ],
)
def test_fichier_invalide_message_clair_rien_ecrit(tmp_path, db_file, account, capsys, content, message):
    assert run(tmp_path, db_file, content) != 0
    assert message in capsys.readouterr().err
    assert card_count(db_file) == account


def test_email_inconnu_rien_ecrit(tmp_path, db_file, account, capsys):
    assert run(tmp_path, db_file, [{"question": "Q", "answer": "R", "theme": "T"}], email="bob@example.com") != 0
    assert "bob@example.com" in capsys.readouterr().err
    assert card_count(db_file) == account


def test_fichier_introuvable(tmp_path, db_file, account, capsys):
    assert cli_main(["import", str(tmp_path / "absent.json"), "--email", "alice@example.com", "--db", str(db_file)]) != 0
    assert "introuvable" in capsys.readouterr().err


def test_chemin_dossier_ou_base_inaccessible_message_clair(tmp_path, db_file, account, capsys):
    assert cli_main(["import", str(tmp_path), "--email", "alice@example.com", "--db", str(db_file)]) == 1
    assert "Lecture impossible" in capsys.readouterr().err
    path = tmp_path / "cards.json"
    path.write_text(json.dumps([{"question": "Q", "answer": "R", "theme": "T"}]), encoding="utf-8")
    assert cli_main(["import", str(path), "--email", "alice@example.com", "--db", str(tmp_path)]) == 1
    assert "Base inaccessible" in capsys.readouterr().err
    assert card_count(db_file) == account
