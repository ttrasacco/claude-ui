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
import { renderVoicePrompt, voiceAllowedTools } from './lib/oral.js';
import { TemplateStore } from './lib/templates.js';
import { voiceAvailability } from './lib/voice/availability.js';
import { VoiceService } from './lib/voice/service.js';
import { VoiceSharing } from './lib/voice/share.js';
import { TTSWorker } from './lib/voice/worker.js';
import { agentRoutes } from './routes/agents.js';
import { eventsHandler } from './routes/events.js';
import { modeRoutes } from './routes/modes.js';
import { templateRoutes } from './routes/templates.js';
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
// Comportement actif d'un agent : son prompt système et ses outils autorisés, donnés au lancement de claude.
manager.launchExtras = (agentConfig) => {
  const mode = modes.forAgent(agentConfig);
  if (mode.id === 'voice') return { systemPrompt: renderVoicePrompt(config), allowedTools: voiceAllowedTools(config) };
  if (mode.instruction) {
    return {
      systemPrompt: `# Comportement « ${mode.name} » (claude-ui)\n\nLes messages de l'utilisateur qui commencent par « [${mode.name}] » `
        + `suivent cette consigne : ${mode.instruction}\nLes autres messages : réponds normalement.`,
    };
  }
  return {};
};

const ttsWorker = new TTSWorker({ dir: path.join(ROOT, 'tts'), engine: config.voice.engine, voice: config.voice.voice });
const voice = new VoiceService({
  inboxDir: config.voice.inboxDir,
  keep: 50,
  worker: ttsWorker,
  bus,
  availability: voiceStatus,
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
