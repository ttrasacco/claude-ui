import fs from 'node:fs';
import path from 'node:path';

/**
 * Channel "folder" : boîte aux lettres fichier.
 *   <dir>/inbox/*.md|*.txt   → chaque fichier déposé est envoyé à l'agent puis déplacé dans inbox/done/
 *   <dir>/outbox/            → la réponse à chaque message y est écrite (même nom de fichier)
 *
 * Permet de parler à un agent depuis n'importe quel outil capable d'écrire un fichier
 * (script, éditeur, Finder, autre agent…).
 */
export default {
  name: 'folder',
  description: 'Messages via un dossier inbox/ → réponses dans outbox/',
  options: [
    { key: 'dir', label: 'Dossier', default: './mailbox' },
    { key: 'pollMs', label: 'Intervalle (ms)', default: 1000 },
  ],

  create({ dir, pollMs }, agent, { send }) {
    const base = path.resolve(agent.config.cwd || process.cwd(), dir);
    const inbox = path.join(base, 'inbox');
    const done = path.join(inbox, 'done');
    const outbox = path.join(base, 'outbox');
    for (const d of [inbox, done, outbox]) fs.mkdirSync(d, { recursive: true });

    const queue = [];     // fichiers en attente de réponse, dans l'ordre d'envoi
    const timer = setInterval(() => {
      for (const file of fs.readdirSync(inbox)) {
        if (!/\.(md|txt)$/.test(file)) continue;
        const src = path.join(inbox, file);
        const text = fs.readFileSync(src, 'utf8').trim();
        fs.renameSync(src, path.join(done, file));
        if (!text) continue;
        queue.push(file);
        send(text, 'folder');
      }
    }, Number(pollMs));

    return {
      onEvent(evt) {
        if (evt.type !== 'result') return;
        // On ne répond dans outbox/ qu'aux tours initiés par ce channel.
        const lastUser = [...agent.history].reverse().find((e) => e.type === 'user');
        if (lastUser?.channel !== 'folder' || !queue.length) return;
        fs.writeFileSync(path.join(outbox, queue.shift()), evt.text + '\n');
      },
      stop() { clearInterval(timer); },
    };
  },
};
