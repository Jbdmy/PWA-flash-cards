"""Persistance SQLite : comptes, sessions et cartes.

Chemin par défaut : `app/data/flashcards.db`, surchargeable par la variable `FLASHCARDS_DB`.
Chaque carte porte un `rev` entier, tiré d'un compteur global croissant : toute modification
lui donne une nouvelle valeur, ce qui permet au client de ne récupérer que les nouveautés.
"""

import json
import os
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

from fastapi import Request

from .sync import CARD_COLUMNS, new_card

APP_DIR = Path(__file__).resolve().parent.parent
DEFAULT_DB = APP_DIR / "data" / "flashcards.db"
DEMO_CARDS = APP_DIR / "web" / "data" / "demo-cards.json"

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cards (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    question TEXT NOT NULL,
    answer TEXT NOT NULL,
    theme TEXT NOT NULL,
    type TEXT NOT NULL,
    next_card_id TEXT,
    view_count INTEGER NOT NULL,
    correct_count INTEGER NOT NULL,
    last_seen_at TEXT,
    next_due_at TEXT,
    ease_factor REAL NOT NULL,
    interval_days INTEGER NOT NULL,
    repetitions INTEGER NOT NULL,
    stats_updated_at TEXT,
    deleted INTEGER NOT NULL DEFAULT 0,
    rev INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS cards_user_rev ON cards (user_id, rev);
"""


def now_iso() -> str:
    """Horodatage ISO 8601 en UTC, au format de `Date.toISOString()`."""
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def db_path() -> Path:
    return Path(os.environ.get("FLASHCARDS_DB") or DEFAULT_DB)


def connect(path: Path | str) -> sqlite3.Connection:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    # isolation_level=None : les transactions sont ouvertes explicitement (voir `transaction`).
    conn = sqlite3.connect(path, isolation_level=None, timeout=10, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init(path: Path | str) -> None:
    conn = connect(path)
    try:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.executescript(SCHEMA)
    finally:
        conn.close()


@contextmanager
def transaction(conn: sqlite3.Connection) -> Iterator[sqlite3.Connection]:
    """Transaction en écriture exclusive : `rev` et les lectures de fusion restent cohérents."""
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    conn.execute("COMMIT")


def get_conn(request: Request) -> Iterator[sqlite3.Connection]:
    """Dépendance FastAPI : une connexion par requête."""
    conn = connect(request.app.state.db_path)
    try:
        yield conn
    finally:
        conn.close()


# --- Cartes ---


def next_rev(conn: sqlite3.Connection) -> int:
    return conn.execute("SELECT COALESCE(MAX(rev), 0) + 1 FROM cards").fetchone()[0]


def get_card(conn: sqlite3.Connection, user_id: int, card_id: str) -> dict | None:
    row = conn.execute("SELECT * FROM cards WHERE user_id = ? AND id = ?", (user_id, card_id)).fetchone()
    return dict(row) if row else None


def insert_card(conn: sqlite3.Connection, user_id: int, row: dict) -> None:
    cols = ["user_id", *CARD_COLUMNS, "rev"]
    values = [user_id, *(row[c] for c in CARD_COLUMNS), next_rev(conn)]
    conn.execute(f"INSERT INTO cards ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})", values)


def update_card(conn: sqlite3.Connection, user_id: int, card_id: str, updates: dict) -> None:
    """Applique des changements et donne un nouveau `rev` à la carte."""
    sets = ", ".join(f"{c} = ?" for c in updates)
    conn.execute(
        f"UPDATE cards SET {sets}, rev = ? WHERE user_id = ? AND id = ?",
        [*updates.values(), next_rev(conn), user_id, card_id],
    )


def cards_since(conn: sqlite3.Connection, user_id: int, cursor: int) -> list[dict]:
    rows = conn.execute("SELECT * FROM cards WHERE user_id = ? AND rev > ? ORDER BY rev", (user_id, cursor))
    return [dict(r) for r in rows]


def max_rev(conn: sqlite3.Connection, user_id: int) -> int:
    return conn.execute("SELECT COALESCE(MAX(rev), 0) FROM cards WHERE user_id = ?", (user_id,)).fetchone()[0]


def load_demo_cards() -> list[dict]:
    return json.loads(DEMO_CARDS.read_text(encoding="utf-8"))


def insert_demo_cards(conn: sqlite3.Connection, user_id: int) -> None:
    """Cartes de démo d'un nouveau compte : mêmes `id` que dans la PWA, stats jamais acceptées."""
    now = now_iso()
    for raw in load_demo_cards():
        insert_card(conn, user_id, new_card(raw, now))


# --- Comptes ---


def find_user(conn: sqlite3.Connection, email: str) -> dict | None:
    row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
    return dict(row) if row else None
