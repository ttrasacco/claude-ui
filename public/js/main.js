import { bindAgentActions, onAgentEvent, refreshAgents, selectAgent, setHome } from './agents.js';
import { api } from './api.js';
import { bindDialog, fillPluginMenus } from './dialog.js';
import { bindPaste } from './paste.js';
import { bindPromptNav } from './nav.js';
import { bindModes } from './modes.js';
import { bindPalette } from './palette.js';
import { bindNotifications, setOpenAgent } from './notify.js';
import { $, isNarrow } from './dom.js';
import { state } from './state.js';
import { bindTemplates } from './templates.js';
import { bindVoice, onVoiceEvent, refreshVoice, onVoiceProgress } from './voice.js';
import { bindTicket, onAgentStatus, onTicketEvent } from './ticket.js';
import { bindLayout } from './layout.js';
import { bindTicketStart, onJiraAssigned } from './ticket-start.js';

// ---------- Temps réel ----------

// Un ticket change : la barre latérale (clé et étape) est rafraîchie, au plus une fois par seconde.
let ticketTimer = 0;
const refreshTicketsSoon = () => {
  clearTimeout(ticketTimer);
  ticketTimer = setTimeout(() => refreshAgents(), 1000);
};

function connectEvents() {
  const events = new EventSource('/api/events');
  events.onmessage = (e) => {
    const evt = JSON.parse(e.data);
    if (evt.type === 'voice') onVoiceEvent(evt);
    else if (evt.type === 'ticket') { onTicketEvent(evt); refreshTicketsSoon(); }
    else if (evt.type === 'jira-assigned') onJiraAssigned(evt);
    else if (evt.type === 'voice-progress') onVoiceProgress(evt);
    else {
      onAgentEvent(evt);
      if (evt.type === 'status') onAgentStatus(evt);
    }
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

// ---------- Init ----------

bindAgentActions();
bindDialog();
bindTemplates();
bindVoice();
bindPaste();
bindPromptNav();
bindModes();
bindTicket();
bindLayout();
bindTicketStart();
bindPalette();
bindNotifications();
setOpenAgent((id) => { if (state.agents.some((a) => a.id === id)) selectAgent(id); });

async function init() {
  state.plugins = await api('GET', '/api/plugins');
  fillPluginMenus();
  api('GET', '/api/defaults').then((d) => { setHome(d.home); refreshAgents(); }).catch(() => {});
  connectEvents();
  refreshVoice();
  await refreshAgents();
  // Lien d'une notification (?agent=…) : on ouvre cet agent. Sinon, sur desktop, le premier ; sur mobile, la liste.
  const wanted = new URLSearchParams(location.search).get('agent');
  if (wanted && state.agents.some((a) => a.id === wanted)) selectAgent(wanted);
  else if (state.agents[0] && !isNarrow()) selectAgent(state.agents[0].id);
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
init();
