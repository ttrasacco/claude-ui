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
import { renderOralCommand } from '../lib/oral.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COMMANDS_DIR = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'commands');
const TARGET = path.join(COMMANDS_DIR, 'oral.md');

/** Le modèle rempli avec la config de ce Mac (voir lib/oral.js). */
export const render = (config = loadConfig(ROOT)) => renderOralCommand(config);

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
