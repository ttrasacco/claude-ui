import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Réglages propres à chaque Mac. Ordre de priorité, du plus fort au plus faible :
 *   1. variables d'environnement (PORT, CLAUDE_UI_*)
 *   2. config.json à la racine du repo (local, ignoré par git, écrit par `npm run setup`)
 *   3. valeurs par défaut ci-dessous
 * config.example.json documente le format.
 */
const DEFAULTS = {
  port: 4317,
  defaultCwd: '~',
  voice: {
    enabled: false,
    engine: 'voxtral',
    voice: null, // null : voix par défaut du moteur (fr_female pour Voxtral, ff_siwis pour Kokoro)
    inboxDir: '~/voice-inbox',
  },
};

const ENV = {
  port: ['PORT', Number],
  defaultCwd: ['CLAUDE_UI_CWD', String],
  'voice.enabled': ['CLAUDE_UI_VOICE', (v) => !['0', 'false', 'no', 'off', ''].includes(v.toLowerCase())],
  'voice.engine': ['CLAUDE_UI_TTS', String],
  'voice.voice': ['CLAUDE_UI_TTS_VOICE', String],
  'voice.inboxDir': ['CLAUDE_UI_VOICE_INBOX', String],
};

export const expandHome = (p) => p.replace(/^~(?=$|\/)/, os.homedir());

function readFile(file) {
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`${file} illisible (${err.message}). Corrige-le ou relance \`npm run setup\`.`);
  }
}

export function loadConfig(root) {
  const file = readFile(path.join(root, 'config.json'));
  const config = {
    ...DEFAULTS,
    ...file,
    voice: { ...DEFAULTS.voice, ...file.voice },
  };

  for (const [key, [name, parse]] of Object.entries(ENV)) {
    const raw = process.env[name];
    if (raw === undefined) continue;
    const [a, b] = key.split('.');
    if (b) config[a][b] = parse(raw);
    else config[a] = parse(raw);
  }

  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new Error(`port invalide : ${config.port}`);
  }
  config.defaultCwd = expandHome(config.defaultCwd);
  config.voice.inboxDir = expandHome(config.voice.inboxDir);
  return config;
}
