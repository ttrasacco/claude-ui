import { refreshAgents, selectAgent } from './agents.js';
import { api } from './api.js';
import { $ } from './dom.js';
import { bindSessionPicker, resetSessionPicker, selectedSessionId, validateSession } from './sessions.js';
import { currentAgent, state } from './state.js';

// ---------- Création / édition d'un agent ----------

const form = $('#agent-form');
const dialog = $('#agent-dialog');

function pluginEditor(kind, spec) {
  const plugin = state.plugins[kind].find((p) => p.name === spec.type);
  const box = document.createElement('div');
  box.className = 'plugin';
  box.dataset.type = spec.type;
  box.innerHTML = `<header><b></b><small></small><button type="button" class="remove">×</button></header>`;
  box.querySelector('b').textContent = spec.type;
  box.querySelector('small').textContent = plugin?.description || '';
  box.querySelector('.remove').onclick = () => box.remove();
  for (const opt of plugin?.options || []) {
    const label = document.createElement('label');
    label.textContent = opt.label;
    const value = spec.options?.[opt.key] ?? opt.default ?? '';
    let input;
    if (opt.choices) {
      input = document.createElement('select');
      for (const c of opt.choices) input.add(new Option(c, c, false, c === value));
    } else {
      input = document.createElement('input');
      input.value = value;
    }
    input.dataset.key = opt.key;
    label.append(input);
    box.append(label);
  }
  $(`#${kind}-list`).append(box);
}

function readPlugins(kind) {
  return [...document.querySelectorAll(`#${kind}-list .plugin`)].map((box) => ({
    type: box.dataset.type,
    options: Object.fromEntries([...box.querySelectorAll('[data-key]')].map((i) => [i.dataset.key, i.value])),
  }));
}

/**
 * Ouvre le formulaire d'agent.
 * - agent : édition d'un agent existant ;
 * - template : création pré-remplie avec la config du template ;
 * - rien : création à partir de zéro.
 */
export async function openDialog(agent, template = null, { editTemplate = false } = {}) {
  state.editing = agent?.id || null;
  // Édition d'un template : même formulaire, sans le choix de session, avec nom et description du template.
  state.editingTemplate = editTemplate ? template : null;
  $('#dialog-title').textContent = agent
    ? `Configurer ${agent.name}`
    : editTemplate ? `Modifier le template ${template.name}`
      : template ? `Nouvel agent · ${template.name}` : 'Nouvel agent';
  $('#name-label').textContent = editTemplate ? 'Nom du template' : 'Nom';
  $('#template-description').hidden = !editTemplate;
  form.reset();
  const defaults = await api('GET', '/api/defaults');
  form.elements.name.placeholder = defaults.name;
  form.elements.cwd.placeholder = defaults.cwd;
  const source = agent || template?.config || {};
  for (const key of ['name', 'cwd', 'model', 'permissionMode', 'allowedTools', 'systemPrompt']) {
    if (source[key] != null) form.elements[key].value = source[key];
  }
  if (editTemplate) {
    form.elements.name.value = template.name;
    form.elements.templateDescription.value = template.description || '';
  }
  for (const kind of ['channels', 'mods']) {
    $(`#${kind}-list`).innerHTML = '';
    for (const spec of source[kind] || []) pluginEditor(kind, spec);
  }
  resetSessionPicker(!agent && !editTemplate, template?.config || {});
  dialog.showModal();
}

/** Remplit les menus « + ajouter un channel / mod » avec les plugins disponibles. */
export function fillPluginMenus() {
  for (const kind of ['channels', 'mods']) {
    const select = $(`#add-${kind.slice(0, -1)}`);
    select.length = 1;
    for (const p of state.plugins[kind]) select.add(new Option(`${p.name} — ${p.description}`, p.name));
  }
}

export function bindDialog() {
  for (const kind of ['channels', 'mods']) {
    const select = $(`#add-${kind.slice(0, -1)}`);
    select.onchange = () => {
      if (select.value) pluginEditor(kind, { type: select.value });
      select.value = '';
    };
  }

  bindSessionPicker();
  form.addEventListener('submit', (e) => {
    if (e.submitter?.value === 'ok' && !state.editing && !validateSession()) e.preventDefault();
  });

  dialog.onclose = async () => {
    if (dialog.returnValue !== 'ok') return;
    const data = Object.fromEntries(new FormData(form));
    delete data.sessionMode;
    const description = data.templateDescription;
    delete data.templateDescription;
    if (state.editingTemplate) {
      const { id } = state.editingTemplate;
      const { name, ...config } = data;
      config.channels = readPlugins('channels');
      config.mods = readPlugins('mods');
      try {
        await api('PATCH', `/api/templates/${id}`, { name, description, config });
      } catch (err) {
        alert(err.message);
      }
      return;
    }
    if (!state.editing) {
      const sessionId = selectedSessionId();
      if (sessionId) data.sessionId = sessionId;
    }
    data.channels = readPlugins('channels');
    data.mods = readPlugins('mods');
    try {
      const agent = state.editing
        ? await api('PATCH', `/api/agents/${state.editing}`, data)
        : await api('POST', '/api/agents', data);
      await refreshAgents();
      selectAgent(agent.id);
    } catch (err) {
      alert(err.message);
    }
  };

  $('#edit-agent').onclick = () => openDialog(currentAgent());
}
