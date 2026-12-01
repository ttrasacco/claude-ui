import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { expandHome } from '../lib/config.js';
import { describePlugins } from '../lib/plugins.js';
import { listSessions } from '../lib/sessions.js';

const body = (c) => c.req.json().catch(() => ({}));

// Images collées dans un message : formats acceptés par Claude, taille max par image.
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGES = 10;
const checkImages = (images) => {
  if (images == null) return [];
  if (!Array.isArray(images) || images.length > MAX_IMAGES) throw new HTTPException(400, { message: `${MAX_IMAGES} images maximum par message` });
  return images.map(({ mediaType, data } = {}) => {
    if (!IMAGE_TYPES.includes(mediaType)) throw new HTTPException(400, { message: `format d'image non pris en charge : ${mediaType}` });
    if (typeof data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new HTTPException(400, { message: 'image invalide' });
    if (data.length * 0.75 > MAX_IMAGE_BYTES) throw new HTTPException(413, { message: 'image trop lourde (5 Mo maximum)' });
    return { mediaType, data };
  });
};
const run = promisify(execFile);

/** Routes /api : agents, plugins, valeurs par défaut. */
export function agentRoutes({ manager, channels, mods, modes }) {
  const agentOr404 = (c) => {
    const agent = manager.get(c.req.param('id'));
    if (!agent) throw new HTTPException(404, { message: 'agent inconnu' });
    return agent;
  };

  return new Hono()
    .get('/plugins', (c) => c.json({ channels: describePlugins(channels), mods: describePlugins(mods) }))
    .get('/defaults', (c) => c.json({ name: manager.defaultName(), cwd: manager.defaultCwd, home: os.homedir() }))
    .get('/agents', (c) => c.json(manager.list()))
    // Sessions Claude Code existantes d'un dossier (pour --resume), avec l'agent qui l'utilise déjà le cas échéant.
    .get('/sessions', (c) => {
      const cwd = expandHome(c.req.query('cwd')?.trim() || manager.defaultCwd);
      const usedBy = new Map(manager.list().filter((a) => a.sessionId).map((a) => [a.sessionId, a.name]));
      return c.json({ cwd, sessions: listSessions(cwd).map((s) => ({ ...s, usedBy: usedBy.get(s.id) || null })) });
    })
    .post('/agents', async (c) => c.json(manager.create(await body(c)).toJSON()))
    .patch('/agents/:id', async (c) => {
      const agent = agentOr404(c);
      return c.json(manager.update(agent.id, await body(c)).toJSON());
    })
    .delete('/agents/:id', (c) => {
      manager.remove(agentOr404(c).id);
      return c.json({ ok: true });
    })
    .get('/agents/:id/history', (c) => c.json(agentOr404(c).history))
    .post('/agents/:id/messages', async (c) => {
      const agent = agentOr404(c);
      const { text = '', images } = await body(c);
      const imgs = checkImages(images);
      if (!String(text).trim() && !imgs.length) throw new HTTPException(400, { message: 'message vide' });
      // Mode de la conversation (réglage de l'agent, voir lib/modes.js) : s'applique à ce que tu tapes dans l'appli.
      agent.send(String(text), 'web', imgs, { mode: modes.forAgent(agent.config) });
      return c.json({ ok: true });
    })
    // Commandes et skills de l'agent (palette « / ») : envoyés par claude à son démarrage.
    // Agent à l'arrêt : on le démarre (il le sera de toute façon au prochain message) et on attend la liste.
    .get('/agents/:id/commands', async (c) => {
      const agent = agentOr404(c);
      if (!agent.commands) {
        if (!agent.proc) agent.start();
        await new Promise((resolve) => {
          const done = () => { clearTimeout(timer); agent.off('commands', done); resolve(); };
          const timer = setTimeout(done, 8000);
          agent.on('commands', done);
        });
      }
      return c.json({ commands: agent.commands || [] });
    })
    // Modifier un de tes messages et le renvoyer (voir Agent.rewind).
    .post('/agents/:id/rewind', async (c) => {
      const agent = agentOr404(c);
      const { ts, text } = await body(c);
      if (!String(text ?? '').trim()) throw new HTTPException(400, { message: 'message vide' });
      try { agent.rewind(Number(ts), String(text), modes.forAgent(agent.config)); }
      catch (err) { throw new HTTPException(409, { message: err.message }); }
      return c.json({ ok: true });
    })
    // Version orale de la dernière réponse (bouton « Écouter la dernière réponse »).
    .post('/agents/:id/oral-replay', (c) => {
      agentOr404(c).send('', 'web', [], { replay: true });
      return c.json({ ok: true });
    })
    // Images d'un message (copies gardées pour l'historique).
    .get('/agents/:id/images/:file', async (c) => {
      const agent = agentOr404(c);
      const file = c.req.param('file');
      if (!/^[\w.-]+$/.test(file)) throw new HTTPException(400, { message: 'nom de fichier invalide' });
      const full = path.join(agent.imageDir, file);
      if (!fs.existsSync(full)) throw new HTTPException(404, { message: 'image introuvable' });
      const ext = path.extname(file).slice(1);
      c.header('content-type', ext === 'jpg' ? 'image/jpeg' : `image/${ext}`);
      c.header('cache-control', 'private, max-age=31536000, immutable');
      return c.body(await fs.promises.readFile(full));
    })
    // Réponse à un questionnaire ou à une demande de permission de l'agent (voir Agent.respond).
    .post('/agents/:id/asks/:requestId', async (c) => {
      const agent = agentOr404(c);
      let ok;
      try { ok = agent.respond(c.req.param('requestId'), await body(c)); }
      catch (err) { throw new HTTPException(400, { message: err.message }); }
      if (!ok) throw new HTTPException(409, { message: 'cette demande a déjà reçu une réponse ou a été annulée' });
      return c.json({ ok: true });
    })
    // Ouvre le dossier de travail de l'agent dans le Finder (sur le Mac qui fait tourner le serveur).
    .post('/agents/:id/reveal', async (c) => {
      const { cwd } = agentOr404(c).config;
      if (!cwd || !fs.existsSync(cwd)) throw new HTTPException(404, { message: `dossier introuvable : ${cwd}` });
      await run('open', [cwd]);
      return c.json({ ok: true });
    })
    .post('/agents/:id/:action{start|stop|interrupt}', (c) => {
      const agent = agentOr404(c);
      agent[c.req.param('action')]();
      return c.json(agent.toJSON());
    });
}
