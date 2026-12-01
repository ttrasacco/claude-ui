import { api } from './api.js';
import { currentAgent } from './state.js';

// ---------- Modifier un de tes messages et le renvoyer ----------
// L'agent repart du point juste avant ce message : ce qui suit est retiré du fil et oublié par l'agent
// (voir Agent.rewind côté serveur).

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

/** Ajoute le bouton ✎ (visible au survol) à une bulle de message. */
export function attachEdit(bubble, evt) {
  const btn = el('button', 'edit-msg', '✎');
  btn.type = 'button';
  btn.title = 'Modifier et renvoyer ce message';
  btn.setAttribute('aria-label', btn.title);
  btn.onclick = (e) => { e.stopPropagation(); openEditor(bubble, evt); };
  bubble.append(btn);
}

function openEditor(bubble, evt) {
  if (bubble.classList.contains('editing')) return;
  const agent = currentAgent();
  const busy = agent && (agent.status === 'busy' || agent.status === 'waiting');
  const later = [...document.querySelectorAll('#log .msg.user')].filter((m) => bubble.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING).length;

  const content = [...bubble.childNodes];
  bubble.classList.add('editing');
  bubble.replaceChildren();

  const input = el('textarea', 'edit-input');
  input.value = evt.text;
  input.setAttribute('aria-label', 'Message modifié');
  const grow = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight + 2, window.innerHeight * 0.5)}px`; };
  input.addEventListener('input', grow);

  const note = el('p', 'edit-note', busy
    ? "L'agent est en train de répondre : interromps-le d'abord (Échap)."
    : `La réponse${later ? ` et ${later} message${later > 1 ? 's' : ''} qui sui${later > 1 ? 'vent' : 't'}` : ''} seront retirés du fil, et l'agent les oubliera.`);
  if (busy) note.classList.add('warn');

  const cancel = el('button', null, 'Annuler');
  cancel.type = 'button';
  const send = el('button', 'primary', 'Renvoyer');
  send.type = 'button';
  send.disabled = busy;
  const actions = el('div', 'edit-actions');
  actions.append(note, cancel, send);
  bubble.append(input, actions);
  grow();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);

  const close = () => { bubble.classList.remove('editing'); bubble.replaceChildren(...content); };
  cancel.onclick = close;
  send.onclick = async () => {
    const text = input.value.trim();
    if (!text) return input.focus();
    send.disabled = cancel.disabled = true;
    try {
      await api('POST', `/api/agents/${evt.agentId}/rewind`, { ts: evt.ts, text });
      // Le serveur annonce « rewound » : le fil est rechargé (agents.js).
    } catch (err) {
      note.textContent = err.message;
      note.classList.add('warn');
      send.disabled = cancel.disabled = false;
    }
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation(); // pas d'envoi ni d'interruption par les raccourcis de la page
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !send.disabled) { e.preventDefault(); send.click(); }
  });
}
