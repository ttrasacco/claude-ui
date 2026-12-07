import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { loadConfig } from './lib/config.js';
import { EventBus } from './lib/events.js';
import { AgentManager } from './lib/manager.js';
import { loadPlugins } from './lib/plugins.js';
import { ModeStore } from './lib/modes.js';
import { TicketStore } from './lib/tickets.js';
import { JiraAssigned } from './lib/jira-assigned.js';
import { TOOLS as TICKET_TOOLS } from './mcp/ticket-tools.js';
import { TemplateStore } from './lib/templates.js';
import { voiceAvailability } from './lib/voice/availability.js';
import { VoiceService } from './lib/voice/service.js';
import { VoiceSharing } from './lib/voice/share.js';
import { TTSWorker } from './lib/voice/worker.js';
import { agentRoutes } from './routes/agents.js';
import { eventsHandler } from './routes/events.js';
import { modeRoutes } from './routes/modes.js';
import { templateRoutes } from './routes/templates.js';
import { STEP_GOALS, ticketRoutes } from './routes/tickets.js';
import { voiceRoutes } from './routes/voice.js';
import { status as oralStatus } from './scripts/oral.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
let config;
try {
  config = loadConfig(ROOT);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
const PORT = config.port;
// Les agents exécutent des commandes sur ce Mac et l'API n'a pas d'authentification :
// le serveur n'écoute qu'en local, sans exception.
const HOST = '127.0.0.1';

// ---------- Services ----------

const bus = new EventBus();

const channels = await loadPlugins(path.join(ROOT, 'channels'));
const mods = await loadPlugins(path.join(ROOT, 'mods'));
const manager = new AgentManager({ dataDir: path.join(ROOT, 'data'), defaultCwd: config.defaultCwd, channels, mods });
manager.on('event', (evt) => bus.publish(evt));
manager.restore();
const templates = new TemplateStore({ dataDir: path.join(ROOT, 'data') });
const voiceStatus = voiceAvailability({ enabled: config.voice.enabled, ttsDir: path.join(ROOT, 'tts') });
const modes = new ModeStore({ dataDir: path.join(ROOT, 'data'), voiceAvailable: voiceStatus.available });

// ---------- Sessions ticket ----------
// L'état du ticket (panneau de droite) change par les outils de l'agent ou depuis le panneau : publié aux pages.
const tickets = new TicketStore({
  dataDir: path.join(ROOT, 'data'),
  onChange: (agentId, ticket) => bus.publish({ type: 'ticket', agentId, ticket }),
});
// Tickets Jira assignés (champ « Commencer un ticket ») : récupérés dès le démarrage, puis gardés.
const jira = new JiraAssigned({
  dataDir: path.join(ROOT, 'data'),
  onChange: (state) => bus.publish({ type: 'jira-assigned', ...state }),
});
jira.refresh();
const reviewerPrompt = fs.readFileSync(path.join(ROOT, 'claude', 'prompts', 'panel-reviewer.md'), 'utf8');
const scoutPrompt = fs.readFileSync(path.join(ROOT, 'claude', 'prompts', 'panel-scout.md'), 'utf8');
const ticketPrompt = fs.readFileSync(path.join(ROOT, 'claude', 'prompts', 'ticket-mode.md'), 'utf8');
// Le nom du serveur d'outils porte une empreinte de leurs descriptions : claude garde dans une session la
// description d'un outil déjà chargé, même reprise ; un nouveau nom l'oblige à lire la nouvelle.
const ticketServer = `ticket_${crypto.createHash('sha1').update(JSON.stringify(TICKET_TOOLS)).digest('hex').slice(0, 6)}`;
// Une session ticket reçoit au lancement son serveur d'outils, ses consignes, et ces outils autorisés d'avance.
// Lectures Jira / Confluence sans demande d'autorisation dans une session ticket (lire le ticket, ses commentaires,
// les tickets liés) ; les écritures (commenter, changer le statut, modifier) restent soumises à l'accord de l'utilisateur.
const ATLASSIAN_READ = ['getJiraIssue', 'searchJiraIssuesUsingJql', 'listJiraIssueComments', 'getAccessibleAtlassianResources',
  'atlassianUserInfo', 'getConfluenceContent', 'searchConfluence', 'search', 'discover', 'executeRead', 'getGraphContext', 'getGraphObject']
  .map((t) => `mcp__claude_ai_Atlassian_MCP__${t}`);
// GitLab (serveur MCP « gitlab » du dépôt) : ce dont la pipeline du ticket a besoin, sans demande à chaque fois —
// lire, créer la branche, créer ou mettre à jour la MR, poster les retours de review et y répondre (fils de la MR).
const GITLAB_TICKET = ['get_*', 'list_*', 'search', 'search_labels', 'semantic_search', 'add_branch', 'save_merge_request', 'save_note']
  .map((t) => `mcp__gitlab__${t}`)
  // Fils de review (ouvrir, répondre, résoudre) et commentaires par l'API GitLab.
  .concat('Bash(glab api:*)');
manager.launchExtras = (agent) => {
  const ticket = tickets.get(agent.id);
  if (!ticket) return {};
  return {
    systemPrompt: ticketPrompt.replaceAll('{{SERVER}}', ticketServer).replaceAll('{{KEY}}', ticket.key || '(pas encore choisi)').replace('{{TITLE}}', ticket.title ? ` (« ${ticket.title} »)` : ''),
    allowedTools: [`mcp__${ticketServer}`, ...ATLASSIAN_READ, ...GITLAB_TICKET, 'Agent'],
    // Relecteur indépendant (étape review) : un sous-agent sans le contexte du développement, qui ne connaît que le panneau
    // (pas Jira : il n'a pas ces outils), le code et les MR.
    agents: {
      'panel-reviewer': {
        description: 'Relecteur indépendant du ticket : contrôle les MR contre le panneau du ticket (specs, résumé), sans le contexte du développement. '
          + 'À lancer avec pour seul prompt « Review du ticket <clé> ».',
        prompt: reviewerPrompt.replaceAll('{{SERVER}}', ticketServer),
        tools: ['Read', 'Grep', 'Glob', 'Bash', ...['ticket_get', 'spec_upsert', 'spec_set_coverage', 'ticket_set_step'].map((t) => `mcp__${ticketServer}__${t}`)],
      },
      // Repérage des antécédents (étape essence, en arrière-plan) : Jira et historique du code autour de ce que le
      // ticket touche, une fois par ticket ; il écrit ce qu'il trouve dans le panneau.
      'panel-scout': {
        description: 'Repérage rapide des antécédents d’un ticket (tickets Jira passés, incidents, historique git des champs et règles touchés). '
          + 'À lancer en arrière-plan avec pour seul prompt « Repérage du ticket <clé> ».',
        prompt: scoutPrompt.replaceAll('{{SERVER}}', ticketServer),
        tools: ['Read', 'Grep', 'Glob', 'Bash', ...ATLASSIAN_READ, ...['ticket_get', 'ticket_set_background'].map((t) => `mcp__${ticketServer}__${t}`)],
      },
    },
    mcpConfig: {
      mcpServers: {
        [ticketServer]: {
          command: process.execPath,
          args: [path.join(ROOT, 'mcp', 'ticket-server.js')],
          env: { CLAUDE_UI_AGENT_ID: agent.id, CLAUDE_UI_PORT: String(config.port) },
        },
      },
    },
  };
};
// Enchaînement des étapes, comme une pipeline : quand l'agent termine une étape pendant son tour puis rend la main
// sans avoir commencé la suivante (ni rien laissé en attente de l'utilisateur), on la lui lance. Pas après une
// interruption, ni si un message attend déjà ; une seule relance par étape.
const STEP_ORDER = ['branch', 'essence', 'plan', 'dev', 'mr', 'review'];
const turnStart = new Map(); // agent -> début du tour en cours
const autoSent = new Map(); // agent -> dernière étape lancée automatiquement
manager.on('event', (evt) => {
  if (evt.type !== 'status') return;
  if (evt.status === 'busy') { if (!turnStart.has(evt.agentId)) turnStart.set(evt.agentId, Date.now()); return; }
  if (evt.status !== 'idle') return;
  const started = turnStart.get(evt.agentId);
  turnStart.delete(evt.agentId);
  if (!started) return; // pas de tour (démarrage, relance du process) : rien à enchaîner
  const agent = manager.get(evt.agentId);
  const t = tickets.get(evt.agentId);
  if (!agent || !t || agent.interrupted || agent.queue?.length) return;
  const steps = STEP_ORDER.map((s) => [s, t.steps[s] || { status: 'todo' }]);
  if (steps.some(([, s]) => ['doing', 'waiting', 'blocked'].includes(s.status))) return;
  const i = steps.findLastIndex(([, s]) => s.status === 'done');
  const next = steps[i + 1];
  if (i < 0 || !next || next[1].status !== 'todo' || Date.parse(steps[i][1].at || 0) < started) return;
  if (autoSent.get(evt.agentId) === next[0]) return;
  autoSent.set(evt.agentId, next[0]);
  agent.send(`[ticket] L'étape ${steps[i][0]} est faite : enchaîne sans attendre sur l'étape ${next[0]} : ${STEP_GOALS[next[0]]}`, 'ticket');
});
// Liste des agents : la clé du ticket suivi et l'étape en cours (barre latérale).
manager.agentInfo = (agent) => {
  const t = tickets.get(agent.id);
  if (!t) return {};
  const current = ['review', 'mr', 'dev', 'plan', 'essence', 'branch'].find((s) => t.steps[s]?.status !== 'todo') || 'branch';
  return { ticket: { key: t.key || '', step: current, stepStatus: t.steps[current]?.status } };
};

const ttsWorker = new TTSWorker({ dir: path.join(ROOT, 'tts'), engine: config.voice.engine, voice: config.voice.voice });
const voice = new VoiceService({
  inboxDir: config.voice.inboxDir,
  keep: 50,
  worker: ttsWorker,
  bus,
  availability: voiceStatus,
  settingsFile: path.join(ROOT, 'data', 'voice.json'),
});
voice.sharing = new VoiceSharing({ voice, worker: ttsWorker });
// Chaque message oral est rattaché à la conversation qui l'écrit (outil Write vers l'inbox, via /oral).
voice.agentName = (id) => manager.get(id)?.name || null;
const attributeVoice = (agent, evt) => {
  if (!voice.available || evt.type !== 'tool_use' || (evt.name !== 'Write' && evt.name !== 'Edit')) return;
  const id = voice.idOfFile(evt.input?.file_path);
  if (id) voice.attribute(id, { agentId: agent.id, agentName: agent.name, sessionId: agent.sessionId });
};
manager.on('event', (evt) => {
  const agent = manager.get(evt.agentId);
  if (agent) attributeVoice(agent, evt);
});
// Messages déjà dans l'inbox : leur conversation se retrouve dans l'historique des agents
// (avant le premier nettoyage, qui garde un nombre de messages par conversation).
if (voice.available) {
  fs.mkdirSync(voice.inboxDir, { recursive: true });
  for (const agent of manager.agents.values()) for (const evt of agent.history) attributeVoice(agent, evt);
}
voice.init();

// ---------- HTTP ----------

const app = new Hono();

app.get('/api/events', eventsHandler(bus));
app.route('/api', agentRoutes({ manager, channels, mods, modes }));
app.route('/api', ticketRoutes({ manager, tickets, jira }));
app.route('/api', modeRoutes({ modes }));
app.route('/api', templateRoutes({ templates, manager }));
app.route('/voice', voiceRoutes(voice, voice.sharing));

// Fichiers de l'UI : toujours revalidés, sinon le navigateur garde d'anciens modules JS après une mise à jour.
app.use('/*', async (c, next) => {
  await next();
  if (!c.res.headers.has('cache-control')) c.header('cache-control', 'no-cache');
});
app.use('/*', serveStatic({ root: path.join(ROOT, 'public') }));

app.notFound((c) => c.json({ error: 'not found' }, 404));
app.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
  if (err.status) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.json({ error: err.message }, 500);
});

serve({ fetch: app.fetch, port: PORT, hostname: HOST }, () => {
  console.log(`claude-ui → http://${HOST}:${PORT}`);
  console.log(`channels: ${Object.keys(channels).join(', ') || '—'} · mods: ${Object.keys(mods).join(', ') || '—'}`);
  if (!voice.available) console.log(`voix : ${voiceStatus.label} (${voiceStatus.hint})`);
  else console.log(`voix : inbox ${voice.inboxDir} · moteur ${voice.worker.engine}`);
  if (voice.available) {
    try {
      const oral = oralStatus();
      if (oral !== 'à jour') console.warn(`/oral ${oral === 'absent' ? 'non installé' : 'pas à jour'} : lance \`npm run oral install\``);
    } catch (err) {
      console.warn(`/oral : ${err.message}`);
    }
  }
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    manager.shutdown();
    voice.shutdown();
    process.exit(0);
  });
}
