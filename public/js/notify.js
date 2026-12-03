import { $ } from './dom.js';
import { state } from './state.js';

// ---------- Notifications : un agent attend ta réponse, ou a terminé pendant que tu étais ailleurs ----------
// « Ailleurs » = un autre agent affiché, un autre onglet, ou la fenêtre en arrière-plan.
// Chaque agent dans ce cas est « à voir » : compteur dans le titre de l'onglet (et pastille dans la liste).

const PREF = 'notifications'; // 'on' | 'off' (dans ce navigateur)
const attention = new Map(); // agentId -> 'waiting' | 'done'
const lastText = new Map(); // agentId -> dernier texte de l'agent (aperçu de la notification)
const listeners = new Set();

/** 'waiting' (attend ta réponse), 'done' (a terminé, pas encore vu) ou undefined. */
export const attentionOf = (agentId) => attention.get(agentId);
export const onAttentionChange = (fn) => listeners.add(fn);

const lookingAt = (agentId) => document.visibilityState === 'visible' && document.hasFocus() && state.current === agentId;
const enabled = () => 'Notification' in window && Notification.permission === 'granted' && readPref() !== 'off';
const readPref = () => { try { return localStorage.getItem(PREF); } catch { return null; } };
const writePref = (v) => { try { localStorage.setItem(PREF, v); } catch {} };

function setAttention(agentId, value) {
  if (value) attention.set(agentId, value);
  else attention.delete(agentId);
  const n = attention.size;
  document.title = n ? `(${n}) Claude UI` : 'Claude UI';
  for (const fn of listeners) fn(agentId);
}

/** L'agent affiché a été vu : on retire son signalement (sauf s'il attend toujours une réponse). */
export function markSeen(agentId = state.current) {
  if (!agentId || !lookingAt(agentId)) return;
  if (attention.get(agentId) === 'done') setAttention(agentId, null);
}

const clip = (s, n = 140) => {
  const t = String(s || '').replace(/[`*_#>|]/g, '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

function askSummary(evt) {
  if (evt.toolName === 'AskUserQuestion') return `Question : ${clip(evt.input?.questions?.[0]?.question)}`;
  if (evt.toolName === 'ExitPlanMode') return 'Un plan attend ta validation.';
  const what = evt.input?.command || evt.input?.file_path || evt.input?.url || '';
  return `Autoriser ${evt.toolName} ? ${clip(what, 100)}`;
}

async function show(agentId, title, body) {
  if (!enabled()) return;
  const options = { body, tag: `agent-${agentId}`, renotify: true, data: { agentId }, icon: '/icon-192.png' };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) return reg.showNotification(title, options); // marche aussi en arrière-plan sur mobile
  } catch {}
  const n = new Notification(title, options);
  n.onclick = () => { window.focus(); openAgent(agentId); n.close(); };
}

let openAgent = () => {};
/** Ouvre un agent depuis une notification (branché par main.js sur selectAgent). */
export const setOpenAgent = (fn) => { openAgent = fn; };

/** Appelé pour chaque événement temps réel d'un agent. */
export function notifyFromEvent(evt) {
  const agent = state.agents.find((a) => a.id === evt.agentId);
  if (!agent) return;
  if (evt.type === 'text' && !evt.parent) lastText.set(agent.id, evt.text); // pas le texte d'un sous-agent
  if (evt.type === 'ask') {
    if (lookingAt(agent.id)) return;
    setAttention(agent.id, 'waiting');
    show(agent.id, `${agent.name} attend ta réponse`, askSummary(evt));
  } else if (evt.type === 'ask_done' && attention.get(agent.id) === 'waiting') {
    setAttention(agent.id, null);
  } else if (evt.type === 'result') {
    if (lookingAt(agent.id)) return;
    setAttention(agent.id, 'done');
    show(agent.id, evt.isError ? `${agent.name} : erreur` : `${agent.name} a terminé`, clip(lastText.get(agent.id)) || 'Réponse prête.');
  }
}

// ---------- Bouton cloche (barre latérale) ----------

function renderBell() {
  const bell = $('#notify-toggle');
  if (!('Notification' in window)) { bell.hidden = true; return; }
  const perm = Notification.permission;
  const on = perm === 'granted' && readPref() !== 'off';
  bell.setAttribute('aria-pressed', String(on));
  bell.classList.toggle('denied', perm === 'denied');
  bell.title = perm === 'denied'
    ? 'Notifications bloquées par le navigateur : autorise-les dans les réglages du site'
    : on ? 'Notifications activées (cliquer pour couper)' : 'Activer les notifications : un agent attend ta réponse ou a terminé';
}

export function bindNotifications() {
  const bell = $('#notify-toggle');
  bell.onclick = async () => {
    if (!('Notification' in window) || Notification.permission === 'denied') return renderBell();
    if (Notification.permission === 'default') {
      writePref('on');
      await Notification.requestPermission();
    } else {
      writePref(readPref() === 'off' ? 'on' : 'off');
    }
    renderBell();
  };
  renderBell();
  // Revenir sur la fenêtre ou l'onglet = voir l'agent affiché.
  window.addEventListener('focus', () => markSeen());
  document.addEventListener('visibilitychange', () => markSeen());
  // Clic sur une notification affichée par le service worker.
  navigator.serviceWorker?.addEventListener('message', (e) => {
    if (e.data?.type === 'open-agent') openAgent(e.data.agentId);
  });
}
