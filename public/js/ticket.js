import { api } from './api.js';
import { $ } from './dom.js';
import { fillMarkdown } from './markdown.js';
import { currentAgent, state } from './state.js';

// ---------- Panneau « ticket » (sessions ticket) ----------
// L'agent tient l'état à jour avec ses outils (mcp/ticket-server.js) ; chaque changement arrive en direct
// ({ type: 'ticket' }). Le panneau montre les étapes, le résumé, les specs par dépôt et les MR, et permet
// de valider ou contester une spec. Une session ordinaire n'a pas de panneau.

const panel = $('#ticket-panel');
let ticket = null; // ticket de l'agent affiché
let openSpec = null; // spec dépliée

const STEPS = [
  ['branch', 'Branche'], ['essence', 'Essence'], ['plan', 'Plan'], ['dev', 'Dév'], ['mr', 'MR'], ['review', 'Review'],
];
const STEP_ICON = { todo: '○', doing: '◌', waiting: '◐', done: '●', blocked: '!' };

/**
 * État affiché d'une étape. « doing » ne veut dire « en cours » que si l'agent travaille vraiment :
 * s'il attend une réponse (questionnaire, autorisation) ou s'est arrêté, l'étape attend l'utilisateur.
 */
function shownStatus(s) {
  if (s.status !== 'doing') return s.status;
  const agent = currentAgent();
  return agent?.status === 'busy' || agent?.status === 'starting' || agent?.background ? 'doing' : 'waiting';
}
function shownNote(s) {
  if (s.status !== 'doing' || shownStatus(s) === 'doing') return s.note || '';
  return currentAgent()?.status === 'waiting' ? 'L’agent attend ta réponse dans le chat.' : 'L’agent s’est arrêté avant la fin de l’étape : regarde le chat.';
}
const SPEC = {
  proposed: ['?', 'à valider'], validated: ['✓', 'validée'], modified: ['✎', 'modifiée, à revalider'],
  in_progress: ['◐', 'en cours'], done: ['●', 'faite'], verified: ['✔', 'vérifiée'], dropped: ['✕', 'abandonnée'],
};
const COVER = {
  todo: ['○', 'à faire'], doing: ['◌', 'l’agent travaille dessus'], paused: ['◐', 'commencée, l’agent s’est arrêté'],
  done: ['●', 'faite'], verified: ['✔', 'vérifiée'], na: ['—', 'non concerné'],
};
const seenProgress = new Map(); // avancement de chaque dépôt au dernier affichage
const seenCells = new Map(); // état de chaque case au dernier affichage (pour animer celles qui passent à faite)
const agentWorking = () => ['busy', 'starting'].includes(currentAgent()?.status);
const MR_STATE = { draft: 'brouillon', open: 'ouverte', merged: 'mergée', closed: 'fermée' };
const CI = { pending: ['○', 'CI en attente'], running: ['◐', 'CI en cours'], success: ['✓', 'CI OK'], failed: ['✕', 'CI en échec'] };

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const collapsedKey = (id) => `ticket-collapsed:${id}`;
const isCollapsed = (id) => { try { return localStorage.getItem(collapsedKey(id)) === '1'; } catch { return false; } };

/** Agent affiché : charge son ticket (ou masque le panneau). */
export async function loadTicket(agentId) {
  ticket = null;
  openSpec = null;
  render();
  if (!agentId) return;
  try {
    const t = await api('GET', `/api/agents/${agentId}/ticket`);
    if (state.current === agentId) { ticket = t; render(); loadThreads(); }
  } catch {}
}

// ---------- Fils à résoudre des MR (GitLab) ----------
/** Fils ouverts sur l'ensemble des MR du ticket : { open, detail } ; null tant que GitLab n'a pas répondu. */
function reviewThreads() {
  if (threads.agentId !== state.current) return null;
  const entries = Object.entries(threads.byRepo).filter(([, v]) => v && !v.error);
  if (!entries.length) return null;
  const open = entries.reduce((n, [, v]) => n + v.open, 0);
  const detail = entries.filter(([, v]) => v.open).map(([repo, v]) => `${repo} ${v.open}`).join(', ');
  return { open, detail };
}
// Relus à l'ouverture du panneau, après chaque changement du ticket (au plus toutes les 5 s) et toutes les minutes.
const threads = { agentId: null, byRepo: {} };
let threadsTimer = 0;
let threadsAt = 0;
async function loadThreads() {
  const agentId = state.current;
  if (!agentId || !ticket?.repos?.some((r) => r.mr?.url)) return;
  threadsAt = Date.now();
  try {
    const byRepo = await api('GET', `/api/agents/${agentId}/ticket/threads`);
    if (state.current !== agentId) return;
    Object.assign(threads, { agentId, byRepo });
    render();
  } catch {}
}
function threadsSoon() {
  clearTimeout(threadsTimer);
  threadsTimer = setTimeout(loadThreads, Math.max(0, 5000 - (Date.now() - threadsAt)));
}
setInterval(() => { if (!panel.hidden && !document.hidden) loadThreads(); }, 60000);

/** L'agent affiché change d'état (travaille, attend, s'arrête) : l'état affiché des étapes en dépend. */
export function onAgentStatus(evt) {
  if (evt.agentId === state.current && ticket) render();
}

/** Changement en direct (outil de l'agent, action depuis le panneau, autre onglet). */
export function onTicketEvent(evt) {
  if (evt.agentId !== state.current) return;
  ticket = evt.ticket;
  render();
  threadsSoon();
}

function render() {
  const agent = currentAgent();
  const has = !!(ticket && agent);
  const collapsed = has && isCollapsed(agent.id);
  panel.hidden = !has || collapsed;
  $('#ticket-toggle').hidden = !has;
  $('#ticket-toggle').setAttribute('aria-pressed', String(has && !collapsed));
  if (has) $('#ticket-toggle-label').textContent = ticket.key || 'Ticket';
  $('#ticket-unfollow').hidden = !has;
  if (!has || collapsed) return;
  // Le panneau est reconstruit à chaque mise à jour : on garde le défilement, et le champ en cours de saisie.
  const scroll = panel.scrollTop;
  const active = panel.contains(document.activeElement) ? document.activeElement : null;
  const focus = active?.dataset.focusKey ? { key: active.dataset.focusKey, start: active.selectionStart, end: active.selectionEnd } : null;
  // L'en-tête et la pipeline restent visibles en haut du panneau quand on fait défiler le reste.
  const top = el('div', 'tk-top');
  const tab = currentTab();
  top.append(head(), steps(), tabs(tab));
  const content = { summary, specs, mrs }[tab]();
  panel.replaceChildren(top, ...(openStep ? [stepCard(openStep)] : []), content, sendBar());
  stickyOffsets(top);
  panel.scrollTop = tab === lastTab ? scroll : 0;
  lastTab = tab;
  if (focus) {
    const again = panel.querySelector(`[data-focus-key="${CSS.escape(focus.key)}"]`);
    if (again) { again.focus({ preventScroll: true }); again.setSelectionRange?.(focus.start, focus.end); }
  }
}

// Les en-têtes de la matrice des specs restent visibles sous l'en-tête du panneau (lui-même collant) :
// on donne au CSS la hauteur de l'en-tête et de la ligne des dépôts, qui varient avec la largeur.
const sizes = new ResizeObserver(() => measureSticky());
let stickyTop = null;
function stickyOffsets(top) {
  sizes.disconnect();
  stickyTop = top;
  sizes.observe(top);
  const thead = panel.querySelector('.tk-matrix thead');
  if (thead) sizes.observe(thead);
  measureSticky();
}
function measureSticky() {
  if (!stickyTop) return;
  // Hauteurs exactes (fractionnaires) : un arrondi laisserait passer une ligne de texte entre deux bandes collantes.
  panel.style.setProperty('--tk-top-h', `${stickyTop.getBoundingClientRect().height}px`);
  panel.style.setProperty('--tk-thead-h', `${panel.querySelector('.tk-matrix thead')?.getBoundingClientRect().height || 0}px`);
}

// ---------- Onglets sous la pipeline : Résumé, Specs, Dépôts et MR ----------
// L'onglet choisi est gardé par session ; chaque onglet signale ce qui attend l'utilisateur (pastille).

const TABS = [['summary', 'Résumé'], ['specs', 'Specs'], ['mrs', 'Dépôts et MR']];
const tabKey = () => `ticket-tab:${state.current}`;
let lastTab = null;
function currentTab() {
  let t = null;
  try { t = localStorage.getItem(tabKey()); } catch {}
  return TABS.some(([id]) => id === t) ? t : 'summary';
}
function setTab(id) {
  try { localStorage.setItem(tabKey(), id); } catch {}
  render();
}

function tabs(active) {
  const openQuestions = (ticket.summary?.questions || []).filter((q) => typeof q === 'string' || (q.status !== 'answered' && q.status !== 'investigating')).length;
  const toValidate = (ticket.specs || []).filter((x) => x.status === 'proposed' || x.status === 'modified').length;
  const threadsOpen = reviewThreads()?.open || 0;
  const badges = {
    summary: openQuestions && [openQuestions, `${openQuestions} question${openQuestions > 1 ? 's' : ''} ouverte${openQuestions > 1 ? 's' : ''}`],
    specs: toValidate && [toValidate, `${toValidate} spec${toValidate > 1 ? 's' : ''} à valider`],
    mrs: threadsOpen && [threadsOpen, `${threadsOpen} fil${threadsOpen > 1 ? 's' : ''} à résoudre dans les MR`],
  };
  const bar = el('div', 'tk-tabs');
  bar.setAttribute('role', 'tablist');
  for (const [id, label] of TABS) {
    const b = el('button', `tk-tab${id === active ? ' active' : ''}`);
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(id === active));
    b.append(el('span', null, label));
    if (badges[id]) {
      const badge = el('span', 'tk-tab-badge', String(badges[id][0]));
      badge.title = badges[id][1];
      b.append(badge);
    }
    b.onclick = () => setTab(id);
    bar.append(b);
  }
  // ← → pour passer d'un onglet à l'autre
  bar.onkeydown = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const i = TABS.findIndex(([id]) => id === active);
    const next = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length][0];
    setTab(next);
    requestAnimationFrame(() => panel.querySelector('.tk-tab.active')?.focus());
  };
  return bar;
}

// ---------- En-tête et étapes ----------

function head() {
  const box = el('div', 'tk-head');
  const key = ticket.url ? el('a', 'tk-key', ticket.key) : el('span', `tk-key${ticket.key ? '' : ' pending'}`, ticket.key || 'Ticket à choisir…');
  if (ticket.url) { key.href = ticket.url; key.target = '_blank'; key.rel = 'noopener'; }
  const close = el('button', 'tk-close', '⇥');
  close.type = 'button';
  close.title = 'Masquer le panneau (le bouton du ticket, en haut, le rouvre)';
  close.onclick = () => toggleCollapsed();
  box.append(key, el('span', 'tk-title', ticket.title || ''), close);
  return box;
}

const STEP_STATE = { todo: 'à faire', doing: 'l’agent travaille', waiting: 'attend ton retour', done: 'faite', blocked: 'bloquée' };
let openStep = null; // étape dont la fiche est ouverte

function steps() {
  const box = el('div', 'tk-steps-box');
  const ol = el('ol', 'tk-steps');
  for (const [id, label] of STEPS) {
    const s = ticket.steps?.[id] || { status: 'todo' };
    const li = el('li');
    const shown = shownStatus(s);
    const note = shownNote(s);
    const b = el('button', `tk-step ${shown}${openStep === id ? ' open' : ''}`);
    b.type = 'button';
    b.append(el('span', 'ic', STEP_ICON[shown] || '○'), el('span', null, label));
    b.title = `${label} : ${STEP_STATE[shown] || shown}${note ? ` — ${note}` : ''} (cliquer pour lancer ou relancer)`;
    b.setAttribute('aria-expanded', String(openStep === id));
    b.onclick = () => {
      openStep = openStep === id ? null : id;
      render();
      if (openStep) panel.scrollTo({ top: 0, behavior: 'smooth' }); // la fiche s'ouvre juste sous la pipeline
    };
    li.append(b);
    ol.append(li);
  }
  box.append(ol);
  // Ce qu'on attend de l'utilisateur, sans ouvrir les étapes : une ligne par étape en attente ou bloquée.
  for (const [id, label] of STEPS) {
    const s = ticket.steps?.[id] || { status: 'todo' };
    const shown = shownStatus(s);
    if (shown !== 'waiting' && shown !== 'blocked') continue;
    const line = el('div', `tk-next ${shown}`);
    let text = shownNote(s) || (shown === 'blocked' ? 'voir le chat' : '');
    const action = (label2, title, onclick) => {
      const b = el('button', 'primary', label2);
      b.type = 'button';
      b.title = title;
      b.onclick = async () => {
        b.disabled = true;
        try { await onclick(); } catch (err) { alert(err.message); b.disabled = false; }
      };
      return b;
    };
    let button = null;
    // Review en attente : le texte vient des fils à résoudre des MR, lus dans GitLab (pas de la note de l'agent).
    if (id === 'review' && s.status === 'waiting') {
      const counts = reviewThreads();
      if (counts && counts.open) {
        text = `${counts.open} fil${counts.open > 1 ? 's' : ''} à résoudre dans les MR (${counts.detail})`;
      } else if (counts) {
        text = 'Plus aucun fil à résoudre dans les MR.';
      }
      button = counts && !counts.open
        ? action('Relancer la review', 'Relancer la review du ticket (elle poste ses retours en fils à résoudre sur les MR)',
          () => api('POST', `/api/agents/${state.current}/ticket/steps/review`, {}))
        : action('Développer les retours', 'Après avoir répondu aux fils de review dans les MR : l’agent corrige les points validés (étape Dév relancée), puis relance la review',
          () => api('POST', `/api/agents/${state.current}/ticket/review/apply`, {}));
    }
    line.append(el('span', 'tk-next-label', `${label} · ${STEP_STATE[shown]}`), el('span', 'tk-next-text', text));
    if (button) line.append(button);
    box.append(line);
  }
  return box;
}

/** Fiche d'une étape : son état, et la lancer ou la relancer (avec une consigne facultative). */
function stepCard(id) {
  const s = ticket.steps?.[id] || { status: 'todo' };
  const label = STEPS.find(([k]) => k === id)[1];
  const card = el('div', 'tk-step-card');
  const when = s.at ? ` · ${new Date(s.at).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : '';
  card.append(el('div', 'tk-step-head', `${label} — ${STEP_STATE[shownStatus(s)] || s.status}${when}`));
  if (shownNote(s)) card.append(el('p', 'tk-step-note', shownNote(s)));
  const instruction = el('textarea', 'tk-comment');
  instruction.rows = 2;
  keepDraft(instruction, `step:${id}`);
  instruction.placeholder = 'Consigne pour l’agent (facultatif) : ce qu’il doit faire autrement cette fois…';
  instruction.onkeydown = (e) => e.stopPropagation();
  const err = el('span', 'tk-error');
  const run = el('button', 'primary', s.status === 'todo' ? '▶ Lancer l’étape' : '↻ Relancer l’étape');
  run.type = 'button';
  run.onclick = async () => {
    err.textContent = '';
    run.disabled = true;
    try {
      await api('POST', `/api/agents/${state.current}/ticket/steps/${id}`, { instruction: instruction.value });
      drafts.delete(`${state.current}:step:${id}`);
      openStep = null;
      render();
    } catch (error) {
      err.textContent = error.message;
      run.disabled = false;
    }
  };
  const actions = el('div', 'tk-actions');
  actions.append(instruction, run, err);
  card.append(actions);
  return card;
}

// ---------- Résumé ----------

const expanded = new Set(); // contextes dépliés (« Lire la suite »)

function summary() {
  const sec = section('Résumé');
  const s = ticket.summary || {};
  if (!s.context && !s.goal && !s.who && !s.outOfScope && !s.questions?.length && !ticket.background) {
    sec.append(el('p', 'tk-empty', 'L’agent le remplira à l’étape « essence », à partir du ticket.'));
    return sec;
  }
  // Pour quelqu'un qui découvre le sujet : d'abord le contexte, puis ce qu'on veut, qui est concerné, le hors périmètre.
  // Le texte est en markdown (paragraphes courts, listes) ; les puces « • » des anciens résumés deviennent des listes.
  const parts = el('div', 'tk-parts');
  const part = (label, value, cls) => {
    if (!value) return;
    const box = el('div', `tk-part ${cls}`);
    const h = el('h4');
    h.textContent = label;
    const body = el('div', 'tk-part-body');
    fillMarkdown(body, String(value).replace(/^\s*[•·]\s+/gm, '- ').replace(/^(?!- )(.+\S)\n(?=- )/gm, '$1\n\n'));
    box.append(h, body);
    // Un long contexte est replié : les premières lignes, puis « Lire la suite ».
    if (cls === 'context' && String(value).length > 420) {
      const key = `${ticket.key}:context`;
      const open = expanded.has(key);
      box.classList.toggle('folded', !open);
      const more = el('button', 'tk-more', open ? 'Replier' : 'Lire la suite');
      more.type = 'button';
      more.onclick = () => { open ? expanded.delete(key) : expanded.add(key); render(); };
      box.append(more);
    }
    parts.append(box);
  };
  part('Contexte', s.context, 'context');
  part('Ce qu’on veut', s.goal, 'goal');
  part('Qui est concerné', s.who, 'who');
  part('Hors périmètre', s.outOfScope, 'out');
  sec.append(parts);
  if (ticket.background) sec.append(background(ticket.background));
  if (s.questions?.length) sec.append(questions(s.questions));
  return sec;
}

// ---------- Décisions en attente d'envoi ----------
// Réponses aux questions, « je ne sais pas », validations et contestations de specs : gardées dans la page
// jusqu'à « Envoyer à l'agent », qui part en un seul message (l'agent ne se relance pas à chaque clic).

const DECISION = { validate: '✓ à valider', contest: '✎ contestée', unknown: '🔎 à vérifier' };
const DECISION_LONG = { validate: 'Tu la valides', contest: 'Tu la contestes', unknown: 'Tu ne sais pas' };
const pendings = new Map(); // agent -> { specs: Map(id -> { action, comment }), unknownQ: Set(id) }
function pendingFor() {
  if (!pendings.has(state.current)) pendings.set(state.current, { specs: new Map(), unknownQ: new Set() });
  return pendings.get(state.current);
}
/** Specs qui attendent ta décision (à valider ou modifiées, hors celles que l'agent doit encore reprendre). */
function awaitingSpecs() {
  return (ticket.specs || []).filter((s) => (s.status === 'proposed' || s.status === 'modified')
    && !(s.history?.at(-1)?.by === 'utilisateur' && /^(contestée|à vérifier)/.test(String(s.history.at(-1).reason || ''))));
}
const normalizeList = (list = []) => list.map((q, i) => (typeof q === 'string' ? { id: `Q${i + 1}`, text: q, status: 'open' } : q));
const openQuestionsList = () => normalizeList(ticket?.summary?.questions).filter((q) => q.status !== 'answered' && q.status !== 'investigating');

/** Tout ce qui partira au prochain envoi (les décisions sur des specs ou questions disparues sont oubliées). */
function collectDecisions() {
  const p = pendingFor();
  const live = new Set((ticket.specs || []).map((s) => s.id));
  const openIds = new Set(openQuestionsList().map((q) => q.id));
  for (const id of p.specs.keys()) if (!live.has(id)) p.specs.delete(id);
  for (const id of p.unknownQ) if (!openIds.has(id)) p.unknownQ.delete(id);
  const answers = Object.fromEntries(openQuestionsList()
    .filter((q) => !p.unknownQ.has(q.id))
    .map((q) => [q.id, (drafts.get(`${state.current}:${q.id}`) || '').trim()]).filter(([, a]) => a));
  return { answers, unknownQuestions: [...p.unknownQ], specs: Object.fromEntries(p.specs) };
}

function describeDecisions(d) {
  const n = (k, one, many) => (k ? `${k} ${k > 1 ? many : one}` : '');
  const by = (a) => Object.values(d.specs).filter((x) => x.action === a).length;
  return [
    n(Object.keys(d.answers).length, 'réponse', 'réponses'),
    n(by('validate'), 'spec validée', 'specs validées'),
    n(by('contest'), 'spec contestée', 'specs contestées'),
    n(by('unknown') + d.unknownQuestions.length, '« je ne sais pas »', '« je ne sais pas »'),
  ].filter(Boolean);
}

let sendError = '';
function sendBar() {
  const bar = el('div', 'tk-sendbar');
  bar.id = 'tk-sendbar';
  fillSendBar(bar);
  return bar;
}
function fillSendBar(bar) {
  const parts = describeDecisions(collectDecisions());
  bar.hidden = !parts.length && !sendError;
  const text = el('div', 'tk-sendbar-text');
  text.append(el('strong', null, 'Pas encore envoyé'), el('span', null, parts.join(' · ')));
  const cancel = el('button', 'tk-sendbar-cancel', 'Tout annuler');
  cancel.type = 'button';
  cancel.onclick = () => {
    const p = pendingFor();
    p.specs.clear();
    p.unknownQ.clear();
    for (const q of openQuestionsList()) drafts.delete(`${state.current}:${q.id}`);
    sendError = '';
    render();
  };
  const send = el('button', 'primary', 'Envoyer à l’agent');
  send.type = 'button';
  send.title = 'Envoie toutes tes décisions en un seul message (⌘↵ depuis un champ de réponse)';
  send.onclick = sendDecisions;
  bar.replaceChildren(text, ...(sendError ? [el('span', 'tk-error', sendError)] : []), cancel, send);
}
/** Met à jour la barre sans reconstruire le panneau (pendant la saisie). */
function updateSendBar() {
  const bar = document.getElementById('tk-sendbar');
  if (bar) fillSendBar(bar);
}
async function sendDecisions() {
  const d = collectDecisions();
  if (!describeDecisions(d).length) return;
  const agentId = state.current;
  try {
    await api('POST', `/api/agents/${agentId}/ticket/decisions`, d);
    const p = pendingFor();
    p.specs.clear();
    p.unknownQ.clear();
    for (const id of Object.keys(d.answers)) drafts.delete(`${agentId}:${id}`);
    for (const id of Object.keys(d.specs)) drafts.delete(`${agentId}:spec:${id}`);
    sendError = '';
  } catch (error) {
    sendError = error.message;
  }
  render();
}

// ---------- Antécédents (repérage du sous-agent panel-scout) ----------

/** « IM-30449 » → lien vers le ticket, sur le même Jira que le ticket suivi. */
function sourceLink(src) {
  const base = ticket.url?.match(/^https?:\/\/[^/]+/)?.[0];
  const key = src.match(/^[A-Z][A-Z0-9]+-\d+$/)?.[0];
  if (!base || !key) return el('code', 'tk-source', src);
  const a = el('a', 'tk-source', key);
  a.href = `${base}/browse/${key}`;
  a.target = '_blank';
  a.rel = 'noopener';
  return a;
}

function background(b) {
  const box = el('div', `tk-background ${b.status}`);
  const risks = (b.findings || []).filter((f) => f.kind === 'risk');
  const h = el('h4');
  h.textContent = b.status === 'running' ? 'Antécédents : repérage en cours…'
    : !b.findings?.length ? 'Antécédents : rien trouvé'
      : `Antécédents${risks.length ? ` · ${risks.length} risque${risks.length > 1 ? 's' : ''}` : ''}`;
  box.append(h);
  if (b.status === 'running') {
    box.append(el('p', 'tk-bg-note', 'Un sous-agent cherche dans Jira et dans l’historique du code ce qui s’est déjà passé autour de ce que le ticket touche. Attends son résultat avant de valider les specs.'));
  }
  for (const f of [...(b.findings || [])].sort((x, y) => (x.kind === 'risk' ? 0 : 1) - (y.kind === 'risk' ? 0 : 1))) {
    const item = el('div', `tk-finding ${f.kind}`);
    const head = el('div', 'tk-finding-head');
    head.append(el('span', 'tk-finding-icon', f.kind === 'risk' ? '⚠' : 'ℹ'), el('span', 'tk-finding-title', f.title));
    for (const id of f.specs || []) head.append(el('span', 'tk-finding-spec', id));
    item.append(head);
    if (f.detail) {
      const body = el('div', 'tk-finding-detail');
      fillMarkdown(body, f.detail);
      item.append(body);
    }
    if (f.sources?.length) {
      const src = el('div', 'tk-finding-sources');
      for (const x of f.sources) src.append(sourceLink(x));
      item.append(src);
    }
    box.append(item);
  }
  // Ce qui a été cherché, même (surtout) quand rien n'est trouvé : la vérification a bien eu lieu.
  if (b.searched) {
    const d = el('details', 'tk-bg-searched');
    d.append(el('summary', null, 'Ce qui a été cherché'));
    const body = el('div', 'tk-part-body');
    fillMarkdown(body, b.searched);
    d.append(body);
    box.append(d);
  }
  return box;
}

// ---------- Questions ouvertes : y répondre depuis le panneau ----------
// Les réponses tapées sont gardées (drafts) même quand le panneau se met à jour ; « Envoyer les réponses »
// les envoie toutes d'un coup à l'agent, qui met à jour les specs et retire les questions tranchées.

const drafts = new Map(); // `${agent}:${champ}` -> texte en cours

/** Un champ du panneau garde sa saisie et son focus quand le panneau se reconstruit. */
function keepDraft(input, key) {
  input.dataset.focusKey = key;
  input.value = drafts.get(`${state.current}:${key}`) || '';
  input.addEventListener('input', () => drafts.set(`${state.current}:${key}`, input.value));
}

function questions(list) {
  const items = list.map((q, i) => (typeof q === 'string' ? { id: `Q${i + 1}`, text: q, status: 'open' } : q));
  const open = items.filter((q) => q.status !== 'answered' && q.status !== 'investigating');
  const box = el('div', 'tk-questions');
  box.append(el('h4', null, open.length ? `Questions ouvertes (${open.length})` : 'Questions ouvertes : toutes répondues'));
  const ol = el('ol');
  const key = (q) => `${state.current}:${q.id}`;
  const refresh = updateSendBar;
  for (const q of items) {
    const li = el('li', `tk-question ${q.status === 'answered' ? 'answered' : 'open'}`);
    li.append(el('span', 'tk-q-text', q.text));
    if (q.checked) {
      const d = el('details', 'tk-q-checked');
      d.append(el('summary', null, 'Ce que l’agent a vérifié'));
      const body = el('div', 'tk-part-body');
      fillMarkdown(body, q.checked);
      d.append(body);
      li.append(d);
    }
    if (q.decider && q.status !== 'answered') li.append(el('div', 'tk-q-decider', `Qui peut trancher : ${q.decider}`));
    if (q.status === 'answered') {
      li.append(el('div', 'tk-q-answer', `✓ ${q.answer}`));
    } else if (q.status === 'investigating') {
      li.append(el('div', 'tk-q-investigating', '🔎 L’agent enquête : il reviendra avec ce qu’il a trouvé et sa recommandation.'));
    } else {
      // Réponses proposées par l'agent (comme son questionnaire) : un clic choisit ; « Autre… » pour répondre librement.
      const input = el('textarea', 'tk-q-input');
      if (q.options?.length) {
        const chips = el('div', 'tk-q-options');
        const mark = () => {
          for (const b of chips.children) b.setAttribute('aria-pressed', String(b.dataset.label === (drafts.get(key(q)) || '').trim()));
        };
        for (const o of q.options) {
          const b = el('button', 'tk-q-option', o.label);
          b.type = 'button';
          b.dataset.label = o.label;
          if (o.description) b.title = o.description;
          b.onclick = () => {
            const picked = (drafts.get(key(q)) || '').trim() === o.label;
            drafts.set(key(q), picked ? '' : o.label); // un second clic retire le choix
            pendingFor().unknownQ.delete(q.id);
            input.value = '';
            mark();
            refresh();
          };
          chips.append(b);
        }
        input.addEventListener('input', mark);
        requestAnimationFrame(mark);
        li.append(chips);
      }
      input.rows = 1;
      input.placeholder = q.options?.length ? 'Autre…' : 'Ta réponse…';
      input.dataset.focusKey = `q:${q.id}`;
      // Le champ ne montre que la réponse libre : une proposition choisie se voit sur son bouton.
      const draft = drafts.get(key(q)) || '';
      input.value = q.options?.some((o) => o.label === draft) ? '' : draft;
      const grow = () => { input.style.height = 'auto'; input.style.height = `${input.scrollHeight + 2}px`; };
      input.oninput = () => { drafts.set(key(q), input.value); if (input.value.trim()) pendingFor().unknownQ.delete(q.id); grow(); refresh(); };
      input.onkeydown = (e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sendDecisions(); }
      };
      requestAnimationFrame(grow);
      li.append(input);
      // « Je ne sais pas » : mis de côté comme une réponse, envoyé avec le reste.
      const unknownQ = pendingFor().unknownQ;
      const dunno = el('button', 'tk-q-unknown', 'Je ne sais pas');
      dunno.type = 'button';
      dunno.setAttribute('aria-pressed', String(unknownQ.has(q.id)));
      dunno.title = 'À l’envoi, l’agent enquête (tickets Jira, historique du code) puis repose la question avec ce qu’il a trouvé, ou la tranche';
      dunno.onclick = () => {
        if (unknownQ.has(q.id)) unknownQ.delete(q.id);
        else { unknownQ.add(q.id); drafts.delete(key(q)); }
        render();
      };
      li.append(dunno);
    }
    ol.append(li);
  }
  box.append(ol);
  return box;
}

// ---------- Specs : matrice specs × dépôts ----------

function specs() {
  const list = ticket.specs || [];
  const live = list.filter((s) => s.status !== 'dropped');
  const valid = live.filter((s) => s.status !== 'proposed' && s.status !== 'modified').length;
  const sec = section('Specs');
  sec.classList.add('tk-specs');
  // Compteur et « Valider tout » : dans la cellule d'angle de la matrice, qui reste visible au défilement ;
  // seulement tant que les specs se décident (essence pas terminée).
  const corner = el('div', 'tk-corner');
  const deciding = ticket.steps?.essence?.status !== 'done';
  if (deciding && list.length) corner.append(el('span', 'tk-count', `${valid}/${live.length} validées`));
  // Tout valider : les specs à valider ou modifiées, sauf celles que tu viens de contester (en attente de reformulation).
  // « Valider tout / le reste » : marque à valider les specs en attente sur lesquelles tu n'as rien décidé ;
  // rien ne part avant « Envoyer à l'agent ».
  const decided = pendingFor().specs;
  const rest = awaitingSpecs().filter((s) => !decided.has(s.id));
  if (rest.length) {
    const all = el('button', 'tk-validate-all', `✓ Valider ${awaitingSpecs().length === rest.length ? 'tout' : 'le reste'} (${rest.length})`);
    all.type = 'button';
    all.title = `Marque ${rest.map((s) => s.id).join(', ')} comme validées ; l’envoi à l’agent se fait ensuite, en bas du panneau`;
    all.onclick = () => { for (const x of rest) decided.set(x.id, { action: 'validate' }); render(); };
    corner.append(all);
  }
  if (!list.length) {
    sec.append(el('p', 'tk-empty', 'Aucune spec pour l’instant.'));
    return sec;
  }
  const repos = (ticket.repos || []).map((r) => r.name);
  const table = el('table', 'tk-matrix');
  const head = el('tr');
  const cornerCell = el('th', 'tk-spec-h');
  cornerCell.append(corner);
  head.append(cornerCell);
  for (const r of repos) {
    // Avancement du dépôt : cases faites sur les cases qui le concernent (hors « non concerné »).
    const cells = list.filter((s) => s.status !== 'dropped').map((s) => s.coverage?.[r]).filter((c) => c && c.status !== 'na');
    const done = cells.filter((c) => c.status === 'done' || c.status === 'verified').length;
    const th = el('th', 'tk-repo-h');
    th.append(el('span', 'tk-repo-name', r.length > 12 ? `${r.slice(0, 11)}…` : r));
    if (cells.length) {
      const bar = el('span', `tk-repo-progress${done === cells.length ? ' complete' : ''}`);
      bar.append(el('span', 'tk-repo-count', `${done}/${cells.length}`));
      const track = el('span', 'tk-repo-track');
      const fill = el('span', 'tk-repo-fill');
      // La barre part de sa largeur précédente pour glisser jusqu'à la nouvelle (le panneau est reconstruit à chaque mise à jour).
      const pct = Math.round((100 * done) / cells.length);
      const pkey = `${ticket.key}:${r}`;
      fill.style.width = `${seenProgress.get(pkey) ?? pct}%`;
      if (seenProgress.get(pkey) !== pct) requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = `${pct}%`; }));
      seenProgress.set(pkey, pct);
      track.append(fill);
      bar.append(track);
      th.append(bar);
    }
    th.title = `${r} : ${done}/${cells.length} faites`;
    head.append(th);
  }
  const thead = el('thead');
  thead.append(head);
  table.append(thead);

  // Une fois l'essence terminée, seules les specs retenues (celles que l'agent développe) sont affichées ;
  // les abandonnées restent consultables sur demande.
  const essenceDone = ticket.steps?.essence?.status === 'done';
  const dropped = list.filter((s) => s.status === 'dropped');
  const showDropped = !essenceDone || showingDropped.has(state.current);
  const shown = showDropped ? list : list.filter((s) => s.status !== 'dropped');
  // Regroupées par zone, dans l'ordre d'apparition.
  const zones = new Map();
  for (const s of shown) {
    if (!zones.has(s.zone)) zones.set(s.zone, []);
    zones.get(s.zone).push(s);
  }
  // Un tbody par zone : son titre reste collé sous les en-têtes tant qu'on est dans la zone, puis le titre de la
  // zone suivante le remplace.
  for (const [zone, items] of zones) {
    const group = el('tbody', 'tk-zone-group');
    const tr = el('tr', 'tk-zone');
    const td = el('td', null, zone);
    td.colSpan = repos.length + 1;
    tr.append(td);
    group.append(tr);
    for (const s of items) {
      group.append(specRow(s, repos));
      if (openSpec === s.id) group.append(specDetail(s, repos));
    }
    table.append(group);
  }
  const wrap = el('div', 'tk-matrix-wrap');
  wrap.append(table);
  sec.append(wrap);
  if (essenceDone && dropped.length) {
    const more = el('button', 'tk-more tk-show-dropped', showDropped
      ? `Masquer les specs abandonnées (${dropped.length})`
      : `Afficher les specs abandonnées (${dropped.length})`);
    more.type = 'button';
    more.onclick = () => { showDropped ? showingDropped.delete(state.current) : showingDropped.add(state.current); render(); };
    sec.append(more);
  }
  return sec;
}

const showingDropped = new Set(); // sessions où l'on affiche aussi les specs abandonnées (après l'essence)

function specRow(s, repos) {
  const tr = el('tr', `tk-spec ${s.status}${openSpec === s.id ? ' open' : ''}`);
  const [icon, label] = SPEC[s.status] || ['?', s.status];
  const main = el('td', 'tk-spec-main');
  const line = el('div', 'tk-spec-line');
  line.append(el('span', `tk-status ${s.status}`, icon), el('span', 'tk-id', s.id), el('span', 'tk-text', s.text));
  if (specInvestigating(s)) line.append(el('span', 'tk-investigating', '🔎 enquête'));
  const d = pendingFor().specs.get(s.id);
  if (d) {
    const chip = el('span', `tk-decision ${d.action}`, DECISION[d.action]);
    chip.title = `${DECISION_LONG[d.action]}${d.comment ? ` : ${d.comment}` : ''} — pas encore envoyé à l’agent`;
    line.append(chip);
  }
  main.append(line);
  main.title = `${s.id} · ${label}`;
  tr.append(main);
  for (const r of repos) {
    const c = s.coverage?.[r];
    // « doing » : l'agent est dessus s'il travaille (bleu, animé) ; sinon la case est en pause (jaune).
    let status = c?.status || 'unset';
    if (status === 'doing' && !agentWorking()) status = 'paused';
    const [ic, lab] = c ? COVER[status] || COVER[c.status] || ['?', c.status] : ['', 'non renseigné'];
    // Une case qui vient de passer à faite (depuis le dernier affichage) s'allume.
    const key = `${ticket.key}:${s.id}:${r}`;
    const before = seenCells.get(key);
    seenCells.set(key, c?.status);
    const fresh = before !== undefined && before !== c?.status && (c?.status === 'done' || c?.status === 'verified');
    const td = el('td', `tk-cell ${status}${fresh ? ' fresh' : ''}`);
    td.append(el('span', 'ic', ic));
    td.title = `${r} : ${lab}${c?.note ? ` — ${c.note}` : ''}`;
    tr.append(td);
  }
  if (Object.values(s.coverage || {}).some((c) => c.status === 'doing') && agentWorking()) tr.classList.add('working');
  tr.tabIndex = 0;
  tr.onclick = () => { openSpec = openSpec === s.id ? null : s.id; render(); };
  tr.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tr.onclick(); } };
  return tr;
}

/** L'utilisateur a dit « je ne sais pas » sur cette spec et l'agent n'y a pas encore répondu. */
const specInvestigating = (s) => s.history?.at(-1)?.by === 'utilisateur' && String(s.history.at(-1).reason || '').startsWith('à vérifier');

function specDetail(s, repos) {
  const tr = el('tr', 'tk-detail');
  const td = el('td');
  td.colSpan = repos.length + 1;
  const [, label] = SPEC[s.status] || ['', s.status];
  td.append(el('p', 'tk-detail-text', s.text));
  td.append(el('p', 'tk-meta', `${label} · origine : ${s.origin || 'ticket'}`));
  // Couverture détaillée (preuves)
  const proofs = repos.filter((r) => s.coverage?.[r]?.note);
  if (proofs.length) {
    const ul = el('ul', 'tk-proofs');
    for (const r of proofs) ul.append(el('li', null, `${r} : ${s.coverage[r].note}`));
    td.append(ul);
  }
  // Historique
  if (s.history?.length > 1) {
    const h = el('details', 'tk-history');
    h.append(el('summary', null, `Historique (${s.history.length})`));
    const ul = el('ul');
    for (const e of [...s.history].reverse()) {
      const when = new Date(e.at).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      const li = el('li');
      li.append(el('span', 'tk-when', `${when} · ${e.by === 'utilisateur' ? 'toi' : 'agent'}`), ` ${e.event || (SPEC[e.status]?.[1] ?? e.status)}`);
      if (e.reason) li.append(el('div', 'tk-reason', e.reason));
      if (e.before) li.append(el('div', 'tk-before', `avant : ${e.before}`));
      ul.append(li);
    }
    h.append(ul);
    td.append(h);
  }
  // Actions de l'utilisateur
  if (s.status !== 'dropped') {
    const actions = el('div', 'tk-actions');
    const comment = el('textarea', 'tk-comment');
    comment.rows = 2;
    keepDraft(comment, `spec:${s.id}`);
    comment.placeholder = 'Ce qui ne va pas, ou un commentaire pour la validation…';
    comment.onclick = (e) => e.stopPropagation();
    comment.onkeydown = (e) => e.stopPropagation();
    const err = el('span', 'tk-error');
    // Valider, contester, « je ne sais pas » : la décision est mise de côté (un second clic l'annule) et part
    // avec les autres par « Envoyer à l'agent » ; l'agent ne travaille pas à chaque clic.
    const decided = pendingFor().specs;
    const current = decided.get(s.id)?.action;
    const act = (action) => (e) => {
      e.stopPropagation();
      err.textContent = '';
      const note = comment.value.trim();
      if (current === action) decided.delete(s.id);
      else if (action === 'contest' && !note) { err.textContent = 'Dis d’abord ce qui ne va pas, dans le champ.'; comment.focus(); return; }
      else decided.set(s.id, { action, comment: note });
      render();
    };
    comment.placeholder = 'Un commentaire, ou ce qui ne va pas dans cette spec…';
    comment.addEventListener('input', () => { const d = decided.get(s.id); if (d) { d.comment = comment.value.trim(); updateSendBar(); } });
    const mk = (action, label, title) => {
      const b = el('button', `tk-decide ${action}`, label);
      b.type = 'button';
      b.title = title;
      b.setAttribute('aria-pressed', String(current === action));
      b.onclick = act(action);
      return b;
    };
    actions.append(comment);
    if (s.status === 'proposed' || s.status === 'modified') actions.append(mk('validate', '✓ Valider', 'Valider cette spec (envoyé avec le reste)'));
    const unknown = mk('unknown', 'Je ne sais pas', 'L’agent enquêtera (tickets Jira, historique du code) puis reformulera la spec ou expliquera pourquoi elle tient');
    unknown.disabled = specInvestigating(s);
    actions.append(mk('contest', 'Contester', 'Contester cette spec : dis ce qui ne va pas dans le champ'), unknown, err);
    td.append(actions);
  }
  tr.append(td);
  return tr;
}

// ---------- MR ----------

function mrs() {
  const repos = ticket.repos || [];
  const sec = section('Dépôts et MR');
  if (!repos.length) {
    sec.append(el('p', 'tk-empty', 'Les dépôts apparaîtront dès que l’agent les aura identifiés.'));
    return sec;
  }
  const ul = el('ul', 'tk-mrs');
  for (const r of repos) {
    const li = el('li');
    const name = el('span', 'tk-mr-repo', r.name);
    if (r.path) name.title = r.path;
    li.append(name, el('code', 'tk-branch', r.branch || '— pas de branche'));
    const status = el('span', 'tk-mr-status');
    if (r.mr?.url) {
      const a = el('a', null, r.mr.url.match(/(!|merge_requests\/)(\d+)/)?.[2] ? `!${r.mr.url.match(/(!|merge_requests\/)(\d+)/)[2]}` : 'MR');
      a.href = r.mr.url;
      a.target = '_blank';
      a.rel = 'noopener';
      status.append(a, el('span', `tk-mr-state ${r.mr.state}`, MR_STATE[r.mr.state] || r.mr.state));
      if (r.mr.ci) {
        const [ic, lab] = CI[r.mr.ci] || ['', r.mr.ci];
        const ci = el('span', `tk-ci ${r.mr.ci}`, ic);
        ci.title = lab;
        status.append(ci);
      }
    } else {
      status.append(el('span', 'tk-mr-state none', 'pas de MR'));
    }
    li.append(status);
    // Le point GitLab sur cette MR : relecteurs, approbation, fils à résoudre, retours des collègues et de la review.
    const th = threads.agentId === state.current ? threads.byRepo[r.name] : null;
    if (th?.error) {
      const badge = el('span', 'tk-mr-review error', 'MR illisible dans GitLab');
      badge.title = th.error;
      li.append(badge);
    } else if (th) {
      li.append(...mrDetails(r, th));
    }
    ul.append(li);
  }
  sec.append(ul);
  return sec;
}

/** « Rachelle Wood » → « Rachelle W. » */
function shortName(name) {
  const [first, ...rest] = String(name || '?').trim().split(/\s+/);
  return rest.length ? `${first} ${rest[rest.length - 1][0].toUpperCase()}.` : first;
}
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;
const openLists = new Set(); // listes de discussions dépliées : « agent:dépôt »

/** Relecteurs et approbation, badges (fils à résoudre, retours des collègues), liste des discussions. */
function mrDetails(r, th) {
  const out = [];
  // Relecteurs (✓ : a approuvé) et état de l'approbation.
  const meta = el('div', 'tk-mr-meta');
  const who = el('span', 'tk-mr-reviewers');
  if (th.reviewers?.length) {
    who.append(el('span', 'tk-mr-label', 'Relecture'));
    for (const rv of th.reviewers) {
      const chip = el('span', `tk-mr-person${rv.approved ? ' approved' : ''}`, `${rv.approved ? '✓ ' : ''}${shortName(rv.name)}`);
      chip.title = `${rv.name} (@${rv.username})${rv.approved ? ' a approuvé' : ' n’a pas encore approuvé'}`;
      who.append(chip);
    }
  } else {
    who.append(el('span', 'tk-mr-label', 'Aucun relecteur assigné'));
  }
  meta.append(who);
  const ap = th.approval;
  if (ap) {
    const by = ap.by.map((p) => p.name).join(', ');
    const chip = ap.approved && !ap.left ? el('span', 'tk-mr-approval ok', '✓ Approuvée')
      : ap.by.length ? el('span', 'tk-mr-approval partial', `${ap.by.length} approbation${ap.by.length > 1 ? 's' : ''} · ${ap.left} manquante${ap.left > 1 ? 's' : ''}`)
        : el('span', 'tk-mr-approval none', 'Pas encore approuvée');
    chip.title = ap.by.length ? `Approuvée par ${by}` : ap.left ? `${plural(ap.left, 'approbation')} requise${ap.left > 1 ? 's' : ''}` : 'Aucune approbation';
    meta.append(chip);
  }
  out.push(meta);

  // Badges : fils à résoudre (avec ceux des collègues nommés), retours des collègues.
  const list = th.threads || [];
  const openOf = list.filter((t) => t.resolvable && !t.resolved);
  const badges = el('div', 'tk-mr-badges');
  if (th.open) {
    const byPerson = new Map();
    for (const t of openOf.filter((t) => t.origin === 'others')) byPerson.set(shortName(t.author.name), (byPerson.get(shortName(t.author.name)) || 0) + 1);
    const fromReview = openOf.filter((t) => t.origin === 'review').length;
    const parts = [...byPerson].map(([n, c]) => `${c} de ${n}`);
    let text = `${plural(th.open, 'fil')} à résoudre`;
    if (parts.length) text += ` dont ${parts.join(', ')}`;
    const b = el('span', 'tk-mr-review pending', text);
    b.title = [parts.length && `Collègues : ${parts.join(', ')}`, fromReview && `Review claude-ui : ${fromReview}`,
      th.resolved && `${plural(th.resolved, 'fil')} déjà résolu${th.resolved > 1 ? 's' : ''}`].filter(Boolean).join('\n');
    badges.append(b);
  } else if (th.resolved) {
    badges.append(el('span', 'tk-mr-review clear', `${plural(th.resolved, 'fil')} résolu${th.resolved > 1 ? 's' : ''}`));
  } else if (ticket.steps?.review?.status !== 'todo') {
    badges.append(el('span', 'tk-mr-review none', 'aucun fil à résoudre'));
  }
  const others = list.filter((t) => t.origin === 'others');
  if (others.length) {
    const names = [...new Set(others.map((t) => shortName(t.author.name)))];
    const b = el('span', 'tk-mr-review others', `${plural(others.length, 'retour')} de ${names.length > 2 ? `${names.length} collègues` : names.join(' et ')}`);
    b.title = 'Fils et commentaires laissés par d’autres personnes que l’auteur de la MR';
    badges.append(b);
  }
  if (badges.childElementCount) out.push(badges);

  // Les discussions elles-mêmes, par origine (les robots à part, repliés).
  const groups = [
    ['others', 'Collègues'],
    ['review', 'Review claude-ui'],
    ['author', `Auteur (${shortName(th.author?.name)})`],
  ].map(([origin, label]) => [label, list.filter((t) => t.origin === origin)]).filter(([, items]) => items.length);
  if (groups.length) {
    const key = `${state.current}:${r.name}`;
    const det = el('details', 'tk-mr-threads');
    det.open = openLists.has(key);
    det.ontoggle = () => { if (det.open) openLists.add(key); else openLists.delete(key); };
    const total = groups.reduce((n, [, items]) => n + items.length, 0);
    det.append(el('summary', null, `Discussions (${total})`));
    for (const [label, items] of groups) {
      det.append(el('div', 'tk-mr-group', label));
      // Ouverts d'abord, puis commentaires, puis résolus ; les plus récents en tête.
      const rank = (t) => (t.resolvable && !t.resolved ? 0 : !t.resolvable ? 1 : 2);
      for (const t of [...items].sort((a, b) => rank(a) - rank(b) || String(b.at).localeCompare(String(a.at)))) {
        const a = el('a', `tk-thread ${t.resolvable ? (t.resolved ? 'resolved' : 'open') : 'comment'}`);
        a.href = t.url;
        a.target = '_blank';
        a.rel = 'noopener';
        const icon = t.resolvable ? (t.resolved ? '✓' : '●') : '💬';
        const ic = el('span', 'tk-thread-icon', icon);
        ic.title = t.resolvable ? (t.resolved ? 'Fil résolu' : 'Fil à résoudre') : 'Commentaire (rien à résoudre)';
        const head = el('span', 'tk-thread-head');
        head.append(el('span', 'tk-thread-author', shortName(t.author.name)));
        if (t.file) head.append(el('span', 'tk-thread-file', t.file.split('/').pop()));
        if (t.replies) head.append(el('span', 'tk-thread-replies', `↩ ${t.replies}`));
        a.append(ic, head, el('span', 'tk-thread-text', t.text || '…'));
        if (t.file) a.title = t.file;
        det.append(a);
      }
    }
    out.push(det);
  }
  return out;
}

function section(title, meta = '') {
  const sec = el('section', 'tk-section');
  const h = el('h3');
  h.append(el('span', null, title));
  if (meta) h.append(el('span', 'tk-count', meta));
  sec.append(h);
  return sec;
}

// ---------- Affichage, suivi, arrêt ----------

function toggleCollapsed(force) {
  const agent = currentAgent();
  if (!agent) return;
  const next = force ?? !isCollapsed(agent.id);
  try { localStorage.setItem(collapsedKey(agent.id), next ? '1' : ''); } catch {}
  render();
}

export function bindTicket() {
  $('#ticket-toggle').onclick = () => toggleCollapsed();
  $('#ticket-unfollow').onclick = async () => {
    if (!ticket || !confirm(`Arrêter le suivi de ${ticket.key || 'ce ticket'} ? Le panneau et son contenu (specs, historique) seront supprimés ; la conversation est gardée.`)) return;
    await api('DELETE', `/api/agents/${state.current}/ticket`);
    ticket = null;
    render();
  };
  // Le panneau suit l'agent affiché.
  window.addEventListener('agent-selected', (e) => loadTicket(e.detail));
}
