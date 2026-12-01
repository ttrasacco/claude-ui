#!/usr/bin/env node
// Installe (ou retire) la commande /oral de Claude Code à partir du modèle du repo.
//   node scripts/oral.js install     → écrit ~/.claude/commands/oral.md
//   node scripts/oral.js uninstall   → le supprime
//   node scripts/oral.js status      → installé, à jour, ou modifié à la main
// Le modèle (claude/commands/oral.md) est rempli avec le port et le dossier voix de config.json :
// relancer `install` après une mise à jour du repo ou un changement de config.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../lib/config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE = path.join(ROOT, 'claude', 'commands', 'oral.md');
const COMMANDS_DIR = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'commands');
const TARGET = path.join(COMMANDS_DIR, 'oral.md');

/** Le modèle rempli avec la config de ce Mac. */
export function render(config = loadConfig(ROOT)) {
  const inbox = path.resolve(config.voice.inboxDir);
  // Le chemin finit dans une chaîne shell entre guillemets doubles et dans une règle de permission.
  if (/["$`\\]/.test(inbox)) throw new Error(`dossier voix non pris en charge (caractère spécial) : ${inbox}`);
  const home = os.homedir();
  // /oral reçoit le droit d'écrire dans ce dossier sans demander : jamais le dossier perso entier.
  if (inbox === home || inbox === path.parse(inbox).root) throw new Error(`le dossier voix doit être un dossier dédié, pas ${inbox}`);
  const rel = inbox.startsWith(home + path.sep) ? inbox.slice(home.length + 1) : null;
  const values = {
    // Règles de permission de Claude Code : ~/… depuis le dossier perso, //… pour un chemin absolu.
    INBOX_RULE: rel === null ? `/${inbox}` : `~/${rel}`,
    INBOX_SHELL: rel === null ? inbox : `$HOME/${rel}`,
    PORT: String(config.port),
  };
  return fs.readFileSync(TEMPLATE, 'utf8').replace(/\{\{(\w+)\}\}/g, (m, key) => {
    if (!(key in values)) throw new Error(`variable inconnue dans ${TEMPLATE} : ${m}`);
    return values[key];
  });
}

/** 'absent' | 'à jour' | 'différent' (ancienne version, autre config ou modifié à la main). */
export function status(content = render()) {
  if (!fs.existsSync(TARGET)) return 'absent';
  return fs.readFileSync(TARGET, 'utf8') === content ? 'à jour' : 'différent';
}

/** Écrit la commande ; une version différente déjà en place est gardée en oral.md.bak. */
export function install() {
  const content = render();
  const state = status(content);
  if (state === 'à jour') return { state, message: `/oral déjà à jour (${TARGET})` };
  fs.mkdirSync(COMMANDS_DIR, { recursive: true });
  let backup = null;
  if (state === 'différent') {
    backup = `${TARGET}.bak`;
    fs.copyFileSync(TARGET, backup);
  }
  fs.writeFileSync(TARGET, content);
  return { state: 'installé', backup, message: `/oral installé : ${TARGET}${backup ? ` (ancienne version gardée dans ${backup})` : ''}` };
}

export function uninstall() {
  if (!fs.existsSync(TARGET)) return { state: 'absent', message: '/oral n’était pas installé' };
  fs.rmSync(TARGET);
  return { state: 'retiré', message: `/oral retiré (${TARGET})` };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2] || 'status';
  try {
    if (cmd === 'install') console.log(install().message);
    else if (cmd === 'uninstall') console.log(uninstall().message);
    else if (cmd === 'status') console.log(`/oral : ${status()} (${TARGET})`);
    else {
      console.error('usage : node scripts/oral.js install | uninstall | status');
      process.exit(2);
    }
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
