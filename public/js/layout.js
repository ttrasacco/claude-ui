import { $ } from './dom.js';

// ---------- Mise en page : barre latérale repliable, panneau du ticket redimensionnable ----------
// Réglages gardés dans ce navigateur.

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};

function setSidebar(hidden) {
  document.body.classList.toggle('sidebar-hidden', hidden);
  $('#sidebar-show').hidden = !hidden;
  store.set('sidebar-hidden', hidden ? '1' : '');
}

// Largeur du panneau : les bornes (320 px au moins, 360 px gardés pour la conversation) sont dans le CSS ;
// on renvoie la largeur réellement obtenue, pour la mémoriser.
function setPanelWidth(px) {
  document.documentElement.style.setProperty('--ticket-panel-width', `${Math.round(px)}px`);
  return Math.round($('#ticket-panel').getBoundingClientRect().width) || Math.round(px);
}

export function bindLayout() {
  // Barre latérale
  $('#sidebar-hide').onclick = () => setSidebar(true);
  $('#sidebar-show').onclick = () => setSidebar(false);
  setSidebar(store.get('sidebar-hidden') === '1');
  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
      e.preventDefault();
      setSidebar(!document.body.classList.contains('sidebar-hidden'));
    }
  });

  // Panneau du ticket : on tire sur son bord gauche ; ← → au clavier sur la poignée ; double-clic : largeur par défaut.
  const resizer = $('#ticket-resizer');
  const panel = $('#ticket-panel');
  new MutationObserver(() => { resizer.hidden = panel.hidden; }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  const saved = Number(store.get('ticket-panel-width'));
  if (saved) setPanelWidth(saved);
  let start = null;
  resizer.addEventListener('pointerdown', (e) => {
    resizer.setPointerCapture(e.pointerId);
    start = { x: e.clientX, w: panel.getBoundingClientRect().width };
    document.body.classList.add('resizing');
  });
  resizer.addEventListener('pointermove', (e) => {
    if (start) start.last = setPanelWidth(start.w + (start.x - e.clientX)); // vers la gauche : plus large
  });
  const end = () => {
    if (!start) return;
    const w = start.last;
    start = null;
    document.body.classList.remove('resizing');
    if (w) { setPanelWidth(w); store.set('ticket-panel-width', String(w)); }
  };
  resizer.addEventListener('pointerup', end);
  resizer.addEventListener('pointercancel', end);
  resizer.addEventListener('dblclick', () => {
    document.documentElement.style.removeProperty('--ticket-panel-width');
    store.set('ticket-panel-width', '');
  });
  resizer.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const w = setPanelWidth(panel.getBoundingClientRect().width + (e.key === 'ArrowLeft' ? 40 : -40));
    store.set('ticket-panel-width', String(w));
  });
}
