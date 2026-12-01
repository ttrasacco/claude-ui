import { api } from './api.js';
import { $ } from './dom.js';
import { attachShare, initShare } from './voice-share.js';

// ---------- Panneau Voix : lecture à la demande des messages oraux (/oral) ----------
// L'état arrive par SSE ({ type: 'voice', … }), y compris quand la lecture est lancée par curl.

let snapshot = null;
let listedLatest; // id du message le plus récent affiché dans la liste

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
  if (snap.latest !== listedLatest) refreshMessages();
  else highlightCurrent();
}

async function refreshMessages() {
  const messages = await api('GET', '/voice/messages');
  listedLatest = messages[0]?.id ?? null;
  const ul = $('#voice-messages');
  ul.innerHTML = '';
  if (!messages.length) {
    ul.innerHTML = '<li class="voice-empty">Aucun message oral. Tape <code>/oral</code> dans Claude Code.</li>';
  }
  for (const m of messages) {
    const li = document.createElement('li');
    li.dataset.id = m.id;
    li.innerHTML = `<button class="voice-item-play" aria-label="Lire">▶</button><div><time></time><p></p></div>`;
    li.querySelector('time').textContent = formatTime(m.createdAt);
    li.querySelector('time').dateTime = m.createdAt;
    li.querySelector('p').textContent = m.preview;
    li.querySelector('button').onclick = () => run(`/voice/play/${encodeURIComponent(m.id)}`);
    attachShare(li, m.id);
    ul.append(li);
  }
  highlightCurrent();
}

function renderStatus() {
  const { status, progress, engine, error } = snapshot;
  const dot = $('#voice-dot');
  const label = $('#voice-status');
  let text; let cls;
  if (engine.state === 'failed') { text = 'moteur indisponible'; cls = 'error'; }
  else if (status === 'speaking') { text = progress ? `en lecture · ${progress.index + 1}/${progress.total}` : 'en lecture'; cls = 'busy'; }
  else if (engine.state === 'starting') { text = 'chargement du moteur…'; cls = ''; }
  else { text = 'à l\'arrêt'; cls = 'idle'; }
  label.textContent = text;
  label.title = engine.error || error || '';
  dot.className = `dot ${cls}`;
  $('#voice-stop').disabled = status !== 'speaking';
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
  $('#voice-play').onclick = () => run('/voice/play');
  $('#voice-prev').onclick = () => run('/voice/prev');
  $('#voice-stop').onclick = () => run('/voice/stop');
}
