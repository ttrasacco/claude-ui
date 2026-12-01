import { api } from './api.js';
import { $ } from './dom.js';
import { currentAgent, state } from './state.js';

// ---------- Mode voix par conversation ----------
// Activé, chaque message tapé dans l'appli part à l'agent via /oral (réponse lue à voix haute,
// l'écrit réservé aux annexes). Le réglage est gardé par agent (voiceMode) et se bascule à tout moment.

const PLACEHOLDER = { text: 'Message… (Ctrl/⌘+V pour coller une image)', voice: 'Message — réponse à l’oral… (⌥V pour repasser en texte)' };
let replayFor = null; // agent pour lequel « Écouter la dernière réponse » est proposé

/** Met l'interface en accord avec le mode de l'agent affiché (appelé à chaque rendu de l'en-tête). */
export function renderVoiceMode(agent) {
  const on = !!agent?.voiceMode;
  $('#voice-toggle').setAttribute('aria-pressed', String(on));
  $('#composer').classList.toggle('voice', on);
  $('#input').placeholder = on ? PLACEHOLDER.voice : PLACEHOLDER.text;
  $('#oral-replay').hidden = !(on && agent && replayFor === agent.id);
}

async function toggle() {
  const agent = currentAgent();
  if (!agent) return;
  const on = !agent.voiceMode;
  agent.voiceMode = on; // affichage immédiat, confirmé par le serveur
  // En passant en voix : propose d'écouter la réponse déjà à l'écran, s'il y en a une.
  replayFor = on && document.querySelector('#log .msg.assistant') ? agent.id : null;
  renderVoiceMode(agent);
  try {
    await api('PATCH', `/api/agents/${agent.id}`, { voiceMode: on });
  } catch (err) {
    agent.voiceMode = !on;
    replayFor = null;
    renderVoiceMode(agent);
    alert(`Impossible de changer de mode : ${err.message}`);
  }
}

export function bindVoiceMode() {
  $('#voice-toggle').onclick = () => { toggle(); $('#input').focus(); };
  $('#oral-replay').onclick = async () => {
    replayFor = null;
    renderVoiceMode(currentAgent());
    await api('POST', `/api/agents/${state.current}/oral-replay`);
  };
  // Un message envoyé : la proposition de réécoute n'a plus lieu d'être.
  $('#composer').addEventListener('submit', () => { replayFor = null; renderVoiceMode(currentAgent()); });
  // ⌥V : basculer, y compris depuis la zone de saisie (où ⌥V taperait sinon « √ »).
  window.addEventListener('keydown', (e) => {
    if (!e.altKey || e.metaKey || e.ctrlKey || e.code !== 'KeyV') return;
    if ($('#chat').hidden || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    toggle();
  });
}
