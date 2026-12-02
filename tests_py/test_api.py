"""Routes de l'API : comptes, synchro (matrice I/O du spec), isolation, service statique."""

import json
import sqlite3

from server import db
from server.cli import main as cli_main

DEMO = db.load_demo_cards()


def sync(client, headers, cursor=0, changes=()):
    res = client.post("/api/sync", headers=headers, json={"cursor": cursor, "changes": list(changes)})
    assert res.status_code == 200, res.text
    return res.json()


def by_id(cards):
    return {c["id"]: c for c in cards}


def reviewed(card, updated_at, **stats):
    """Carte telle que l'app l'enverrait après une révision."""
    return {
        **card,
        "view_count": 1,
        "correct_count": 1,
        "last_seen_at": updated_at,
        "next_due_at": "2026-11-07T10:00:00.000Z",
        "interval_days": 1,
        "repetitions": 1,
        "updated_at": updated_at,
        "dirty": True,
        **stats,
    }


def import_file(tmp_path, db_file, cards, email="alice@example.com"):
    path = tmp_path / "cards.json"
    path.write_text(json.dumps(cards), encoding="utf-8")
    return cli_main(["import", str(path), "--email", email, "--db", str(db_file)])


# --- Inscription / connexion ---


def test_inscription_cree_le_compte_ouvre_la_session_et_injecte_la_demo(client, register):
    headers = register()
    data = sync(client, headers)
    cards = by_id(data["cards"])
    assert set(cards) == {c["id"] for c in DEMO}
    assert data["cursor"] > 0
    first = cards[DEMO[0]["id"]]
    assert first["question"] == DEMO[0]["question"]
    assert first["view_count"] == 0 and first["ease_factor"] == 2.5 and first["deleted"] is False


def test_inscription_email_deja_pris_409(client, register):
    register("alice@example.com")
    res = client.post("/api/register", json={"email": " Alice@Example.com ", "password": "autremotdepasse"})
    assert res.status_code == 409


def test_inscription_mot_de_passe_court_ou_email_invalide_422(client):
    assert client.post("/api/register", json={"email": "a@b.fr", "password": "court"}).status_code == 422
    assert client.post("/api/register", json={"email": "pas-un-email", "password": "motdepasse"}).status_code == 422
    assert client.post("/api/register", json={"email": "a@b.fr"}).status_code == 422


def test_mot_de_passe_hache_jamais_en_clair(client, register, db_file):
    register("alice@example.com", "motdepasse-secret")
    conn = sqlite3.connect(db_file)
    stored = conn.execute("SELECT password_hash FROM users").fetchone()[0]
    tokens = [r[0] for r in conn.execute("SELECT token_hash FROM sessions")]
    conn.close()
    assert "motdepasse-secret" not in stored
    assert stored.startswith("scrypt$")
    assert len(tokens) == 1 and len(tokens[0]) == 64  # SHA-256 du token, pas le token


def test_connexion(client, register):
    register("alice@example.com", "motdepasse")
    ok = client.post("/api/login", json={"email": "ALICE@example.com", "password": "motdepasse"})
    assert ok.status_code == 200
    assert ok.json()["email"] == "alice@example.com"
    sync(client, {"Authorization": f"Bearer {ok.json()['token']}"})


def test_connexion_mauvais_identifiants_401_message_generique(client, register):
    register("alice@example.com", "motdepasse")
    bad_pw = client.post("/api/login", json={"email": "alice@example.com", "password": "mauvais-mdp"})
    unknown = client.post("/api/login", json={"email": "bob@example.com", "password": "motdepasse"})
    assert bad_pw.status_code == unknown.status_code == 401
    assert bad_pw.json() == unknown.json()


# --- Token invalide ---


def test_synchro_sans_token_ou_token_inconnu_401(client, register):
    register()
    assert client.post("/api/sync", json={"cursor": 0, "changes": []}).status_code == 401
    bad = {"Authorization": "Bearer inconnu"}
    assert client.post("/api/sync", headers=bad, json={"cursor": 0, "changes": []}).status_code == 401


def test_deconnexion_revoque_le_token(client, register):
    headers = register()
    assert client.post("/api/logout", headers=headers).status_code == 204
    assert client.post("/api/sync", headers=headers, json={"cursor": 0, "changes": []}).status_code == 401


def test_session_sans_expiration_plusieurs_sessions(client, register):
    first = register("alice@example.com", "motdepasse")
    res = client.post("/api/login", json={"email": "alice@example.com", "password": "motdepasse"})
    second = {"Authorization": f"Bearer {res.json()['token']}"}
    client.post("/api/logout", headers=second)
    sync(client, first)  # l'autre session reste valide


# --- Synchro ---


def test_revision_hors_ligne_puis_reseau_stats_en_base(client, register):
    headers = register()
    initial = sync(client, headers)
    card = by_id(initial["cards"])["demo-py-1"]
    sent = reviewed(card, "2026-11-06T10:00:00.000Z")
    data = sync(client, headers, initial["cursor"], [sent])
    back = by_id(data["cards"])["demo-py-1"]
    assert back["view_count"] == 1 and back["repetitions"] == 1
    assert back["updated_at"] == sent["updated_at"]  # l'app peut lever `dirty`
    assert data["cursor"] > initial["cursor"]
    # Un appareil neuf voit les stats en base.
    fresh = by_id(sync(client, headers)["cards"])["demo-py-1"]
    assert fresh["view_count"] == 1


def test_stats_plus_anciennes_que_celles_acceptees_ignorees(client, register):
    headers = register()
    cursor = sync(client, headers)["cursor"]
    card = by_id(sync(client, headers)["cards"])["demo-py-1"]
    cursor = sync(client, headers, cursor, [reviewed(card, "2026-11-06T12:00:00.000Z", view_count=5)])["cursor"]
    data = sync(client, headers, cursor, [reviewed(card, "2026-11-06T11:00:00.000Z", view_count=2)])
    back = by_id(data["cards"])["demo-py-1"]
    assert back["view_count"] == 5  # renvoyée quand même : l'app reprend les stats du serveur
    assert back["updated_at"] == "2026-11-06T12:00:00.000Z"


def test_contenu_envoye_par_l_app_ignore_pour_une_carte_connue(client, register):
    headers = register()
    card = by_id(sync(client, headers)["cards"])["demo-py-1"]
    sent = reviewed(card, "2026-11-06T10:00:00.000Z", question="Piratée", answer="x", theme="Autre")
    back = by_id(sync(client, headers, 0, [sent])["cards"])["demo-py-1"]
    assert back["question"] == card["question"]
    assert back["theme"] == card["theme"]
    assert back["view_count"] == 1


def test_carte_inconnue_inseree_telle_quelle(client, register):
    headers = register()
    local = {
        "id": "locale-1",
        "created_at": "2026-11-01T08:00:00.000Z",
        "question": "Q locale",
        "answer": "R locale",
        "theme": "Perso",
        "type": "code",
        "next_card_id": None,
        "view_count": 3,
        "correct_count": 2,
        "last_seen_at": "2026-11-05T08:00:00.000Z",
        "next_due_at": "2026-11-08T08:00:00.000Z",
        "ease_factor": 2.36,
        "interval_days": 6,
        "repetitions": 2,
        "updated_at": "2026-11-05T08:00:00.000Z",
        "deleted": False,
        "dirty": True,
    }
    sync(client, headers, 0, [local])
    stored = by_id(sync(client, headers)["cards"])["locale-1"]
    expected = {k: v for k, v in local.items() if k != "dirty"}
    assert stored == expected


def test_suppression_dans_l_app_propagee_et_definitive(client, register, tmp_path, db_file):
    headers = register()
    card = by_id(sync(client, headers)["cards"])["demo-py-2"]
    sync(client, headers, 0, [{**card, "deleted": True, "updated_at": "2026-11-06T10:00:00.000Z"}])
    assert by_id(sync(client, headers)["cards"])["demo-py-2"]["deleted"] is True
    # Un push « non supprimé » ne la restaure pas…
    sync(client, headers, 0, [{**card, "deleted": False, "updated_at": "2026-11-06T11:00:00.000Z"}])
    assert by_id(sync(client, headers)["cards"])["demo-py-2"]["deleted"] is True
    # … un réimport non plus.
    raw = next(c for c in DEMO if c["id"] == "demo-py-2")
    assert import_file(tmp_path, db_file, [{**raw, "answer": "nouvelle réponse"}]) == 0
    back = by_id(sync(client, headers)["cards"])["demo-py-2"]
    assert back["deleted"] is True
    assert back["answer"] == "nouvelle réponse"


def test_contenu_modifie_cote_serveur_recu_au_pull_stats_gardees(client, register, tmp_path, db_file):
    headers = register()
    first = sync(client, headers)
    card = by_id(first["cards"])["demo-py-1"]
    cursor = sync(client, headers, first["cursor"], [reviewed(card, "2026-11-06T10:00:00.000Z")])["cursor"]
    assert sync(client, headers, cursor)["cards"] == []  # rien de neuf
    raw = next(c for c in DEMO if c["id"] == "demo-py-1")
    assert import_file(tmp_path, db_file, [{**raw, "answer": "Réponse corrigée"}]) == 0
    data = sync(client, headers, cursor)
    assert [c["id"] for c in data["cards"]] == ["demo-py-1"]
    back = data["cards"][0]
    assert back["answer"] == "Réponse corrigée"
    assert back["view_count"] == 1


def test_stats_et_contenu_sur_la_meme_carte_tous_deux_conserves(client, register, tmp_path, db_file):
    headers = register()
    first = sync(client, headers)
    card = by_id(first["cards"])["demo-dj-1"]
    # Import CLI pendant que l'app révise hors-ligne (avec l'ancien contenu).
    raw = next(c for c in DEMO if c["id"] == "demo-dj-1")
    assert import_file(tmp_path, db_file, [{**raw, "question": "Nouvelle question"}]) == 0
    data = sync(client, headers, first["cursor"], [reviewed(card, "2026-11-06T10:00:00.000Z")])
    back = by_id(data["cards"])["demo-dj-1"]
    assert back["question"] == "Nouvelle question"
    assert back["view_count"] == 1


def test_carte_importee_apparait_a_la_synchro_suivante(client, register, tmp_path, db_file):
    headers = register()
    cursor = sync(client, headers)["cursor"]
    assert import_file(tmp_path, db_file, [{"question": "Q", "answer": "R", "theme": "Nouveau"}]) == 0
    data = sync(client, headers, cursor)
    assert len(data["cards"]) == 1
    assert data["cards"][0]["theme"] == "Nouveau"
    assert data["cards"][0]["id"]


# --- Isolation ---


def test_isolation_entre_comptes(client, register, tmp_path, db_file):
    alice = register("alice@example.com")
    bob = register("bob@example.com")
    card = by_id(sync(client, alice)["cards"])["demo-py-1"]
    sync(client, alice, 0, [reviewed(card, "2026-11-06T10:00:00.000Z", view_count=7)])
    sync(client, alice, 0, [{**card, "id": "secret-alice", "question": "Secret", "updated_at": None}])
    assert import_file(tmp_path, db_file, [{"id": "import-alice", "question": "Q", "answer": "R", "theme": "T"}]) == 0

    bob_cards = by_id(sync(client, bob)["cards"])
    assert set(bob_cards) == {c["id"] for c in DEMO}
    assert bob_cards["demo-py-1"]["view_count"] == 0
    alice_cards = by_id(sync(client, alice)["cards"])
    assert {"secret-alice", "import-alice"} <= set(alice_cards)
    assert alice_cards["demo-py-1"]["view_count"] == 7


def test_pousser_un_id_d_un_autre_compte_ne_le_touche_pas(client, register):
    alice = register("alice@example.com")
    bob = register("bob@example.com")
    card = by_id(sync(client, alice)["cards"])["demo-py-1"]
    sync(client, bob, 0, [{**card, "deleted": True, "updated_at": "2026-11-06T10:00:00.000Z"}])
    assert by_id(sync(client, alice)["cards"])["demo-py-1"]["deleted"] is False


# --- Service statique ---


def test_sert_la_pwa_avec_les_bons_types(client):
    manifest = client.get("/manifest.webmanifest")
    assert manifest.status_code == 200
    assert manifest.headers["content-type"].startswith("application/manifest+json")
    assert manifest.headers["cache-control"] == "no-cache"
    assert client.head("/manifest.webmanifest").status_code == 200
    assert client.get("/js/app.js").headers["content-type"].startswith("text/javascript")
    assert client.get("/data/demo-cards.json").headers["content-type"].startswith("application/json")
    index = client.get("/")
    assert index.status_code == 200 and "<title>Flashcards</title>" in index.text


def test_reponses_api_jamais_en_cache(client, register):
    headers = register()
    res = client.post("/api/sync", headers=headers, json={"cursor": 0, "changes": []})
    assert res.headers["cache-control"] == "no-store"


def test_curseur_au_dela_du_rev_max_repart_de_zero(client, register):
    headers = register()
    data = sync(client, headers, cursor=10_000)  # base remise à zéro côté serveur
    assert {c["id"] for c in data["cards"]} == {c["id"] for c in DEMO}
    assert 0 < data["cursor"] < 10_000


def test_ease_factor_nan_ou_infini_refuse(client, register):
    headers = register()
    card = by_id(sync(client, headers)["cards"])["demo-py-1"]
    for bad in ("NaN", "Infinity"):
        body = json.dumps({"cursor": 0, "changes": [{**card, "ease_factor": "__X__"}]}).replace('"__X__"', bad)
        res = client.post("/api/sync", headers={**headers, "Content-Type": "application/json"}, content=body)
        assert res.status_code == 422
    sync(client, headers)


def test_chemin_refuse_par_l_os_404(client):
    # Sonde vue en production : `:` est interdit dans un nom de fichier Windows (WinError 123).
    r = client.get("/download/x%3Ay/..%3A%3A..%3A%3AMETA-INF%3A%3Apom.properties")
    assert r.status_code == 404
    assert client.get("/" + "a" * 5000).status_code == 404
