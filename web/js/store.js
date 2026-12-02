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
    dirty: false,
  };
}

export function createStore(backend) {
  return {
    allCards: () => backend.getAllCards(),
    saveCard: (card) => backend.putCards([card]),
    putCards: (list) => backend.putCards(list),
    /** Cartes modifiées localement depuis la dernière synchro. */
    dirtyCards: async () => (await backend.getAllCards()).filter((c) => c.dirty),

    /** Injecte les cartes de démo une seule fois (drapeau `seeded`). Renvoie true si injectées. */
    async seedIfNeeded(loadDemo, now = Date.now()) {
      if (await backend.getMeta('seeded')) return false;
      const demo = await loadDemo();
      await backend.putCards(demo.map((c) => prepareCard(c, now)));
      await backend.setMeta('seeded', true);
      return true;
    },

    /** Suppression logique : la carte reste en base, marquée pour la future synchro. */
    async deleteCard(card, now = Date.now()) {
      const iso = new Date(now).toISOString();
      const deleted = { ...card, deleted: true, updated_at: iso, dirty: true };
      await backend.putCards([deleted]);
      return deleted;
    },

    getMode: async () => (await backend.getMeta('mode')) ?? 'all',
    setMode: (mode) => backend.setMeta('mode', mode),

    // --- Compte et synchro ---
    /** Session `{ token, email }`, ou null hors compte. */
    getSession: async () => (await backend.getMeta('session')) ?? null,
    clearSession: () => backend.setMeta('session', null),
    /** Curseur de pull (`rev` serveur) ; null tant qu'aucune synchro n'a abouti pour ce compte. */
    getCursor: async () => (await backend.getMeta('cursor')) ?? null,
    setCursor: (cursor) => backend.setMeta('cursor', cursor),

    /**
     * Ouvre une session. Les cartes locales appartiennent au dernier compte synchronisé (`owner`) :
     * si l'on se connecte à un autre compte, elles sont effacées pour ne jamais fuiter vers lui.
     * Renvoie true si les cartes locales ont été effacées.
     */
    async openSession(session) {
      const owner = (await backend.getMeta('owner')) ?? null;
      const switched = owner !== null && owner !== session.email;
      if (switched) {
        await backend.clearCards();
        await backend.setMeta('cursor', null);
      }
      await backend.setMeta('owner', session.email);
      await backend.setMeta('session', session);
      return switched;
    },
  };
}

/** Backend mémoire (tests). */
export function memoryBackend() {
  const cards = new Map();
  const meta = new Map();
  return {
    getAllCards: async () => [...cards.values()].map((c) => ({ ...c })),
    putCards: async (list) => list.forEach((c) => cards.set(c.id, { ...c })),
    clearCards: async () => cards.clear(),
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
  return {
    getAllCards: () => req(tx('cards', 'readonly').getAll()),
    putCards: (list) =>
      new Promise((resolve, reject) => {
        const t = db.transaction('cards', 'readwrite');
        list.forEach((c) => t.objectStore('cards').put(c));
        t.oncomplete = () => resolve();
        t.onerror = () => reject(t.error);
      }),
    clearCards: () => req(tx('cards', 'readwrite').clear()).then(() => undefined),
    getMeta: (k) => req(tx('meta', 'readonly').get(k)),
    setMeta: (k, v) => req(tx('meta', 'readwrite').put(v, k)).then(() => undefined),
  };
}
