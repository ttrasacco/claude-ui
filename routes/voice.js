import fs from 'node:fs';
import { Hono } from 'hono';

export const audioFileName = (id) => `claude-oral-${id}.m4a`;

/** Routes /voice : lecture à la demande des messages oraux (voir lib/voice/service.js) et partage. */
export function voiceRoutes(voice, sharing) {
  return new Hono()
    // ?agent=<id> : limite « Lire » / « Précédent » / la liste à une conversation ('none' : hors claude-ui).
    .post('/play', (c) => c.json(voice.play(undefined, c.req.query('agent'))))
    .post('/play/:id', (c) => c.json(voice.play(c.req.param('id'))))
    .post('/prev', (c) => c.json(voice.prev(c.req.query('agent'))))
    .post('/stop', (c) => c.json(voice.stop()))
    .post('/pause', (c) => c.json(voice.pause()))
    .post('/resume', (c) => c.json(voice.resume()))
    .post('/seek', async (c) => c.json(voice.seek(await c.req.json().catch(() => ({})))))
    .post('/speed', async (c) => c.json(voice.setSpeed((await c.req.json().catch(() => ({}))).speed)))
    .get('/status', (c) => c.json(voice.snapshot()))
    .get('/messages', (c) => c.json(voice.messages({ limit: Number(c.req.query('limit')) || undefined, agent: c.req.query('agent') })))

    .delete('/messages/:id', (c) => c.json(voice.remove(c.req.param('id'))))
    // Texte complet d'un message (la liste n'en montre que le début) : pour le copier.
    .get('/messages/:id/text', (c) => c.json({ text: voice.read(c.req.param('id')).trim() }))

    // ---------- Partage ----------
    // Prépare le fichier audio (synthèse + AAC) ; immédiat s'il existe déjà.
    .post('/messages/:id/audio', async (c) => {
      const id = c.req.param('id');
      await sharing.ensureAudio(id);
      return c.json({ ok: true, url: `/voice/messages/${id}/audio`, filename: audioFileName(id) });
    })
    // Le fichier lui-même (préparé à la volée si besoin) : glisser-déposer, partage système, téléchargement.
    .get('/messages/:id/audio', async (c) => {
      const id = c.req.param('id');
      const file = await sharing.ensureAudio(id);
      return c.body(fs.readFileSync(file), 200, {
        'content-type': 'audio/mp4',
        'content-disposition': `inline; filename="${audioFileName(id)}"`,
        'cache-control': 'no-store',
      });
    })
    // Actions sur le Mac qui fait tourner le serveur.
    .post('/messages/:id/copy', async (c) => c.json(await sharing.copy(c.req.param('id'))))
    .post('/messages/:id/reveal', async (c) => c.json(await sharing.reveal(c.req.param('id'))));
}
