import { api } from './api.js';
import { clearLog, renderEvent } from './chat.js';
import { $, isTouch } from './dom.js';
import { modeOf, renderMode } from './modes.js';
import { attentionOf, markSeen, notifyFromEvent, onAttentionChange } from './notify.js';
import { clearPendingImages, hasPendingImages, pendingImages } from './paste.js';
import { currentAgent, state } from './state.js';

// ---------- Liste et en-tête ----------

export async function refreshAgents() {
  state.agents = await api('GET', '/api/agents');
  renderAgents();
}

export function renderAgents() {
  const agent = currentAgent();
  // Pendant un renommage, ne pas reconstruire la liste (le champ en cours de saisie serait perdu) :
  // elle l'est à la fin du renommage.
  if ($('#agents .rename-input')) {
    if (agent) renderHeader(agent);
    return;
  }
  const ul = $('#agents');
  ul.innerHTML = '';
  // Regroupement par dossier de travail, dans l'ordre où chaque dossier apparaît.
  const groups = new Map();
  for (const a of state.agents) {
    const cwd = (a.cwd || '').replace(/\/+$/, '');
    if (!groups.has(cwd)) groups.set(cwd, []);
    groups.get(cwd).push(a);
  }
  for (const [cwd, agents] of groups) {
    const head = document.createElement('li');
    head.className = 'group';
    head.setAttribute('role', 'presentation');
    head.textContent = cwd ? shortPath(cwd) : '(dossier du serveur)';
    head.title = cwd;
    ul.append(head);
    for (const a of agents) ul.append(agentItem(a));
  }
  if (agent) renderHeader(agent);
}

function agentItem(a) {
  const li = document.createElement('li');
  li.className = a.id === state.current ? 'active' : '';
  // Signalement : attend ta réponse, ou a terminé pendant que tu étais ailleurs (voir notify.js).
  const attn = attentionOf(a.id);
  const badge = attn === 'waiting' ? '<span class="attn waiting" title="Attend ta réponse">à toi</span>'
    : attn === 'done' ? '<span class="attn done" title="A terminé pendant que tu étais ailleurs">nouveau</span>' : '';
  li.dataset.id = a.id;
  li.innerHTML = `<span class="dot ${a.status}"></span><span class="label"><span class="name"></span><span class="sub"></span></span>${modeBadge(a)}${badge}<button class="rename-agent" type="button">✎</button><button class="close-agent" type="button">✕</button>`;
  li.querySelector('.name').textContent = a.name;
  li.title = a.name;
  renderSub(li, a);
  const close = li.querySelector('.close-agent');
  close.title = `Fermer « ${a.name} »`;
  close.setAttribute('aria-label', close.title);
  close.onclick = (e) => { e.stopPropagation(); closeAgent(a.id); };
  const rename = li.querySelector('.rename-agent');
  rename.title = `Renommer « ${a.name} »`;
  rename.setAttribute('aria-label', rename.title);
  rename.onclick = (e) => { e.stopPropagation(); renameInline(li, a); };
  li.querySelector('.name').ondblclick = (e) => { e.stopPropagation(); renameInline(li, a); };
  li.onclick = () => selectAgent(a.id);
  return li;
}

const STATUS_LABELS = { idle: 'prêt', busy: 'en cours', waiting: 'attend ta réponse', stopped: 'arrêté', error: 'erreur' };
const PERMISSION_LABELS = { auto: 'auto', acceptEdits: 'éditions auto', default: 'permissions par défaut', plan: 'plan', bypassPermissions: '⚠ sans permissions' };
const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
let home = '';
export const setHome = (dir) => { home = dir || ''; };
const shortPath = (p) => {
  const s = home && (p === home || p.startsWith(`${home}/`)) ? `~${p.slice(home.length)}` : p;
  if (s.length <= 48) return s;
  // Chemin long : on garde le début et les deux derniers dossiers, les plus parlants.
  const parts = s.split('/');
  return parts.length > 4 ? `${parts.slice(0, 2).join('/')}/…/${parts.slice(-2).join('/')}` : s;
};

// ---------- Renommer un agent depuis la liste ----------
// ✎ (ou double-clic sur le nom) : le nom devient un champ. Entrée ou clic ailleurs : enregistre ; Échap : annule.

function renameInline(li, a) {
  const name = li.querySelector('.name');
  if (li.classList.contains('renaming')) return;
  li.classList.add('renaming');
  const input = document.createElement('input');
  input.className = 'rename-input';
  input.value = a.name;
  input.setAttribute('aria-label', 'Nouveau nom');
  name.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const value = input.value.trim();
    input.remove(); // libère la liste (voir renderAgents)
    if (save && value && value !== a.name) {
      a.name = value; // affichage immédiat, confirmé par le serveur
      try { await api('PATCH', `/api/agents/${a.id}`, { name: value }); } catch (err) { alert(`Renommage impossible : ${err.message}`); }
      await refreshAgents();
    } else {
      renderAgents();
    }
  };
  input.onclick = (e) => e.stopPropagation();
  input.onkeydown = (e) => {
    e.stopPropagation(); // ni envoi, ni interruption de l'agent
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  };
  input.onblur = () => finish(true);
}

// ---------- Ligne d'état sous chaque agent ----------

const elapsed = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h${String(m % 60).padStart(2, '0')}` : `${Math.floor(h / 24)} j`;
};
const ago = (ts) => (Date.now() - ts < 60_000 ? 'à l’instant' : `il y a ${elapsed(Date.now() - ts)}`);

/** « attend ta réponse », « en cours · 2 min », « prêt · il y a 5 min »… */
function renderSub(li, a) {
  const sub = li.querySelector('.sub');
  let text;
  if (a.status === 'waiting') text = 'attend ta réponse';
  else if (a.status === 'busy') text = `en cours · ${elapsed(Date.now() - (a.turnStartedAt || Date.now()))}`;
  else if (a.status === 'error') text = 'erreur';
  else text = [a.status === 'stopped' ? 'arrêté' : 'prêt', a.lastEventAt && ago(a.lastEventAt)].filter(Boolean).join(' · ');
  // Session ticket : la clé et l'étape en cours d'abord.
  if (a.ticket) {
    const label = { branch: 'branche', essence: 'essence', plan: 'plan', dev: 'dév', mr: 'MR', review: 'review' }[a.ticket.step] || a.ticket.step;
    text = `${a.ticket.key || 'ticket à choisir'} · ${label}${a.ticket.stepStatus === 'done' ? ' ✓' : a.ticket.stepStatus === 'blocked' ? ' !' : ''} · ${text}`;
  }
  sub.textContent = text;
  sub.className = `sub ${a.status}`;
}

// Les durées avancent : on rafraîchit seulement ces lignes, sans reconstruire la liste.
setInterval(() => {
  for (const li of document.querySelectorAll('#agents li[data-id]')) {
    const a = state.agents.find((x) => x.id === li.dataset.id);
    if (a) renderSub(li, a);
  }
}, 15_000);

// Mode de l'agent dans la liste : haut-parleur pour Voix, nom du mode pour un mode perso.
function modeBadge(a) {
  const mode = modeOf(a);
  if (!mode || mode.id === 'text') return '';
  if (mode.id === 'voice') return VOICE_ICON;
  const tag = document.createElement('span');
  tag.className = 'mode-tag';
  tag.title = `Comportement : ${mode.name}`;
  tag.textContent = mode.name;
  return tag.outerHTML;
}

// Agents en mode voix : petite icône haut-parleur dans la liste.
const VOICE_ICON = '<svg class="voice-ic" viewBox="0 0 16 16" role="img" aria-label="mode voix"><title>Mode voix</title><path d="M2.5 6h2.2L8 3.2v9.6L4.7 10H2.5z"/><path class="wave" d="M10.6 5.6a3.4 3.4 0 0 1 0 4.8"/></svg>';

function renderHeader(agent) {
  renderMode(agent);
  $('#agent-name').textContent = agent.name;

  const status = $('#agent-status');
  status.className = `pill ${agent.status}`;
  status.querySelector('.dot').className = `dot ${agent.status}`;
  status.querySelector('.label').textContent = STATUS_LABELS[agent.status] || agent.status;

  const cwd = agent.cwd || '';
  $('#agent-path .path-text').textContent = cwd ? shortPath(cwd) : '(dossier du serveur)';
  $('#agent-path').title = isLocal ? `${cwd}\nCliquer pour ouvrir dans le Finder` : cwd;
  $('#agent-path').disabled = !isLocal || !cwd;
  $('#copy-path').hidden = !cwd;

  const tags = $('#agent-tags');
  tags.innerHTML = '';
  const add = (text, cls = '') => {
    const t = document.createElement('span');
    t.className = `tag ${cls}`;
    t.textContent = text;
    tags.append(t);
  };
  add(agent.model || 'modèle par défaut');
  if (agent.permissionMode) add(PERMISSION_LABELS[agent.permissionMode] || agent.permissionMode, agent.permissionMode === 'bypassPermissions' ? 'warn' : '');
  for (const c of agent.channels || []) add(`⇄ ${c.type}`);
  for (const m of agent.mods || []) add(`→ ${m.type}`);

  // Bouton principal selon l'état : interrompre une réponse, ou relancer un process arrêté.
  const run = $('#run-control');
  const answering = agent.status === 'busy' || agent.status === 'waiting';
  const running = agent.status === 'idle' || answering;
  if (answering) Object.assign(run, { hidden: false, textContent: '■ Interrompre', className: 'run warn' });
  else if (!running) Object.assign(run, { hidden: false, textContent: '▶ Démarrer', className: 'run' });
  else run.hidden = true;
  run.dataset.action = answering ? 'interrupt' : 'start';
  $('#stop-agent').disabled = !running;
  renderThinking(agent);
}

// ---------- Indicateur « l'agent travaille » en bas du chat ----------

// Début du tour en cours : fourni par le serveur (turnStartedAt) ; à défaut, le moment où la page
// a vu l'agent travailler pour la première fois (page chargée en plein tour, ancien serveur).
const seenBusy = new Map();
let thinkingTimer = null;

function turnStart(agent) {
  if (agent.turnStartedAt) return agent.turnStartedAt;
  if (!seenBusy.has(agent.id)) seenBusy.set(agent.id, Date.now());
  return seenBusy.get(agent.id);
}

function renderThinking(agent) {
  const box = $('#thinking');
  clearInterval(thinkingTimer);
  const active = agent && (agent.status === 'busy' || agent.status === 'waiting');
  // La ligne prend de la place au fil : s'il était en bas, il y reste (sinon le bas de la dernière bulle est caché).
  const log = $('#log');
  const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  box.hidden = !active;
  if (stick) log.scrollTop = log.scrollHeight;
  if (!active) return;
  box.classList.toggle('waiting', agent.status === 'waiting');
  const label = box.querySelector('.label');
  const tick = () => {
    if (agent.status === 'waiting') { label.textContent = 'Attend ta réponse ↑'; return; }
    const s = Math.max(0, Math.round((Date.now() - turnStart(agent)) / 1000));
    label.textContent = `Travaille… ${s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')}`}`;
  };
  tick();
  thinkingTimer = setInterval(tick, 1000);
}

export async function selectAgent(id, { focus = true } = {}) {
  state.current = id;
  markSeen(id);
  window.dispatchEvent(new CustomEvent('agent-selected', { detail: id })); // ex. panneau Voix
  $('#empty').hidden = true;
  $('#chat').hidden = false;
  document.body.classList.add('show-chat');
  renderAgents();
  clearLog();
  for (const evt of await api('GET', `/api/agents/${id}/history`)) renderEvent(evt);
  $('#log').scrollTop = $('#log').scrollHeight;
  if (focus && !isTouch) $('#input').focus();
}

/** Événement temps réel d'un agent. */
export function onAgentEvent(evt) {
  // Un message a été modifié et renvoyé : le fil a changé côté serveur, on le recharge.
  if (evt.type === 'rewound') {
    if (evt.agentId === state.current) selectAgent(evt.agentId, { focus: false });
    return;
  }
  if (evt.type === 'status') {
    const agent = state.agents.find((a) => a.id === evt.agentId);
    if (agent) {
      const active = (s) => s === 'busy' || s === 'waiting';
      if (!active(evt.status) || !active(agent.status)) seenBusy.delete(agent.id); // nouveau tour, ou tour fini
      agent.status = evt.status;
      if ('turnStartedAt' in evt) agent.turnStartedAt = evt.turnStartedAt;
      if ('background' in evt) agent.background = evt.background || 0;
      renderAgents();
    }
    return;
  }
  notifyFromEvent(evt);
  const agent = state.agents.find((a) => a.id === evt.agentId);
  if (agent && evt.ts) agent.lastEventAt = evt.ts;
  if (evt.agentId === state.current) renderEvent(evt);
}
onAttentionChange(() => renderAgents());
window.addEventListener('modes-changed', () => renderAgents());

// ---------- Actions ----------

/**
 * Ferme un agent : arrête son process et le retire de la liste (historique de l'UI supprimé).
 * La session Claude Code reste sur disque et peut être reprise à la création d'un agent.
 */
async function closeAgent(id) {
  await api('DELETE', `/api/agents/${id}`);
  if (state.current === id) {
    state.current = null;
    $('#chat').hidden = true;
    $('#empty').hidden = false;
    document.body.classList.remove('show-chat');
  }
  refreshAgents();
}

function toggleMenu(open = $('#agent-menu').hidden) {
  $('#agent-menu').hidden = !open;
  $('#more').setAttribute('aria-expanded', String(open));
}

export function bindAgentActions() {
  // Sur mobile : liste des agents et conversation sont deux écrans distincts.
  $('#back').onclick = () => document.body.classList.remove('show-chat');

  $('#more').onclick = (e) => { e.stopPropagation(); toggleMenu(); };
  document.addEventListener('click', (e) => { if (!e.target.closest('.menu-wrap')) toggleMenu(false); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing) return;
    // Échap ferme d'abord le menu ⋯ ; sinon, depuis le chat, interrompt la réponse en cours.
    if (!$('#agent-menu').hidden) return toggleMenu(false);
    if (document.querySelector('dialog[open]') || $('#chat').hidden) return;
    if (['busy', 'waiting'].includes(currentAgent()?.status)) {
      e.preventDefault();
      api('POST', `/api/agents/${state.current}/interrupt`);
    }
  });
  $('#agent-menu').addEventListener('click', (e) => { if (e.target.closest('button')) toggleMenu(false); });

  $('#run-control').onclick = (e) => api('POST', `/api/agents/${state.current}/${e.currentTarget.dataset.action}`);
  $('#stop-agent').onclick = () => api('POST', `/api/agents/${state.current}/stop`);

  $('#agent-path').onclick = () => api('POST', `/api/agents/${state.current}/reveal`).catch((err) => alert(err.message));
  $('#copy-path').onclick = async () => {
    const cwd = currentAgent()?.cwd;
    if (!cwd) return;
    await navigator.clipboard.writeText(cwd);
    const btn = $('#copy-path');
    btn.classList.add('done');
    btn.title = 'Copié !';
    setTimeout(() => { btn.classList.remove('done'); btn.title = 'Copier le chemin'; }, 1500);
  };

  $('#delete-agent').onclick = () => {
    const agent = currentAgent();
    if (agent && confirm(`Supprimer l'agent « ${agent.name} » et son historique ?`)) closeAgent(agent.id);
  };

  $('#composer').onsubmit = async (e) => {
    e.preventDefault();
    const text = $('#input').value.trim();
    if ((!text && !hasPendingImages()) || !state.current) return;
    const images = pendingImages();
    $('#input').value = '';
    autoGrow();
    try {
      await api('POST', `/api/agents/${state.current}/messages`, { text, ...(images.length && { images }) });
      clearPendingImages();
    } catch (err) {
      $('#input').value = text; // rien n'est perdu : texte et images restent dans la zone de saisie
      autoGrow();
      alert(`Message non envoyé : ${err.message}`);
    }
  };
  // La zone de saisie grandit avec le texte (jusqu'à 40 % de la hauteur de la fenêtre), puis défile.
  const autoGrow = () => {
    const input = $('#input');
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight + 2, window.innerHeight * 0.4)}px`;
  };
  $('#input').addEventListener('input', autoGrow);
  $('#input').onkeydown = (e) => {
    // Sur mobile, Entrée = retour à la ligne ; on envoie avec le bouton.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !isTouch) { e.preventDefault(); $('#composer').requestSubmit(); }
  };
}
