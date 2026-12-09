import { api } from './api.js';
import { openDialog } from './dialog.js';
import { $ } from './dom.js';
import { currentAgent } from './state.js';
import { refreshAgents, selectAgent } from './agents.js';

// ---------- Templates : agents préfaits ----------
// « + Agent » ouvre d'abord un choix : partir de zéro ou d'un template. Le template
// pré-remplit le formulaire habituel, qu'on peut encore modifier avant de créer l'agent.

const chooser = $('#new-agent-dialog');
const saveDialog = $('#template-dialog');
const saveForm = $('#template-form');

async function openChooser() {
  const templates = await api('GET', '/api/templates');
  const ul = $('#template-list');
  ul.innerHTML = '';
  ul.append(item({
    title: 'Partir de zéro',
    detail: 'Formulaire vide, avec les valeurs par défaut.',
    className: 'scratch',
    onPick: () => openDialog(null),
  }));
  for (const t of templates) {
    ul.append(item({
      title: t.name,
      detail: t.description || summarize(t.config),
      onPick: () => openDialog(null, t),
      onEdit: () => openDialog(null, t, { editTemplate: true }),
      onDelete: async () => {
        if (!confirm(`Supprimer le template « ${t.name} » ? Les agents déjà créés avec ne changent pas.`)) return;
        await api('DELETE', `/api/templates/${t.id}`);
        openChooser();
      },
    }));
  }
  if (!templates.length) {
    const hint = document.createElement('li');
    hint.className = 'template-hint';
    hint.textContent = 'Aucun template pour l’instant. Ouvre un agent puis « Créer un template » pour en ajouter un.';
    ul.append(hint);
  }
  if (!chooser.open) chooser.showModal();
}

function item({ title, detail, className = '', onPick, onEdit, onDelete }) {
  const li = document.createElement('li');
  li.className = className;
  li.innerHTML = `<button type="button" class="pick"><b></b><small></small></button>`;
  li.querySelector('b').textContent = title;
  li.querySelector('small').textContent = detail;
  li.querySelector('.pick').onclick = () => { chooser.close(); onPick(); };
  if (onEdit) {
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'edit';
    edit.setAttribute('aria-label', `Modifier le template ${title}`);
    edit.title = 'Modifier le template';
    edit.textContent = '✎';
    edit.onclick = () => { chooser.close(); onEdit(); };
    li.append(edit);
  }
  if (onDelete) {
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'remove';
    del.setAttribute('aria-label', `Supprimer le template ${title}`);
    del.title = 'Supprimer le template';
    del.textContent = '×';
    del.onclick = onDelete;
    li.append(del);
  }
  return li;
}

function summarize(config = {}) {
  const prompt = config.systemPrompt?.replace(/\s+/g, ' ').trim();
  return [
    config.model || 'modèle par défaut',
    config.permissionMode,
    prompt && `« ${prompt.length > 70 ? `${prompt.slice(0, 70)}…` : prompt} »`,
  ].filter(Boolean).join(' · ');
}

function openSaveDialog() {
  const agent = currentAgent();
  if (!agent) return;
  saveForm.reset();
  $('#template-error').textContent = '';
  $('#template-source').textContent = `À partir de l’agent « ${agent.name} » : dossier, modèle, permissions, outils, rôle, channels et mods.`;
  saveForm.elements.name.value = agent.name;
  saveDialog.showModal();
  saveForm.elements.name.select();
}

/**
 * « + » : une session tout de suite, avec les paramètres par défaut (nom, dossier, modèle…), en mode auto comme
 * les sessions ticket et le terminal : elle ne demande pas d'autorisation à chaque action.
 */
async function quickSession() {
  const btn = $('#new-agent-quick');
  btn.disabled = true;
  try {
    const agent = await api('POST', '/api/agents', { permissionMode: 'auto' });
    await refreshAgents();
    selectAgent(agent.id);
  } catch (err) {
    alert(err.message);
  } finally {
    btn.disabled = false;
  }
}

export function bindTemplates() {
  $('#new-agent').onclick = openChooser;
  $('#new-agent-quick').onclick = quickSession;
  $('#new-agent-cancel').onclick = () => chooser.close();
  $('#save-template').onclick = openSaveDialog;
  $('#template-cancel').onclick = () => saveDialog.close();

  saveForm.onsubmit = async (e) => {
    e.preventDefault();
    const agent = currentAgent();
    const { name, description } = Object.fromEntries(new FormData(saveForm));
    try {
      await api('POST', '/api/templates', { name, description, fromAgent: agent.id });
      saveDialog.close();
    } catch (err) {
      // nom déjà pris, etc. : le dialogue reste ouvert pour corriger
      $('#template-error').textContent = err.message;
    }
  };
}
