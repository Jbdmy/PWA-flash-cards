# Flashcards — PWA de révision hors-ligne

PWA en JS natif (aucune étape de build). Les cartes sont stockées sur l'appareil (IndexedDB) et planifiées avec SM-2 : swipe droite = juste (note 4), swipe gauche = faux (note 1). Un jeu de démo de 12 cartes est chargé au premier lancement.

Une API locale (Python, FastAPI + SQLite) sert la PWA et, si l'on crée un compte, sauvegarde et synchronise les cartes et les stats. Le compte est facultatif : sans compte, l'app marche entièrement sur l'appareil.

## Lancer en local

```bash
uv run --project app python -m server     # http://localhost:8000
```

La commande sert la PWA (`app/web/`) et l'API (`/api/`). Les données vont dans `app/data/flashcards.db` ; la variable `FLASHCARDS_DB` permet d'utiliser un autre fichier.

L'inscription est fermée par défaut. Pour créer ton compte depuis la PWA, autorise ton email avant de lancer le serveur (voir [Héberger](#héberger)) :

```bash
FLASHCARDS_ALLOWED_EMAILS=moi@example.com uv run --project app python -m server
```

```powershell
$env:FLASHCARDS_ALLOWED_EMAILS="moi@example.com"; uv run --project app python -m server
```

Crée ton compte aussitôt, puis relance le serveur sans la variable (en PowerShell, `Remove-Item Env:FLASHCARDS_ALLOWED_EMAILS` d'abord : elle reste définie dans la session). Voir [Héberger](#héberger).

Sur l'ordinateur, la PWA marche directement sur `http://localhost:8000` : localhost est considéré comme sûr.

## L'installer sur le téléphone (Tailscale Funnel)

Installer une PWA exige HTTPS. Tailscale Funnel publie ta machine sur une URL HTTPS fixe et gratuite, du type `https://<ton-pc>.<ton-réseau>.ts.net`, sans page intermédiaire. Le téléphone n'a rien à installer : l'URL est publique.

1. Installe Tailscale : `winget install Tailscale.Tailscale`, puis connecte-toi (icône Tailscale dans la barre des tâches, ou `tailscale up`) avec un compte gratuit.
2. Lance le serveur, puis publie-le dans un autre terminal :
   ```bash
   uv run --project app python -m server
   tailscale funnel 8000
   ```
   La première fois, `tailscale funnel` affiche un lien pour activer HTTPS et Funnel sur ton réseau Tailscale : ouvre-le, valide, puis relance la commande. Elle affiche ensuite l'URL publique ; `Ctrl+C` arrête la publication.
3. Sur le téléphone, ouvre cette URL.
4. Pour installer : sur Android avec Chrome, menu ⋮ puis *Installer l'application*. Sur iPhone avec Safari, Partager puis *Sur l'écran d'accueil*.

Utilise toujours la **même URL**. L'app installée et ses cartes sont liées à l'URL : si l'URL change, c'est une autre app, vide côté téléphone (la synchro avec ton compte te rend tes cartes).

Pourquoi pas ngrok : son offre gratuite intercale une page d'avertissement devant toute requête du navigateur sans en-tête spécial. Le navigateur télécharge le manifeste et les icônes sans cet en-tête : il reçoit la page d'avertissement et ne propose jamais l'installation.

Une fois l'app ouverte une fois, elle fonctionne en mode avion. Le tunnel n'est utile que pour l'installation et les mises à jour.

Pour lancer en un clic depuis n8n le serveur, Funnel et l'import des fichiers déposés dans `cartes_upload/a_importer/`, voir [`automation/README.md`](../automation/README.md).

## Utilisation

- Pastilles en haut : « Tout » (mode mélangé) ou un thème (mode focus). Le dernier mode est mémorisé.
- Taper sa réponse est facultatif. *Révéler la réponse* (ou Espace) affiche la réponse.
- Swipe droite ou ✓ (→ au clavier) = juste. Swipe gauche ou ✗ (←) = faux.
- 🗑 supprime la carte, après confirmation.
- Les cartes chaînées (« Étape 1 → 2 → 3 ») s'enchaînent automatiquement.

## Compte et synchronisation

- Le bouton 👤 en haut à droite ouvre l'écran de compte : *Créer un compte* (email autorisé par `FLASHCARDS_ALLOWED_EMAILS` + mot de passe de 8 caractères minimum) ou *Se connecter*. Une fois connecté, l'email est affiché avec l'état de la synchro et le bouton *Se déconnecter*.
- La session n'expire pas : elle dure jusqu'à *Se déconnecter*.
- À l'inscription, le compte reçoit les cartes de démo (mêmes identifiants que dans l'app : rien n'est dupliqué, les stats déjà acquises sont envoyées).
- La synchro a lieu au démarrage, à la connexion, au retour du réseau et quelques secondes après une note ou une suppression. Elle envoie d'abord les changements locaux, puis récupère ceux du serveur. Hors-ligne, rien ne s'affiche en erreur : la synchro reprend au retour du réseau.
- Une pastille sur le bouton 👤 indique l'état : verte = synchronisé, violette = en cours, grise = en attente du réseau, aucune = non connecté.
- Le serveur décide du contenu (question, réponse, thème, type, chaînage) ; l'app décide des stats de révision. Une carte supprimée dans l'app est supprimée pour de bon, même si on la réimporte.
- Se connecter à un **autre** compte efface les cartes locales du compte précédent de cet appareil, puis récupère celles du nouveau compte.

## Importer des cartes (CLI)

```bash
uv run --project app python -m server.cli import cartes.json --email moi@example.com
```

Le fichier contient une liste de cartes :

```json
[
  { "question": "Que vaut 2 ** 10 ?", "answer": "1024", "theme": "Python" },
  { "id": "demo-py-1", "question": "…", "answer": "…", "theme": "Python", "type": "code", "next_card_id": null }
]
```

`question`, `answer` et `theme` sont obligatoires ; `type` vaut `texte` par défaut. Sans `id`, la carte est créée avec un identifiant généré ; avec un `id` existant, son contenu est mis à jour (les stats sont conservées). Le compte doit exister (créé depuis la PWA). Si l'email est inconnu ou le fichier invalide, la commande l'explique, sort en erreur et n'écrit rien. Les cartes importées apparaissent dans la PWA à la synchro suivante.

## Héberger

Exposée en permanence sur Internet (VPS, GCP e2-micro…), l'API applique trois protections. Elles s'appliquent aussi en local.

### Variables d'environnement

| Variable | Rôle | Défaut |
|----------|------|--------|
| `FLASHCARDS_DB` | Fichier de la base SQLite | `app/data/flashcards.db` |
| `FLASHCARDS_ALLOWED_EMAILS` | Emails autorisés à créer un compte, séparés par des virgules (casse et espaces ignorés) | vide = **inscription fermée** |
| `FLASHCARDS_LOGIN_MAX_FAILURES` | Échecs de connexion permis par email sur la fenêtre (le seuil par IP vaut 3 fois plus) | `10` (donc 30 par IP) |
| `FLASHCARDS_LOGIN_WINDOW_MIN` | Durée de la fenêtre de limitation des connexions, en minutes | `15` |

- **Inscription** : un email hors de la liste reçoit « Inscription fermée pour cet email » (403) ; aucun compte n'est créé. Les comptes existants se connectent normalement, même si leur email n'est plus dans la liste.
  Définis `FLASHCARDS_ALLOWED_EMAILS`, inscris-toi **aussitôt**, puis vide la variable et relance le serveur. Tant qu'elle est définie, un tiers qui devine l'email peut créer le compte avant toi, et la différence entre les réponses 403 et 201 révèle quels emails sont dans la liste.
- **Tentatives** : au-delà du seuil d'échecs de connexion pour un email ou une IP, ou de 5 inscriptions par IP en une heure, l'API répond 429 « Trop de tentatives, réessaie dans N min » avec l'en-tête `Retry-After`, sans calculer de hachage. Une connexion réussie remet à zéro le compteur de l'email. Les compteurs sont en mémoire : un redémarrage les efface.
  Compromis du blocage par email : n'importe qui connaissant ton email peut, en enchaînant les mauvais mots de passe, bloquer ta connexion pendant la fenêtre (15 min par défaut), quelle que soit ton IP. Tes appareils déjà connectés ne sont pas touchés (la session n'expire pas) ; seule une nouvelle connexion doit attendre.
- **Proxy** : le serveur écoute sur `127.0.0.1` et fait confiance à l'en-tête `X-Forwarded-For` venant de `127.0.0.1` (réglage par défaut d'uvicorn). Place le proxy HTTPS (Caddy, Tailscale Funnel) **sur la même machine** : la limitation voit alors l'IP du vrai client.

### Sauvegarde

```bash
uv run --project app python -m server.cli backup [--dest <dossier>] [--keep N] [--db <base>]
```

La commande copie la base avec l'API de sauvegarde SQLite (copie cohérente même serveur en marche) dans `<dossier>/flashcards-AAAAMMJJ-HHMMSS-ffffff.db` (heure UTC), puis supprime les plus anciennes au-delà de `N` (défaut : 14). Le dossier par défaut est `backups/` à côté de la base. Si la base est absente ou le dossier non inscriptible, elle l'explique et sort en erreur. Une sauvegarde s'ouvre directement avec `sqlite3` ; pour restaurer, arrête le serveur et remplace la base par la sauvegarde.

La planification est confiée au système. Lance la sauvegarde **sous le même utilisateur que le serveur** : la base est en mode WAL et la sauvegarde a besoin d'accéder à ses fichiers `-wal` et `-shm`. Avec cron (chaque nuit à 3 h, `crontab -e` de cet utilisateur), donne le **chemin absolu** de `uv` (cron a un `PATH` minimal ; `command -v uv` l'affiche) :

```cron
0 3 * * * cd /srv/flashcards && FLASHCARDS_DB=/srv/flashcards/app/data/flashcards.db /home/flashcards/.local/bin/uv run --project app python -m server.cli backup >> /home/flashcards/flashcards-backup.log 2>&1
```

Ou avec un minuteur systemd : un service `flashcards-backup.service` (`Type=oneshot`, `User=` celui du serveur, `ExecStart=` la même commande avec le chemin absolu de `uv`, `Environment=FLASHCARDS_DB=…`) et un `flashcards-backup.timer` avec `OnCalendar=daily` et `Persistent=true`, activé par `systemctl enable --now flashcards-backup.timer`.

Les sauvegardes restent sur la même machine : elles protègent d'une fausse manœuvre ou d'une base corrompue, pas d'une perte du disque. Copie-les ailleurs de temps en temps.

### Tester en local

Rien ne change pour les tests (`uv run --project app pytest app/tests_py`) : ils configurent eux-mêmes la liste autorisée. Pour essayer la PWA en local, définis `FLASHCARDS_ALLOWED_EMAILS` comme indiqué dans [Lancer en local](#lancer-en-local).

## Tests

```bash
node --test app/tests/
uv run --project app pytest app/tests_py automation/tests
```

## Mettre à jour l'app

Les requêtes `/api/` ne passent jamais par le cache du service worker. Le service worker sert la version en cache et télécharge la nouvelle en arrière-plan : une modification apparaît à la deuxième ouverture. Après un changement de la liste des fichiers, incrémente `CACHE` dans `web/sw.js`.

Les icônes se régénèrent avec `uv run app/tools/make_icons.py`.
