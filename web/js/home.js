// Accueil et session de révision : calculs purs (navigateur et Node).

import { cardsForMode } from './sm2.js';

/** Intervalle (en jours) à partir duquel une carte compte comme acquise à 100 %. */
export const ACQUIRED_DAYS = 21;
/** Au-delà de ce nombre de cartes, la progression passe des segments à une barre continue. */
export const MAX_SEGMENTS = 30;

const live = (cards) => cards.filter((c) => !c.deleted);

/** Une carte est due si elle n'est pas supprimée et que `next_due_at` est passé (ou absent). */
export function isDue(card, now = Date.now()) {
  return !card.deleted && (Date.parse(card.next_due_at) || 0) <= now;
}

/** Nombre de cartes dues pour un périmètre : « all » ou un thème. */
export function dueCount(cards, theme = 'all', now = Date.now()) {
  return cardsForMode(cards, theme).filter((c) => isDue(c, now)).length;
}

/** Taux d'acquisition entre 0 et 1 : moyenne de min(intervalle / 21 j, 1) sur les cartes non supprimées. */
export function acquisition(cards) {
  const pool = live(cards);
  if (pool.length === 0) return 0;
  const sum = pool.reduce((s, c) => s + Math.min(Math.max(c.interval_days ?? 0, 0) / ACQUIRED_DAYS, 1), 0);
  return sum / pool.length;
}

/** Pourcentage entier affichable (0-100). */
export const percent = (ratio) => Math.round(ratio * 100);

/** Un résumé par sujet ayant au moins une carte non supprimée, trié par nom. */
export function themeSummaries(cards, now = Date.now()) {
  const byTheme = new Map();
  for (const c of live(cards)) {
    if (!byTheme.has(c.theme)) byTheme.set(c.theme, []);
    byTheme.get(c.theme).push(c);
  }
  return [...byTheme.entries()]
    .map(([theme, list]) => ({
      theme,
      total: list.length,
      due: list.filter((c) => isDue(c, now)).length,
      acquisition: acquisition(list),
    }))
    .sort((a, b) => String(a.theme).localeCompare(String(b.theme), 'fr'));
}

/**
 * Position d'une carte dans sa chaîne `next_card_id` : `{ index, total }` (index à partir de 1),
 * ou null si la carte n'est pas chaînée. Les cartes supprimées sont ignorées ; une boucle s'arrête
 * dès qu'une carte est revue.
 */
export function chainPosition(cards, card) {
  if (!card) return null;
  const pool = live(cards);
  const byId = new Map(pool.map((c) => [c.id, c]));
  const seen = new Set([card.id]);
  const before = [];
  let cur = card;
  for (;;) {
    const prev = pool.find((c) => c.next_card_id === cur.id && !seen.has(c.id));
    if (!prev) break;
    seen.add(prev.id);
    before.unshift(prev);
    cur = prev;
  }
  let after = 0;
  cur = card;
  for (;;) {
    const next = cur.next_card_id ? byId.get(cur.next_card_id) : null;
    if (!next || seen.has(next.id)) break;
    seen.add(next.id);
    after += 1;
    cur = next;
  }
  const total = before.length + 1 + after;
  return total > 1 ? { index: before.length + 1, total } : null;
}

/**
 * Progression d'une session : `total` = dues au lancement, `dueLeft` = dues restantes.
 * Faites bornées à [0, total] (synchro ou suppression peuvent changer le compte) ;
 * bonus dès qu'il ne reste plus de due.
 */
export function sessionProgress(total, dueLeft) {
  const n = Math.max(0, total);
  const done = Math.min(n, Math.max(0, n - dueLeft));
  const bonus = dueLeft <= 0;
  return {
    total: n,
    done: bonus ? n : done,
    bonus,
    current: bonus ? null : Math.min(done + 1, n),
    continuous: n > MAX_SEGMENTS || n === 0,
  };
}

export const ENCOURAGEMENTS = [
  'Joli, tu prends de l\'avance.',
  'Chaque carte en plus ancre un peu mieux.',
  'Tu es lancé, continue comme ça.',
  'Rien d\'obligatoire, tout du bonus.',
  'Belle régularité.',
  'Ta mémoire te remerciera.',
  'Encore une pour la route ?',
  'Le feu couve, entretiens-le.',
];

/** Un mot d'encouragement différent du précédent. */
export function encouragement(prev = null, random = Math.random) {
  const choices = ENCOURAGEMENTS.filter((m) => m !== prev);
  return choices[Math.min(choices.length - 1, Math.floor(random() * choices.length))];
}
