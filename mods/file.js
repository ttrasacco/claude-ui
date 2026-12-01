import fs from 'node:fs';
import path from 'node:path';

/**
 * Mod "file" : écrit l'output de l'agent dans un dossier au lieu (ou en plus) du terminal.
 *
 * Modes :
 *   transcript  un seul fichier <agent>.md, toute la conversation y est ajoutée au fil de l'eau
 *   per-turn    un fichier par réponse : <date>-<agent>.md contenant la réponse finale
 *   latest      un seul fichier <agent>.latest.md, écrasé à chaque réponse
 */
export default {
  name: 'file',
  description: "Écrit l'output de l'agent dans des fichiers d'un dossier",
  options: [
    { key: 'dir', label: 'Dossier', default: './output' },
    { key: 'mode', label: 'Mode', default: 'per-turn', choices: ['per-turn', 'transcript', 'latest'] },
    { key: 'extension', label: 'Extension', default: 'md' },
  ],

  create({ dir, mode, extension }, agent) {
    const base = path.resolve(agent.config.cwd || process.cwd(), dir);
    fs.mkdirSync(base, { recursive: true });
    const slug = agent.name.replace(/[^\w.-]+/g, '-');

    if (mode === 'transcript') {
      const file = path.join(base, `${slug}.${extension}`);
      return {
        onEvent(evt) {
          const line = formatTranscript(evt);
          if (line) fs.appendFileSync(file, line + '\n\n');
        },
      };
    }

    return {
      onEvent(evt) {
        if (evt.type !== 'result' || !evt.text) return;
        const name = mode === 'latest'
          ? `${slug}.latest.${extension}`
          : `${new Date(evt.ts).toISOString().replace(/[:.]/g, '-')}-${slug}.${extension}`;
        fs.writeFileSync(path.join(base, name), evt.text + '\n');
      },
    };
  },
};

function formatTranscript(evt) {
  switch (evt.type) {
    case 'user': return `## 🧑 ${evt.channel}\n\n${evt.text}`;
    case 'text': return evt.text;
    case 'tool_use': return `> 🔧 \`${evt.name}\` ${summarizeInput(evt.input)}`;
    case 'result': return `---\n_${evt.durationMs ? (evt.durationMs / 1000).toFixed(1) + 's' : ''}${evt.costUsd ? ` · $${evt.costUsd.toFixed(4)}` : ''}${evt.sessionCostUsd ? ` (session : $${evt.sessionCostUsd.toFixed(4)})` : ''}_`;
    default: return null;
  }
}

function summarizeInput(input = {}) {
  const v = input.command || input.file_path || input.pattern || input.url || input.description;
  return v ? `\`${String(v).slice(0, 120)}\`` : '';
}
