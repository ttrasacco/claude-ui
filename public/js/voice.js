import { api } from './api.js';
import { $ } from './dom.js';
import { state } from './state.js';
import { attachShare, initShare } from './voice-share.js';

// ---------- Panneau Voix : lecture à la demande des messages oraux (/oral) ----------
// L'état arrive par SSE ({ type: 'voice', … }), y compris quand la lecture est lancée par curl.
// Deux vues : « Cette conversation » (les messages de l'agent affiché ; Lire et Précédent s'y limitent)
// et « Toutes » (rangée par conversation, la plus récente d'abord).

let snapshot = null;
let listedLatest; // id du message le plus récent connu
let listedCount; // nombre de messages connu (une suppression le change)
let allMessages = []; // tous les messages, avec leur conversation d'origine
let view = 'conversation';
try { view = localStorage.getItem('voice-view') || 'conversation'; } catch {}
const scoped = () => view === 'conversation' && state.current; // Lire / Précédent limités à la conversation

export async function refreshVoice() {
  try {
    onVoiceEvent(await api('GET', '/voice/status'));
  } catch (err) {
    showError(err.message);
  }
}

export function onVoiceEvent(snap) {
  snapshot = snap;
  renderStatus();
  if (!snap.available) renderUnavailable();
  else if (snap.latest !== listedLatest || snap.count !== listedCount) refreshMessages();
  else highlightCurrent();
}

async function refreshMessages() {
  allMessages = await api('GET', '/voice/messages');
  listedLatest = allMessages[0]?.id ?? null;
  listedCount = allMessages.length;
  renderMessages();
}

function item(m) {
  const li = document.createElement('li');
  li.dataset.id = m.id;
  li.innerHTML = `<button class="voice-item-play" aria-label="Lire">▶</button><div><time></time><p></p></div>`;
  li.querySelector('time').textContent = formatTime(m.createdAt);
  li.querySelector('time').dateTime = m.createdAt;
  li.querySelector('p').textContent = m.preview;
  li.querySelector('button').onclick = () => run(`/voice/play/${encodeURIComponent(m.id)}`);
  attachShare(li, m.id);
  // Supprimer le message, comme on ferme une conversation : ✕ au survol, en un clic.
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'voice-item-delete';
  del.textContent = '✕';
  del.title = 'Supprimer ce message';
  del.setAttribute('aria-label', del.title);
  del.onclick = async (e) => {
    e.stopPropagation();
    li.classList.add('removing');
    try {
      onVoiceEvent(await api('DELETE', `/voice/messages/${encodeURIComponent(m.id)}`));
    } catch (err) {
      li.classList.remove('removing');
      showError(err.message);
    }
  };
  li.append(del);
  return li;
}

function empty(html) {
  const li = document.createElement('li');
  li.className = 'voice-empty';
  li.innerHTML = html;
  return li;
}

function renderMessages() {
  if (snapshot && !snapshot.available) return renderUnavailable();
  for (const b of document.querySelectorAll('.voice-view button')) b.setAttribute('aria-checked', String(b.dataset.view === view));
  const ul = $('#voice-messages');
  ul.innerHTML = '';
  if (view === 'conversation') {
    const mine = state.current ? allMessages.filter((m) => m.agentId === state.current) : [];
    if (!mine.length) {
      ul.append(empty(state.current
        ? 'Aucun message oral dans cette conversation. Choisis le comportement <b>Voix</b> (⌥V) pour que l’agent te réponde à l’oral.'
        : 'Ouvre une conversation pour voir ses messages oraux.'));
    }
    for (const m of mine) ul.append(item(m));
  } else {
    if (!allMessages.length) ul.append(empty('Aucun message oral. Choisis le comportement <b>Voix</b> (⌥V) dans une conversation.'));
    // Une section par conversation, dans l'ordre de leur message le plus récent ; la conversation affichée d'abord.
    const groups = new Map();
    for (const m of allMessages) {
      const key = m.agentId || 'none';
      if (!groups.has(key)) groups.set(key, { name: m.agentId ? m.agentName : null, closed: m.agentClosed, list: [] });
      groups.get(key).list.push(m);
    }
    const ordered = [...groups].sort(([a], [b]) => (b === state.current) - (a === state.current));
    for (const [key, g] of ordered) {
      const head = document.createElement('li');
      head.className = `voice-group${key === state.current ? ' current' : ''}`;
      head.setAttribute('role', 'presentation');
      head.textContent = key === 'none' ? 'Hors claude-ui (terminal…)' : `${g.name || 'Conversation'}${g.closed ? ' · fermée' : ''}`;
      const count = document.createElement('span');
      count.textContent = g.list.length;
      head.append(count);
      ul.append(head);
      for (const m of g.list) ul.append(item(m));
    }
  }
  $('#voice-play').title = scoped() ? 'Lire le dernier message de cette conversation' : 'Lire le dernier message';
  $('#voice-prev').title = scoped() ? 'Message précédent de cette conversation' : 'Message précédent';
  highlightCurrent();
}

/** Voix non disponible (Mac non compatible, pas installée) : le panneau ne garde que l'explication. */
function renderUnavailable() {
  const ul = $('#voice-messages');
  ul.innerHTML = '';
  const li = empty('');
  li.textContent = snapshot.unavailable.hint;
  ul.append(li);
}

function renderStatus() {
  const { status, progress, engine, error } = snapshot;
  const dot = $('#voice-dot');
  const label = $('#voice-status');
  $('#voice').classList.toggle('unavailable', !snapshot.available);
  if (!snapshot.available) {
    label.textContent = snapshot.unavailable.label;
    label.title = snapshot.unavailable.hint;
    dot.className = 'dot';
    return;
  }
  let text; let cls;
  if (engine.state === 'failed') { text = 'moteur indisponible'; cls = 'error'; }
  else if (status === 'speaking') { text = progress ? `en lecture · ${progress.index + 1}/${progress.total}` : 'en lecture'; cls = 'busy'; }
  else if (engine.state === 'starting') { text = 'chargement du moteur…'; cls = ''; }
  else { text = 'à l\'arrêt'; cls = 'idle'; }
  label.textContent = text;
  label.title = engine.error || error || '';
  dot.className = `dot ${cls}`;
  $('#voice-stop').disabled = status !== 'speaking';
  if (typeof snapshot.speed === 'number') $('#voice-speed').textContent = speedLabel(snapshot.speed);
  if (error && status === 'idle') showError(error);
}

function highlightCurrent() {
  const exporting = new Set(snapshot?.exporting || []);
  for (const li of document.querySelectorAll('#voice-messages li[data-id]')) {
    li.classList.toggle('exporting', exporting.has(li.dataset.id));
    li.classList.toggle('playing', li.dataset.id === snapshot?.current);
    li.classList.toggle('last', li.dataset.id === snapshot?.lastPlayed);
  }
}

async function run(url) {
  showError('');
  try {
    onVoiceEvent(await api('POST', url));
  } catch (err) {
    showError(err.message);
  }
}

function showError(text) {
  showNote(text, true);
}

let noteTimer;
/** Message sous les boutons du panneau : erreur (reste affichée) ou info (s'efface après 6 s). */
function showNote(text, isError = false) {
  const el = $('#voice-error');
  el.textContent = text;
  el.classList.toggle('info', !isError);
  clearTimeout(noteTimer);
  if (text && !isError) noteTimer = setTimeout(() => { el.textContent = ''; }, 6000);
}

// ---------- Vitesse de lecture ----------

const SPEEDS = [0.75, 1, 1.15, 1.25, 1.5, 1.75, 2];
const speedLabel = (v) => `${String(v).replace('.', ',')}×`;

function toggleSpeedMenu(open = $('#voice-speed-menu').hidden) {
  const menu = $('#voice-speed-menu');
  if (open) {
    menu.innerHTML = '';
    for (const v of SPEEDS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'menuitemradio');
      b.setAttribute('aria-checked', String(v === snapshot?.speed));
      b.textContent = v === 1 ? '1× (normale)' : speedLabel(v);
      b.onclick = async () => {
        toggleSpeedMenu(false);
        try { onVoiceEvent(await api('POST', '/voice/speed', { speed: v })); } catch (err) { showError(err.message); }
      };
      menu.append(b);
    }
  }
  menu.hidden = !open;
  $('#voice-speed').setAttribute('aria-expanded', String(open));
}

function formatTime(iso) {
  const d = new Date(iso);
  const time = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString()
    ? time
    : `${d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} ${time}`;
}

export function bindVoice() {
  initShare({ onNote: showNote });
  // Panneau repliable (gardé dans ce navigateur) : replié, il ne garde que ses commandes.
  const panel = $('#voice');
  const setCollapsed = (on) => {
    panel.classList.toggle('collapsed', on);
    $('#voice-collapse').setAttribute('aria-expanded', String(!on));
    try { localStorage.setItem('voice-collapsed', on ? '1' : ''); } catch {}
  };
  try { setCollapsed(localStorage.getItem('voice-collapsed') === '1'); } catch {}
  $('#voice-collapse').onclick = () => setCollapsed(!panel.classList.contains('collapsed'));
  const agentParam = () => (scoped() ? `?agent=${encodeURIComponent(state.current)}` : '');
  $('#voice-play').onclick = () => run(`/voice/play${agentParam()}`);
  $('#voice-prev').onclick = () => run(`/voice/prev${agentParam()}`);
  for (const b of document.querySelectorAll('.voice-view button')) {
    b.onclick = () => {
      view = b.dataset.view;
      try { localStorage.setItem('voice-view', view); } catch {}
      renderMessages();
    };
  }
  // Autre conversation affichée : la vue « Cette conversation » suit.
  window.addEventListener('agent-selected', () => renderMessages());
  $('#voice-stop').onclick = () => run('/voice/stop');
  $('#voice-speed').onclick = (e) => { e.stopPropagation(); toggleSpeedMenu(); };
  document.addEventListener('click', (e) => { if (!e.target.closest('#voice-speed-wrap')) toggleSpeedMenu(false); });
}
