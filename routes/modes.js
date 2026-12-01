import { Hono } from 'hono';

const body = (c) => c.req.json().catch(() => ({}));

/** Routes /api/modes : modes de conversation (voir lib/modes.js). */
export function modeRoutes({ modes }) {
  return new Hono()
    .get('/modes', (c) => c.json(modes.list()))
    .post('/modes', async (c) => c.json(modes.create(await body(c)), 201))
    .patch('/modes/:id', async (c) => c.json(modes.update(c.req.param('id'), await body(c))))
    .delete('/modes/:id', (c) => {
      modes.remove(c.req.param('id'));
      return c.json({ ok: true });
    });
}
