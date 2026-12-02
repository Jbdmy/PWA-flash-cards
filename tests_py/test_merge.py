"""Fusion pure côté serveur (server/sync.py)."""

from server.sync import card_from_push, is_newer, merge_import, merge_push, new_card, to_client

NOW = "2026-11-06T09:00:00.000Z"


def stored(**extra):
    row = new_card({"id": "c", "question": "Q", "answer": "R", "theme": "T"}, NOW)
    return {**row, **extra}


def test_is_newer():
    assert is_newer("2026-11-06T10:00:00.000Z", None)
    assert is_newer("2026-11-06T10:00:00.000Z", "2026-11-06T09:59:59.999Z")
    assert not is_newer("2026-11-06T10:00:00.000Z", "2026-11-06T10:00:00.000Z")
    assert not is_newer(None, None)
    assert not is_newer("pas une date", None)
    assert not is_newer("2026-11-06T10:00:00", None)  # sans fuseau : refusée


def test_stats_acceptees_si_plus_recentes_contenu_ignore():
    updates = merge_push(stored(), {"id": "c", "question": "X", "view_count": 2, "updated_at": "2026-11-06T10:00:00.000Z"})
    assert updates == {"view_count": 2, "stats_updated_at": "2026-11-06T10:00:00.000Z"}


def test_stats_plus_anciennes_rejetees():
    row = stored(stats_updated_at="2026-11-06T10:00:00.000Z", view_count=4)
    assert merge_push(row, {"id": "c", "view_count": 1, "updated_at": "2026-11-06T09:30:00.000Z"}) == {}


def test_deleted_ou_logique():
    assert merge_push(stored(), {"id": "c", "deleted": True}) == {"deleted": 1}
    assert merge_push(stored(deleted=1), {"id": "c", "deleted": False}) == {}


def test_carte_inconnue_reprend_contenu_et_stats():
    row = card_from_push(
        {"id": "n", "question": "Q", "answer": "R", "theme": "T", "type": "code", "view_count": 3,
         "updated_at": "2026-11-05T00:00:00.000Z", "deleted": True},
        NOW,
    )
    assert row["type"] == "code" and row["view_count"] == 3 and row["deleted"] == 1
    assert row["stats_updated_at"] == "2026-11-05T00:00:00.000Z"


def test_import_ne_touche_que_le_contenu():
    row = stored(view_count=3, deleted=1)
    assert merge_import(row, {"id": "c", "question": "Q", "answer": "R2", "theme": "T"}) == {"answer": "R2"}
    assert merge_import(row, {"id": "c", "question": "Q", "answer": "R", "theme": "T"}) == {}


def test_to_client_updated_at_et_deleted():
    card = to_client({**stored(), "user_id": 1, "rev": 3})
    assert card["updated_at"] == NOW and card["deleted"] is False
    assert "stats_updated_at" not in card and "rev" not in card
