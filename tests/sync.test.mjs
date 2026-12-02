import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyGrade, GRADE_CORRECT } from '../web/js/sm2.js';
import { createStore, memoryBackend, prepareCard } from '../web/js/store.js';
import { mergePulled, syncOnce, AuthError } from '../web/js/sync.js';

const NOW = Date.parse('2026-11-06T10:00:00Z');
const T1 = '2026-11-06T10:00:00.000Z';
const T2 = '2026-11-06T10:05:00.000Z';

const local = (extra = {}) => ({
  ...prepareCard({ id: 'c', question: 'Q', answer: 'R', theme: 'T' }, NOW),
  ...extra,
});
const remote = (extra = {}) => {
  const { dirty, ...card } = local();
  return { ...card, ...extra };
};

// --- Fusion locale pure ---

test('Pull : le contenu est toujours remplacé par celui du serveur', () => {
  const merged = mergePulled(local({ dirty: true, updated_at: T2, view_count: 3 }), remote({ answer: 'Corrigée', theme: 'Neuf' }), T1);
  assert.equal(merged.answer, 'Corrigée');
  assert.equal(merged.theme, 'Neuf');
});

test('Pull : carte inchangée depuis l\'envoi → stats du serveur, dirty levé', () => {
  const merged = mergePulled(local({ dirty: true, updated_at: T1, view_count: 1 }), remote({ view_count: 1, updated_at: T1 }), T1);
  assert.equal(merged.dirty, false);
  assert.equal(merged.updated_at, T1);
});

test('Pull : carte modifiée pendant l\'appel → stats locales gardées, reste dirty', () => {
  const merged = mergePulled(
    local({ dirty: true, updated_at: T2, view_count: 2, repetitions: 2 }),
    remote({ view_count: 1, repetitions: 1, updated_at: T1, answer: 'Corrigée' }),
    T1,
  );
  assert.equal(merged.dirty, true);
  assert.equal(merged.view_count, 2);
  assert.equal(merged.repetitions, 2);
  assert.equal(merged.updated_at, T2);
  assert.equal(merged.answer, 'Corrigée'); // le contenu, lui, est remplacé
});

test('Pull : carte devenue dirty pendant l\'appel (non envoyée) → stats locales gardées', () => {
  const merged = mergePulled(local({ dirty: true, updated_at: T2, view_count: 4 }), remote({ view_count: 9 }), undefined);
  assert.equal(merged.view_count, 4);
  assert.equal(merged.dirty, true);
});

test('Pull : carte non modifiée localement → stats d\'un autre appareil reprises', () => {
  const merged = mergePulled(local({ dirty: false }), remote({ view_count: 5, updated_at: T2 }), undefined);
  assert.equal(merged.view_count, 5);
  assert.equal(merged.updated_at, T2);
  assert.equal(merged.dirty, false);
});

test('Pull : deleted partagé (OU logique)', () => {
  assert.equal(mergePulled(local({ deleted: false }), remote({ deleted: true }), undefined).deleted, true);
  // Suppression locale envoyée et confirmée.
  const confirmed = mergePulled(local({ deleted: true, dirty: true, updated_at: T1 }), remote({ deleted: true, updated_at: T1 }), T1);
  assert.deepEqual([confirmed.deleted, confirmed.dirty], [true, false]);
  // Suppression locale que le serveur ignore encore : elle reste à pousser.
  const pending = mergePulled(local({ deleted: true, dirty: true, updated_at: T2 }), remote({ deleted: false }), undefined);
  assert.deepEqual([pending.deleted, pending.dirty], [true, true]);
  const unsent = mergePulled(local({ deleted: true, dirty: false }), remote({ deleted: false }), undefined);
  assert.deepEqual([unsent.deleted, unsent.dirty], [true, true]);
});

test('Pull : carte inconnue localement → ajoutée, non dirty', () => {
  const merged = mergePulled(undefined, remote({ id: 'nouvelle', deleted: false }), undefined);
  assert.equal(merged.id, 'nouvelle');
  assert.equal(merged.dirty, false);
});

// --- syncOnce ---

const response = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

async function setup() {
  const store = createStore(memoryBackend());
  await store.seedIfNeeded(async () => [
    { id: 'a', question: 'Qa', answer: 'Ra', theme: 'T' },
    { id: 'b', question: 'Qb', answer: 'Rb', theme: 'T' },
  ], NOW);
  await store.openSession({ token: 'tok', email: 'alice@example.com' });
  return store;
}

test('syncOnce : pousse les cartes dirty, applique le pull, avance le curseur', async () => {
  const store = await setup();
  const [a] = await store.allCards();
  const graded = applyGrade(a, GRADE_CORRECT, NOW);
  await store.saveCard(graded);
  let request;
  const fetchImpl = async (url, init) => {
    request = { url, init, body: JSON.parse(init.body) };
    const { dirty, ...pushed } = request.body.changes[0];
    return response(200, { cursor: 42, cards: [{ ...pushed, answer: 'Ra corrigée' }] });
  };
  assert.equal(await syncOnce(store, { token: 'tok', fetchImpl }), 1);
  assert.equal(request.url, 'api/sync');
  assert.equal(request.init.headers.Authorization, 'Bearer tok');
  assert.equal(request.init.headers['ngrok-skip-browser-warning'], '1');
  assert.equal(request.body.cursor, 0);
  assert.deepEqual(request.body.changes.map((c) => c.id), ['a']);
  assert.ok(!('dirty' in request.body.changes[0]));
  const after = (await store.allCards()).find((c) => c.id === 'a');
  assert.equal(after.dirty, false);
  assert.equal(after.answer, 'Ra corrigée');
  assert.equal(after.view_count, 1);
  assert.equal(await store.getCursor(), 42);
});

test('syncOnce : une note posée pendant l\'appel garde ses stats et reste dirty', async () => {
  const store = await setup();
  const [a] = await store.allCards();
  const first = applyGrade(a, GRADE_CORRECT, NOW);
  await store.saveCard(first);
  const fetchImpl = async (url, init) => {
    const { dirty, ...pushed } = JSON.parse(init.body).changes[0];
    // L'utilisateur note de nouveau la carte pendant que la requête est en vol.
    await store.saveCard(applyGrade(first, GRADE_CORRECT, NOW + 60_000));
    return response(200, { cursor: 7, cards: [{ ...pushed, question: 'Qa v2' }] });
  };
  await syncOnce(store, { token: 'tok', fetchImpl });
  const after = (await store.allCards()).find((c) => c.id === 'a');
  assert.equal(after.dirty, true);
  assert.equal(after.view_count, 2);
  assert.equal(after.updated_at, new Date(NOW + 60_000).toISOString());
  assert.equal(after.question, 'Qa v2');
});

test('syncOnce : 401 → AuthError, données locales intactes', async () => {
  const store = await setup();
  const [a] = await store.allCards();
  await store.saveCard(applyGrade(a, GRADE_CORRECT, NOW));
  const before = await store.allCards();
  await assert.rejects(syncOnce(store, { token: 'tok', fetchImpl: async () => response(401, {}) }), AuthError);
  assert.deepEqual(await store.allCards(), before);
  assert.equal(await store.getCursor(), null);
});

test('syncOnce : réseau absent ou 5xx → rien ne change', async () => {
  const store = await setup();
  const [a] = await store.allCards();
  await store.saveCard(applyGrade(a, GRADE_CORRECT, NOW));
  const before = await store.allCards();
  await assert.rejects(syncOnce(store, { token: 'tok', fetchImpl: async () => { throw new TypeError('Failed to fetch'); } }));
  await assert.rejects(syncOnce(store, { token: 'tok', fetchImpl: async () => response(503, {}) }));
  assert.deepEqual(await store.allCards(), before);
  assert.equal(await store.getCursor(), null);
});

test('syncOnce : sans session → aucun appel réseau, cartes dirty intactes', async () => {
  const store = createStore(memoryBackend());
  await store.seedIfNeeded(async () => [{ id: 'a', question: 'Q', answer: 'R', theme: 'T' }], NOW);
  const [a] = await store.allCards();
  await store.saveCard(applyGrade(a, GRADE_CORRECT, NOW));
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return response(200, { cursor: 1, cards: [] }); };
  assert.equal(await syncOnce(store, { token: undefined, fetchImpl }), 0);
  assert.equal(await syncOnce(store, { token: 'périmé', fetchImpl }), 0); // token sans session stockée
  assert.equal(calls, 0);
  assert.equal((await store.dirtyCards()).length, 1);
});

test('Session : connexion à un autre compte → cartes locales effacées ; même compte → conservées', async () => {
  const store = await setup();
  await store.setCursor(5);
  assert.equal(await store.openSession({ token: 't2', email: 'alice@example.com' }), false);
  assert.equal((await store.allCards()).length, 2);
  assert.equal(await store.getCursor(), 5);
  assert.equal(await store.openSession({ token: 't3', email: 'bob@example.com' }), true);
  assert.equal((await store.allCards()).length, 0);
  assert.equal(await store.getCursor(), null);
  assert.deepEqual(await store.getSession(), { token: 't3', email: 'bob@example.com' });
  await store.clearSession();
  assert.equal(await store.getSession(), null);
});

test('Première session après usage hors compte : cartes locales conservées', async () => {
  const store = createStore(memoryBackend());
  await store.seedIfNeeded(async () => [{ id: 'a', question: 'Q', answer: 'R', theme: 'T' }], NOW);
  assert.equal(await store.openSession({ token: 't', email: 'alice@example.com' }), false);
  assert.equal((await store.allCards()).length, 1);
});

test('syncOnce : session changée pendant l\'appel → aucune carte ni curseur écrits', async () => {
  const store = await setup();
  const before = await store.allCards();
  const fetchImpl = async () => {
    // Déconnexion puis connexion à un autre compte pendant que la requête est en vol.
    await store.clearSession();
    await store.openSession({ token: 'autre', email: 'bob@example.com' });
    await store.putCards(before);
    return response(200, { cursor: 99, cards: [{ ...remote({ id: 'alice-only' }) }] });
  };
  assert.equal(await syncOnce(store, { token: 'tok', fetchImpl }), 0);
  assert.deepEqual((await store.allCards()).map((c) => c.id).sort(), ['a', 'b']);
  assert.equal(await store.getCursor(), null);
});

test('syncOnce : les écritures passent par l\'exclusive fourni', async () => {
  const store = await setup();
  let inside = false;
  let calls = 0;
  const writes = [];
  for (const method of ['putCards', 'setCursor']) {
    const original = store[method];
    store[method] = (...args) => {
      writes.push({ method, inside });
      return original(...args);
    };
  }
  const exclusive = async (fn) => {
    calls += 1;
    inside = true;
    try {
      return await fn();
    } finally {
      inside = false;
    }
  };
  const fetchImpl = async () => response(200, { cursor: 3, cards: [remote({ id: 'x' }), remote({ id: 'y' })] });
  assert.equal(await syncOnce(store, { token: 'tok', fetchImpl, exclusive }), 2);
  assert.equal(calls, 1);
  assert.deepEqual(writes.map((w) => w.method).sort(), ['putCards', 'setCursor']);
  assert.ok(writes.every((w) => w.inside));
});
