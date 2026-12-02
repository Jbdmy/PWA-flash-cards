// Client de l'API : comptes et synchro des cartes (CAP-9). Push puis pull, en un seul appel.
// `mergePulled` est pur (testé sous Node) ; `syncOnce` ne dépend que du store et de `fetch`.

const CONTENT_FIELDS = ['question', 'answer', 'theme', 'type', 'next_card_id'];
const STATS_FIELDS = [
  'view_count', 'correct_count', 'last_seen_at', 'next_due_at', 'ease_factor', 'interval_days', 'repetitions',
];

/** Session refusée par le serveur (token inconnu ou révoqué). */
export class AuthError extends Error {
  constructor() {
    super('Session invalide');
    this.name = 'AuthError';
  }
}

/** POST JSON vers `api/<path>`. L'en-tête ngrok évite sa page d'avertissement (offre gratuite). */
export function api(path, { token, body, fetchImpl = fetch } = {}) {
  const headers = { 'Content-Type': 'application/json', 'ngrok-skip-browser-warning': '1' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetchImpl(`api/${path}`, { method: 'POST', headers, body: JSON.stringify(body ?? {}), cache: 'no-store' });
}

const pick = (obj, fields) => Object.fromEntries(fields.filter((f) => f in obj).map((f) => [f, obj[f]]));

/**
 * Fusionne une carte reçue au pull avec la carte locale.
 * - contenu : toujours celui du serveur ;
 * - stats : celles du serveur et `dirty` levé, seulement si la carte n'a pas changé localement
 *   depuis l'envoi (`updated_at` identique à celui envoyé, ou carte non `dirty`) ;
 * - `deleted` : OU logique.
 * @param {object|undefined} local carte locale (absente si inconnue)
 * @param {object} remote carte du serveur
 * @param {string|undefined} sentUpdatedAt `updated_at` de la carte au moment de l'envoi
 */
export function mergePulled(local, remote, sentUpdatedAt) {
  if (!local) return { ...remote, deleted: Boolean(remote.deleted), dirty: false };
  const deleted = Boolean(local.deleted || remote.deleted);
  const merged = { ...local, ...pick(remote, CONTENT_FIELDS), deleted };
  const unchanged = !local.dirty || (sentUpdatedAt !== undefined && local.updated_at === sentUpdatedAt);
  if (!unchanged) return merged; // modifiée pendant l'appel : stats locales gardées, reste dirty
  return {
    ...merged,
    ...pick(remote, STATS_FIELDS),
    updated_at: remote.updated_at,
    // Une suppression locale que le serveur ne connaît pas encore doit repartir.
    dirty: deleted && !remote.deleted,
  };
}

const forServer = ({ dirty, ...card }) => card;

/**
 * Une synchro : pousse les cartes `dirty`, puis applique le pull. Une carte jamais modifiée
 * localement n'a rien à apprendre au serveur (au pire, une carte de démo aux stats vierges, injectée
 * récemment) : la pousser écraserait les vraies stats venues d'un autre appareil.
 * `exclusive(fn)` sérialise l'écriture avec les autres écritures de l'app.
 * Lève `AuthError` sur 401 ; toute autre erreur (réseau, 5xx) laisse les données intactes.
 * @returns {Promise<number>} nombre de cartes reçues
 */
export async function syncOnce(store, { token, fetchImpl = fetch, exclusive = (fn) => fn() }) {
  // Sans session, la PWA marche comme au lot 1 : aucun appel réseau à l'API.
  if (!token || !(await store.getSession())) return 0;
  const cursor = await store.getCursor();
  const changes = await store.dirtyCards();
  const sent = new Map(changes.map((c) => [c.id, c.updated_at]));

  const res = await api('sync', { token, body: { cursor: cursor ?? 0, changes: changes.map(forServer) }, fetchImpl });
  if (res.status === 401) throw new AuthError();
  if (!res.ok) throw new Error(`Synchro refusée (${res.status})`);
  const data = await res.json();

  return exclusive(async () => {
    // Session changée pendant l'appel (déconnexion, autre compte) : la réponse ne la concerne plus.
    if ((await store.getSession())?.token !== token) return 0;
    // Relu ici : une note posée pendant l'appel doit être vue par la fusion.
    const local = new Map((await store.allCards()).map((c) => [c.id, c]));
    const merged = data.cards.map((remote) => mergePulled(local.get(remote.id), remote, sent.get(remote.id)));
    if (merged.length) await store.putCards(merged);
    await store.setCursor(data.cursor); // après les cartes : une coupure entre les deux ne perd rien
    return merged.length;
  });
}
