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

/** Index du message « en cours » : le dernier dont le haut est déjà passé en haut du fil (-1 avant le premier). */
function currentIndex(items = prompts()) {
  let cur = -1;
  items.forEach((el, i) => { if (top(el) <= MARGIN + 4) cur = i; });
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
  count.textContent = `${cur >= 0 ? cur + 1 : '–'} / ${items.length}`;
  $('#prompt-prev').disabled = cur <= 0 && !(cur === 0 && top(items[0]) < MARGIN - 8);
  $('#prompt-bottom').hidden = log.scrollHeight - log.scrollTop - log.clientHeight < 200;
}

// ---------- Sommaire ----------

const firstLine = (el) => {
  // Seulement le texte du message (pas les images ni l'étiquette de channel).
  const text = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join('').trim();
  const line = text.split('\n').find((l) => l.trim()) || (el.querySelector('img') ? '🖼 Image' : '…');
  return line.length > 90 ? `${line.slice(0, 90)}…` : line;
};

function openList() {
  const items = prompts();
  const cur = currentIndex(items);
  list.innerHTML = '';
  items.forEach((el, i) => {
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    li.tabIndex = 0;
    li.setAttribute('aria-selected', String(i === cur));
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = i + 1;
    li.append(n, firstLine(el));
    const go = () => { closeList(); jump(el); };
    li.onclick = go;
    li.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); go(); }
      if (e.key === 'ArrowDown') { e.preventDefault(); li.nextElementSibling?.focus(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); li.previousElementSibling?.focus(); }
    };
    list.append(li);
  });
  list.hidden = false;
  count.setAttribute('aria-expanded', 'true');
  (list.querySelector('[aria-selected="true"]') || list.lastElementChild)?.scrollIntoView({ block: 'nearest' });
  (list.querySelector('[aria-selected="true"]') || list.lastElementChild)?.focus({ preventScroll: true });
}

function closeList() {
  list.hidden = true;
  count.setAttribute('aria-expanded', 'false');
}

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
