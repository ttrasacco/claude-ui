import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Textes de la réponse orale, remplis avec la config de ce Mac (port, dossier voix) :
 * - la commande /oral de Claude Code (claude/commands/oral.md, installée par scripts/oral.js) ;
 * - le prompt système du comportement Voix (claude/prompts/voice-mode.md), donné une seule fois
 *   au lancement de l'agent au lieu de recopier /oral dans chaque message.
 * Les règles communes vivent dans claude/prompts/oral-rules.md ({{RULES}}).
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function values(config) {
  const inbox = path.resolve(config.voice.inboxDir);
  // Le chemin finit dans une chaîne shell entre guillemets doubles et dans une règle de permission.
  if (/["$`\\]/.test(inbox)) throw new Error(`dossier voix non pris en charge (caractère spécial) : ${inbox}`);
  const home = os.homedir();
  // La réponse orale reçoit le droit d'écrire dans ce dossier sans demander : jamais le dossier perso entier.
  if (inbox === home || inbox === path.parse(inbox).root) throw new Error(`le dossier voix doit être un dossier dédié, pas ${inbox}`);
  const rel = inbox.startsWith(home + path.sep) ? inbox.slice(home.length + 1) : null;
  return {
    // Règles de permission de Claude Code : ~/… depuis le dossier perso, //… pour un chemin absolu.
    INBOX_RULE: rel === null ? `/${inbox}` : `~/${rel}`,
    INBOX_SHELL: rel === null ? inbox : `$HOME/${rel}`,
    PORT: String(config.port),
  };
}

function fill(template, vals, source) {
  return template.replace(/\{\{(\w+)\}\}/g, (m, key) => {
    if (!(key in vals)) throw new Error(`variable inconnue dans ${source} : ${m}`);
    return vals[key];
  });
}

/** Un modèle du repo, rempli ; {{RULES}} y insère les règles communes. */
function render(rel, config) {
  const vals = values(config);
  vals.RULES = fill(read('claude/prompts/oral-rules.md'), vals, 'claude/prompts/oral-rules.md').trim();
  return fill(read(rel), vals, rel);
}

export const renderOralCommand = (config) => render('claude/commands/oral.md', config);
export const renderVoicePrompt = (config) => render('claude/prompts/voice-mode.md', config).trim();

/** Outils autorisés d'avance pour le comportement Voix (comme le allowed-tools de /oral). */
export function voiceAllowedTools(config) {
  const { INBOX_RULE, PORT } = values(config);
  return [`Write(${INBOX_RULE}/**)`, `Edit(${INBOX_RULE}/**)`, 'Bash(date:*)', `Bash(curl -s -X POST http://127.0.0.1:${PORT}/voice/play)`];
}
