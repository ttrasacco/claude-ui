// Copie les bibliothèques utilisées par le navigateur dans public/vendor (lancé après `npm install`).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILES = {
  'marked.js': 'node_modules/marked/lib/marked.esm.js',
  'purify.js': 'node_modules/dompurify/dist/purify.es.mjs',
};

const out = path.join(ROOT, 'public/vendor');
fs.mkdirSync(out, { recursive: true });
for (const [name, src] of Object.entries(FILES)) fs.copyFileSync(path.join(ROOT, src), path.join(out, name));
console.log(`vendor : ${Object.keys(FILES).join(', ')} → public/vendor`);
