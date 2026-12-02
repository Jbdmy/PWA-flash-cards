"""Durcissement pour l'hébergement : liste autorisée, limitation des tentatives, sauvegarde."""

import sqlite3
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from server import auth
from server.cli import main as cli_main
from server.limits import SlidingWindowLimiter
from server.main import create_app

PW = "motdepasse"


class FakeClock:
    def __init__(self, t: float = 1000.0):
        self.t = t

    def __call__(self) -> float:
        return self.t

    def advance(self, seconds: float) -> None:
        self.t += seconds


@pytest.fixture
def clock():
    return FakeClock()


@pytest.fixture
def make_client(db_file, clock):
    clients = []

    def _make(ip="203.0.113.1", app=None, **kwargs):
        """Client HTTP avec l'IP `ip` ; `app` partage le serveur (et ses compteurs) d'un autre client."""
        c = TestClient(app or create_app(db_file, clock=clock, **kwargs), client=(ip, 50000))
        c.__enter__()
        clients.append(c)
        return c

    yield _make
    for c in clients:
        c.__exit__(None, None, None)


@pytest.fixture
def scrypt_calls(monkeypatch):
    """Compte les calculs scrypt (hachage et vérification)."""
    calls = []
    real = auth._scrypt

    def spy(*args, **kwargs):
        calls.append(1)
        return real(*args, **kwargs)

    monkeypatch.setattr(auth, "_scrypt", spy)
    return calls


def user_count(db_file):
    conn = sqlite3.connect(db_file)
    try:
        return conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
    finally:
        conn.close()


def login(c, email="alice@example.com", password=PW):
    return c.post("/api/login", json={"email": email, "password": password})


# --- Limiteur pur ---


def test_limiteur_fenetre_glissante(clock):
    lim = SlidingWindowLimiter(3, 60, clock)
    for _ in range(3):
        assert lim.retry_after("k") is None
        assert lim.acquire("k") is None
        clock.advance(10)
    assert lim.retry_after("k") == pytest.approx(30)  # premier essai à t, débloqué à t+60
    assert lim.acquire("k") == pytest.approx(30)  # bloquée : rien n'est enregistré
    assert len(lim._hits["k"]) == 3
    lim.release("k")
    assert lim.retry_after("k") is None
    assert lim.retry_after("autre") is None
    lim.reset("k")
    assert "k" not in lim._hits


def test_limiteur_purge_les_cles_expirees(clock):
    lim = SlidingWindowLimiter(2, 60, clock)
    for i in range(100):
        lim.acquire(f"ip-{i}")
    clock.advance(61)
    lim.acquire("nouvelle")
    assert list(lim._hits) == ["nouvelle"]


# --- Inscription ---


def test_inscription_autorisee_201(make_client, db_file):
    c = make_client(allowed_emails={"Alice@Example.com "})
    res = c.post("/api/register", json={"email": " ALICE@example.com", "password": PW})
    assert res.status_code == 201
    assert user_count(db_file) == 1


@pytest.mark.parametrize("allowed", [None, set(), {"bob@example.com"}])
def test_inscription_refusee_403_sans_compte_ni_scrypt(make_client, db_file, monkeypatch, scrypt_calls, allowed):
    if allowed is None:
        monkeypatch.delenv("FLASHCARDS_ALLOWED_EMAILS")  # variable non définie = fermé
        c = make_client()
    else:
        c = make_client(allowed_emails=allowed)
    res = c.post("/api/register", json={"email": "alice@example.com", "password": PW})
    assert res.status_code == 403
    assert res.json() == {"detail": "Inscription fermée pour cet email"}
    assert user_count(db_file) == 0
    assert scrypt_calls == []


def test_liste_autorisee_lue_dans_l_environnement(make_client, monkeypatch):
    monkeypatch.setenv("FLASHCARDS_ALLOWED_EMAILS", " , Bob@Example.com ,")
    c = make_client()
    assert c.post("/api/register", json={"email": "bob@example.com", "password": PW}).status_code == 201
    assert c.post("/api/register", json={"email": "alice@example.com", "password": PW}).status_code == 403


def test_connexion_d_un_compte_existant_non_concernee_par_la_liste(make_client):
    make_client(allowed_emails={"alice@example.com"}).post(
        "/api/register", json={"email": "alice@example.com", "password": PW}
    )
    closed = make_client(allowed_emails=set())
    assert login(closed).status_code == 200


def test_inscription_limitee_par_ip(make_client, clock, scrypt_calls):
    c = make_client(allowed_emails=set())
    for _ in range(5):
        assert c.post("/api/register", json={"email": "x@example.com", "password": PW}).status_code == 403
    res = c.post("/api/register", json={"email": "x@example.com", "password": PW})
    assert res.status_code == 429
    assert res.json()["detail"] == "Trop de tentatives, réessaie dans 60 min"
    assert res.headers["Retry-After"] == "3600"
    assert make_client(ip="198.51.100.7", app=c.app).post(
        "/api/register", json={"email": "x@example.com", "password": PW}
    ).status_code == 403  # autre IP : non bloquée
    clock.advance(3600)
    assert c.post("/api/register", json={"email": "x@example.com", "password": PW}).status_code == 403
    assert scrypt_calls == []


# --- Connexion ---


@pytest.fixture
def alice(make_client):
    make_client(ip="192.0.2.99", allowed_emails={"alice@example.com"}).post(
        "/api/register", json={"email": "alice@example.com", "password": PW}
    )


def test_connexion_sous_le_seuil_401_comme_avant(make_client, alice):
    c = make_client()
    for _ in range(9):
        res = login(c, password="mauvais-mdp")
        assert res.status_code == 401
        assert res.json() == {"detail": "Email ou mot de passe incorrect"}
    assert login(c).status_code == 200  # 9 échecs : jamais ralenti


def test_force_brute_par_email_429_sans_scrypt_puis_rouvert(make_client, alice, clock, scrypt_calls):
    c = make_client()
    for _ in range(10):
        assert login(c, password="mauvais-mdp").status_code == 401
    scrypt_calls.clear()
    res = login(c)  # même le bon mot de passe est refusé
    assert res.status_code == 429
    assert res.json()["detail"] == "Trop de tentatives, réessaie dans 15 min"
    assert res.headers["Retry-After"] == "900"
    assert scrypt_calls == []
    # Le blocage porte sur l'email : aussi depuis une autre IP, tant que la fenêtre court.
    other = make_client(ip="198.51.100.7", app=c.app)
    assert login(other).status_code == 429
    clock.advance(15 * 60)
    assert login(other).status_code == 200


def test_force_brute_par_ip(make_client, alice, clock, scrypt_calls):
    c = make_client()
    for i in range(30):
        assert login(c, email=f"inconnu{i}@example.com", password="x").status_code == 401
    scrypt_calls.clear()
    assert login(c).status_code == 429
    assert scrypt_calls == []
    assert login(make_client(ip="198.51.100.7", app=c.app)).status_code == 200  # compte utilisable ailleurs
    clock.advance(15 * 60)
    assert login(c).status_code == 200


def test_rafale_concurrente_ne_depasse_pas_le_seuil_de_scrypt(make_client, alice, monkeypatch):
    calls = []
    real = auth._scrypt

    def slow_scrypt(*args, **kwargs):
        calls.append(1)
        time.sleep(0.05)  # toutes les requêtes de la rafale arrivent pendant les premiers calculs
        return real(*args, **kwargs)

    monkeypatch.setattr(auth, "_scrypt", slow_scrypt)
    app = make_client().app
    clients = [make_client(app=app) for _ in range(30)]
    start = threading.Barrier(len(clients))

    def attempt(c):
        start.wait()
        return login(c, password="mauvais-mdp").status_code

    with ThreadPoolExecutor(len(clients)) as pool:
        codes = list(pool.map(attempt, clients))
    assert codes.count(401) == 10 and codes.count(429) == 20
    assert len(calls) == 10


def test_retry_after_prend_la_plus_longue_des_deux_attentes(make_client, alice, monkeypatch, clock):
    monkeypatch.setenv("FLASHCARDS_LOGIN_MAX_FAILURES", "2")  # 2 par email, 6 par IP, sur 15 min
    a = make_client()
    b = make_client(ip="198.51.100.7", app=a.app)
    login(b, password="x")
    login(b, password="x")  # email bloqué jusqu'à t+15 min
    clock.advance(5 * 60)
    for i in range(6):
        login(a, email=f"inconnu{i}@example.com", password="x")  # IP de a bloquée jusqu'à t+20 min
    res = login(a)
    assert res.status_code == 429
    assert res.headers["Retry-After"] == "900"  # IP : 15 min ; email : 10 min seulement
    assert res.json()["detail"] == "Trop de tentatives, réessaie dans 15 min"
    assert login(b).headers["Retry-After"] == "600"  # depuis b, seul l'email bloque


def test_connexion_reussie_remet_le_compteur_email_a_zero(make_client, alice):
    c = make_client()
    for _ in range(9):
        login(c, password="mauvais-mdp")
    assert login(c).status_code == 200
    for _ in range(9):
        assert login(c, password="mauvais-mdp").status_code == 401
    assert login(c).status_code == 200


def test_seuils_surchargeables_par_l_environnement(make_client, alice, monkeypatch, clock):
    monkeypatch.setenv("FLASHCARDS_LOGIN_MAX_FAILURES", "2")
    monkeypatch.setenv("FLASHCARDS_LOGIN_WINDOW_MIN", "1")
    c = make_client()
    login(c, password="x")
    login(c, password="x")
    res = login(c)
    assert res.status_code == 429 and res.headers["Retry-After"] == "60"
    clock.advance(60)
    assert login(c).status_code == 200


def test_seuil_invalide_refuse_au_demarrage(db_file, monkeypatch):
    monkeypatch.setenv("FLASHCARDS_LOGIN_MAX_FAILURES", "beaucoup")
    with pytest.raises(ValueError, match="FLASHCARDS_LOGIN_MAX_FAILURES"):
        create_app(db_file)


def test_derriere_un_proxy_local_l_ip_limitee_est_celle_du_client(db_file, alice, clock):
    # Comme uvicorn par défaut : X-Forwarded-For pris en compte s'il vient de 127.0.0.1.
    app = ProxyHeadersMiddleware(create_app(db_file, clock=clock), trusted_hosts="127.0.0.1")
    with TestClient(app, client=("127.0.0.1", 50000)) as proxy:

        def attempt(client_ip, email):
            return proxy.post(
                "/api/login",
                json={"email": email, "password": "x"},
                headers={"X-Forwarded-For": client_ip},
            )

        for i in range(30):
            assert attempt("203.0.113.5", f"inconnu{i}@example.com").status_code == 401
        assert attempt("203.0.113.5", "autre@example.com").status_code == 429
        # Un autre client passant par le même proxy n'est pas bloqué : la clé n'est pas 127.0.0.1.
        assert attempt("198.51.100.7", "autre@example.com").status_code == 401


# --- Sauvegarde ---


def seed(db_file, register):
    register("alice@example.com")
    conn = sqlite3.connect(db_file)
    try:
        return sorted(conn.execute("SELECT id, question, answer FROM cards").fetchall())
    finally:
        conn.close()


def test_sauvegarde_coherente_base_en_cours_d_utilisation(db_file, register, tmp_path, capsys):
    cards = seed(db_file, register)
    assert cards
    writer = sqlite3.connect(db_file)  # base ouverte, transaction de lecture en cours
    writer.execute("BEGIN")
    writer.execute("SELECT COUNT(*) FROM cards").fetchone()
    try:
        dest = tmp_path / "sauvegardes"
        assert cli_main(["backup", "--db", str(db_file), "--dest", str(dest)]) == 0
    finally:
        writer.rollback()
        writer.close()
    files = list(dest.iterdir())
    assert len(files) == 1 and files[0].name.startswith("test-") and files[0].suffix == ".db"
    backup = sqlite3.connect(files[0])
    try:
        assert backup.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert sorted(backup.execute("SELECT id, question, answer FROM cards").fetchall()) == cards
    finally:
        backup.close()
    assert "Sauvegarde créée" in capsys.readouterr().out


def test_sauvegarde_rotation_garde_les_n_plus_recentes(db_file, register, tmp_path):
    seed(db_file, register)
    dest = tmp_path / "sauvegardes"
    dest.mkdir()
    old = [dest / f"test-2020010{i}-000000-000000.db" for i in range(1, 5)]
    for p in old:
        p.write_bytes(b"ancienne")
    other = dest / "notes.txt"
    other.write_text("à garder")
    assert cli_main(["backup", "--db", str(db_file), "--dest", str(dest), "--keep", "2"]) == 0
    remaining = sorted(p.name for p in dest.iterdir())
    assert len(remaining) == 3 and "notes.txt" in remaining
    assert old[3].name in remaining  # la plus récente des anciennes, plus la nouvelle
    assert not any(p.exists() for p in old[:3])


def test_sauvegarde_dossier_par_defaut_et_variable_flashcards_db(db_file, register, monkeypatch):
    seed(db_file, register)
    monkeypatch.setenv("FLASHCARDS_DB", str(db_file))
    assert cli_main(["backup"]) == 0
    assert len(list((db_file.parent / "backups").glob("test-*.db"))) == 1


def test_sauvegarde_base_absente_erreur_claire(tmp_path, capsys):
    missing = tmp_path / "absente.db"
    assert cli_main(["backup", "--db", str(missing), "--dest", str(tmp_path / "b")]) == 1
    assert "Base introuvable" in capsys.readouterr().err
    assert not missing.exists()


def test_sauvegarde_destination_non_inscriptible_erreur_claire(db_file, register, tmp_path, capsys):
    seed(db_file, register)
    blocker = tmp_path / "fichier"
    blocker.write_text("pas un dossier")
    assert cli_main(["backup", "--db", str(db_file), "--dest", str(blocker / "sous-dossier")]) == 1
    assert "Destination inutilisable" in capsys.readouterr().err


def test_sauvegarde_copie_echouee_ne_laisse_aucun_fichier(db_file, register, tmp_path, capsys, monkeypatch):
    seed(db_file, register)
    dest = tmp_path / "b"

    def broken_replace(self, target):
        raise OSError("disque plein")

    monkeypatch.setattr(Path, "replace", broken_replace)
    assert cli_main(["backup", "--db", str(db_file), "--dest", str(dest)]) == 1
    assert "Sauvegarde impossible" in capsys.readouterr().err
    assert list(dest.iterdir()) == []


def test_sauvegarde_suppression_echouee_pendant_la_rotation(db_file, register, tmp_path, capsys, monkeypatch):
    seed(db_file, register)
    dest = tmp_path / "b"
    dest.mkdir()
    (dest / "test-20200101-000000-000000.db").write_bytes(b"ancienne")

    def broken_unlink(self, missing_ok=False):
        raise OSError("fichier verrouillé")

    monkeypatch.setattr(Path, "unlink", broken_unlink)
    assert cli_main(["backup", "--db", str(db_file), "--dest", str(dest), "--keep", "1"]) == 1
    assert "suppression impossible" in capsys.readouterr().err


def test_sauvegarde_horloge_qui_recule_garde_la_nouvelle(db_file, register, tmp_path):
    from datetime import UTC, datetime

    from server.cli import backup_db

    seed(db_file, register)
    dest = tmp_path / "b"
    dest.mkdir()
    future = dest / "test-20990101-000000-000000.db"
    future.write_bytes(b"future")
    target, removed = backup_db(db_file, dest, keep=1, now=datetime(2026, 1, 1, tzinfo=UTC))
    assert target.exists() and removed == [future] and not future.exists()


def test_sauvegarde_keep_invalide(db_file, register, tmp_path, capsys):
    seed(db_file, register)
    assert cli_main(["backup", "--db", str(db_file), "--dest", str(tmp_path / "b"), "--keep", "0"]) == 1
    assert "--keep" in capsys.readouterr().err
