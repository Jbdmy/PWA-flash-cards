import { applyGrade, pickNext, nextAfter, GRADE_CORRECT, GRADE_WRONG } from './sm2.js';
import { createStore, openIdbBackend } from './store.js';
import {
  splitContent, splitInline, isCommentOnly, uncomment, splitHighlightedLines, indentGuides,
} from './content.js';
import { api, syncOnce, AuthError } from './sync.js';
import {
  dueCount, acquisition, percent, themeSummaries, chainPosition, sessionProgress, encouragement,
} from './home.js';

const $ = (id) => document.getElementById(id);
const el = {
  home: $('home'), homeError: $('home-error'), start: $('start'), acqValue: $('acq-value'), acqBar: $('acq-bar'),
  themes: $('themes'), noCards: $('no-cards'),
  review: $('review'), close: $('close'), progress: $('progress'), bonus: $('bonus'),
  empty: $('empty'), card: $('card'), theme: $('card-theme'), type: $('card-type'), steps: $('steps'),
  question: $('question'), typed: $('typed'), answerBox: $('answer-box'), answer: $('answer'),
  stamp: $('stamp'), del: $('delete'), actions: $('actions'), reveal: $('reveal'), grades: $('grades'),
  wrong: $('wrong'), right: $('right'),
  accountBtn: $('account-btn'), account: $('account'), authForm: $('auth-form'), email: $('email'),
  password: $('password'), authError: $('auth-error'), signedIn: $('signed-in'),
  accountEmail: $('account-email'), syncStatus: $('sync-status'), logout: $('logout'),
};

let store;
let cards = [];
let view = 'home'; // home | review
let run = null; // session de révision : { theme, total, bonus, bonusCount, message }
let current = null;
let revealed = false;
let busy = false;
let session = null; // { token, email } ou null : sans session, aucun appel réseau à l'API

const LONG_QUESTION = 80; // caractères de texte au-delà desquels la question passe en 28 px
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// Toute écriture de cartes (note, suppression, fusion du pull) passe par ce verrou :
// `cards` en mémoire reste ainsi aligné sur la base au moment d'écrire.
let lock = Promise.resolve();
function exclusive(fn) {
  const task = lock.then(fn);
  lock = task.catch(() => {});
  return task;
}

const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;

// --- Rendu du contenu ---

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const normalize = (s) => s.replace(/\r\n?/g, '\n');

function highlight(code) {
  return window.hljs
    ? window.hljs.highlight(code, { language: 'python', ignoreIllegals: true }).value
    : escapeHtml(code);
}

/** Paragraphe dont les retours à la ligne deviennent des <br> et les `code en ligne` des <code>. */
function textBlock(className, value) {
  const p = document.createElement('p');
  p.className = className;
  normalize(value).split('\n').forEach((line, i) => {
    if (i) p.append(document.createElement('br'));
    for (const seg of splitInline(line)) {
      if (seg.kind === 'inline') {
        const code = document.createElement('code');
        code.className = 'inline-code';
        code.textContent = seg.value;
        p.append(code);
      } else {
        p.append(seg.value);
      }
    }
  });
  return p;
}

/**
 * Bloc de code façon éditeur : onglet avec nom de fichier, gouttière de numéros figée à gauche,
 * guides d'indentation ; les lignes longues défilent horizontalement (pas de retour à la ligne).
 */
function codeBlock(value, file = 'main.py') {
  const lines = splitHighlightedLines(highlight(normalize(value)));
  const win = document.createElement('figure');
  win.className = 'code-window';

  const bar = document.createElement('figcaption');
  bar.className = 'code-bar';
  const dots = document.createElement('span');
  dots.className = 'code-dots';
  dots.setAttribute('aria-hidden', 'true');
  dots.append(...[0, 1, 2].map(() => document.createElement('i')));
  const tab = document.createElement('span');
  tab.className = 'code-tab';
  tab.textContent = file;
  bar.append(dots, tab);

  const scroll = document.createElement('div');
  scroll.className = 'code-scroll';
  const pre = document.createElement('pre');
  pre.className = 'code-block';
  const code = document.createElement('code');
  code.className = 'hljs';
  lines.forEach((html, i) => {
    const row = document.createElement('span');
    row.className = 'code-row';
    const n = document.createElement('span');
    n.className = 'ln';
    n.setAttribute('aria-hidden', 'true');
    n.textContent = i + 1;
    const text = document.createElement('span');
    text.className = 'lc';
    text.innerHTML = indentGuides(html) || ' ';
    row.append(n, text);
    code.append(row);
  });
  pre.append(code);
  scroll.append(pre);
  win.append(bar, scroll);
  return win;
}

const BIG_CODE_MAX = 28; // au-delà, une réponse d'une ligne passe en bloc de code normal

/** Réponse de code d'une seule ligne courte : JetBrains Mono 22 px. */
function codeLine(value) {
  const p = document.createElement('p');
  p.className = 'code-line';
  const code = document.createElement('code');
  code.className = 'hljs';
  code.innerHTML = highlight(value);
  p.append(code);
  return p;
}

function renderQuestion(card) {
  const segs = splitContent(card.question, { type: card.type });
  const textLength = segs.filter((s) => s.kind === 'text').reduce((n, s) => n + s.value.length, 0);
  el.question.classList.toggle('long', textLength > LONG_QUESTION);
  el.question.replaceChildren(
    ...segs.map((s) => (s.kind === 'code' ? codeBlock(s.value, s.file) : textBlock('q-text', s.value))),
  );
}

function renderAnswer(card) {
  const segs = splitContent(card.answer, { type: card.type, isAnswer: true });
  if (card.type === 'code') {
    // Une réponse faite uniquement de commentaires `# …` se lit comme du texte.
    const codeSegs = segs.filter((s) => s.kind === 'code');
    if (codeSegs.length > 0 && codeSegs.every((s) => isCommentOnly(s.value))) {
      el.answer.replaceChildren(...segs.map((s) =>
        textBlock(s.kind === 'code' ? 'a-text' : 'comment', s.kind === 'code' ? uncomment(s.value) : s.value)));
      return;
    }
    // Le code d'abord, puis le texte autour comme commentaire.
    const code = codeSegs.map((s) => {
      const src = normalize(s.value);
      return !src.includes('\n') && src.length <= BIG_CODE_MAX ? codeLine(src) : codeBlock(src, s.file ?? 'reponse.py');
    });
    const comments = segs.filter((s) => s.kind === 'text').map((s) => textBlock('comment', s.value));
    el.answer.replaceChildren(...code, ...comments);
  } else {
    el.answer.replaceChildren(
      ...segs.map((s) => (s.kind === 'code' ? codeBlock(s.value, s.file ?? 'reponse.py') : textBlock('a-text', s.value))),
    );
  }
}

function renderSteps(card) {
  const pos = chainPosition(cards, card);
  el.steps.hidden = !pos;
  if (!pos) return el.steps.replaceChildren();
  el.steps.setAttribute('aria-label', `Étape ${pos.index} sur ${pos.total}`);
  el.steps.setAttribute('role', 'img');
  const label = document.createElement('span');
  label.className = 'steps-label';
  label.textContent = `Étape ${pos.index} / ${pos.total}`;
  const dots = Array.from({ length: pos.total }, (_, i) => {
    const d = document.createElement('span');
    d.className = `step${i + 1 < pos.index ? ' done' : i + 1 === pos.index ? ' current' : ''}`;
    d.textContent = i + 1;
    return d;
  });
  el.steps.replaceChildren(label, ...dots);
}

// --- Accueil ---

function bar(ratio) {
  const track = document.createElement('div');
  track.className = 'bar';
  track.setAttribute('aria-hidden', 'true');
  const fill = document.createElement('span');
  fill.className = 'bar-fill';
  fill.style.width = `${Math.round(Math.min(1, Math.max(0, ratio)) * 100)}%`;
  track.append(fill);
  return track;
}

function renderHome() {
  const now = Date.now();
  const liveCount = cards.filter((c) => !c.deleted).length;
  const due = dueCount(cards, 'all', now);
  el.start.textContent = due > 0 ? `${plural(due, 'carte', 'cartes')} à réviser` : 'Tout est à jour · Réviser en bonus';
  el.start.disabled = liveCount === 0;
  el.noCards.hidden = liveCount > 0;

  const acq = acquisition(cards);
  el.acqValue.textContent = `${percent(acq)} %`;
  el.acqBar.style.width = `${percent(acq)}%`;

  el.themes.replaceChildren(
    ...themeSummaries(cards, now).map((t) => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'theme-item';
      const pct = percent(t.acquisition);
      const dueText = t.due > 0 ? `${t.due} à réviser` : 'à jour';
      b.setAttribute('aria-label',
        `${t.theme} : ${plural(t.total, 'carte', 'cartes')}, ${dueText}, acquisition ${pct} %`);
      const top = document.createElement('span');
      top.className = 'ti-top';
      const name = document.createElement('span');
      name.className = 'ti-name';
      name.textContent = t.theme;
      const pctEl = document.createElement('span');
      pctEl.className = 'ti-pct';
      pctEl.textContent = `${pct} %`;
      top.append(name, pctEl);
      const meta = document.createElement('span');
      meta.className = 'ti-meta';
      meta.append(`${plural(t.total, 'carte', 'cartes')} · `);
      const dueEl = document.createElement('span');
      if (t.due > 0) dueEl.className = 'due';
      dueEl.textContent = dueText;
      meta.append(dueEl);
      b.append(top, meta, bar(t.acquisition));
      b.onclick = () => startSession(t.theme);
      li.append(b);
      return li;
    }),
  );
}

// --- Navigation accueil ↔ révision ---

let opener = null; // élément qui a ouvert la session : il retrouve le focus au retour

function startSession(theme) {
  if (view === 'review' || !store) return;
  opener = document.activeElement;
  const total = dueCount(cards, theme);
  run = { theme, total, bonus: total === 0, bonusCount: 0, message: null };
  store.setMode(theme).catch(() => {}); // mémorisé, mais le démarrage ne s'en sert plus
  view = 'review';
  el.home.hidden = true;
  el.review.hidden = false;
  document.addEventListener('keydown', onReviewKey);
  history.pushState({ view: 'review' }, '');
  advance(pickNext(cards, theme));
}

/** Croix, Échap ou retour : revient à l'accueil. */
function closeSession() {
  if (view !== 'review') return;
  if (history.state?.view === 'review') history.back(); // popstate → leaveReview
  else leaveReview();
}

function leaveReview() {
  if (view !== 'review') return;
  view = 'home';
  document.removeEventListener('keydown', onReviewKey);
  dragStart = null;
  run = null;
  current = null;
  revealed = false;
  el.review.hidden = true;
  el.home.hidden = false;
  renderHome();
  const back = opener?.isConnected && !opener.disabled ? opener : el.start;
  opener = null;
  back.focus({ preventScroll: true });
}

window.addEventListener('popstate', () => {
  if (view === 'review') leaveReview();
});

// --- Session ---

function renderProgress() {
  if (!run) return;
  const p = sessionProgress(run.total, dueCount(cards, run.theme));
  if (p.bonus) run.bonus = true;
  const continuous = run.bonus || p.continuous;
  el.progress.classList.toggle('continuous', continuous);
  if (continuous) {
    el.progress.replaceChildren(bar(run.bonus || p.total === 0 ? 1 : p.done / p.total));
  } else {
    el.progress.replaceChildren(
      ...Array.from({ length: p.total }, (_, i) => {
        const s = document.createElement('span');
        s.className = `seg${i < p.done ? ' done' : i === p.done ? ' current' : ''}`;
        return s;
      }),
    );
  }
  el.progress.setAttribute('aria-label', run.bonus
    ? `Session terminée, ${plural(run.bonusCount, 'carte bonus', 'cartes bonus')}`
    : `Carte ${p.current} sur ${p.total}`);

  el.bonus.hidden = !run.bonus || run.bonusCount === 0;
  if (!el.bonus.hidden) {
    const strong = document.createElement('strong');
    strong.textContent = `+${plural(run.bonusCount, 'carte bonus', 'cartes bonus')}`;
    el.bonus.replaceChildren(strong, ' ', run.message ?? '');
  }
}

/** Affiche la carte suivante de la session ; en bonus, compte la carte et change le mot d'encouragement. */
function advance(card) {
  if (sessionProgress(run.total, dueCount(cards, run.theme)).bonus) run.bonus = true;
  if (run.bonus && card) {
    run.bonusCount += 1;
    run.message = encouragement(run.message);
  }
  show(card);
}

function show(card) {
  // Le focus sur un bouton qui va être masqué (actions, ou l'ouvreur de la session) passe à « Afficher la réponse ».
  const active = document.activeElement;
  const refocus = Boolean(active) && active !== document.body && (el.actions.contains(active) || active === opener);
  current = card;
  revealed = false;
  // Remise en place sans transition : la nouvelle carte apparaît directement au centre.
  el.card.classList.remove('revealed');
  el.card.classList.add('dragging');
  el.card.style.transform = '';
  el.card.style.opacity = '';
  void el.card.offsetWidth;
  el.card.classList.remove('dragging');
  el.stamp.style.opacity = 0;
  const has = Boolean(card);
  el.card.hidden = !has;
  el.empty.hidden = has;
  el.actions.hidden = !has;
  renderProgress();
  if (!has) return;
  el.theme.textContent = card.theme;
  el.type.textContent = `· ${card.type || 'texte'}`;
  renderSteps(card);
  renderQuestion(card);
  renderAnswer(card);
  el.answerBox.hidden = true;
  el.typed.value = '';
  el.typed.readOnly = false;
  el.reveal.hidden = false;
  el.grades.hidden = true;
  el.card.scrollTop = 0;
  if (refocus) el.reveal.focus({ preventScroll: true });
}

function reveal() {
  if (!current || revealed) return;
  const hadFocus = document.activeElement === el.reveal;
  revealed = true;
  el.card.classList.add('revealed');
  el.answerBox.hidden = false;
  el.typed.readOnly = true;
  el.reveal.hidden = true;
  el.grades.hidden = false;
  if (hadFocus) el.right.focus({ preventScroll: true });
  el.answerBox.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
}

function replaceCard(card) {
  cards = cards.map((c) => (c.id === card.id ? card : c));
}

const latest = (card) => cards.find((c) => c.id === card.id) ?? card;

async function grade(isCorrect) {
  if (!current || busy || !revealed || view !== 'review') return;
  busy = true;
  const target = current;
  const r = run;
  try {
    const graded = await exclusive(async () => {
      const next = applyGrade(latest(target), isCorrect ? GRADE_CORRECT : GRADE_WRONG);
      await store.saveCard(next);
      replaceCard(next);
      return next;
    });
    scheduleSync();
    await flyOut(isCorrect ? 1 : -1);
    if (view !== 'review' || run !== r) return; // session fermée (ou remplacée) pendant l'animation
    advance(nextAfter(cards, graded, r.theme));
  } finally {
    busy = false;
  }
}

async function removeCurrent() {
  if (!current || busy) return;
  if (!confirm('Supprimer cette carte ?')) return;
  const target = current;
  const r = run;
  const deleted = await exclusive(async () => {
    const card = await store.deleteCard(latest(target));
    replaceCard(card);
    return card;
  });
  scheduleSync();
  if (view !== 'review' || run !== r) return;
  advance(pickNext(cards, r.theme, Date.now(), deleted.id));
}

function flyOut(dir) {
  el.card.classList.remove('dragging');
  el.card.style.transform = `translateX(${dir * 120}%) rotate(${dir * 15}deg)`;
  el.card.style.opacity = 0;
  return new Promise((r) => setTimeout(r, reducedMotion() ? 0 : 250));
}

// --- Swipe tactile / souris (seulement après retournement) ---
let dragStart = null;

function setStamp(dx) {
  const ratio = Math.min(1, Math.abs(dx) / (el.card.offsetWidth * 0.3));
  el.stamp.textContent = dx > 0 ? 'JUSTE' : 'FAUX';
  el.stamp.className = `stamp ${dx > 0 ? 'right' : 'wrong'}`;
  el.stamp.style.opacity = ratio;
}

el.card.addEventListener('pointerdown', (e) => {
  if (busy || !revealed || e.target.closest('textarea, button, .code-scroll')) return;
  dragStart = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false };
});

el.card.addEventListener('pointermove', (e) => {
  if (!dragStart || e.pointerId !== dragStart.id) return;
  const dx = e.clientX - dragStart.x;
  const dy = e.clientY - dragStart.y;
  if (!dragStart.moved) {
    if (Math.abs(dx) < 10) return;
    if (Math.abs(dy) > Math.abs(dx)) { dragStart = null; return; } // défilement vertical
    dragStart.moved = true;
    el.card.setPointerCapture(e.pointerId);
    el.card.classList.add('dragging');
  }
  el.card.style.transform = `translateX(${dx}px) rotate(${dx / 20}deg)`;
  setStamp(dx);
});

function endDrag(e) {
  if (!dragStart || e.pointerId !== dragStart.id) return;
  const dx = e.clientX - dragStart.x;
  const { moved } = dragStart;
  dragStart = null;
  if (!moved) return;
  if (e.type === 'pointerup' && revealed && Math.abs(dx) > el.card.offsetWidth * 0.3) {
    grade(dx > 0);
  } else {
    el.card.classList.remove('dragging');
    el.card.style.transform = '';
    el.stamp.style.opacity = 0;
  }
}
el.card.addEventListener('pointerup', endDrag);
el.card.addEventListener('pointercancel', endDrag);

// --- Boutons et clavier ---
el.start.onclick = () => startSession('all');
el.close.onclick = closeSession;
el.reveal.onclick = reveal;
el.right.onclick = () => grade(true);
el.wrong.onclick = () => grade(false);
el.del.onclick = removeCurrent;

/** Raccourcis de la vue révision : attaché à l'entrée dans la vue, retiré à la sortie. */
function onReviewKey(e) {
  if (el.account.open || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    closeSession();
    return;
  }
  if (e.target.closest?.('textarea, input')) return;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (!revealed) {
    // Sur un bouton, Espace/Entrée gardent leur action native.
    if ((key === ' ' || key === 'Enter') && !e.target.closest?.('button')) {
      e.preventDefault();
      reveal();
    }
  } else if (key === 'ArrowRight' || key === 'j') {
    e.preventDefault();
    grade(true);
  } else if (key === 'ArrowLeft' || key === 'f') {
    e.preventDefault();
    grade(false);
  }
}

// --- Compte et synchro ---
// Déclencheurs : démarrage, connexion, retour du réseau, quelques secondes après une note ou une
// suppression. Une seule synchro à la fois ; un déclencheur pendant une synchro en relance une après.
const SYNC_DELAY_MS = 3000;
let syncing = null;
let syncAgain = false;
let syncTimer = null;
let syncState = 'off'; // off | pending | ok | error
let lastSyncAt = null;

function setSyncState(state) {
  syncState = state;
  el.accountBtn.dataset.sync = state;
  const time = lastSyncAt?.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const labels = {
    off: 'Non connecté : les cartes restent sur cet appareil.',
    pending: 'Synchronisation…',
    ok: time ? `Synchronisé à ${time}.` : 'Synchronisé.',
    error: 'Hors-ligne : la synchro reprendra au retour du réseau.',
  };
  el.syncStatus.textContent = labels[state];
  el.accountBtn.title = session ? `${session.email} — ${labels[state]}` : 'Compte (non connecté)';
}

function scheduleSync() {
  if (!session) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(sync, SYNC_DELAY_MS);
}

function sync() {
  if (!session) return Promise.resolve();
  if (syncing) {
    syncAgain = true;
    return syncing;
  }
  syncing = (async () => {
    do {
      syncAgain = false;
      if (!session) break;
      setSyncState('pending');
      try {
        await syncOnce(store, {
          token: session.token,
          exclusive: (apply) => exclusive(async () => {
            const received = await apply();
            if (received) await refreshAfterPull();
            return received;
          }),
        });
        lastSyncAt = new Date();
        setSyncState('ok');
      } catch (err) {
        if (err instanceof AuthError) {
          await signedOut(); // token refusé : données locales intactes
          break;
        }
        console.warn('Synchro reportée', err); // réseau absent ou 5xx : nouvel essai au prochain déclencheur
        setSyncState('error');
      }
    } while (syncAgain);
  })().finally(() => { syncing = null; });
  return syncing;
}


/**
 * Après un pull : recharge les cartes et met l'accueil à jour. La session en cours continue,
 * sans changer la carte affichée (même si son contenu a changé).
 */
async function refreshAfterPull() {
  cards = await store.allCards();
  if (current) current = latest(current);
  renderHome();
  if (view !== 'review') return;
  if (!current && !busy) advance(pickNext(cards, run.theme));
  else renderProgress();
}

function renderAccount() {
  const signedIn = Boolean(session);
  el.authForm.hidden = signedIn;
  el.signedIn.hidden = !signedIn;
  el.accountEmail.textContent = session?.email ?? '';
  el.accountBtn.classList.toggle('signed-in', signedIn);
  if (!signedIn) setSyncState('off');
  else if (syncState === 'off') setSyncState('pending');
  else setSyncState(syncState);
}

async function signedOut() {
  session = null;
  clearTimeout(syncTimer);
  await store.clearSession();
  renderAccount();
}

async function errorMessage(res) {
  if (res.status === 401) return 'Email ou mot de passe incorrect.';
  if (res.status === 409) return 'Cet email a déjà un compte : connecte-toi.';
  try {
    const { detail } = await res.json();
    if (typeof detail === 'string') return `${detail}.`;
  } catch { /* corps non JSON */ }
  if (res.status === 422) return 'Email invalide ou mot de passe trop court (8 caractères minimum).';
  return `Erreur du serveur (${res.status}). Réessaie plus tard.`;
}

async function authenticate(kind) {
  el.authError.hidden = true;
  let res = null;
  try {
    res = await api(kind, { body: { email: el.email.value, password: el.password.value } });
  } catch { /* réseau absent */ }
  if (!res?.ok) {
    el.authError.textContent = res ? await errorMessage(res) : 'Serveur injoignable : vérifie ta connexion.';
    el.authError.hidden = false;
    return;
  }
  const { token, email } = await res.json();
  el.password.value = '';
  session = { token, email };
  const wiped = await exclusive(async () => {
    const switched = await store.openSession(session);
    if (switched) cards = await store.allCards();
    return switched;
  });
  if (wiped) {
    // Cartes d'un autre compte effacées : la session en cours n'a plus de sens.
    if (view === 'review') closeSession();
    renderHome();
  }
  renderAccount();
  el.account.close();
  sync();
}

el.accountBtn.onclick = () => {
  el.authError.hidden = true;
  renderAccount();
  el.account.showModal();
};

el.authForm.addEventListener('submit', (e) => {
  e.preventDefault();
  authenticate(e.submitter?.value === 'register' ? 'register' : 'login');
});

el.logout.onclick = async () => {
  const token = session?.token;
  await signedOut();
  // Révocation côté serveur au mieux : hors-ligne, la session locale est oubliée quand même.
  if (token) api('logout', { token }).catch(() => {});
};

window.addEventListener('online', () => sync());


// Les cartes deviennent dues avec le temps : on rafraîchit l'accueil quand l'app revient au premier plan.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && view === 'home' && store) renderHome();
});

// --- Démarrage : toujours sur l'accueil ---
async function init() {
  if (history.state?.view === 'review') history.replaceState(null, '');
  store = createStore(await openIdbBackend());
  await store.seedIfNeeded(async () => {
    const res = await fetch('data/demo-cards.json');
    if (!res.ok) throw new Error(`Cartes de démo indisponibles (${res.status})`);
    return res.json();
  });
  cards = await store.allCards();
  renderHome();
  session = await store.getSession();
  renderAccount();
  sync();
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Service worker non enregistré', err));
}

init().catch((err) => {
  console.error(err);
  el.start.hidden = true;
  el.homeError.textContent = `Impossible de charger les cartes : ${err.message}`;
  el.homeError.hidden = false;
});
