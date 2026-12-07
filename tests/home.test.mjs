import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  isDue, dueCount, acquisition, percent, themeSummaries, chainPosition, sessionProgress,
  encouragement, ENCOURAGEMENTS,
} from '../docs/js/home.js';
import { prepareCard } from '../docs/js/store.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-09T10:00:00Z');

const card = (id, extra = {}) => ({
  ...prepareCard({ id, question: 'q', answer: 'a', theme: 'T' }, NOW),
  ...extra,
});
const dueIn = (ms) => new Date(NOW + ms).toISOString();

// --- Dues ---

test('isDue : échéance passée ou égale à maintenant, jamais une carte supprimée', () => {
  assert.equal(isDue(card('a', { next_due_at: dueIn(0) }), NOW), true);
  assert.equal(isDue(card('a', { next_due_at: dueIn(-DAY) }), NOW), true);
  assert.equal(isDue(card('a', { next_due_at: dueIn(1000) }), NOW), false);
  assert.equal(isDue(card('a', { next_due_at: null }), NOW), true);
  assert.equal(isDue(card('a', { next_due_at: dueIn(-DAY), deleted: true }), NOW), false);
});

test('dueCount : 12 dues tous sujets, limité au sujet demandé', () => {
  const cards = [
    ...Array.from({ length: 9 }, (_, i) => card(`p${i}`, { theme: 'Python' })),
    ...Array.from({ length: 3 }, (_, i) => card(`d${i}`, { theme: 'Django' })),
    card('later', { theme: 'Django', next_due_at: dueIn(DAY) }),
    card('gone', { theme: 'Django', deleted: true }),
  ];
  assert.equal(dueCount(cards, 'all', NOW), 12);
  assert.equal(dueCount(cards, 'Django', NOW), 3);
  assert.equal(dueCount(cards, 'Inconnu', NOW), 0);
});

// --- Acquisition ---

test('acquisition : intervalles 0, 6, 30 → (0 + 6/21 + 1) / 3 ≈ 43 %', () => {
  const cards = [card('a', { interval_days: 0 }), card('b', { interval_days: 6 }), card('c', { interval_days: 30 })];
  assert.ok(Math.abs(acquisition(cards) - (0 + 6 / 21 + 1) / 3) < 1e-9);
  assert.equal(percent(acquisition(cards)), 43);
});

test('acquisition : aucune carte → 0 %, cartes supprimées ignorées', () => {
  assert.equal(acquisition([]), 0);
  assert.equal(acquisition([card('a', { interval_days: 30, deleted: true })]), 0);
  assert.equal(acquisition([card('a', { interval_days: 21 }), card('b', { interval_days: 0, deleted: true })]), 1);
});

// --- Sujets ---

test('themeSummaries : nom, total, dues, acquisition, triés par nom ; sujet vidé absent', () => {
  const cards = [
    card('p1', { theme: 'Python', interval_days: 21, next_due_at: dueIn(DAY) }),
    card('p2', { theme: 'Python' }),
    card('d1', { theme: 'Django' }),
    card('g1', { theme: 'Git', deleted: true }),
  ];
  assert.deepEqual(themeSummaries(cards, NOW), [
    { theme: 'Django', total: 1, due: 1, acquisition: 0 },
    { theme: 'Python', total: 2, due: 1, acquisition: 0.5 },
  ]);
});

// --- Chaînes ---

test('chainPosition : chaîne A→B→C, carte B → étape 2 / 3', () => {
  const cards = [card('A', { next_card_id: 'B' }), card('B', { next_card_id: 'C' }), card('C')];
  assert.deepEqual(chainPosition(cards, cards[1]), { index: 2, total: 3 });
  assert.deepEqual(chainPosition(cards, cards[0]), { index: 1, total: 3 });
  assert.deepEqual(chainPosition(cards, cards[2]), { index: 3, total: 3 });
});

test('chainPosition : carte isolée → null ; maillon supprimé ignoré', () => {
  assert.equal(chainPosition([card('A')], card('A')), null);
  const cards = [card('A', { next_card_id: 'B', deleted: true }), card('B', { next_card_id: 'C' }), card('C')];
  assert.deepEqual(chainPosition(cards, cards[1]), { index: 1, total: 2 });
});

test('chainPosition : boucle de next_card_id → pas de boucle infinie', () => {
  const cards = [card('A', { next_card_id: 'B' }), card('B', { next_card_id: 'C' }), card('C', { next_card_id: 'A' })];
  const pos = chainPosition(cards, cards[1]);
  assert.equal(pos.total, 3);
  assert.ok(pos.index >= 1 && pos.index <= 3);
  const self = [card('S', { next_card_id: 'S' })];
  assert.equal(chainPosition(self, self[0]), null);
});

// --- Session ---

test('sessionProgress : segments, carte en cours, faites bornées', () => {
  assert.deepEqual(sessionProgress(12, 12), { total: 12, done: 0, bonus: false, current: 1, continuous: false });
  assert.deepEqual(sessionProgress(12, 5), { total: 12, done: 7, bonus: false, current: 8, continuous: false });
  // Une synchro ramène plus de dues qu'au lancement : faites bornées à 0.
  assert.equal(sessionProgress(3, 7).done, 0);
});

test('sessionProgress : plus de 30 dues → barre continue', () => {
  assert.equal(sessionProgress(45, 45).continuous, true);
  assert.equal(sessionProgress(30, 30).continuous, false);
});

test('sessionProgress : plus de due → bonus, barre pleine ; rien de dû → bonus direct', () => {
  assert.deepEqual(sessionProgress(12, 0), { total: 12, done: 12, bonus: true, current: null, continuous: false });
  assert.equal(sessionProgress(0, 0).bonus, true);
  assert.equal(sessionProgress(0, 0).continuous, true);
});

test('encouragement : toujours un message de la liste, différent du précédent', () => {
  let prev = null;
  for (let i = 0; i < 50; i += 1) {
    const msg = encouragement(prev);
    assert.ok(ENCOURAGEMENTS.includes(msg));
    assert.notEqual(msg, prev);
    prev = msg;
  }
  // Même avec un tirage extrême.
  assert.notEqual(encouragement(ENCOURAGEMENTS.at(-1), () => 0.9999999), ENCOURAGEMENTS.at(-1));
  assert.notEqual(encouragement(ENCOURAGEMENTS[0], () => 0), ENCOURAGEMENTS[0]);
});
