import { api } from './api.js';

// ---------- Partage d'un message oral ----------
// Le fichier audio (.m4a) est fabriqué à la demande par le serveur. Ensuite :
// - Copier : le serveur le met dans le presse-papiers du Mac → ⌘V dans Slack l'envoie ;
// - Partager… : feuille de partage du système (Web Share), si le navigateur la propose ;
// - Afficher dans le Finder (de là, le fichier peut être glissé dans Slack), Télécharger.
// Pas de glisser-déposer depuis la page : Slack reçoit alors un lien localhost, pas le fichier.

const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const canShareFiles = !!navigator.canShare?.({ files: [new File([''], 'test.m4a', { type: 'audio/mp4' })] });

const blobs = new Map(); // id -> File, préchargé pour que navigator.share parte dans le clic
let menu; let notify = () => {};

const audioUrl = (id) => `/voice/messages/${encodeURIComponent(id)}/audio`;
const fileName = (id) => `claude-oral-${id}.m4a`;

export function initShare({ onNote }) {
  notify = onNote;
  menu = document.createElement('div');
  menu.id = 'share-menu';
  menu.hidden = true;
  menu.setAttribute('role', 'menu');
  document.body.append(menu);
  document.addEventListener('click', (e) => {
    if (!menu.hidden && !menu.contains(e.target) && !e.target.closest('.voice-item-share')) closeMenu();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
}

/** Ajoute le bouton de partage à une ligne de la liste. */
export function attachShare(li, id) {
  const btn = document.createElement('button');
  btn.className = 'voice-item-share';
  btn.setAttribute('aria-label', 'Partager');
  btn.title = 'Partager';
  btn.textContent = '⤴';
  btn.onclick = (e) => { e.stopPropagation(); openMenu(btn, id); };
  li.append(btn);
}

export function closeMenu() {
  if (menu) menu.hidden = true;
}

async function openMenu(anchor, id) {
  if (!menu.hidden && menu.dataset.id === id) return closeMenu();
  menu.dataset.id = id;
  menu.innerHTML = '';

  const actions = [
    isLocal && { label: 'Copier pour Slack (⌘V)', run: () => copy(id) },
    canShareFiles && { label: 'Partager…', run: () => share(id) },
    isLocal && { label: 'Afficher dans le Finder', run: () => api('POST', `/voice/messages/${id}/reveal`) },
    { label: 'Télécharger', run: () => download(id) },
  ].filter(Boolean);

  const status = document.createElement('p');
  status.className = 'share-status';
  menu.append(status);
  const buttons = actions.map((a) => {
    const b = document.createElement('button');
    b.setAttribute('role', 'menuitem');
    b.textContent = a.label;
    b.disabled = true;
    b.onclick = async () => {
      closeMenu();
      try { await a.run(); } catch (err) { if (err.name !== 'AbortError') notify(err.message, true); }
    };
    menu.append(b);
    return b;
  });

  const r = anchor.getBoundingClientRect();
  menu.hidden = false;
  menu.style.top = `${Math.min(r.bottom + 4, innerHeight - menu.offsetHeight - 8)}px`;
  menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - menu.offsetWidth - 8))}px`;

  // Prépare le fichier (synthèse complète, quelques secondes à une minute) puis active les actions.
  status.textContent = 'Préparation du fichier audio…';
  try {
    await api('POST', `/voice/messages/${id}/audio`);
    if (canShareFiles && !blobs.has(id)) {
      const blob = await (await fetch(audioUrl(id))).blob();
      blobs.set(id, new File([blob], fileName(id), { type: 'audio/mp4' }));
    }
    if (menu.dataset.id !== id) return;
    status.textContent = '';
    status.hidden = true;
    buttons.forEach((b) => { b.disabled = false; });
    buttons[0]?.focus();
  } catch (err) {
    if (menu.dataset.id === id) status.textContent = `Échec : ${err.message}`;
  }
}

async function copy(id) {
  await api('POST', `/voice/messages/${id}/copy`);
  notify('Fichier audio copié : colle-le dans Slack avec ⌘V.');
}

async function share(id) {
  // navigator.share doit partir directement du clic : le fichier est déjà préchargé.
  await navigator.share({ files: [blobs.get(id)], title: 'Version orale' });
}

function download(id) {
  const a = document.createElement('a');
  a.href = audioUrl(id);
  a.download = fileName(id);
  document.body.append(a);
  a.click();
  a.remove();
}
