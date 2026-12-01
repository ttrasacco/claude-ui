import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Sessions Claude Code existantes d'un dossier, pour les reprendre (--resume) dans un agent.
 *
 * Claude Code les range dans ~/.claude/projects/<dossier encodé>/<sessionId>.jsonl, où le
 * dossier est encodé en remplaçant tout caractère non alphanumérique par « - »
 * (/Users/me/projet → -Users-me-projet).
 */
const PROJECTS_DIR = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
const HEAD_BYTES = 256 * 1024; // le début du fichier suffit pour le titre et la date de création
const TAIL_BYTES = 64 * 1024; // la fin pour le dernier prompt

const cache = new Map(); // fichier -> { key, info }

export const projectDir = (cwd) => path.join(PROJECTS_DIR, cwd.replace(/[^a-zA-Z0-9]/g, '-'));

export function listSessions(cwd) {
  const dir = projectDir(cwd);
  if (!fs.existsSync(dir)) return [];
  const sessions = [];
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.jsonl')) continue;
    const full = path.join(dir, file);
    try {
      const info = sessionInfo(full);
      if (info) sessions.push(info);
    } catch (err) {
      console.warn(`[sessions] ${file} illisible : ${err.message}`);
    }
  }
  return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function sessionInfo(file) {
  const stat = fs.statSync(file);
  const key = `${stat.size}:${stat.mtimeMs}`;
  const hit = cache.get(file);
  if (hit?.key === key) return hit.info;

  const head = readSlice(file, 0, HEAD_BYTES);
  const tail = stat.size > HEAD_BYTES ? readSlice(file, Math.max(HEAD_BYTES, stat.size - TAIL_BYTES), TAIL_BYTES) : '';

  let title = null; let firstPrompt = null; let lastPrompt = null; let createdAt = null; let gitBranch = null; let entrypoint = null;
  // Réglages en vigueur à la fin de la session, pour les reprendre tels quels (voir le formulaire).
  let model = null; let permissionMode = null;
  const settings = (e) => {
    if (e.type === 'assistant' && e.message?.model && !e.message.model.startsWith('<')) model = e.message.model;
    if (e.type === 'user' && e.permissionMode && !e.isSidechain) permissionMode = e.permissionMode;
  };
  for (const e of parseLines(head)) {
    settings(e);
    if (e.type === 'custom-title' && e.customTitle) title = e.customTitle;
    if (e.type === 'summary' && e.summary && !title) title = e.summary;
    if (e.type === 'last-prompt' && e.lastPrompt) lastPrompt = e.lastPrompt;
    if (e.type !== 'user' || e.isSidechain) continue;
    createdAt ??= e.timestamp;
    gitBranch ??= e.gitBranch;
    entrypoint ??= e.entrypoint;
    const prompt = promptText(e);
    if (prompt && !firstPrompt) firstPrompt = prompt;
  }
  for (const e of parseLines(tail)) {
    settings(e);
    if (e.type === 'last-prompt' && e.lastPrompt) lastPrompt = e.lastPrompt;
    if (e.type === 'custom-title' && e.customTitle) title = e.customTitle;
  }
  if (!firstPrompt && !title) return null; // session vide (lancée puis quittée)
  if ((!model || !permissionMode) && stat.size > HEAD_BYTES + TAIL_BYTES) {
    // Réglages absents du début et de la fin : on parcourt tout le fichier (une fois, grâce au cache).
    for (const e of parseLines(fs.readFileSync(file, 'utf8'))) settings(e);
  }

  const info = {
    id: path.basename(file, '.jsonl'),
    title: clip(title || firstPrompt, 140),
    name: title ? clip(title, 120) : null, // nom donné à la session (/rename, ou nom de l'agent claude-ui)
    firstPrompt: firstPrompt ? clip(firstPrompt, 300) : null,
    lastPrompt: lastPrompt && lastPrompt !== firstPrompt ? clip(lastPrompt, 140) : null,
    createdAt: createdAt || stat.birthtime.toISOString(),
    updatedAt: stat.mtime.toISOString(),
    gitBranch: gitBranch && gitBranch !== 'HEAD' ? gitBranch : null,
    origin: entrypoint === 'cli' ? 'terminal' : entrypoint ? 'automatisée' : null,
    sizeKb: Math.round(stat.size / 1024),
    model,
    permissionMode,
  };
  cache.set(file, { key, info });
  return info;
}

/** Texte d'un vrai message de l'utilisateur (pas un résultat d'outil, ni une commande interne). */
function promptText(e) {
  if (e.isMeta) return null;
  let content = e.message?.content;
  if (Array.isArray(content)) {
    if (content.some((b) => b.type === 'tool_result')) return null;
    content = content.filter((b) => b.type === 'text').map((b) => b.text).join(' ');
  }
  if (typeof content !== 'string') return null;
  const text = content.trim();
  if (!text || /^<(local-command|command-|system-reminder)/.test(text)) {
    // une commande slash : on garde son nom (« /oral ») plutôt que rien
    const name = text.match(/<command-name>([^<]+)<\/command-name>/)?.[1];
    const args = text.match(/<command-args>([^<]*)<\/command-args>/)?.[1]?.trim();
    return name ? [name, args].filter(Boolean).join(' ') : null;
  }
  return text;
}

function readSlice(file, start, length) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    const n = fs.readSync(fd, buf, 0, length, start);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function* parseLines(text) {
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue; // ligne coupée par la lecture partielle
    try { yield JSON.parse(line); } catch { /* ligne incomplète */ }
  }
}

const clip = (s, n) => {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
