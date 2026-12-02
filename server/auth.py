"""Comptes (CAP-8) : hachage scrypt salé, tokens de session opaques, utilisateur courant.

Les mots de passe ne sont jamais stockés ni journalisés en clair ; les tokens non plus
(seul leur SHA-256 est en base). Une session n'expire pas : elle vit jusqu'à la déconnexion.
"""

import hashlib
import hmac
import re
import secrets
import sqlite3

from fastapi import Depends, Header, HTTPException, status

from .db import get_conn

SCRYPT_N, SCRYPT_R, SCRYPT_P = 2**14, 8, 1
MIN_PASSWORD_LENGTH = 8
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def normalize_email(email: str) -> str:
    return email.strip().lower()


def is_valid_email(email: str) -> bool:
    return len(email) <= 254 and bool(EMAIL_RE.match(email))


def _scrypt(password: str, salt: bytes, n: int, r: int, p: int) -> bytes:
    return hashlib.scrypt(password.encode("utf-8"), salt=salt, n=n, r=r, p=p, dklen=32)


def hash_password(password: str) -> str:
    """Format : `scrypt$n$r$p$sel_hex$hash_hex`."""
    salt = secrets.token_bytes(16)
    digest = _scrypt(password, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P)
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, n, r, p, salt, digest = stored.split("$")
        if algo != "scrypt":
            return False
        expected = bytes.fromhex(digest)
        actual = _scrypt(password, bytes.fromhex(salt), int(n), int(r), int(p))
    except ValueError:
        return False
    return hmac.compare_digest(actual, expected)


# Hachage factice : une connexion avec un email inconnu coûte autant qu'avec un mauvais mot de passe.
_DUMMY_HASH = hash_password(secrets.token_hex(16))


def check_credentials(user: dict | None, password: str) -> bool:
    if user is None:
        verify_password(password, _DUMMY_HASH)
        return False
    return verify_password(password, user["password_hash"])


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def new_session(conn: sqlite3.Connection, user_id: int, now: str) -> str:
    """Crée une session et renvoie son token (le seul moment où il existe en clair)."""
    token = secrets.token_urlsafe(32)
    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, created_at) VALUES (?, ?, ?)",
        (hash_token(token), user_id, now),
    )
    return token


def bearer_token(authorization: str | None = Header(default=None)) -> str:
    scheme, _, token = (authorization or "").partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Session absente", {"WWW-Authenticate": "Bearer"})
    return token.strip()


def current_user(
    token: str = Depends(bearer_token),
    conn: sqlite3.Connection = Depends(get_conn),
) -> dict:
    """Dépendance FastAPI : utilisateur de la session, 401 si le token est inconnu ou révoqué."""
    row = conn.execute(
        "SELECT users.id, users.email FROM sessions JOIN users ON users.id = sessions.user_id"
        " WHERE sessions.token_hash = ?",
        (hash_token(token),),
    ).fetchone()
    if row is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Session invalide", {"WWW-Authenticate": "Bearer"})
    return {"id": row["id"], "email": row["email"]}
