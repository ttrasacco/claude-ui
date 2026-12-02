import { api } from './api.js';
import { $ } from './dom.js';
import { refreshAgents, selectAgent } from './agents.js';
import { state } from './state.js';

// ---------- « Commencer un ticket » (barre latérale) ----------
// Un champ qui propose les tickets Jira assignés à l'utilisateur (liste récupérée par le serveur, voir
// lib/jira-assigned.js) ; on peut aussi taper une clé ou coller un lien. Choisir un ticket ouvre une nouvelle
// session qui le suit (ou celle qui le suit déjà).

let jira = { items: [], at: 0, error: null, loading: false };
let active = 0; // option surlignée (clavier)
let options = []; // options affichées : { key, title, status, url, agentId? }

const input = () => $('#ticket-start-input');
const list = () => $('#ticket-start-list');
const KEY_RE = /(?:browse\/|selectedIssue=)([A-Za-z][A-Za-z0-9]+-\d+)|^([A-Za-z][A-Za-z0-9]+-\d+)$/;

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

function ago(ts) {
  if (!ts) return '';
  const min = Math.round((Date.now() - ts) / 60000);
  if (min < 1) return 'à l’instant';
  if (min < 60) return `il y a ${min} min`;
  return `il y a ${Math.round(min / 60)} h`;
}

/** Session qui suit déjà ce ticket, s'il y en a une. */
const sessionOf = (key) => state.agents.find((a) => a.ticket?.key === key)?.id;

function render() {
  const box = list();
  if (box.hidden) return;
  const q = input().value.trim();
  const typed = q.match(KEY_RE);
  const typedKey = typed && (typed[1] || typed[2]).toUpperCase();
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = jira.items.filter((t) => !typedKey && words.every((w) => `${t.key} ${t.title}`.toLowerCase().includes(w)));
  options = [];
  // Une clé ou un lien tapé : le commencer directement (même s'il n'est pas dans la liste).
  if (typedKey) {
    const known = jira.items.find((t) => t.key === typedKey);
    options.push({ key: typedKey, title: known?.title || '', status: known?.status || '', url: known?.url || (q.startsWith('http') ? q : '') });
  }
  options.push(...matches);
  for (const o of options) o.agentId = sessionOf(o.key);
  active = Math.min(active, Math.max(0, options.length - 1));

  const head = el('div', 'ts-head');
  const label = jira.loading ? 'Recherche de tes tickets Jira…'
    : jira.error && !jira.items.length ? 'Tickets Jira indisponibles'
      : `Mes tickets Jira${jira.at ? ` · ${ago(jira.at)}` : ''}`;
  head.append(el('span', jira.loading ? 'ts-loading' : null, label));
  const refresh = el('button', 'ts-refresh', '↻');
  refresh.type = 'button';
  refresh.title = 'Rechercher à nouveau dans Jira';
  refresh.disabled = jira.loading;
  refresh.onmousedown = (e) => e.preventDefault(); // garder le focus dans le champ
  refresh.onclick = () => load(true);
  head.append(refresh);

  const items = options.map((o, i) => {
    const b = el('div', `ts-option${i === active ? ' active' : ''}`);
    b.id = `ts-opt-${i}`;
    b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', String(i === active));
    const top = el('div', 'ts-line');
    top.append(el('span', 'ts-key', o.key));
    if (o.agentId) top.append(el('span', 'ts-badge', 'session ouverte'));
    else if (o.status) top.append(el('span', 'ts-status', o.status));
    b.append(top);
    if (o.title) b.append(el('div', 'ts-title', o.title));
    else if (typedKey && i === 0) b.append(el('div', 'ts-title muted', 'Commencer ce ticket'));
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = () => choose(o);
    b.onmousemove = () => { if (active !== i) { active = i; highlight(); } };
    return b;
  });
  const foot = [];
  if (jira.error && !jira.loading) foot.push(el('p', 'ts-note error', jira.error));
  if (!options.length && !jira.loading) {
    foot.push(el('p', 'ts-note', q ? 'Aucun de tes tickets ne correspond. Tape une clé (PROJ-123) ou colle un lien Jira.'
      : 'Aucun ticket en cours ne t’est assigné. Tape une clé (PROJ-123) ou colle un lien Jira.'));
  }
  box.replaceChildren(head, ...items, ...foot);
  input().setAttribute('aria-activedescendant', options.length ? `ts-opt-${active}` : '');
}

function highlight() {
  list().querySelectorAll('.ts-option').forEach((b, i) => {
    b.classList.toggle('active', i === active);
    b.setAttribute('aria-selected', String(i === active));
    if (i === active) b.scrollIntoView({ block: 'nearest' });
  });
  input().setAttribute('aria-activedescendant', `ts-opt-${active}`);
}

function open() {
  if (!list().hidden) return;
  list().hidden = false;
  input().setAttribute('aria-expanded', 'true');
  active = 0;
  load(false);
  render();
}

function close() {
  list().hidden = true;
  input().setAttribute('aria-expanded', 'false');
}

async function load(force) {
  try {
    jira = await api('GET', `/api/jira/assigned${force ? '?refresh=1' : ''}`);
  } catch (err) {
    jira = { ...jira, error: err.message };
  }
  render();
}

async function choose(o) {
  close();
  input().value = '';
  if (o.agentId) return selectAgent(o.agentId);
  input().disabled = true;
  input().placeholder = `Ouverture de ${o.key}…`;
  try {
    const { agentId } = await api('POST', '/api/tickets/start', { key: o.key, title: o.title, url: o.url });
    await refreshAgents();
    selectAgent(agentId);
  } catch (err) {
    alert(err.message);
  } finally {
    input().disabled = false;
    input().placeholder = 'Commencer un ticket…';
  }
}

/** Liste mise à jour par le serveur (recherche terminée, ou lancée par un autre onglet). */
export function onJiraAssigned(evt) {
  jira = { items: evt.items || [], at: evt.at, error: evt.error, loading: evt.loading };
  render();
}

export function bindTicketStart() {
  const inp = input();
  inp.addEventListener('focus', open);
  inp.addEventListener('click', open);
  inp.addEventListener('input', () => { active = 0; open(); render(); });
  inp.addEventListener('blur', () => setTimeout(close, 100));
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation(); // pas de raccourcis globaux (Échap interrompt l'agent) pendant la saisie
    if (e.key === 'Escape') { close(); inp.blur(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      open();
      if (options.length) { active = (active + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length; highlight(); }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (options[active]) choose(options[active]);
    }
  });
}
