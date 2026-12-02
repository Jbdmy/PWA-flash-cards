"""Application FastAPI : routes `/api/` (comptes, synchro) et service statique de `app/web/`."""

import mimetypes
import os
import sqlite3
import time
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field

from . import db
from .auth import (
    MIN_PASSWORD_LENGTH,
    bearer_token,
    check_credentials,
    current_user,
    hash_password,
    hash_token,
    is_valid_email,
    new_session,
    normalize_email,
)
from .limits import Clock, Limits, retry_header, retry_message
from .sync import card_from_push, merge_push, to_client

WEB_ROOT = db.APP_DIR / "web"

# Mêmes types MIME que le serveur statique du lot 1 (le registre Windows peut fausser `.js`).
for ext, mime in {
    ".webmanifest": "application/manifest+json",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".json": "application/json",
}.items():
    mimetypes.add_type(mime, ext)


class WebFiles(StaticFiles):
    """Fichiers de la PWA. Un chemin que l'OS refuse (`:` sous Windows, nom trop long…) donne 404, pas 500."""

    def lookup_path(self, path: str):
        try:
            return super().lookup_path(path)
        except OSError:
            return "", None


class Credentials(BaseModel):
    email: str = Field(max_length=254)
    password: str = Field(max_length=1024)


class CardIn(BaseModel):
    """Carte envoyée par l'app. Les champs inconnus (`dirty`…) sont ignorés."""

    model_config = ConfigDict(extra="ignore")

    id: str = Field(min_length=1, max_length=200)
    created_at: str | None = None
    question: str
    answer: str
    theme: str
    type: str | None = None
    next_card_id: str | None = None
    view_count: int = 0
    correct_count: int = 0
    last_seen_at: str | None = None
    next_due_at: str | None = None
    ease_factor: float = Field(default=2.5, allow_inf_nan=False)
    interval_days: int = 0
    repetitions: int = 0
    updated_at: str | None = None
    deleted: bool = False


class SyncIn(BaseModel):
    cursor: int | None = Field(default=0, ge=0)
    changes: list[CardIn] = []


def allowed_emails_from_env() -> frozenset[str]:
    """`FLASHCARDS_ALLOWED_EMAILS` : emails séparés par des virgules. Absente ou vide = inscription fermée."""
    raw = os.environ.get("FLASHCARDS_ALLOWED_EMAILS", "")
    return frozenset(e for e in (normalize_email(part) for part in raw.split(",")) if e)


def client_ip(request: Request) -> str:
    # Derrière Caddy ou ngrok (même machine), uvicorn remplace déjà l'hôte par `X-Forwarded-For`.
    return request.client.host if request.client else "inconnue"


def too_many(seconds: float) -> HTTPException:
    return HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, retry_message(seconds), retry_header(seconds))


def create_app(
    db_path: Path | str | None = None,
    *,
    allowed_emails: frozenset[str] | set[str] | None = None,
    clock: Clock = time.monotonic,
) -> FastAPI:
    app = FastAPI(title="Flashcards", docs_url=None, redoc_url=None, openapi_url=None)
    app.state.db_path = Path(db_path) if db_path else db.db_path()
    app.state.allowed_emails = (
        frozenset(normalize_email(e) for e in allowed_emails) if allowed_emails is not None else allowed_emails_from_env()
    )
    app.state.limits = limits = Limits.from_env(clock)
    db.init(app.state.db_path)

    @app.middleware("http")
    async def cache_headers(request: Request, call_next):
        response = await call_next(request)
        # Le service worker gère l'hors-ligne ; côté serveur on force la revalidation,
        # et les réponses de l'API ne sont jamais mises en cache.
        is_api = request.url.path.startswith("/api/")
        response.headers["Cache-Control"] = "no-store" if is_api else "no-cache"
        return response

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        # Sans l'entrée renvoyée en écho : un NaN reçu rendrait la réponse 422 non sérialisable.
        errors = [{"loc": e["loc"], "msg": e["msg"], "type": e["type"]} for e in exc.errors()]
        return JSONResponse({"detail": errors}, status_code=status.HTTP_422_UNPROCESSABLE_CONTENT)

    @app.post("/api/register", status_code=status.HTTP_201_CREATED)
    def register(body: Credentials, request: Request, conn: sqlite3.Connection = Depends(db.get_conn)):
        ip = client_ip(request)
        wait = limits.register_ip.acquire(ip)  # toute tentative compte, réussie ou non
        if wait is not None:
            raise too_many(wait)
        email = normalize_email(body.email)
        if not is_valid_email(email):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Email invalide")
        if len(body.password) < MIN_PASSWORD_LENGTH:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f"Mot de passe trop court ({MIN_PASSWORD_LENGTH} caractères minimum)",
            )
        if email not in app.state.allowed_emails:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Inscription fermée pour cet email")
        password_hash = hash_password(body.password)
        now = db.now_iso()
        with db.transaction(conn):
            if db.find_user(conn, email):
                raise HTTPException(status.HTTP_409_CONFLICT, "Cet email a déjà un compte")
            user_id = conn.execute(
                "INSERT INTO users (email, password_hash, created_at) VALUES (?, ?, ?)",
                (email, password_hash, now),
            ).lastrowid
            db.insert_demo_cards(conn, user_id)
            token = new_session(conn, user_id, now)
        return {"token": token, "email": email}

    @app.post("/api/login")
    def login(body: Credentials, request: Request, conn: sqlite3.Connection = Depends(db.get_conn)):
        email = normalize_email(body.email)
        ip = client_ip(request)
        # Tentative réservée (email et IP) avant tout scrypt, de façon atomique : une rafale parallèle
        # ne dépasse pas le seuil. Une réussite annule la réservation : seuls les échecs comptent.
        wait_email = limits.login_email.acquire(email)
        wait_ip = limits.login_ip.acquire(ip)
        if wait_email is not None or wait_ip is not None:
            if wait_email is None:
                limits.login_email.release(email)
            if wait_ip is None:
                limits.login_ip.release(ip)
            raise too_many(max(w for w in (wait_email, wait_ip) if w is not None))
        user = db.find_user(conn, email)
        if not check_credentials(user, body.password):
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Email ou mot de passe incorrect")
        limits.login_email.reset(email)
        limits.login_ip.release(ip)
        with db.transaction(conn):
            token = new_session(conn, user["id"], db.now_iso())
        return {"token": token, "email": email}

    @app.post("/api/logout", status_code=status.HTTP_204_NO_CONTENT)
    def logout(token: str = Depends(bearer_token), conn: sqlite3.Connection = Depends(db.get_conn)):
        with db.transaction(conn):
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (hash_token(token),))

    @app.post("/api/sync")
    def sync(
        body: SyncIn,
        user: dict = Depends(current_user),
        conn: sqlite3.Connection = Depends(db.get_conn),
    ):
        cursor = body.cursor or 0
        now = db.now_iso()
        with db.transaction(conn):
            # Push : stats et suppressions de l'app, contenu ignoré pour une carte connue.
            pushed_ids: list[str] = []
            for change in body.changes:
                incoming = change.model_dump(exclude_unset=True)
                existing = db.get_card(conn, user["id"], change.id)
                if existing is None:
                    db.insert_card(conn, user["id"], card_from_push(incoming, now))
                else:
                    updates = merge_push(existing, incoming)
                    if updates:
                        db.update_card(conn, user["id"], change.id, updates)
                if change.id not in pushed_ids:
                    pushed_ids.append(change.id)
            # Pull : nouveautés depuis le curseur, plus l'état final de chaque carte poussée
            # (même inchangée) pour que l'app puisse lever son `dirty`.
            if cursor > db.max_rev(conn, user["id"]):
                cursor = 0  # curseur périmé (base remise à zéro) : tout renvoyer
            rows = {r["id"]: r for r in db.cards_since(conn, user["id"], cursor)}
            for card_id in pushed_ids:
                if card_id not in rows:
                    rows[card_id] = db.get_card(conn, user["id"], card_id)
            new_cursor = max(cursor, db.max_rev(conn, user["id"]))
        return {"cursor": new_cursor, "cards": [to_client(r) for r in rows.values()]}

    app.mount("/", WebFiles(directory=WEB_ROOT, html=True), name="web")
    return app
