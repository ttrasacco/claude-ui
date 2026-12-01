import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';

const body = (c) => c.req.json().catch(() => ({}));

/**
 * Routes /api/templates.
 * POST accepte { name, description?, fromAgent } (copie la config d'un agent existant)
 * ou { name, description?, config }.
 */
export function templateRoutes({ templates, manager }) {
  return new Hono()
    .get('/templates', (c) => c.json(templates.list()))
    .post('/templates', async (c) => {
      const { name, description, fromAgent, config } = await body(c);
      let source = config;
      if (fromAgent) {
        const agent = manager.get(fromAgent);
        if (!agent) throw new HTTPException(404, { message: 'agent inconnu' });
        source = agent.config;
      }
      if (!source) throw new HTTPException(400, { message: 'fromAgent ou config requis' });
      return c.json(templates.create({ name, description, config: source }), 201);
    })
    .patch('/templates/:id', async (c) => {
      const { name, description, config } = await body(c);
      return c.json(templates.update(c.req.param('id'), { name, description, config }));
    })
    .delete('/templates/:id', (c) => {
      templates.remove(c.req.param('id'));
      return c.json({ ok: true });
    });
}
