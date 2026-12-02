"""Limitation des tentatives de connexion et d'inscription (anti force brute).

Fenêtre glissante en mémoire, propre à un processus : un redémarrage remet tout à zéro.
Chaque clé (IP ou email normalisé) garde seulement les horodatages de ses tentatives dans
la fenêtre ; les clés expirées sont purgées au passage, la mémoire suit donc le trafic récent.
L'horloge est injectable pour les tests.
"""

import math
import os
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass

Clock = Callable[[], float]

# Seuils par défaut : connexion = échecs par email (et 3× plus par IP) sur la fenêtre ;
# inscription = toute tentative, par IP, sur une heure.
LOGIN_MAX_FAILURES = 10
LOGIN_IP_FACTOR = 3
LOGIN_WINDOW_MIN = 15
REGISTER_MAX_ATTEMPTS = 5
REGISTER_WINDOW_MIN = 60


class SlidingWindowLimiter:
    """Au plus `limit` tentatives par clé sur les `window` dernières secondes."""

    def __init__(self, limit: int, window: float, clock: Clock = time.monotonic):
        if limit < 1 or window <= 0:
            raise ValueError("limit et window doivent être positifs")
        self.limit = limit
        self.window = window
        self.clock = clock
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()
        self._last_sweep = clock()

    def _purge(self, key: str, now: float) -> deque[float] | None:
        hits = self._hits.get(key)
        if hits is None:
            return None
        while hits and hits[0] <= now - self.window:
            hits.popleft()
        if not hits:
            del self._hits[key]
            return None
        return hits

    def _sweep(self, now: float) -> None:
        # Au plus une fois par fenêtre : retire les clés dont toutes les tentatives ont expiré.
        if now - self._last_sweep < self.window:
            return
        self._last_sweep = now
        for key in list(self._hits):
            self._purge(key, now)

    def _wait(self, hits: deque[float] | None, now: float) -> float | None:
        if hits is None or len(hits) < self.limit:
            return None
        # La tentative qui fait atteindre le seuil doit sortir de la fenêtre (toujours > 0 après purge).
        return hits[-self.limit] + self.window - now

    def retry_after(self, key: str) -> float | None:
        """Secondes avant qu'une nouvelle tentative soit permise, ou None si elle l'est déjà."""
        with self._lock:
            now = self.clock()
            return self._wait(self._purge(key, now), now)

    def acquire(self, key: str) -> float | None:
        """Atomique : renvoie l'attente si la clé est bloquée, sinon enregistre la tentative et renvoie None.

        Des requêtes parallèles ne peuvent donc pas dépasser le seuil ensemble.
        """
        with self._lock:
            now = self.clock()
            self._sweep(now)
            hits = self._purge(key, now)
            wait = self._wait(hits, now)
            if wait is None:
                self._hits.setdefault(key, deque()).append(now)
            return wait

    def release(self, key: str) -> None:
        """Annule une tentative réservée par `acquire` (la plus récente de la clé)."""
        with self._lock:
            hits = self._hits.get(key)
            if hits:
                hits.pop()
                if not hits:
                    del self._hits[key]

    def reset(self, key: str) -> None:
        with self._lock:
            self._hits.pop(key, None)


@dataclass
class Limits:
    """Limiteurs de l'API : échecs de connexion par email et par IP, inscriptions par IP."""

    login_email: SlidingWindowLimiter
    login_ip: SlidingWindowLimiter
    register_ip: SlidingWindowLimiter

    @classmethod
    def from_env(cls, clock: Clock = time.monotonic) -> "Limits":
        max_failures = _env_int("FLASHCARDS_LOGIN_MAX_FAILURES", LOGIN_MAX_FAILURES)
        window = _env_int("FLASHCARDS_LOGIN_WINDOW_MIN", LOGIN_WINDOW_MIN) * 60
        return cls(
            login_email=SlidingWindowLimiter(max_failures, window, clock),
            login_ip=SlidingWindowLimiter(max_failures * LOGIN_IP_FACTOR, window, clock),
            register_ip=SlidingWindowLimiter(REGISTER_MAX_ATTEMPTS, REGISTER_WINDOW_MIN * 60, clock),
        )


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        raise ValueError(f"{name} doit être un entier positif (reçu : {raw!r})") from None
    if value < 1:
        raise ValueError(f"{name} doit être un entier positif (reçu : {raw!r})")
    return value


def retry_message(seconds: float) -> str:
    return f"Trop de tentatives, réessaie dans {max(1, math.ceil(seconds / 60))} min"


def retry_header(seconds: float) -> dict[str, str]:
    return {"Retry-After": str(max(1, math.ceil(seconds)))}
