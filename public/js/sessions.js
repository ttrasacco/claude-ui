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

// Recherche insensible à la casse et aux accents ; occurrences surlignées.
const fold = (v) => v.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

function highlighted(text, query) {
  const frag = document.createDocumentFragment();
  if (!query) { frag.append(text); return frag; }
  const q = query.toLowerCase();
  const lower = text.toLowerCase();
  let from = 0;
  for (let at = lower.indexOf(q); at >= 0; at = lower.indexOf(q, from)) {
    const mark = document.createElement('mark');
    mark.textContent = text.slice(at, at + q.length);
    frag.append(text.slice(from, at), mark);
    from = at + q.length;
  }
  frag.append(text.slice(from));
  return frag;
}

/**
 * Une carte par session : son nom (donné par /rename ou par claude-ui) en titre, puis le texte habituel :
 * premier message, dernier message, et origine · branche · modèle · permissions · taille · id.
 * Sans nom, le premier message sert de titre.
 */
function render() {
  const query = $('#session-filter').value.trim();
  const q = fold(query);
  const list = q
    ? sessions.filter((s) => [s.name, s.firstPrompt, s.title, s.lastPrompt, s.gitBranch, s.id, s.usedBy].some((v) => v && fold(v).includes(q)))
    : sessions;
  $('#session-count').textContent = sessions.length ? `${list.length}/${sessions.length}` : '';
  const ul = $('#session-list');
  ul.innerHTML = '';
  if (!sessions.length) {
    ul.innerHTML = `<li class="session-empty">Aucune session Claude Code dans ce dossier.</li>`;
    return;
  }
  if (!list.length) {
    ul.innerHTML = `<li class="session-empty">Aucune session ne correspond.</li>`;
    return;
  }
  for (const s of list) {
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    li.tabIndex = 0;
    li.dataset.id = s.id;
    li.setAttribute('aria-selected', String(s.id === selected));
    li.innerHTML = '<div class="s-head"><span class="s-name"></span><span class="s-used" hidden></span><time></time></div>'
      + '<div class="s-first"></div><div class="s-last"></div><div class="s-meta"></div>';
    const name = li.querySelector('.s-name');
    const first = li.querySelector('.s-first');
    if (s.name) {
      name.append(highlighted(s.name, query));
      if (s.firstPrompt) first.append(highlighted(s.firstPrompt, query));
    } else {
      name.classList.add('unnamed');
      name.append(highlighted(s.firstPrompt || s.title, query));
    }
    first.hidden = !first.textContent;
    const time = li.querySelector('time');
    time.dateTime = s.updatedAt;
    time.textContent = relative(s.updatedAt);
    time.title = new Date(s.updatedAt).toLocaleString('fr-FR');
    const last = li.querySelector('.s-last');
    if (s.lastPrompt) last.append('Dernier message : ', highlighted(s.lastPrompt, query));
    else last.hidden = true;
    li.querySelector('.s-meta').append(highlighted([
      s.origin,
      s.gitBranch && `⎇ ${s.gitBranch}`,
      s.model && s.model.replace(/^claude-/, ''),
      s.permissionMode,
      `${s.sizeKb >= 1024 ? `${(s.sizeKb / 1024).toFixed(1).replace('.', ',')} Mo` : `${s.sizeKb} ko`}`,
      s.id.slice(0, 8),
    ].filter(Boolean).join(' · '), query));
    if (s.usedBy) {
      li.classList.add('used');
      li.setAttribute('aria-disabled', 'true');
      const used = li.querySelector('.s-used');
      used.hidden = false;
      used.textContent = `utilisée par ${s.usedBy}`;
      li.title = `Déjà reprise par l'agent « ${s.usedBy} » : deux agents sur la même session se mélangeraient.`;
    } else {
      const pick = () => {
        selected = s.id;
        applySession(s);
        $('#session-error').textContent = '';
        for (const o of ul.children) o.setAttribute('aria-selected', String(o.dataset.id === selected));
      };
      li.onclick = pick;
    }
    // Clavier : ↑ ↓ d'une session à l'autre, Entrée ou Espace pour choisir.
    li.onkeydown = (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); li.nextElementSibling?.focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); (li.previousElementSibling || $('#session-filter')).focus(); }
      else if ((e.key === 'Enter' || e.key === ' ') && li.onclick) { e.preventDefault(); li.onclick(); }
    };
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
  // ↓ depuis le filtre : première session de la liste.
  $('#session-filter').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); $('#session-list li[role="option"]')?.focus(); }
  });
  for (const field of INHERITED) {
    form.elements[field].addEventListener('change', () => {
      explicit.add(field); // choix de l'utilisateur : une session ne le remplacera plus
      previous.delete(field);
      form.elements[field].closest('label').querySelector('.inherited')?.remove();
    });
  }
}
