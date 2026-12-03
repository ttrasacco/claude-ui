import { execFile } from 'node:child_process';

const CACHE_MS = 30 * 1000;
const cache = new Map(); // url de MR -> { at, value }

/** « https://gitlab.com/groupe/projet/-/merge_requests/12 » → { host, project, iid } (null si ce n'est pas une MR GitLab). */
function parseMr(url) {
  const m = String(url || '').match(/^https?:\/\/([^/]+)\/(.+?)\/-\/merge_requests\/(\d+)/);
  return m ? { host: m[1], project: m[2], iid: m[3] } : null;
}

function glab(args) {
  return new Promise((resolve, reject) => {
    execFile('glab', args, { timeout: 15000, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim().split('\n').pop()));
      else resolve(stdout);
    });
  });
}

/**
 * Fils de discussion d'une MR à résoudre : { open, resolved }. Ne compte que les fils résolubles
 * (retours de review, commentaires sur le code), pas les simples commentaires ni les notes système.
 */
export async function mrThreads(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const mr = parseMr(url);
  if (!mr) return null;
  const out = await glab(['api', '--hostname', mr.host,
    `projects/${encodeURIComponent(mr.project)}/merge_requests/${mr.iid}/discussions?per_page=100`]);
  let open = 0;
  let resolved = 0;
  for (const d of JSON.parse(out)) {
    const notes = (d.notes || []).filter((n) => n.resolvable);
    if (!notes.length) continue;
    if (notes.every((n) => n.resolved)) resolved += 1;
    else open += 1;
  }
  const value = { open, resolved };
  cache.set(url, { at: Date.now(), value });
  return value;
}

/** Pour chaque dépôt du ticket qui a une MR : ses fils à résoudre (ou l'erreur si GitLab n'a pas répondu). */
export async function ticketThreads(ticket) {
  const repos = (ticket?.repos || []).filter((r) => r.mr?.url);
  const entries = await Promise.all(repos.map(async (r) => {
    try { return [r.name, await mrThreads(r.mr.url)]; } catch (err) { return [r.name, { error: err.message }]; }
  }));
  return Object.fromEntries(entries.filter(([, v]) => v));
}
