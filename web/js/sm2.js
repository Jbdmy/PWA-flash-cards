// Répétition espacée SM-2 + choix de la prochaine carte. Logique pure (navigateur et Node).

export const GRADE_CORRECT = 4; // swipe droite
export const GRADE_WRONG = 1; // swipe gauche
export const MIN_EASE = 1.3;
export const DEFAULT_EASE = 2.5;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Applique une note SM-2 (0-5) et renvoie une nouvelle carte (stats + planification).
 * Révision anticipée (avant `next_due_at`) réussie = entraînement libre : planification inchangée.
 */
export function applyGrade(card, grade, now = Date.now()) {
  const iso = new Date(now).toISOString();
  const early = now < (Date.parse(card.next_due_at) || 0);
  if (early && grade >= 3) {
    return {
      ...card,
      view_count: (card.view_count ?? 0) + 1,
      correct_count: (card.correct_count ?? 0) + 1,
      last_seen_at: iso,
      updated_at: iso,
      dirty: true,
    };
  }

  const ease = card.ease_factor ?? DEFAULT_EASE;
  const reps = card.repetitions ?? 0;
  const prevInterval = card.interval_days ?? 0;

  let repetitions;
  let interval;
  if (grade >= 3) {
    interval = reps === 0 ? 1 : reps === 1 ? 6 : Math.round(prevInterval * ease);
    repetitions = reps + 1;
  } else {
    interval = 1;
    repetitions = 0;
  }
  const q = 5 - grade;
  const ease_factor = Math.max(MIN_EASE, ease + (0.1 - q * (0.08 + q * 0.02)));

  return {
    ...card,
    ease_factor: Math.round(ease_factor * 1000) / 1000,
    interval_days: interval,
    repetitions,
    view_count: (card.view_count ?? 0) + 1,
    correct_count: (card.correct_count ?? 0) + (grade >= 3 ? 1 : 0),
    last_seen_at: iso,
    next_due_at: new Date(now + interval * DAY_MS).toISOString(),
    updated_at: iso,
    dirty: true,
  };
}

/** Cartes révisables pour un mode : non supprimées, filtrées par thème sauf « all ». */
export function cardsForMode(cards, theme) {
  return cards.filter((c) => !c.deleted && (theme === 'all' || c.theme === theme));
}

const dueTime = (c) => Date.parse(c.next_due_at) || 0;

/**
 * Prochaine carte : la due la plus en retard ; sinon la plus proche de l'échéance.
 * Évite de remontrer `lastId` tant qu'une autre carte est disponible.
 */
export function pickNext(cards, theme, now = Date.now(), lastId = null) {
  let pool = cardsForMode(cards, theme);
  if (pool.length === 0) return null;
  if (pool.length > 1 && lastId) pool = pool.filter((c) => c.id !== lastId);
  const sorted = [...pool].sort((a, b) => dueTime(a) - dueTime(b));
  // Triées par échéance croissante : la première est soit la plus en retard, soit la plus proche.
  return sorted[0];
}

/** Après une évaluation : suit `next_card_id` si la cible est révisable dans ce mode, sinon pickNext. */
export function nextAfter(cards, graded, theme, now = Date.now()) {
  if (graded.next_card_id) {
    const target = cardsForMode(cards, theme).find((c) => c.id === graded.next_card_id);
    if (target) return target;
  }
  return pickNext(cards, theme, now, graded.id);
}
