import { api } from './api.js';
import { $ } from './dom.js';
import { state } from './state.js';

// ---------- Palette « / » : commandes et skills de l'agent, au début de la saisie ----------
// Tape « / » : la liste s'ouvre au-dessus de la zone de saisie et se filtre au fil de la frappe.
// ↑ ↓ pour choisir, Entrée ou Tab pour compléter, Échap pour fermer.

const input = $('#input');
const box = $('#cmd-palette');
const cache = new Map(); // agentId -> Promise<commandes>
let items = []; // commandes affichées
let active = 0;
let open = false;

const fold = (s) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

function commandsOf(agentId) {
  if (!cache.has(agentId)) {
    cache.set(agentId, api('GET', `/api/agents/${agentId}/commands`).then((r) => r.commands).catch(() => {
      cache.delete(agentId); // réessaiera à la prochaine ouverture
      return [];
    }));
  }
  return cache.get(agentId);
}

/** « … (user) » → { text: « … », origin: 'perso' } */
function origin(cmd) {
  const m = cmd.description.match(/\s*\((user|project|plugin[^)]*)\)\s*$/);
  const label = cmd.builtin ? 'intégrée' : m?.[1] === 'user' ? 'perso' : m?.[1] === 'project' ? 'projet' : m ? 'plugin' : null;
  return { text: m ? cmd.description.slice(0, m.index) : cmd.description, label };
}

/** Le nom qui commence par la saisie d'abord, puis les alias, puis la description ; tes commandes avant les intégrées. */
function rank(commands, query) {
  const q = fold(query);
  const scored = [];
  for (const cmd of commands) {
    const name = fold(cmd.name);
    let score;
    if (!q) score = 0;
    else if (name.startsWith(q)) score = 0;
    else if (cmd.aliases.some((a) => fold(a).startsWith(q))) score = 1;
    else if (name.includes(q)) score = 2;
    else if (q.length >= 2 && fold(cmd.description).includes(q)) score = 3; // une lettre : trop de bruit
    else continue;
    scored.push({ cmd, score: score * 2 + (cmd.builtin ? 1 : 0) });
  }
  return scored.sort((a, b) => a.score - b.score || a.cmd.name.localeCompare(b.cmd.name)).map((s) => s.cmd);
}

/** La saisie est « /quelquechose » sans espace : on est en train de taper un nom de commande. */
const typedCommand = () => {
  const m = input.value.match(/^\/([^\s]*)$/);
  return m ? m[1] : null;
};

async function update() {
  const query = typedCommand();
  if (query === null || !state.current) return close();
  const agentId = state.current;
  if (!open) { box.innerHTML = '<p class="cmd-empty">Chargement des commandes…</p>'; show(); }
  const commands = await commandsOf(agentId);
  if (typedCommand() !== query || state.current !== agentId) return; // la saisie a changé entre-temps
  items = rank(commands, query).slice(0, 60);
  active = 0;
  render(query);
}

function render(query) {
  box.innerHTML = '';
  if (!items.length) {
    box.innerHTML = `<p class="cmd-empty">${query ? 'Aucune commande ne correspond.' : 'Aucune commande disponible pour cet agent.'}</p>`;
    return;
  }
  const ul = document.createElement('ul');
  ul.setAttribute('role', 'listbox');
  ul.setAttribute('aria-label', 'Commandes');
  items.forEach((cmd, i) => {
    const { text, label } = origin(cmd);
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    li.id = `cmd-${i}`;
    li.innerHTML = '<div class="cmd-line"><code class="cmd-name"></code><span class="cmd-hint"></span><span class="cmd-tag"></span></div><div class="cmd-desc"></div>';
    li.querySelector('.cmd-name').textContent = `/${cmd.name}`;
    li.querySelector('.cmd-hint').textContent = cmd.argumentHint;
    li.querySelector('.cmd-tag').textContent = label || '';
    li.querySelector('.cmd-tag').hidden = !label;
    li.querySelector('.cmd-desc').textContent = text;
    li.title = text;
    li.onmousemove = () => { if (active !== i) setActive(i, false); };
    li.onmousedown = (e) => { e.preventDefault(); choose(i); }; // mousedown : garde le focus dans la saisie
    ul.append(li);
  });
  box.append(ul);
  setActive(0, true);
}

function setActive(i, scroll) {
  active = i;
  const lis = box.querySelectorAll('li');
  lis.forEach((li, j) => li.setAttribute('aria-selected', String(j === i)));
  if (lis[i]) {
    input.setAttribute('aria-activedescendant', lis[i].id);
    if (scroll) lis[i].scrollIntoView({ block: 'nearest' });
  }
}

function choose(i) {
  const cmd = items[i];
  if (!cmd) return;
  input.value = `/${cmd.name} `;
  input.dispatchEvent(new Event('input')); // zone de saisie : hauteur, et fermeture de la palette
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

function show() {
  open = true;
  box.hidden = false;
  input.setAttribute('aria-expanded', 'true');
}

function close() {
  if (!open) return;
  open = false;
  box.hidden = true;
  input.setAttribute('aria-expanded', 'false');
  input.removeAttribute('aria-activedescendant');
}

export function bindPalette() {
  input.setAttribute('aria-controls', 'cmd-palette');
  input.setAttribute('aria-autocomplete', 'list');
  input.addEventListener('input', update);
  input.addEventListener('blur', () => setTimeout(close, 100));
  // Capture sur le formulaire : passe avant l'envoi par Entrée et avant Échap (interrompre l'agent).
  $('#composer').addEventListener('keydown', (e) => {
    if (!open || !items.length) {
      if (open && e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); }
      return;
    }
    const keys = { ArrowDown: 1, ArrowUp: -1 };
    if (e.key in keys) {
      e.preventDefault(); e.stopPropagation();
      setActive((active + keys[e.key] + items.length) % items.length, true);
    } else if ((e.key === 'Enter' && !e.shiftKey && !e.isComposing) || e.key === 'Tab') {
      e.preventDefault(); e.stopPropagation();
      choose(active);
    } else if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      close();
    }
  }, true);
}
