import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseFile, makeBackup, mergeImport } from '../docs/js/data.js';
import { createStore, memoryBackend, prepareCard } from '../docs/js/store.js';
import { applyGrade, GRADE_CORRECT } from '../docs/js/sm2.js';
import { versions } from '../tools/version.mjs';

const NOW = Date.parse('2026-12-07T10:00:00Z');
const raw = (extra = {}) => ({ id: 'a', question: 'q', answer: 'r', theme: 'T', ...extra });
const list = (...cards) => JSON.stringify(cards);

test('Sauvegarde puis restauration : cartes et stats identiques', async () => {
  const cards = [applyGrade(prepareCard(raw(), NOW), GRADE_CORRECT, NOW), { ...prepareCard(raw({ id: 'b' }), NOW), deleted: true }];
  const parsed = parseFile(makeBackup(cards, NOW));
  assert.equal(parsed.kind, 'backup');
  assert.deepEqual(parsed.cards, cards.map((c) => ({ ...parsed.cards[0], ...c })));
  const store = createStore(memoryBackend());
  await store.saveCard(prepareCard(raw({ id: 'ancienne' }), NOW));
  await store.replaceCards(parsed.cards);
  assert.deepEqual((await store.allCards()).map((c) => c.id), ['a', 'b']);
});

test('Fichiers invalides : refusés avec un message', () => {
  const bad = (text, re) => assert.throws(() => parseFile(text), re);
  bad('{', /JSON valide/);
  bad('{}', /liste de cartes/);
  bad('[]', /aucune carte/);
  bad(list(raw({ answer: ' ' })), /Carte 1 : « answer »/);
  bad(list(raw(), null), /Carte 2/);
  bad(list(raw(), raw()), /même id/);
  bad(list(raw({ type: 'autre' })), /type/);
  bad(JSON.stringify({ app: 'flashcards', version: 1, cards: [] }), /aucune carte/);
  bad(JSON.stringify({ app: 'flashcards', version: 2, cards: [raw()] }), /Version/);
  bad(JSON.stringify({ app: 'flashcards', version: 1, cards: [raw()] }), /view_count/);
});

test('BOM Windows accepté', () => assert.equal(parseFile(`﻿${list(raw())}`).kind, 'cards'));

test('Import : met à jour le contenu, garde stats et chaînage, respecte les suppressions', () => {
  const known = { ...applyGrade(prepareCard(raw(), NOW), GRADE_CORRECT, NOW), next_card_id: 'z' };
  const gone = { ...prepareCard(raw({ id: 'b' }), NOW), deleted: true };
  const r = mergeImport([known, gone], [raw({ answer: 'neuf' }), raw({ id: 'b', answer: 'x' }), raw({ id: 'c', question: 'q2' })], { now: NOW });
  assert.deepEqual([r.added, r.updated, r.ignored], [1, 1, 1]);
  const a = r.cards.find((c) => c.id === 'a');
  assert.deepEqual([a.answer, a.repetitions, a.next_card_id], ['neuf', 1, 'z']);
});

test('Import sans id deux fois : aucun doublon', () => {
  const { id, ...noId } = raw();
  const first = mergeImport([], [noId, noId], { now: NOW });
  assert.deepEqual([first.added, first.ignored], [1, 1]);
  assert.equal(mergeImport(first.cards, [noId]).ignored, 1);
});

test('Version à jour dans sw.js (sinon : npm run release)', () => {
  const { written, expected } = versions();
  assert.equal(written, expected);
});

test("Aucun appel à un autre site dans le code de l'app", () => {
  for (const f of ['index.html', 'css/app.css', 'js/app.js', 'js/data.js', 'js/store.js', 'js/home.js', 'js/sm2.js', 'js/content.js']) {
    assert.doesNotMatch(readFileSync(new URL(`../docs/${f}`, import.meta.url), 'utf8'), /https?:\/\//, f);
  }
});
