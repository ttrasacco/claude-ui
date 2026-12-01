import { bindAgentActions, onAgentEvent, refreshAgents, selectAgent, setHome } from './agents.js';
import { api, setUnauthorizedHandler } from './api.js';
import { bindDialog, fillPluginMenus } from './dialog.js';
import { bindPaste } from './paste.js';
import { bindPromptNav } from './nav.js';
import { $, isNarrow } from './dom.js';
import { state } from './state.js';
import { bindTemplates } from './templates.js';
import { bindVoice, onVoiceEvent, refreshVoice } from './voice.js';

// ---------- Temps réel ----------

function connectEvents() {
  const events = new EventSource('/api/events');
  events.onmessage = (e) => {
    const evt = JSON.parse(e.data);
    if (evt.type === 'voice') onVoiceEvent(evt);
    else onAgentEvent(evt);
  };
  // Sur mobile la connexion coupe dès que l'app passe en arrière-plan : au retour on resynchronise.
  let first = true;
  events.onopen = () => {
    if (first) { first = false; return; }
    refreshAgents();
    refreshVoice();
    if (state.current) selectAgent(state.current, { focus: false });
  };
}

// ---------- Auth ----------

function showLogin() {
  document.body.classList.add('logged-out');
  $('#login').hidden = false;
  $('#token').focus();
}
setUnauthorizedHandler(showLogin);

$('#login').onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api('POST', '/api/login', { token: $('#token').value });
    $('#login').hidden = true;
    document.body.classList.remove('logged-out');
    init();
  } catch (err) {
    $('#login-error').textContent = err.message;
  }
};

// ---------- Init ----------

bindAgentActions();
bindDialog();
bindTemplates();
bindVoice();
bindPaste();
bindPromptNav();

async function init() {
  try {
    state.plugins = await api('GET', '/api/plugins');
  } catch (err) {
    if (err.status === 401) return; // l'écran de login est affiché
    throw err;
  }
  fillPluginMenus();
  api('GET', '/api/defaults').then((d) => { setHome(d.home); refreshAgents(); }).catch(() => {});
  connectEvents();
  refreshVoice();
  await refreshAgents();
  // Sur desktop on ouvre directement le premier agent ; sur mobile on reste sur la liste.
  if (state.agents[0] && !isNarrow()) selectAgent(state.agents[0].id);
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
init();
