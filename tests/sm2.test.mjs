import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { applyGrade, pickNext, nextAfter, GRADE_CORRECT, GRADE_WRONG, MIN_EASE } from '../web/js/sm2.js';
import { createStore, memoryBackend, prepareCard } from '../web/js/store.js';
import { splitContent } from '../web/js/content.js';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-05T10:00:00Z');
const demo = JSON.parse(readFileSync(join(WEB, 'data', 'demo-cards.json'), 'utf8'));

const card = (id, dueOffsetMs, extra = {}) => ({
  ...prepareCard({ id, question: 'q', answer: 'a', theme: 'T' }, NOW),
  next_due_at: new Date(NOW + dueOffsetMs).toISOString(),
  ...extra,
});

// --- SM-2 ---

test('SM-2 note 4 : intervalles 1 j, 6 j, puis intervalle × EF', () => {
  let c = card('a', 0);
  c = applyGrade(c, GRADE_CORRECT, NOW);
  assert.equal(c.interval_days, 1);
  assert.equal(c.repetitions, 1);
  c = applyGrade(c, GRADE_CORRECT, NOW + DAY);
  assert.equal(c.interval_days, 6);
  c = applyGrade(c, GRADE_CORRECT, NOW + 7 * DAY);
  assert.equal(c.interval_days, Math.round(6 * 2.5));
  assert.equal(c.ease_factor, 2.5); // note 4 : EF inchangé
  assert.equal(c.next_due_at, new Date(NOW + 22 * DAY).toISOString());
  assert.equal(c.view_count, 3);
  assert.equal(c.correct_count, 3);
  assert.equal(c.dirty, true);
});

test('SM-2 note 1 : répétitions 0, intervalle 1 j, EF baisse sans passer sous 1.3', () => {
  let c = card('a', 0, { repetitions: 4, interval_days: 30, ease_factor: 2.5 });
  c = applyGrade(c, GRADE_WRONG, NOW);
  assert.equal(c.repetitions, 0);
  assert.equal(c.interval_days, 1);
  assert.ok(c.ease_factor < 2.5);
  assert.equal(c.correct_count, 0);
  assert.equal(c.last_seen_at, new Date(NOW).toISOString());
  for (let i = 0; i < 10; i++) c = applyGrade(c, GRADE_WRONG, NOW);
  assert.equal(c.ease_factor, MIN_EASE);
});

test('Révision anticipée juste : planification inchangée, seules les stats bougent', () => {
  const before = card('a', 3 * DAY, { repetitions: 2, interval_days: 6, ease_factor: 2.4, view_count: 2, correct_count: 2 });
  const c = applyGrade(before, GRADE_CORRECT, NOW);
  assert.equal(c.interval_days, 6);
  assert.equal(c.repetitions, 2);
  assert.equal(c.ease_factor, 2.4);
  assert.equal(c.next_due_at, before.next_due_at);
  assert.equal(c.view_count, 3);
  assert.equal(c.correct_count, 3);
  assert.equal(c.last_seen_at, new Date(NOW).toISOString());
  assert.equal(c.dirty, true);
});

test('Révision anticipée fausse : comme SM-2 note 1', () => {
  const c = applyGrade(card('a', 3 * DAY, { repetitions: 2, interval_days: 6 }), GRADE_WRONG, NOW);
  assert.equal(c.repetitions, 0);
  assert.equal(c.interval_days, 1);
  assert.ok(c.ease_factor < 2.5);
  assert.equal(c.next_due_at, new Date(NOW + DAY).toISOString());
});

test('Session continue sans carte due : les intervalles ne gonflent pas', () => {
  let c = applyGrade(card('a', 0), GRADE_CORRECT, NOW); // à échéance : 1 j
  for (let i = 1; i <= 5; i++) c = applyGrade(c, GRADE_CORRECT, NOW + i * 60_000);
  assert.equal(c.interval_days, 1);
  assert.equal(c.repetitions, 1);
});

// --- Choix de la prochaine carte ---

test('pickNext : la due la plus en retard passe en premier', () => {
  const cards = [card('futur', DAY), card('retard', -2 * DAY), card('du', -DAY)];
  assert.equal(pickNext(cards, 'all', NOW).id, 'retard');
});

test('Aucune carte due : la plus proche de l\'échéance est présentée', () => {
  const cards = [card('loin', 5 * DAY), card('proche', DAY)];
  assert.equal(pickNext(cards, 'all', NOW).id, 'proche');
});

test('pickNext évite de remontrer la dernière carte si une autre existe', () => {
  const cards = [card('a', -DAY), card('b', DAY)];
  assert.equal(pickNext(cards, 'all', NOW, 'a').id, 'b');
  assert.equal(pickNext([card('a', -DAY)], 'all', NOW, 'a').id, 'a');
});

test('Mode focus : seules les cartes du thème sont proposées', () => {
  const cards = [card('a', -DAY, { theme: 'X' }), card('b', 0, { theme: 'Y' })];
  assert.equal(pickNext(cards, 'Y', NOW).id, 'b');
});

test('Thème sans carte (toutes supprimées) : rien à présenter', () => {
  const cards = [card('a', 0, { deleted: true }), card('b', 0, { theme: 'Autre' })];
  assert.equal(pickNext(cards, 'T', NOW), null);
});

test('Chaînage : après évaluation, la carte ciblée par next_card_id suit', () => {
  const cards = [card('a', -DAY, { next_card_id: 'c' }), card('b', -2 * DAY), card('c', 10 * DAY)];
  assert.equal(nextAfter(cards, cards[0], 'all', NOW).id, 'c');
  const sansCible = [card('a', -DAY, { next_card_id: 'c' }), card('b', -2 * DAY), card('c', 0, { deleted: true })];
  assert.equal(nextAfter(sansCible, sansCible[0], 'all', NOW).id, 'b');
});

test("Chaînage en mode focus : une cible d'un autre thème est ignorée", () => {
  const cards = [card('a', -DAY, { theme: 'X', next_card_id: 'c' }), card('b', 0, { theme: 'X' }), card('c', -2 * DAY, { theme: 'Y' })];
  assert.equal(nextAfter(cards, cards[0], 'X', NOW).id, 'b');
});

// --- Stockage ---

test('Premier lancement : cartes de démo injectées et une carte est présentée', async () => {
  const store = createStore(memoryBackend());
  assert.equal(await store.seedIfNeeded(async () => demo, NOW), true);
  const cards = await store.allCards();
  assert.equal(cards.length, demo.length);
  assert.ok(cards.every((c) => c.next_due_at === new Date(NOW).toISOString() && c.ease_factor === 2.5));
  assert.ok(pickNext(cards, 'all', NOW));
});

test('Relance : pas de réinjection, état conservé', async () => {
  const store = createStore(memoryBackend());
  await store.seedIfNeeded(async () => demo, NOW);
  const [first] = await store.allCards();
  await store.saveCard(applyGrade(first, GRADE_CORRECT, NOW));
  await store.setMode('Django');
  assert.equal(await store.seedIfNeeded(async () => demo, NOW + DAY), false);
  const after = (await store.allCards()).find((c) => c.id === first.id);
  assert.equal(after.view_count, 1);
  assert.equal(await store.getMode(), 'Django');
});

test('Suppression : deleted=true, marquée dirty, exclue de la révision', async () => {
  const store = createStore(memoryBackend());
  await store.seedIfNeeded(async () => [{ id: 'x', question: 'q', answer: 'a', theme: 'T' }], NOW);
  const [c] = await store.allCards();
  await store.deleteCard(c, NOW);
  const cards = await store.allCards();
  assert.equal(cards[0].deleted, true);
  assert.equal(cards[0].dirty, true);
  assert.equal(pickNext(cards, 'all', NOW), null);
});

test('Mode par défaut : « all »', async () => {
  assert.equal(await createStore(memoryBackend()).getMode(), 'all');
});

// --- Contenu ---

test('splitContent : réponse de carte code = code, blocs ``` extraits', () => {
  assert.deepEqual(splitContent('x = 1', { type: 'code', isAnswer: true }), [{ kind: 'code', value: 'x = 1' }]);
  assert.deepEqual(splitContent('x = 1', { type: 'code' }), [{ kind: 'text', value: 'x = 1' }]);
  assert.deepEqual(splitContent('Que fait :\n```python\nprint(1)\n```'), [
    { kind: 'text', value: 'Que fait :' },
    { kind: 'code', value: 'print(1)' },
  ]);
});

test('splitContent : balises de langue variées et fins de ligne CRLF', () => {
  assert.deepEqual(splitContent('```python3\nx = 1\n```'), [{ kind: 'code', value: 'x = 1' }]);
  assert.deepEqual(splitContent('```c++ \nint x;\n```'), [{ kind: 'code', value: 'int x;' }]);
  assert.deepEqual(splitContent('Voir :\r\n```python\r\nx = 1\r\n```'), [
    { kind: 'text', value: 'Voir :' },
    { kind: 'code', value: 'x = 1' },
  ]);
});

// --- Hors-ligne ---

test('Hors-ligne : tout fichier de l\'app shell existe et chaque module JS est mis en cache', () => {
  const sw = readFileSync(join(WEB, 'sw.js'), 'utf8');
  const shell = [...sw.match(/const APP_SHELL = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  for (const path of shell.filter((p) => p !== './')) {
    assert.ok(existsSync(join(WEB, path)), `fichier manquant : ${path}`);
  }
  const html = readFileSync(join(WEB, 'index.html'), 'utf8');
  const refs = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
  const jsFiles = readdirSync(join(WEB, 'js')).filter((f) => f.endsWith('.js'));
  assert.ok(jsFiles.includes('home.js'));
  const jsImports = jsFiles.flatMap((f) =>
    [...readFileSync(join(WEB, 'js', f), 'utf8').matchAll(/from '\.\/([^']+)'/g)].map((m) => `js/${m[1]}`),
  );
  for (const ref of [...refs, ...jsImports]) assert.ok(shell.includes(ref), `absent du cache : ${ref}`);
  const css = readFileSync(join(WEB, 'css', 'app.css'), 'utf8');
  const cssRefs = [...css.matchAll(/url\(\s*["']?\.\.\/([^"')]+)["']?\s*\)/g)].map((m) => m[1]);
  assert.ok(cssRefs.length >= 6, 'polices attendues dans app.css');
  for (const ref of cssRefs) assert.ok(shell.includes(ref), `absent du cache : ${ref}`);
});

test('Cartes de démo : 3 thèmes, des cartes code, une chaîne valide', () => {
  const ids = new Set(demo.map((c) => c.id));
  assert.equal(new Set(demo.map((c) => c.theme)).size, 3);
  assert.ok(demo.some((c) => c.type === 'code'));
  const chained = demo.filter((c) => c.next_card_id);
  assert.ok(chained.length > 0);
  assert.ok(chained.every((c) => ids.has(c.next_card_id)));
});
