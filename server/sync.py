"""Fusion pure des cartes côté serveur (CAP-9), selon la propriété des champs de card-model.md.

- Contenu (`question`, `answer`, `theme`, `type`, `next_card_id`) : écrit par le serveur (import).
  Le contenu envoyé par l'app pour une carte connue est ignoré.
- Stats : écrites par l'app. Acceptées si le `updated_at` reçu est plus récent que celui des
  dernières stats acceptées (`stats_updated_at`, NULL tant qu'aucune ne l'a été).
- `deleted` : OU logique, la suppression gagne et rien ne la défait.

Les lignes manipulées ici sont des dicts aux colonnes de la table `cards` (sans `user_id`/`rev`).
"""

from datetime import datetime

CONTENT_FIELDS = ("question", "answer", "theme", "type", "next_card_id")
STATS_FIELDS = (
    "view_count",
    "correct_count",
    "last_seen_at",
    "next_due_at",
    "ease_factor",
    "interval_days",
    "repetitions",
)
CARD_COLUMNS = ("id", "created_at", *CONTENT_FIELDS, *STATS_FIELDS, "stats_updated_at", "deleted")

DEFAULT_EASE = 2.5
DEFAULT_TYPE = "texte"


def parse_time(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except (TypeError, ValueError):
        return None
    # Une date sans fuseau ne peut pas être comparée à une date avec fuseau : on l'écarte.
    return parsed if parsed.tzinfo else None


def is_newer(received: str | None, accepted: str | None) -> bool:
    """Vrai si `received` est postérieur aux dernières stats acceptées (ou si aucune ne l'a été)."""
    received_at = parse_time(received)
    if received_at is None:
        return False
    accepted_at = parse_time(accepted)
    return accepted_at is None or received_at > accepted_at


def new_card(raw: dict, now: str) -> dict:
    """Carte créée côté serveur (démo, import) : stats par défaut, due immédiatement."""
    return {
        "id": raw["id"],
        "created_at": raw.get("created_at") or now,
        "question": raw["question"],
        "answer": raw["answer"],
        "theme": raw["theme"],
        "type": raw.get("type") or DEFAULT_TYPE,
        "next_card_id": raw.get("next_card_id"),
        "view_count": 0,
        "correct_count": 0,
        "last_seen_at": None,
        "next_due_at": now,
        "ease_factor": DEFAULT_EASE,
        "interval_days": 0,
        "repetitions": 0,
        "stats_updated_at": None,
        "deleted": 0,
    }


def card_from_push(incoming: dict, now: str) -> dict:
    """Carte inconnue du serveur : insérée telle quelle, contenu compris."""
    row = new_card(incoming, now)
    for field in STATS_FIELDS:
        if incoming.get(field) is not None:
            row[field] = incoming[field]
    row["stats_updated_at"] = incoming.get("updated_at") if parse_time(incoming.get("updated_at")) else None
    row["deleted"] = int(bool(incoming.get("deleted")))
    return row


def merge_push(existing: dict, incoming: dict) -> dict:
    """Changements à appliquer à une carte connue ; dict vide si rien ne change."""
    updates: dict = {}
    if is_newer(incoming.get("updated_at"), existing["stats_updated_at"]):
        for field in STATS_FIELDS:
            if field in incoming and incoming[field] != existing[field]:
                updates[field] = incoming[field]
        updates["stats_updated_at"] = incoming["updated_at"]
    if incoming.get("deleted") and not existing["deleted"]:
        updates["deleted"] = 1
    return updates


def merge_import(existing: dict, raw: dict) -> dict:
    """Import : met à jour le contenu, ne touche ni aux stats ni à `deleted`."""
    wanted = {
        "question": raw["question"],
        "answer": raw["answer"],
        "theme": raw["theme"],
        "type": raw.get("type") or DEFAULT_TYPE,
        "next_card_id": raw.get("next_card_id"),
    }
    return {k: v for k, v in wanted.items() if existing[k] != v}


def to_client(row: dict) -> dict:
    """Carte telle que l'app la reçoit au pull."""
    card = {field: row[field] for field in ("id", "created_at", *CONTENT_FIELDS, *STATS_FIELDS)}
    card["updated_at"] = row["stats_updated_at"] or row["created_at"]
    card["deleted"] = bool(row["deleted"])
    return card
