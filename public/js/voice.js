import { api } from './api.js';
import { $ } from './dom.js';
import { state } from './state.js';
import { attachShare, initShare } from './voice-share.js';
import { copyText } from './markdown.js';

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
  li.querySelector('div').after(copyTextButton(m.id));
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

/** ⧉ : copie le texte complet de la transcription. */
function copyTextButton(id) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'voice-item-copy';
  btn.textContent = '⧉';
  btn.title = 'Copier le texte';
  btn.setAttribute('aria-label', btn.title);
  btn.onclick = async (e) => {
    e.stopPropagation();
    const text = api('GET', `/voice/messages/${encodeURIComponent(id)}/text`).then((r) => r.text);
    try {
      // Le texte arrive après le clic : ClipboardItem accepte une promesse (Safari refuse d'écrire après un await).
      if (window.ClipboardItem && navigator.clipboard?.write && window.isSecureContext) {
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then((t) => new Blob([t], { type: 'text/plain' })) })]);
      } else {
        await copyText(await text);
      }
      btn.textContent = '✓';
      btn.classList.add('done');
      setTimeout(() => { btn.textContent = '⧉'; btn.classList.remove('done'); }, 1200);
    } catch (err) {
      showError(`copie impossible : ${err.message}`);
    }
  };
  return btn;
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
  renderPlayButton();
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
  else if (status === 'paused') { text = 'en pause'; cls = 'idle'; }
  else if (engine.state === 'starting') { text = 'chargement du moteur…'; cls = ''; }
  else { text = 'à l\'arrêt'; cls = 'idle'; }
  label.textContent = text;
  label.title = engine.error || error || '';
  dot.className = `dot ${cls}`;
  const playing = status === 'speaking' || status === 'paused';
  $('#voice-stop').disabled = !playing;
  renderPlayButton();
  if (typeof snapshot.speed === 'number') $('#voice-speed').textContent = speedLabel(snapshot.speed);
  // Page ouverte pendant une lecture : la dernière progression connue vient avec l'état.
  if (snapshot.timeline && snapshot.current && (!timeline || timeline.id !== snapshot.current)) {
    timeline = { id: snapshot.current, ...snapshot.timeline, at: performance.now() };
  }
  if (!playing) timeline = null;
  renderTimeline();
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

// ---------- Barre de progression ----------
// La position arrive 4 fois par seconde (voice-progress) ; entre deux, elle avance localement à la vitesse
// de lecture, pour que la barre glisse. Temps affichés : temps du message à 1×.

let timeline = null; // { id, position, buffered, total, final, at }
let dragging = null; // position visée pendant un glisser (s)
let frame = 0;

const clock = (s) => {
  const t = Math.max(0, Math.round(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};

export function onVoiceProgress(evt) {
  timeline = { ...evt, at: performance.now() };
  renderTimeline();
}

/** Lecture en cours : le bouton de lecture devient pause ; en pause, il reprend là où elle s'était arrêtée. */
function renderPlayButton() {
  const status = snapshot?.status;
  const play = $('#voice-play');
  play.textContent = status === 'speaking' ? '⏸' : '▶';
  play.setAttribute('aria-label', status === 'speaking' ? 'Pause' : status === 'paused' ? 'Reprendre' : 'Lire');
  play.title = status === 'speaking' ? 'Mettre en pause' : status === 'paused' ? 'Reprendre la lecture'
    : scoped() ? 'Lire le dernier message de cette conversation' : 'Lire le dernier message';
}

function livePosition() {
  if (!timeline) return 0;
  if (snapshot?.status === 'paused') return Math.min(timeline.position, timeline.buffered); // figée pendant la pause
  const elapsed = (performance.now() - timeline.at) / 1000;
  return Math.min(timeline.position + elapsed * (snapshot?.speed || 1), timeline.buffered);
}

function renderTimeline() {
  const box = $('#voice-timeline');
  const active = (snapshot?.status === 'speaking' || snapshot?.status === 'paused') && timeline && timeline.id === snapshot.current;
  box.hidden = !active;
  cancelAnimationFrame(frame);
  if (!active) return;
  const total = Math.max(timeline.total, timeline.buffered, 0.01);
  const pos = dragging ?? livePosition();
  const pct = (v) => `${Math.min(100, (v / total) * 100)}%`;
  box.querySelector('.vt-buffered').style.width = pct(timeline.buffered);
  box.querySelector('.vt-played').style.width = pct(pos);
  box.querySelector('.vt-handle').style.left = pct(pos);
  const bar = box.querySelector('.vt-bar');
  bar.setAttribute('aria-valuemax', String(Math.round(total)));
  bar.setAttribute('aria-valuenow', String(Math.round(pos)));
  bar.setAttribute('aria-valuetext', `${clock(pos)} sur ${clock(total)}`);
  $('#vt-pos').textContent = clock(pos);
  $('#vt-total').textContent = `${timeline.final ? '' : '~'}${clock(total)}`;
  frame = requestAnimationFrame(renderTimeline);
}

async function seek(body) {
  try { await api('POST', '/voice/seek', body); } catch (err) { showError(err.message); }
}

function bindTimeline() {
  const bar = $('#voice-timeline .vt-bar');
  const at = (e) => {
    const r = bar.getBoundingClientRect();
    const total = Math.max(timeline?.total || 0, timeline?.buffered || 0);
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * total;
  };
  bar.addEventListener('pointerdown', (e) => {
    if (!timeline) return;
    bar.setPointerCapture(e.pointerId);
    dragging = at(e);
  });
  bar.addEventListener('pointermove', (e) => { if (dragging !== null) dragging = at(e); });
  const release = (e) => {
    if (dragging === null) return;
    const to = at(e);
    dragging = null;
    if (timeline) timeline = { ...timeline, position: Math.min(to, timeline.buffered), at: performance.now() };
    seek({ to });
  };
  bar.addEventListener('pointerup', release);
  bar.addEventListener('pointercancel', () => { dragging = null; });
  bar.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      seek({ delta: e.key === 'ArrowLeft' ? -10 : 10 });
    }
  });
  $('#vt-back').onclick = () => seek({ delta: -10 });
  $('#vt-fwd').onclick = () => seek({ delta: 10 });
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
  $('#voice-play').onclick = () => run(snapshot?.status === 'speaking' ? '/voice/pause'
    : snapshot?.status === 'paused' ? '/voice/resume' : `/voice/play${agentParam()}`);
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
  bindTimeline();
  document.addEventListener('click', (e) => { if (!e.target.closest('#voice-speed-wrap')) toggleSpeedMenu(false); });
}
