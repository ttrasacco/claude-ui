import { api } from './api.js';
import { $ } from './dom.js';
import { currentAgent, state } from './state.js';

// ---------- Modes de conversation ----------
// Le sélecteur de la barre au-dessus de la saisie choisit le mode de l'agent affiché (réglage config.mode) :
// Par défaut (⌥D, aucun changement), Voix (⌥V, via /oral), puis tes comportements perso (⌥1 à ⌥9), qui font passer chaque message
// par une commande ou un skill, ou ajoutent une consigne avant. Gérés dans « Gérer les comportements… ».

const MANAGE = '__manage__';
const button = $('#mode-button');
const menu = $('#mode-menu');
const options = $('#mode-options');
let modes = []; // fournis + perso, dans l'ordre du menu
let replayFor = null; // agent pour lequel « Écouter la dernière réponse » est proposé

/** Comportement d'un agent (l'ancien réglage voiceMode vaut Voix ; un comportement supprimé redevient Par défaut). */
export const modeOf = (agent) => modes.find((m) => m.id === (agent?.mode ?? (agent?.voiceMode ? 'voice' : 'text'))) || modes[0];

const shortcut = (m, i) => (m.id === 'text' ? '⌥D' : m.id === 'voice' ? '⌥V' : `⌥${i - 1}`); // perso : ⌥1, ⌥2…
const keyOf = (m) => shortcut(m, modes.indexOf(m));

/** Description affichée au survol : celle du comportement, sinon ce qu'il fait. */
const describe = (m) => m.description || (m.command ? `Chaque message passe par /${m.command}.`
  : m.instruction ? `Consigne ajoutée à chaque message : « ${m.instruction} »` : 'Aucun changement : ton message part tel quel.');

async function loadModes() {
  try { modes = await api('GET', '/api/modes'); } catch {
    modes = [{ id: 'text', name: 'Par défaut', builtin: true }, { id: 'voice', name: 'Voix', command: 'oral', builtin: true }];
  }
  renderMode(currentAgent());
  window.dispatchEvent(new Event('modes-changed')); // la liste des agents affiche le comportement de chacun
}

const PLACEHOLDER = 'Message… (Ctrl/⌘+V pour coller une image)';

/** Met l'interface en accord avec le comportement de l'agent affiché (appelé à chaque rendu de l'en-tête). */
export function renderMode(agent) {
  if (!modes.length) return;
  const mode = modeOf(agent);
  $('#mode-current').textContent = mode.name;
  $('#mode-current-key').textContent = keyOf(mode);
  button.title = `${mode.name} — ${describe(mode)}`;
  $('#mode-wrap').classList.toggle('active', mode.id !== 'text');
  $('#composer').classList.toggle('moded', mode.id !== 'text');
  $('#input').placeholder = mode.id === 'text' ? PLACEHOLDER
    : mode.id === 'voice' ? 'Message — réponse à l’oral… (⌥D : comportement par défaut)'
      : `Message — comportement « ${mode.name} »… (⌥D : comportement par défaut)`;
  $('#oral-replay').hidden = !(mode.id === 'voice' && agent && replayFor === agent.id);
}

async function setMode(id) {
  const agent = currentAgent();
  const mode = modes.find((m) => m.id === id);
  if (!agent || !mode) return;
  const previous = modeOf(agent).id;
  if (previous === id) return;
  agent.mode = id; // affichage immédiat, confirmé par le serveur
  agent.voiceMode = false;
  // En passant en voix : propose d'écouter la réponse déjà à l'écran, s'il y en a une.
  replayFor = id === 'voice' && document.querySelector('#log .msg.assistant') ? agent.id : null;
  renderMode(agent);
  try {
    await api('PATCH', `/api/agents/${agent.id}`, { mode: id, voiceMode: false });
  } catch (err) {
    agent.mode = previous;
    replayFor = null;
    renderMode(agent);
    alert(`Impossible de changer de comportement : ${err.message}`);
  }
}

// ---------- Menu des comportements (s'ouvre vers le haut, description au survol) ----------

let items = []; // { id, el } dans l'ordre du menu (comportements puis « Gérer… »)
let active = -1;

function buildMenu() {
  options.innerHTML = '';
  items = [];
  const current = modeOf(currentAgent())?.id;
  const add = (m, cls = '') => {
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    li.id = `mode-option-${m ? m.id : 'manage'}`;
    li.className = cls;
    if (m) {
      li.setAttribute('aria-selected', String(m.id === current));
      li.innerHTML = '<span class="check" aria-hidden="true"></span><span class="m-name"></span><kbd></kbd>';
      li.querySelector('.m-name').textContent = m.name;
      li.querySelector('kbd').textContent = keyOf(m);
      li.title = describe(m); // texte complet, si la description du bas est tronquée
    } else {
      li.textContent = 'Gérer les comportements…';
    }
    const index = items.length;
    li.onmousemove = () => { if (active !== index) setActive(index); };
    li.onmousedown = (e) => e.preventDefault(); // garde le focus sur le bouton
    li.onclick = () => choose(index);
    items.push({ id: m ? m.id : MANAGE, mode: m, el: li });
    options.append(li);
  };
  const group = (label) => {
    const li = document.createElement('li');
    li.className = 'm-group';
    li.setAttribute('role', 'presentation');
    li.textContent = label;
    options.append(li);
  };
  add(modes[0]); // Par défaut, seul
  group('Modifient chaque message');
  for (const m of modes.slice(1)) add(m);
  const sep = document.createElement('li');
  sep.className = 'm-sep';
  sep.setAttribute('role', 'separator');
  options.append(sep);
  add(null, 'm-manage');
}

function setActive(i) {
  active = i;
  items.forEach((it, j) => it.el.classList.toggle('active', j === i));
  const it = items[i];
  if (!it) return;
  button.setAttribute('aria-activedescendant', it.el.id);
  it.el.scrollIntoView({ block: 'nearest' });
  $('#mode-description').textContent = it.mode ? describe(it.mode) : 'Créer, modifier ou supprimer tes comportements perso.';
}

function openMenu() {
  buildMenu();
  menu.hidden = false;
  button.setAttribute('aria-expanded', 'true');
  setActive(Math.max(0, items.findIndex((it) => it.mode && it.mode.id === modeOf(currentAgent())?.id)));
}

function closeMenu() {
  menu.hidden = true;
  button.setAttribute('aria-expanded', 'false');
  button.removeAttribute('aria-activedescendant');
}

function choose(i) {
  const it = items[i];
  closeMenu();
  if (!it) return;
  if (it.id === MANAGE) return openManager();
  setMode(it.id);
  $('#input').focus();
}

// ---------- Fenêtre « Gérer les comportements » ----------

const dialog = $('#modes-dialog');
const form = $('#mode-form');
let editing = null; // id du comportement perso en cours de modification

function renderList() {
  const ul = $('#modes-list');
  ul.innerHTML = '';
  modes.forEach((m, i) => {
    const li = document.createElement('li');
    li.innerHTML = '<span class="m-key"></span><div class="m-body"><b></b><small></small></div>';
    li.querySelector('.m-key').textContent = shortcut(m, i);
    li.querySelector('b').textContent = m.name;
    li.querySelector('small').textContent = m.command ? `/${m.command} <ton message>` : m.instruction ? `Consigne : ${m.instruction}` : 'Aucun changement : le message part tel quel';
    li.title = describe(m);
    if (!m.builtin) {
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.textContent = 'Modifier';
      edit.onclick = () => startEdit(m);
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'danger';
      del.textContent = 'Supprimer';
      del.onclick = async () => {
        if (!confirm(`Supprimer le comportement « ${m.name} » ? Les agents qui l'utilisent repasseront au comportement par défaut.`)) return;
        await api('DELETE', `/api/modes/${m.id}`);
        if (editing === m.id) resetForm();
        await loadModes();
        renderList();
      };
      li.append(edit, del);
    } else {
      const tag = document.createElement('span');
      tag.className = 'm-tag';
      tag.textContent = 'fourni';
      li.append(tag);
    }
    ul.append(li);
  });
}

function setKind(kind) {
  form.elements.kind.value = kind;
  form.querySelector('.kind-command').hidden = kind !== 'command';
  form.querySelector('.kind-instruction').hidden = kind !== 'instruction';
}

function resetForm() {
  editing = null;
  form.reset();
  setKind('command');
  $('#mode-form-title').textContent = 'Nouveau comportement';
  $('#mode-save').textContent = 'Ajouter';
  $('#mode-cancel-edit').hidden = true;
  $('#mode-error').textContent = '';
}

function startEdit(m) {
  editing = m.id;
  form.elements.name.value = m.name;
  form.elements.command.value = m.command || '';
  form.elements.instruction.value = m.instruction || '';
  form.elements.description.value = m.description || '';
  setKind(m.command ? 'command' : 'instruction');
  $('#mode-form-title').textContent = `Modifier « ${m.name} »`;
  $('#mode-save').textContent = 'Enregistrer';
  $('#mode-cancel-edit').hidden = false;
  form.elements.name.focus();
}

async function openManager() {
  resetForm();
  renderList();
  dialog.showModal();
  form.elements.name.focus();
  // Suggestions : les commandes et skills de l'agent affiché (les mêmes que la palette « / »).
  const list = $('#mode-commands');
  list.innerHTML = '';
  if (state.current) {
    try {
      const { commands } = await api('GET', `/api/agents/${state.current}/commands`);
      for (const c of commands) list.append(new Option(c.description.replace(/\s*\([^)]*\)\s*$/, '').slice(0, 90), c.name));
    } catch {}
  }
}

export function bindModes() {
  loadModes();
  button.onclick = () => (menu.hidden ? openMenu() : closeMenu());
  button.addEventListener('keydown', (e) => {
    const n = items.length;
    if (menu.hidden) {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); openMenu(); }
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((active + 1) % n); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((active - 1 + n) % n); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(active); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); } // n'interrompt pas l'agent
    else if (e.key === 'Tab') closeMenu();
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('#mode-wrap')) closeMenu(); });
  $('#oral-replay').onclick = async () => {
    replayFor = null;
    renderMode(currentAgent());
    await api('POST', `/api/agents/${state.current}/oral-replay`);
  };
  // Un message envoyé : la proposition de réécoute n'a plus lieu d'être.
  $('#composer').addEventListener('submit', () => { replayFor = null; renderMode(currentAgent()); });

  // Raccourcis, y compris depuis la zone de saisie (⌥ + lettre y taperait sinon un caractère spécial).
  window.addEventListener('keydown', (e) => {
    if (!e.altKey || e.metaKey || e.ctrlKey || $('#chat').hidden || document.querySelector('dialog[open]')) return;
    let id = null;
    if (e.code === 'KeyD') id = 'text';
    else if (e.code === 'KeyV') id = 'voice';
    else if (/^Digit[1-9]$/.test(e.code)) id = modes.filter((m) => !m.builtin)[Number(e.code.slice(5)) - 1]?.id;
    if (!id) return;
    e.preventDefault();
    setMode(id);
  });

  // Fenêtre de gestion
  for (const radio of form.querySelectorAll('input[name="kind"]')) radio.onchange = () => setKind(form.elements.kind.value);
  $('#modes-close').onclick = () => dialog.close();
  $('#mode-cancel-edit').onclick = resetForm;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const kind = form.elements.kind.value;
    const payload = {
      name: form.elements.name.value,
      description: form.elements.description.value,
      ...(kind === 'command' ? { command: form.elements.command.value } : { instruction: form.elements.instruction.value }),
    };
    try {
      if (editing) await api('PATCH', `/api/modes/${editing}`, payload);
      else await api('POST', '/api/modes', payload);
      await loadModes();
      resetForm();
      renderList();
    } catch (err) {
      $('#mode-error').textContent = err.message;
    }
  };
}
