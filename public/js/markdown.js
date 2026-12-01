// Markdown des réponses de l'agent → HTML nettoyé.
// Les bibliothèques sont chargées à part : si elles manquent, les réponses restent en texte brut
// au lieu de bloquer toute l'interface.

let render = null;
let hljs = null; // coloration syntaxique, optionnelle
const pending = new Set(); // bulles affichées en texte brut en attendant le chargement

// Blocs sans coloration : texte brut et schémas ASCII (une détection automatique les colorerait au hasard).
const PLAIN = new Set(['text', 'plaintext', 'txt', 'ascii']);

function highlight(code) {
  const lang = [...code.classList].find((c) => c.startsWith('language-'))?.slice(9).toLowerCase();
  if (!hljs || !lang || PLAIN.has(lang) || !hljs.getLanguage(lang)) return;
  code.innerHTML = hljs.highlight(code.textContent, { language: lang, ignoreIllegals: true }).value;
  code.classList.add('hljs');
  code.closest('pre')?.setAttribute('data-lang', hljs.getLanguage(lang).name || lang);
}

function apply(div, text) {
  div.classList.add('md');
  div.innerHTML = render(text);
  for (const code of div.querySelectorAll('pre > code')) highlight(code);
  // Un bouton « Copier » par bloc de code : on copie le code tel quel, sans la mise en forme.
  for (const pre of div.querySelectorAll('pre')) {
    const wrap = document.createElement('div');
    wrap.className = 'code-wrap';
    pre.replaceWith(wrap);
    wrap.append(pre, copyButton(() => pre.textContent.replace(/\n$/, ''), 'Copier le code'));
  }
}

/** Copie dans le presse-papiers, y compris hors HTTPS (accès depuis le téléphone en http). */
export async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const area = document.createElement('textarea');
  area.value = text;
  area.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
  document.body.append(area);
  area.select();
  document.execCommand('copy');
  area.remove();
}

export function copyButton(getText, title) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'copy-btn';
  btn.textContent = 'Copier';
  btn.title = title;
  btn.onclick = async (e) => {
    e.stopPropagation();
    try {
      await copyText(getText());
      btn.textContent = 'Copié ✓';
      btn.classList.add('done');
    } catch {
      btn.textContent = 'Échec';
    }
    setTimeout(() => { btn.textContent = 'Copier'; btn.classList.remove('done'); }, 1500);
  };
  return btn;
}

/** Remplit une bulle de l'agent : markdown si disponible, texte brut sinon (rendu plus tard). */
export function fillMarkdown(div, text) {
  if (render) return apply(div, text);
  div.textContent = text;
  div._mdText = text;
  pending.add(div);
}

Promise.all([
  import('/vendor/marked.js'),
  import('/vendor/purify.js'),
  import('/vendor/highlight.js').catch(() => null), // sans elle, les blocs de code restent sans couleurs
])
  .then(([{ marked }, { default: DOMPurify }, hl]) => {
    hljs = hl?.default || null;
    // GFM (tableaux, listes de tâches, barré) ; un simple retour à la ligne reste un retour à la ligne.
    marked.use({ gfm: true, breaks: true });
    // Une sortie d'agent ne doit pas pouvoir injecter de script dans la page.
    DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      if (node.tagName === 'A' && node.hasAttribute('href')) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
    });
    render = (text) => DOMPurify.sanitize(marked.parse(String(text ?? '')), { ADD_ATTR: ['target'] })
      // Tableaux larges : enveloppés pour défiler horizontalement sans élargir la bulle.
      .replace(/<table>/g, '<div class="table-wrap"><table>')
      .replace(/<\/table>/g, '</table></div>');
    for (const div of pending) if (div.isConnected) apply(div, div._mdText);
    pending.clear();
  })
  .catch((err) => console.warn('markdown indisponible, affichage en texte brut :', err));
