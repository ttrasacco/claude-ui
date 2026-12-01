import { $ } from './dom.js';

// ---------- Navigation entre tes messages dans le fil ----------
// ▲ / ▼ (ou ⌥↑ / ⌥↓) : message précédent / suivant ; le compteur ouvre le sommaire ; ⤓ : tout en bas.

const log = $('#log');
const nav = $('#prompt-nav');
const list = $('#prompt-list');
const count = $('#prompt-count');

const prompts = () => [...log.querySelectorAll('.msg.user')];
const top = (el) => el.getBoundingClientRect().top - log.getBoundingClientRect().top;
const MARGIN = 12; // marge au-dessus du message ciblé

/**
 * Index du message « en cours » (-1 avant le premier) : le dernier dont le haut est dans le premier tiers
 * du fil, ou au-dessus. Tout en bas du fil, c'est le dernier message s'il est visible.
 */
function currentIndex(items = prompts()) {
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 4;
  const limit = atBottom ? log.clientHeight : Math.max(MARGIN + 4, log.clientHeight / 3);
  let cur = -1;
  items.forEach((el, i) => { if (top(el) <= limit) cur = i; });
  return cur;
}

function jump(el) {
  if (!el) return;
  log.scrollTo({ top: log.scrollTop + top(el) - MARGIN, behavior: 'smooth' });
  el.classList.remove('flash');
  void el.offsetWidth; // relance l'animation si on revient sur le même message
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1400);
}

function prev() {
  const items = prompts();
  const cur = currentIndex(items);
  // Au milieu de la réponse à un message : on remonte d'abord à ce message, puis au précédent.
  if (cur >= 0 && top(items[cur]) < MARGIN - 8) jump(items[cur]);
  else jump(items[Math.max(cur - 1, 0)]);
}

function next() {
  const items = prompts();
  const target = items[currentIndex(items) + 1];
  if (target) jump(target);
  else toBottom();
}

const toBottom = () => log.scrollTo({ top: log.scrollHeight, behavior: 'smooth' });

function refresh() {
  const items = prompts();
  nav.hidden = !items.length;
  if (!items.length) return closeList();
  const cur = currentIndex(items);
  count.textContent = `${cur >= 0 ? cur + 1 : '–'}/${items.length}`;
  $('#prompt-prev').disabled = cur <= 0 && !(cur === 0 && top(items[0]) < MARGIN - 8);
  $('#prompt-bottom').hidden = log.scrollHeight - log.scrollTop - log.clientHeight < 200;
}

// ---------- Sommaire : recherche, aperçu sur deux lignes, heure, clavier ----------

const filter = $('#prompt-filter');
const options = $('#prompt-options');
let entries = []; // { el, i, text, folded, ts, images }
let visible = []; // entrées affichées (après filtre)
let active = -1; // index dans `visible` de l'entrée sélectionnée au clavier ou à la souris
let current = -1; // index du message où l'on se trouve dans le fil

// Recherche insensible à la casse et aux accents.
const fold = (s) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/** Texte du message seul (sans les images ni l'étiquette de channel), espaces réduits. */
const messageText = (el) => [...el.childNodes]
  .filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join('')
  .replace(/\s+/g, ' ').trim();

function when(ts) {
  if (!ts) return '';
  const d = new Date(Number(ts));
  const time = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === new Date().toDateString()) return time;
  return `${d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} ${time}`;
}

/** Texte avec les occurrences de la recherche surlignées (comparaison sans casse). */
function highlighted(text, query) {
  const frag = document.createDocumentFragment();
  const q = query.toLowerCase();
  const lower = text.toLowerCase();
  let from = 0;
  for (let at = q ? lower.indexOf(q) : -1; at >= 0; at = lower.indexOf(q, from)) {
    frag.append(text.slice(from, at));
    const mark = document.createElement('mark');
    mark.textContent = text.slice(at, at + q.length);
    frag.append(mark);
    from = at + q.length;
  }
  frag.append(text.slice(from));
  return frag;
}

function render() {
  const query = filter.value.trim();
  const q = fold(query);
  visible = q ? entries.filter((e) => e.folded.includes(q)) : entries;
  options.innerHTML = '';
  $('#prompt-empty').hidden = visible.length > 0;
  visible.forEach((e, k) => {
    const li = document.createElement('li');
    li.id = `prompt-option-${e.i}`;
    li.setAttribute('role', 'option');
    li.classList.toggle('current', e.i === current);
    li.title = e.text.length > 600 ? `${e.text.slice(0, 600)}…` : e.text;
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = e.i + 1;
    const body = document.createElement('span');
    body.className = 'body';
    const text = document.createElement('span');
    text.className = 'text';
    text.append(e.text ? highlighted(e.text, query) : '(image seule)');
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = [when(e.ts), e.images && `🖼 ${e.images} image${e.images > 1 ? 's' : ''}`, e.i === current && 'tu es ici']
      .filter(Boolean).join(' · ');
    body.append(text, meta);
    li.append(n, body);
    li.onmousemove = () => { if (active !== k) setActive(k, false); };
    li.onclick = () => go(e);
    options.append(li);
  });
  setActive(Math.min(Math.max(active, 0), visible.length - 1), true);
}

function setActive(k, scroll) {
  active = k;
  [...options.children].forEach((li, j) => li.setAttribute('aria-selected', String(j === k)));
  const li = options.children[k];
  if (li) filter.setAttribute('aria-activedescendant', li.id);
  else filter.removeAttribute('aria-activedescendant');
  if (li && scroll) li.scrollIntoView({ block: 'nearest' });
}

function go(entry) {
  closeList();
  jump(entry.el);
}

function openList() {
  const items = prompts();
  current = currentIndex(items);
  entries = items.map((el, i) => {
    const text = messageText(el);
    return { el, i, text, folded: fold(text), ts: el.dataset.ts, images: el.querySelectorAll('.msg-images img').length };
  });
  filter.value = '';
  active = current >= 0 ? current : entries.length - 1; // on s'ouvre sur le message où l'on se trouve
  render();
  list.hidden = false;
  count.setAttribute('aria-expanded', 'true');
  options.children[active]?.scrollIntoView({ block: 'center' });
  filter.focus({ preventScroll: true });
}

function closeList() {
  list.hidden = true;
  count.setAttribute('aria-expanded', 'false');
}

filter.addEventListener('input', () => {
  active = 0; // en cherchant : le meilleur résultat est le premier
  render();
  options.scrollTop = 0;
});
filter.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!visible.length) return;
    const k = (active + (e.key === 'ArrowDown' ? 1 : -1) + visible.length) % visible.length;
    setActive(k, true);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (visible[active]) go(visible[active]);
  }
});

export function bindPromptNav() {
  $('#prompt-prev').onclick = prev;
  $('#prompt-next').onclick = next;
  $('#prompt-bottom').onclick = toBottom;
  count.onclick = () => (list.hidden ? openList() : closeList());
  document.addEventListener('click', (e) => { if (!e.target.closest('#prompt-nav')) closeList(); });

  // ⌥↑ / ⌥↓ : partout, sauf dans une zone de saisie non vide (où ces touches déplacent le curseur).
  // Échap ferme le sommaire sans interrompre l'agent (capture : avant le raccourci d'interruption).
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !list.hidden) { e.stopImmediatePropagation(); closeList(); count.focus(); return; }
    if (!e.altKey || e.metaKey || e.ctrlKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    if ($('#chat').hidden || document.querySelector('dialog[open]')) return;
    const field = e.target.closest?.('input, textarea, select');
    if (field && field.value) return;
    e.preventDefault();
    (e.key === 'ArrowUp' ? prev : next)();
  }, true);

  let frame = 0;
  const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; refresh(); }); };
  log.addEventListener('scroll', schedule, { passive: true });
  new MutationObserver(schedule).observe(log, { childList: true });
  new ResizeObserver(schedule).observe(log);
}
