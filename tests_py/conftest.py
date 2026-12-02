import pytest
from fastapi.testclient import TestClient

from server.main import create_app


@pytest.fixture
def db_file(tmp_path):
    return tmp_path / "test.db"


# Emails des tests autorisés à s'inscrire (par défaut l'inscription est fermée).
TEST_EMAILS = "alice@example.com, bob@example.com, a@b.fr"


@pytest.fixture(autouse=True)
def hardening_env(monkeypatch):
    """Configuration d'hébergement maîtrisée : liste autorisée des tests, seuils par défaut."""
    monkeypatch.setenv("FLASHCARDS_ALLOWED_EMAILS", TEST_EMAILS)
    monkeypatch.delenv("FLASHCARDS_LOGIN_MAX_FAILURES", raising=False)
    monkeypatch.delenv("FLASHCARDS_LOGIN_WINDOW_MIN", raising=False)


@pytest.fixture
def client(db_file):
    with TestClient(create_app(db_file)) as c:
        yield c


@pytest.fixture
def register(client):
    """Crée un compte et renvoie l'en-tête d'authentification."""

    def _register(email="alice@example.com", password="motdepasse"):
        res = client.post("/api/register", json={"email": email, "password": password})
        assert res.status_code == 201, res.text
        return {"Authorization": f"Bearer {res.json()['token']}"}

    return _register
