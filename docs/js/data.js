// Import, export et restauration des cartes par fichier JSON. Logique pure (navigateur et Node).

import { prepareCard } from './store.js';

const CONTENT = ['question', 'answer', 'theme'];
const NUMBERS = ['view_count', 'correct_count', 'ease_factor', 'interval_days', 'repetitions'];
const DATES = ['created_at', 'last_seen_at', 'next_due_at', 'updated_at'];
const FIELDS = ['id', ...CONTENT, 'type', 'next_card_id', ...NUMBERS, ...DATES, 'deleted'];

const isText = (v) => typeof v === 'string' && v.trim() !== '';
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function checkCard(card, i, { backup }) {
  const fail = (msg) => { throw new Error(`Carte ${i + 1} : ${msg}.`); };
  if (!isObject(card)) fail('format invalide');
  for (const f of CONTENT) if (!isText(card[f])) fail(`« ${f} » manquant ou vide`);
  if (backup ? !isText(card.id) : card.id != null && !isText(card.id)) fail('« id » invalide');
  if (card.type != null && card.type !== 'texte' && card.type !== 'code') fail('« type » doit valoir texte ou code');
  if (card.next_card_id != null && !isText(card.next_card_id)) fail('« next_card_id » invalide');
  if (!backup) return;
  for (const f of NUMBERS) if (!Number.isFinite(card[f]) || card[f] < 0) fail(`« ${f} » invalide`);
  for (const f of DATES) {
    if (card[f] != null && (typeof card[f] !== 'string' || Number.isNaN(Date.parse(card[f])))) fail(`« ${f} » invalide`);
  }
}

/**
 * Lit un fichier. Une liste = des cartes à ajouter ; un objet `app: "flashcards"` = une sauvegarde complète.
 * Lève une erreur lisible au premier problème : rien n'est jamais importé à moitié.
 */
export function parseFile(text) {
  let data;
  try {
    data = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new Error("Ce fichier n'est pas un JSON valide.");
  }
  const backup = isObject(data) && data.app === 'flashcards' && Array.isArray(data.cards);
  if (backup && data.version !== 1) throw new Error('Version de sauvegarde inconnue.');
  if (!backup && !Array.isArray(data)) throw new Error('Le fichier doit être une liste de cartes ou une sauvegarde.');
  const cards = backup ? data.cards : data;
  if (cards.length === 0) throw new Error('Le fichier ne contient aucune carte.');
  cards.forEach((c, i) => checkCard(c, i, { backup }));
  const ids = cards.map((c) => c.id).filter(Boolean);
  if (new Set(ids).size !== ids.length) throw new Error('Deux cartes du fichier ont le même id.');
  if (!backup) return { kind: 'cards', cards };
  return { kind: 'backup', cards: cards.map(cleanCard) };
}

const cleanCard = (c) => ({
  ...Object.fromEntries(FIELDS.map((f) => [f, c[f] ?? null])),
  type: c.type ?? 'texte',
  deleted: Boolean(c.deleted),
});

export function makeBackup(cards, now = Date.now()) {
  const payload = { app: 'flashcards', version: 1, exported_at: new Date(now).toISOString(), cards: cards.map(cleanCard) };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/**
 * Ajoute une liste de cartes. Carte connue (même id, ou même thème et question) : contenu mis à jour,
 * stats gardées. Carte supprimée : elle le reste. Renvoie les cartes à écrire et le bilan.
 */
export function mergeImport(existing, raws, { now = Date.now(), newId = () => crypto.randomUUID() } = {}) {
  const all = new Map(existing.map((c) => [c.id, c]));
  const changed = new Map();
  let added = 0;
  let updated = 0;
  let ignored = 0;
  for (const raw of raws) {
    const known = raw.id
      ? all.get(raw.id)
      : [...all.values()].find((c) => !c.deleted && c.theme === raw.theme && c.question === raw.question);
    let card;
    if (!known) {
      card = prepareCard({ ...raw, id: raw.id ?? newId() }, now);
      added += 1;
    } else {
      const wanted = {};
      for (const f of [...CONTENT, 'type', 'next_card_id']) if (f in raw && !(f === 'type' && raw[f] == null)) wanted[f] = raw[f];
      const differs = Object.entries(wanted).some(([f, v]) => known[f] !== v);
      if (known.deleted || !differs) {
        ignored += 1;
        continue;
      }
      card = { ...known, ...wanted, updated_at: new Date(now).toISOString() };
      updated += 1;
    }
    all.set(card.id, card);
    changed.set(card.id, card);
  }
  return { cards: [...changed.values()], added, updated, ignored };
}
