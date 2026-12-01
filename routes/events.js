import { streamSSE } from 'hono/streaming';

const KEEPALIVE_MS = 25_000;

/** GET /api/events : flux SSE de tous les événements du bus (agents + voix). */
export function eventsHandler(bus) {
  return (c) => streamSSE(c, async (stream) => {
    // Les écritures sont chaînées pour garder l'ordre des événements.
    let chain = stream.write(': connected\n\n');
    const send = (chunk) => { chain = chain.then(() => chunk()).catch(() => {}); };

    const unsubscribe = bus.subscribe((evt) => send(() => stream.writeSSE({ data: JSON.stringify(evt) })));
    const keepalive = setInterval(() => send(() => stream.write(': ping\n\n')), KEEPALIVE_MS);

    await new Promise((resolve) => stream.onAbort(resolve));
    clearInterval(keepalive);
    unsubscribe();
  });
}
