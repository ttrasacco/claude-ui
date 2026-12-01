import { api } from './api.js';
import { $ } from './dom.js';

// ---------- Reprise d'une session Claude Code (--resume) à la création d'un agent ----------
// La liste dépend du dossier de travail saisi : elle est rechargée quand il change.

const form = $('#agent-form');
let sessions = [];
let selected = null;
let loadedFor = null;
let timer;

// Modèle et permissions : choisir une session les reprend de cette session, sauf s'ils ont été
// fixés explicitement (par l'utilisateur ou par un template). Ne rien mettre = garder ceux de la session.
const INHERITED = ['model', 'permissionMode'];
let explicit = new Set();
const previous = new Map(); // champ -> valeur avant le remplissage automatique

function setField(field, value, fromSession) {
  const select = form.elements[field];
  if (![...select.options].some((o) => o.value === value)) {
    const opt = new Option(value, value);
    opt.dataset.dynamic = '1';
    select.add(opt);
  }
  select.value = value;
  const label = select.closest('label');
  label.querySelector('.inherited')?.remove();
  if (fromSession) {
    const hint = document.createElement('span');
    hint.className = 'inherited';
    hint.textContent = 'repris de la session';
    label.prepend(hint);
  }
}

function applySession(s) {
  for (const field of INHERITED) {
    if (explicit.has(field)) continue;
    if (!previous.has(field)) previous.set(field, form.elements[field].value);
    // Valeur inconnue : rien de passé à claude, il applique ses propres réglages.
    setField(field, (field === 'model' ? s.model : s.permissionMode) || '', true);
  }
}

function restoreFields() {
  for (const [field, value] of previous) setField(field, value, false);
  previous.clear();
}

const mode = () => form.elements.sessionMode.value;
const cwdValue = () => form.elements.cwd.value.trim() || form.elements.cwd.placeholder;

/**
 * À l'ouverture du formulaire : visible seulement en création.
 * `preset` : champs déjà fixés (par un template), qu'une session ne doit pas remplacer.
 */
export function resetSessionPicker(creating, preset = {}) {
  $('#session-fieldset').hidden = !creating;
  explicit = new Set(INHERITED.filter((f) => preset[f]));
  previous.clear();
  for (const select of INHERITED.map((f) => form.elements[f])) {
    select.querySelectorAll('option[data-dynamic]').forEach((o) => o.remove());
    select.closest('label').querySelector('.inherited')?.remove();
  }
  form.elements.sessionMode.value = 'new';
  selected = null;
  loadedFor = null;
  $('#session-filter').value = '';
  $('#session-error').textContent = '';
  $('#session-picker').hidden = true;
}

export const selectedSessionId = () => (mode() === 'resume' ? selected : null);

/** Bloque la validation si « reprendre » est choisi sans session. */
export function validateSession() {
  if (mode() !== 'resume' || selected) return true;
  $('#session-error').textContent = 'Choisis une session à reprendre, ou repasse sur « Nouvelle session ».';
  return false;
}

async function load() {
  const cwd = cwdValue();
  if (cwd === loadedFor) return render();
  loadedFor = cwd;
  selected = null;
  restoreFields();
  $('#session-list').innerHTML = '<li class="session-empty">Chargement…</li>';
  try {
    const res = await api('GET', `/api/sessions?cwd=${encodeURIComponent(cwd)}`);
    if (cwd !== loadedFor) return; // le dossier a changé entre-temps, une autre requête est partie
    sessions = res.sessions;
    $('#session-error').textContent = '';
  } catch (err) {
    sessions = [];
    $('#session-error').textContent = err.message;
  }
  render();
}

function render() {
  const q = $('#session-filter').value.trim().toLowerCase();
  const list = q
    ? sessions.filter((s) => [s.title, s.lastPrompt, s.gitBranch, s.id].some((v) => v?.toLowerCase().includes(q)))
    : sessions;
  $('#session-count').textContent = sessions.length ? `${list.length}/${sessions.length}` : '';
  const ul = $('#session-list');
  ul.innerHTML = '';
  if (!sessions.length) {
    ul.innerHTML = `<li class="session-empty">Aucune session Claude Code dans ce dossier.</li>`;
    return;
  }
  for (const s of list) {
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    li.tabIndex = 0;
    li.dataset.id = s.id;
    li.setAttribute('aria-selected', String(s.id === selected));
    li.innerHTML = `<div class="session-title"></div><div class="session-meta"></div><div class="session-last"></div>`;
    li.querySelector('.session-title').textContent = s.title;
    li.querySelector('.session-meta').textContent = [
      relative(s.updatedAt),
      s.origin,
      s.gitBranch && `⎇ ${s.gitBranch}`,
      s.model && s.model.replace(/^claude-/, ''),
      s.permissionMode,
      `${s.sizeKb >= 1024 ? `${(s.sizeKb / 1024).toFixed(1)} Mo` : `${s.sizeKb} ko`}`,
      s.id.slice(0, 8),
    ].filter(Boolean).join(' · ');
    if (s.lastPrompt) li.querySelector('.session-last').textContent = `Dernier message : ${s.lastPrompt}`;
    if (s.usedBy) {
      li.classList.add('used');
      li.title = `Déjà reprise par l'agent « ${s.usedBy} » : deux agents sur la même session se mélangeraient.`;
      li.querySelector('.session-meta').textContent += ` · utilisée par ${s.usedBy}`;
    } else {
      const pick = () => {
        selected = s.id;
        applySession(s);
        $('#session-error').textContent = '';
        for (const o of ul.children) o.setAttribute('aria-selected', String(o.dataset.id === selected));
      };
      li.onclick = pick;
      li.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } };
    }
    ul.append(li);
  }
}

function relative(iso) {
  const min = Math.round((Date.now() - new Date(iso)) / 60000);
  if (min < 1) return 'à l’instant';
  if (min < 60) return `il y a ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `il y a ${h} h`;
  const d = new Date(iso);
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

export function bindSessionPicker() {
  for (const radio of form.querySelectorAll('input[name="sessionMode"]')) {
    radio.onchange = () => {
      const resume = mode() === 'resume';
      $('#session-picker').hidden = !resume;
      $('#session-error').textContent = '';
      if (resume) load();
      else { selected = null; restoreFields(); render(); }
    };
  }
  form.elements.cwd.addEventListener('input', () => {
    clearTimeout(timer);
    if (mode() === 'resume') timer = setTimeout(load, 350);
    else loadedFor = null;
  });
  $('#session-filter').oninput = render;
  for (const field of INHERITED) {
    form.elements[field].addEventListener('change', () => {
      explicit.add(field); // choix de l'utilisateur : une session ne le remplacera plus
      previous.delete(field);
      form.elements[field].closest('label').querySelector('.inherited')?.remove();
    });
  }
}
