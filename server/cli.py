"""Outils en ligne de commande : import de cartes JSON dans un compte, sauvegarde de la base.

Usage : python -m server.cli import <fichier.json> --email <email> [--db <chemin>]
        python -m server.cli backup [--dest <dossier>] [--keep N] [--db <chemin>]

Le fichier contient une liste de cartes : `question`, `answer`, `theme` obligatoires ;
`id`, `type` (défaut « texte ») et `next_card_id` facultatifs. Une carte sans `id` est créée
avec un `id` généré ; une carte dont l'`id` existe voit son contenu mis à jour (stats conservées,
une carte supprimée le reste). Tout est validé avant d'écrire : en cas d'erreur, rien n'est écrit.

`backup` copie la base avec l'API de sauvegarde SQLite (cohérente même serveur en marche) dans
`<dest>/<nom>-AAAAMMJJ-HHMMSS-ffffff.db` (UTC), puis ne garde que les `N` plus récentes.
"""

import argparse
import json
import re
import sqlite3
import sys
import uuid
from datetime import UTC, datetime
from pathlib import Path

from . import db
from .auth import normalize_email
from .sync import merge_import, new_card

REQUIRED = ("question", "answer", "theme")
DEFAULT_KEEP = 14
OPTIONAL_STR = ("id", "type", "next_card_id")


class CliError(Exception):
    """Erreur d'import lisible par l'utilisateur."""


def load_cards(path: Path) -> list[dict]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise CliError(f"Fichier introuvable : {path}") from None
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise CliError(f"JSON invalide dans {path} : {exc}") from None
    except OSError as exc:
        raise CliError(f"Lecture impossible de {path} : {exc.strerror or exc}") from None
    if not isinstance(data, list):
        raise CliError("Le fichier doit contenir une liste de cartes")
    return validate_cards(data)


def validate_cards(data: list) -> list[dict]:
    errors: list[str] = []
    seen: set[str] = set()
    for i, card in enumerate(data, start=1):
        where = f"carte n°{i}"
        if not isinstance(card, dict):
            errors.append(f"{where} : un objet JSON est attendu")
            continue
        if isinstance(card.get("id"), str):
            where += f" (id {card['id']})"
        for field in REQUIRED:
            value = card.get(field)
            if not isinstance(value, str) or not value.strip():
                errors.append(f"{where} : champ obligatoire manquant ou vide : {field}")
        for field in OPTIONAL_STR:
            value = card.get(field)
            if value is not None and (not isinstance(value, str) or not value.strip()):
                errors.append(f"{where} : {field} doit être une chaîne non vide")
        card_id = card.get("id")
        if isinstance(card_id, str):
            if card_id in seen:
                errors.append(f"{where} : id en double dans le fichier")
            seen.add(card_id)
    if errors:
        raise CliError("Fichier refusé :\n  " + "\n  ".join(errors))
    return data


def import_cards(conn: sqlite3.Connection, email: str, cards: list[dict]) -> tuple[int, int]:
    """Importe des cartes validées dans le compte `email`. Renvoie (créées, mises à jour)."""
    now = db.now_iso()
    created = updated = 0
    with db.transaction(conn):
        user = db.find_user(conn, normalize_email(email))
        if user is None:
            raise CliError(f"Aucun compte pour l'email {email}")
        for raw in cards:
            raw = {**raw, "id": raw.get("id") or str(uuid.uuid4())}
            existing = db.get_card(conn, user["id"], raw["id"])
            if existing is None:
                db.insert_card(conn, user["id"], new_card(raw, now))
                created += 1
            else:
                changes = merge_import(existing, raw)
                if changes:
                    db.update_card(conn, user["id"], raw["id"], changes)
                    updated += 1
    return created, updated


def _backup_pattern(stem: str) -> re.Pattern[str]:
    return re.compile(rf"^{re.escape(stem)}-\d{{8}}-\d{{6}}-\d{{6}}\.db$")


def backup_db(source: Path, dest: Path, keep: int, now: datetime | None = None) -> tuple[Path, list[Path]]:
    """Sauvegarde cohérente de `source` dans `dest`. Renvoie (fichier créé, anciennes sauvegardes supprimées)."""
    if keep < 1:
        raise CliError("--keep doit valoir au moins 1")
    if not source.is_file():
        raise CliError(f"Base introuvable : {source}")
    stamp = (now or datetime.now(UTC)).strftime("%Y%m%d-%H%M%S-%f")
    target = dest / f"{source.stem}-{stamp}.db"
    partial = target.with_suffix(".db.partial")
    try:
        dest.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise CliError(f"Destination inutilisable ({dest}) : {exc.strerror or exc}") from None
    try:
        # Lecture seule : une base absente n'est pas recréée vide, l'original n'est jamais modifié.
        src = sqlite3.connect(f"{source.resolve().as_uri()}?mode=ro", uri=True)
        try:
            out = sqlite3.connect(partial)
            try:
                src.backup(out)
            finally:
                out.close()
        finally:
            src.close()
        partial.replace(target)  # le fichier final n'apparaît que complet
    except (sqlite3.Error, OSError) as exc:
        partial.unlink(missing_ok=True)
        raise CliError(f"Sauvegarde impossible de {source} vers {dest} : {exc}") from None
    pattern = _backup_pattern(source.stem)
    # La sauvegarde du jour n'est jamais supprimée, même si l'horloge a reculé.
    others = sorted(p for p in dest.iterdir() if pattern.match(p.name) and p != target)
    removed = others[: max(0, len(others) - (keep - 1))]
    for old in removed:
        try:
            old.unlink()
        except OSError as exc:
            raise CliError(f"Sauvegarde créée ({target}) mais suppression impossible de {old} : {exc}") from None
    return target, removed


def run_import(args: argparse.Namespace) -> int:
    path = args.db or db.db_path()
    cards = load_cards(args.file)
    try:
        db.init(path)
        conn = db.connect(path)
        try:
            created, updated = import_cards(conn, args.email, cards)
        finally:
            conn.close()
    except (sqlite3.Error, OSError) as exc:
        raise CliError(f"Base inaccessible ({path}) : {exc}") from None
    print(f"{created} carte(s) créée(s), {updated} mise(s) à jour, pour {normalize_email(args.email)}.")
    return 0


def run_backup(args: argparse.Namespace) -> int:
    source = args.db or db.db_path()
    dest = args.dest or source.parent / "backups"
    target, removed = backup_db(source, dest, args.keep)
    print(f"Sauvegarde créée : {target}" + (f" ({len(removed)} ancienne(s) supprimée(s))" if removed else ""))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m server.cli", description="Outils de l'API Flashcards.")
    sub = parser.add_subparsers(dest="command", required=True)
    imp = sub.add_parser("import", help="Importer un fichier JSON de cartes dans un compte")
    imp.add_argument("file", type=Path, help="Fichier JSON : liste de cartes")
    imp.add_argument("--email", required=True, help="Email du compte cible")
    imp.add_argument("--db", type=Path, default=None, help="Base SQLite (défaut : app/data/flashcards.db)")
    imp.set_defaults(run=run_import)
    bak = sub.add_parser("backup", help="Sauvegarder la base SQLite (avec rotation)")
    bak.add_argument("--dest", type=Path, default=None, help="Dossier des sauvegardes (défaut : backups/ à côté de la base)")
    bak.add_argument("--keep", type=int, default=DEFAULT_KEEP, help=f"Sauvegardes conservées (défaut : {DEFAULT_KEEP})")
    bak.add_argument("--db", type=Path, default=None, help="Base SQLite (défaut : FLASHCARDS_DB ou app/data/flashcards.db)")
    bak.set_defaults(run=run_backup)
    args = parser.parse_args(argv)

    try:
        return args.run(args)
    except CliError as exc:
        print(f"Erreur : {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
