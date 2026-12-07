# Flashcards

Application de révision par répétition espacée (algorithme SM-2), **100 % hors ligne** après la première ouverture. JavaScript natif, sans framework, sans build et sans serveur.

- Installable sur téléphone et ordinateur (PWA)
- Cartes et statistiques stockées sur l'appareil (IndexedDB), jamais envoyées
- Cartes texte ou code Python avec coloration, cartes chaînées en étapes
- Ajout et modification dans l'app, import, export et restauration en JSON

## Lancer en local

```bash
npm start        # http://localhost:8000 (nécessite Python)
npm test
```

## Publier une modification

`npm run release` calcule la nouvelle version et lance les tests. À faire **avant chaque commit** qui touche `docs/` : sans lui, les appareils gardent l'ancienne version (un test le vérifie).

```bash
npm run release
git add . && git commit -m "Ma modification" && git push
```

La nouvelle version se télécharge à l'ouverture suivante, puis s'active une fois l'app fermée et rouverte.

## Fichiers de cartes

Bouton « Mes données » puis *Importer un fichier*. L'app accepte :

- **une liste de cartes**, ajoutée aux tiennes (les stats des cartes déjà connues sont gardées) :
  ```json
  [{ "question": "Que vaut 2 ** 10 ?", "answer": "1024", "theme": "Python", "type": "code" }]
  ```
  `type` (`texte` ou `code`), `id` et `next_card_id` sont facultatifs.
- **une sauvegarde** faite avec *Exporter* : elle **remplace** toutes les cartes de l'appareil, après confirmation.

Les données sont liées à l'adresse de l'app et à l'appareil : exporte régulièrement.
