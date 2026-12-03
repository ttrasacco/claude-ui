import { execFile } from 'node:child_process';

const CACHE_MS = 30 * 1000;
const cache = new Map(); // url de MR -> { at, value }

/** Marque posée en tête de chaque fil ou commentaire écrit par le relecteur de claude-ui (voir panel-reviewer.md). */
export const REVIEW_MARK = '<!-- claude-ui:review -->';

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

const person = (u) => ({ username: u?.username || '', name: u?.name || u?.username || '?' });
const isBot = (u) => /bot\b|[-_]bot|^bot/i.test(`${u?.username || ''} ${u?.name || ''}`) || u?.bot === true;

/** Première ligne lisible d'un commentaire (sans commentaires HTML, ni balises markdown les plus courantes). */
function excerpt(body) {
  const text = String(body || '').replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*\*\(From [^)]*\)\*\s*$/gm, '');
  const line = text.split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').replace(/[*_`]/g, '').trim()).find(Boolean) || '';
  return line.length > 160 ? `${line.slice(0, 157)}…` : line;
}

/**
 * Le point sur une MR, lu dans GitLab :
 * - open / resolved : fils à résoudre (résolubles) ouverts / résolus — pas les simples commentaires ni les notes système ;
 * - reviewers, approval : relecteurs assignés, approbations (qui a approuvé, combien en manque) ;
 * - threads : fils et commentaires, classés par origine — `review` (relecteur de claude-ui), `others` (collègues :
 *   ni l'auteur de la MR, ni un robot), `author` (l'auteur de la MR), `bot`.
 */
export async function mrDetails(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const mr = parseMr(url);
  if (!mr) return null;
  const base = `projects/${encodeURIComponent(mr.project)}/merge_requests/${mr.iid}`;
  const get = (path) => glab(['api', '--hostname', mr.host, path]).then(JSON.parse);
  const [info, approvals, discussions] = await Promise.all([
    get(base),
    get(`${base}/approvals`).catch(() => null), // indisponible selon l'offre GitLab : on s'en passe
    get(`${base}/discussions?per_page=100`),
  ]);
  const author = info.author?.username;
  const approvedBy = (approvals?.approved_by || []).map((a) => person(a.user));
  const value = {
    open: 0,
    resolved: 0,
    author: person(info.author),
    reviewers: (info.reviewers || []).map((r) => ({ ...person(r), approved: approvedBy.some((a) => a.username === r.username) })),
    approval: approvals ? { approved: !!approvals.approved, left: approvals.approvals_left || 0, by: approvedBy } : null,
    threads: [],
  };
  for (const d of discussions) {
    const notes = (d.notes || []).filter((n) => !n.system);
    const first = notes[0];
    if (!first) continue;
    const resolvable = notes.some((n) => n.resolvable);
    const resolved = resolvable && notes.filter((n) => n.resolvable).every((n) => n.resolved);
    if (resolvable) { if (resolved) value.resolved += 1; else value.open += 1; }
    const origin = String(first.body || '').includes(REVIEW_MARK) ? 'review'
      : isBot(first.author) ? 'bot'
        : first.author?.username === author ? 'author' : 'others';
    value.threads.push({
      origin,
      author: person(first.author),
      resolvable,
      resolved,
      text: excerpt(first.body),
      replies: notes.length - 1,
      onCode: !!first.position,
      file: first.position?.new_path || first.position?.old_path || '',
      url: `${url.replace(/[#?].*$/, '')}#note_${first.id}`,
      at: notes[notes.length - 1].updated_at || first.created_at,
    });
  }
  cache.set(url, { at: Date.now(), value });
  return value;
}

/** Pour chaque dépôt du ticket qui a une MR : le point sur la MR (ou l'erreur si GitLab n'a pas répondu). */
export async function ticketThreads(ticket) {
  const repos = (ticket?.repos || []).filter((r) => r.mr?.url);
  const entries = await Promise.all(repos.map(async (r) => {
    try { return [r.name, await mrDetails(r.mr.url)]; } catch (err) { return [r.name, { error: err.message }]; }
  }));
  return Object.fromEntries(entries.filter(([, v]) => v));
}
