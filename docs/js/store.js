// Stockage des cartes et réglages. `createStore(backend)` reste testable avec un backend mémoire ;
// `openIdbBackend()` fournit le backend IndexedDB utilisé par la PWA.

import { DEFAULT_EASE } from './sm2.js';

/** Complète une carte de démo avec les champs de card-model.md + SM-2 ; due immédiatement. */
export function prepareCard(raw, now = Date.now()) {
  const iso = new Date(now).toISOString();
  return {
    id: raw.id,
    created_at: raw.created_at ?? iso,
    question: raw.question,
    answer: raw.answer,
    theme: raw.theme,
    type: raw.type ?? 'texte',
    next_card_id: raw.next_card_id ?? null,
    view_count: 0,
    correct_count: 0,
    last_seen_at: null,
    next_due_at: iso,
    updated_at: iso,
    deleted: false,
    ease_factor: DEFAULT_EASE,
    interval_days: 0,
    repetitions: 0,
  };
}

export function createStore(backend) {
  return {
    allCards: () => backend.getAllCards(),
    saveCard: (card) => backend.putCards([card]),
    putCards: (list) => backend.putCards(list),
    replaceCards: (list) => backend.replaceCards(list),

    /** Injecte les cartes de démo une seule fois (drapeau `seeded`). Renvoie true si injectées. */
    async seedIfNeeded(loadDemo, now = Date.now()) {
      if (await backend.getMeta('seeded')) return false;
      const demo = await loadDemo();
      await backend.putCards(demo.map((c) => prepareCard(c, now)));
      await backend.setMeta('seeded', true);
      return true;
    },

    /** Suppression logique : la carte reste en base, pour qu'un réimport ne la fasse pas revenir. */
    async deleteCard(card, now = Date.now()) {
      const iso = new Date(now).toISOString();
      const deleted = { ...card, deleted: true, updated_at: iso };
      await backend.putCards([deleted]);
      return deleted;
    },

    getMode: async () => (await backend.getMeta('mode')) ?? 'all',
    setMode: (mode) => backend.setMeta('mode', mode),

    getLastExport: async () => (await backend.getMeta('lastExport')) ?? null,
    setLastExport: (iso) => backend.setMeta('lastExport', iso),
  };
}

/** Backend mémoire (tests). */
export function memoryBackend() {
  const cards = new Map();
  const meta = new Map();
  return {
    getAllCards: async () => [...cards.values()].map((c) => ({ ...c })),
    putCards: async (list) => list.forEach((c) => cards.set(c.id, { ...c })),
    replaceCards: async (list) => {
      cards.clear();
      list.forEach((c) => cards.set(c.id, { ...c }));
    },
    getMeta: async (k) => meta.get(k),
    setMeta: async (k, v) => void meta.set(k, v),
  };
}

const req = (r) =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

/** Backend IndexedDB : base `flashcards`, stores `cards` (clé id) et `meta` (clé/valeur). */
export async function openIdbBackend() {
  const open = indexedDB.open('flashcards', 1);
  open.onupgradeneeded = () => {
    const db = open.result;
    db.createObjectStore('cards', { keyPath: 'id' });
    db.createObjectStore('meta');
  };
  const db = await req(open);
  const tx = (store, mode) => db.transaction(store, mode).objectStore(store);
  const write = (list, clear) =>
    new Promise((resolve, reject) => {
      const t = db.transaction('cards', 'readwrite');
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error ?? new Error('Écriture annulée'));
      const cards = t.objectStore('cards');
      if (clear) cards.clear();
      list.forEach((c) => cards.put(c));
    });
  return {
    getAllCards: () => req(tx('cards', 'readonly').getAll()),
    putCards: (list) => write(list, false),
    // Une seule transaction : si l'écriture échoue, les anciennes cartes sont intactes.
    replaceCards: (list) => write(list, true),
    getMeta: (k) => req(tx('meta', 'readonly').get(k)),
    setMeta: (k, v) => req(tx('meta', 'readwrite').put(v, k)).then(() => undefined),
  };
}
