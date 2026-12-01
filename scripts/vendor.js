// Copie les bibliothèques utilisées par le navigateur dans public/vendor (lancé après `npm install`).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILES = {
  'marked.js': 'node_modules/marked/lib/marked.esm.js',
  'purify.js': 'node_modules/dompurify/dist/purify.es.mjs',
  'highlight.js': 'node_modules/@highlightjs/cdn-assets/es/highlight.min.js', // coloration des blocs de code
};
// Polices (déclarées dans public/fonts.css) : alphabets latin et latin étendu, droit et italique.
for (const family of ['inter', 'atkinson-hyperlegible-mono']) {
  for (const subset of ['latin', 'latin-ext']) {
    for (const style of ['normal', 'italic']) {
      const file = `${family}-${subset}-wght-${style}.woff2`;
      FILES[`fonts/${file}`] = `node_modules/@fontsource-variable/${family}/files/${file}`;
    }
  }
}

const out = path.join(ROOT, 'public/vendor');
for (const [name, src] of Object.entries(FILES)) {
  fs.mkdirSync(path.dirname(path.join(out, name)), { recursive: true });
  fs.copyFileSync(path.join(ROOT, src), path.join(out, name));
}
console.log(`vendor : ${Object.keys(FILES).join(', ')} → public/vendor`);
