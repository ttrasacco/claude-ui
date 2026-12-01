import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { createAuth } from './lib/auth.js';
import { EventBus } from './lib/events.js';
import { AgentManager } from './lib/manager.js';
import { loadPlugins } from './lib/plugins.js';
import { TemplateStore } from './lib/templates.js';
import { VoiceService } from './lib/voice/service.js';
import { VoiceSharing } from './lib/voice/share.js';
import { TTSWorker } from './lib/voice/worker.js';
import { agentRoutes } from './routes/agents.js';
import { eventsHandler } from './routes/events.js';
import { templateRoutes } from './routes/templates.js';
import { voiceRoutes } from './routes/voice.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4317);
// Les agents peuvent exécuter des commandes : on n'écoute qu'en local par défaut.
const HOST = process.env.HOST || '127.0.0.1';
// Obligatoire dès que le serveur est joignable depuis autre chose que localhost (mobile, Tailscale, relais VPS).
const TOKEN = process.env.CLAUDE_UI_TOKEN || '';
if (!TOKEN && !['127.0.0.1', 'localhost', '::1'].includes(HOST)) {
  console.error(`HOST=${HOST} sans CLAUDE_UI_TOKEN : refusé (n'importe qui pourrait exécuter des commandes sur ce Mac).`);
  process.exit(1);
}

// ---------- Services ----------

const bus = new EventBus();

const channels = await loadPlugins(path.join(ROOT, 'channels'));
const mods = await loadPlugins(path.join(ROOT, 'mods'));
const manager = new AgentManager({ dataDir: path.join(ROOT, 'data'), channels, mods });
manager.on('event', (evt) => bus.publish(evt));
manager.restore();
const templates = new TemplateStore({ dataDir: path.join(ROOT, 'data') });

const ttsWorker = new TTSWorker({ dir: path.join(ROOT, 'tts'), engine: process.env.CLAUDE_UI_TTS || 'voxtral' });
const voice = new VoiceService({
  inboxDir: process.env.CLAUDE_UI_VOICE_INBOX || path.join(os.homedir(), 'voice-inbox'),
  keep: 50,
  worker: ttsWorker,
  bus,
});
voice.sharing = new VoiceSharing({ voice, worker: ttsWorker });
voice.init();

// ---------- HTTP ----------

const auth = createAuth(TOKEN);
const app = new Hono();

app.route('/api', auth.routes); // /api/login, avant le contrôle d'accès
app.use('/api/*', auth.requireAuth);
app.use('/voice/*', auth.requireAuth);

app.get('/api/events', eventsHandler(bus));
app.route('/api', agentRoutes({ manager, channels, mods }));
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
  console.log(`claude-ui → http://${HOST}:${PORT}${TOKEN ? ' (token requis)' : ''}`);
  console.log(`channels: ${Object.keys(channels).join(', ') || '—'} · mods: ${Object.keys(mods).join(', ') || '—'}`);
  console.log(`voix : inbox ${voice.inboxDir} · moteur ${voice.worker.engine}`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    manager.shutdown();
    voice.shutdown();
    process.exit(0);
  });
}
