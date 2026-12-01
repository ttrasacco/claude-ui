import { currentAgent } from './state.js';

// ---------- « Fichiers modifiés » à la fin de chaque réponse ----------
// Reconstitués à partir des outils d'édition de l'agent pendant le tour (Edit, MultiEdit, Write).
// Les fichiers modifiés par une commande Bash (sed, script…) n'y figurent pas.

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write']);
let turn = new Map(); // toolUseId -> { path, kind, hunks: [{ old, new }] }

/** À appeler pour chaque tool_use : garde les éditions de fichiers du tour en cours. */
export function trackToolUse(evt) {
  if (!EDIT_TOOLS.has(evt.name) || !evt.input?.file_path) return;
  const { input } = evt;
  const hunks = evt.name === 'Write'
    ? [{ old: null, new: String(input.content ?? '') }]
    : evt.name === 'MultiEdit'
      ? (input.edits || []).map((e) => ({ old: String(e.old_string ?? ''), new: String(e.new_string ?? '') }))
      : [{ old: String(input.old_string ?? ''), new: String(input.new_string ?? '') }];
  turn.set(evt.id, { path: input.file_path, kind: evt.name, hunks });
}

/** Une édition refusée ou en échec n'a rien changé : on l'oublie. */
export function trackToolResult(evt) {
  if (evt.isError) turn.delete(evt.toolUseId);
}

/** Nouveau message : on repart de zéro. */
export function resetTurn() {
  turn = new Map();
}

// ---------- Diff ligne à ligne (plus longue sous-suite commune) ----------

function lineDiff(a, b) {
  const x = a.split('\n');
  const y = b.split('\n');
  if (x.length * y.length > 250_000) return [...x.map((l) => ['-', l]), ...y.map((l) => ['+', l])]; // trop gros : brut
  const n = x.length;
  const m = y.length;
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    lcs[i][j] = x[i] === y[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { out.push([' ', x[i]]); i++; j++; }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) out.push(['-', x[i++]]);
    else out.push(['+', y[j++]]);
  }
  while (i < n) out.push(['-', x[i++]]);
  while (j < m) out.push(['+', y[j++]]);
  return out;
}

/** Garde 2 lignes de contexte autour des changements, comme un diff habituel. */
function withContext(lines, ctx = 2) {
  const keep = lines.map(() => false);
  lines.forEach(([t], i) => { if (t !== ' ') for (let k = i - ctx; k <= i + ctx; k++) if (k >= 0 && k < lines.length) keep[k] = true; });
  const out = [];
  lines.forEach((l, i) => {
    if (keep[i]) out.push(l);
    else if (out.at(-1)?.[0] !== '…') out.push(['…', '']);
  });
  return out;
}

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

function shortPath(path) {
  const cwd = currentAgent()?.cwd;
  return cwd && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path;
}

/**
 * Bloc récapitulatif du tour qui vient de finir (null s'il n'a modifié aucun fichier), puis remise à zéro.
 *   ▸ 3 fichiers modifiés   public/js/chat.js +12 −3 · style.css +40 · …
 */
export function renderTurnChanges() {
  const byFile = new Map();
  for (const edit of turn.values()) {
    const f = byFile.get(edit.path) || { path: edit.path, created: false, lines: [] };
    for (const h of edit.hunks) {
      if (h.old === null) { f.created = true; f.lines.push(...h.new.split('\n').map((l) => ['+', l])); }
      else {
        if (f.lines.length) f.lines.push(['@', '']);
        f.lines.push(...withContext(lineDiff(h.old, h.new)));
      }
    }
    byFile.set(edit.path, f);
  }
  resetTurn();
  if (!byFile.size) return null;

  const files = [...byFile.values()].map((f) => ({
    ...f,
    added: f.lines.filter(([t]) => t === '+').length,
    removed: f.lines.filter(([t]) => t === '-').length,
  }));
  const box = el('details', 'changes');
  const summary = el('summary');
  summary.append(el('span', 'changes-count', `${files.length} fichier${files.length > 1 ? 's' : ''} modifié${files.length > 1 ? 's' : ''}`));
  const list = el('span', 'changes-list');
  files.forEach((f, i) => {
    if (i) list.append(' · ');
    list.append(el('span', null, shortPath(f.path).split('/').pop()), ' ', stat(f));
  });
  summary.append(list);
  box.append(summary);

  for (const f of files) {
    const file = el('details', 'change-file');
    const head = el('summary');
    head.append(el('code', 'change-path', shortPath(f.path)), stat(f));
    if (f.created) head.append(el('span', 'change-tag', 'écrit en entier'));
    file.append(head);
    const pre = el('pre', 'change-diff');
    for (const [t, line] of f.lines.slice(0, 1500)) {
      // Chaque ligne est un bloc (fond pleine largeur) : pas de retour à la ligne en plus.
      if (t === '…' || t === '@') pre.append(el('span', 'gap', t === '@' ? '⋯' : '…'));
      else pre.append(el('span', t === '+' ? 'ins' : t === '-' ? 'del' : 'ctx', `${t} ${line}`));
    }
    if (f.lines.length > 1500) pre.append(el('span', 'gap', `… ${f.lines.length - 1500} lignes de plus`));
    file.append(pre);
    box.append(file);
  }
  // Un seul fichier : son diff est directement visible en dépliant le bloc.
  if (files.length === 1) box.querySelector('.change-file').open = true;
  return box;
}

function stat(f) {
  const s = el('span', 'change-stat');
  if (f.added) s.append(el('span', 'ins', `+${f.added}`));
  if (f.removed) s.append(el('span', 'del', `−${f.removed}`));
  return s;
}
