import { $ } from './dom.js';

// ---------- Images collées dans la zone de saisie (Ctrl/⌘+V), comme dans Claude Code ----------

const TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_SIDE = 2000; // au-delà, Claude réduit l'image de toute façon
const MAX_BYTES = 4.5 * 1024 * 1024; // le serveur refuse au-delà de 5 Mo
const MAX_IMAGES = 10;

let pending = []; // { mediaType, data (base64), url (aperçu) }

export const pendingImages = () => pending.map(({ mediaType, data }) => ({ mediaType, data }));
export const hasPendingImages = () => pending.length > 0;

export function clearPendingImages() {
  for (const img of pending) URL.revokeObjectURL(img.url);
  pending = [];
  render();
}

const toBase64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1]);
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

/** Réduit les captures trop grandes (écran Retina) pour rester sous les limites. */
async function prepare(file) {
  let blob = file;
  let type = TYPES.includes(file.type) ? file.type : 'image/png';
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  if (scale < 1 || file.size > MAX_BYTES || !TYPES.includes(file.type)) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const encode = (t, q) => new Promise((res) => canvas.toBlob(res, t, q));
    type = 'image/png';
    blob = await encode(type);
    if (blob.size > MAX_BYTES) { type = 'image/jpeg'; blob = await encode(type, 0.88); }
  }
  bitmap.close();
  return { mediaType: type, data: await toBase64(blob), url: URL.createObjectURL(blob) };
}

async function addFiles(files) {
  const images = files.filter((f) => f.type.startsWith('image/'));
  if (!images.length) return false;
  for (const file of images) {
    if (pending.length >= MAX_IMAGES) { flash(`${MAX_IMAGES} images maximum par message`); break; }
    try { pending.push(await prepare(file)); }
    catch { flash("Impossible de lire l'image collée"); }
    render();
  }
  return true;
}

function render() {
  const box = $('#attachments');
  box.innerHTML = '';
  box.hidden = !pending.length;
  pending.forEach((img, i) => {
    const item = document.createElement('div');
    item.className = 'attachment';
    const thumb = document.createElement('img');
    thumb.src = img.url;
    thumb.alt = `Image ${i + 1}`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '✕';
    remove.title = "Retirer l'image";
    remove.onclick = () => {
      URL.revokeObjectURL(img.url);
      pending.splice(i, 1);
      render();
      $('#input').focus();
    };
    item.append(thumb, remove);
    box.append(item);
  });
}

function flash(text) {
  const box = $('#attachments');
  const msg = document.createElement('span');
  msg.className = 'attachment-error';
  msg.textContent = text;
  box.hidden = false;
  box.append(msg);
  setTimeout(() => { msg.remove(); if (!pending.length) box.hidden = true; }, 3000);
}

export function bindPaste() {
  $('#input').addEventListener('paste', async (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (!files.some((f) => f.type.startsWith('image/'))) return; // texte : collage normal
    e.preventDefault();
    await addFiles(files);
  });
  // Glisser-déposer une image sur la zone de saisie : même effet.
  const composer = $('#composer');
  composer.addEventListener('dragover', (e) => {
    if ([...e.dataTransfer.items].some((i) => i.type.startsWith('image/'))) { e.preventDefault(); composer.classList.add('dragging'); }
  });
  composer.addEventListener('dragleave', () => composer.classList.remove('dragging'));
  composer.addEventListener('drop', async (e) => {
    composer.classList.remove('dragging');
    const files = [...e.dataTransfer.files];
    if (!files.some((f) => f.type.startsWith('image/'))) return;
    e.preventDefault();
    await addFiles(files);
  });
}
