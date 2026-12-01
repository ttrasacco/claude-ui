import crypto from 'node:crypto';
import { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';

const COOKIE = 'cui_token';

/**
 * Auth par token partagé (CLAUDE_UI_TOKEN). Sans token, tout est ouvert : le serveur
 * refuse alors de démarrer ailleurs que sur localhost (voir server.js).
 * Le token arrive par cookie (navigateur) ou par `Authorization: Bearer` (curl, clients API).
 */
export function createAuth(token) {
  const sameToken = (candidate) => {
    const a = Buffer.from(String(candidate || ''));
    const b = Buffer.from(token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };

  const isAuthorized = (c) => {
    if (!token) return true;
    const bearer = c.req.header('authorization')?.match(/^Bearer (.+)$/)?.[1];
    return sameToken(bearer) || sameToken(getCookie(c, COOKIE));
  };

  /** Middleware : 401 JSON si non authentifié. */
  const requireAuth = async (c, next) => {
    if (!isAuthorized(c)) return c.json({ error: 'non authentifié' }, 401);
    await next();
  };

  const routes = new Hono().post('/login', async (c) => {
    const { token: candidate } = await c.req.json().catch(() => ({}));
    if (token && !sameToken(candidate)) return c.json({ error: 'token invalide' }, 401);
    const secure = c.req.header('x-forwarded-proto') === 'https' || !!c.env?.incoming?.socket?.encrypted;
    setCookie(c, COOKIE, candidate || '', {
      httpOnly: true, sameSite: 'Strict', path: '/', maxAge: 31536000, secure,
    });
    return c.json({ ok: true });
  });

  return { requireAuth, routes };
}
