#!/usr/bin/env node
// Assistant d'installation : npm run setup
//   vérifie les prérequis, pose quelques questions, écrit config.json, installe la voix si demandé
//   (environnement Python, modèle, commande /oral) et le lancement au démarrage.
// Relançable à volonté : les réponses précédentes (config.json) sont proposées par défaut.
//
//   npm run setup                     interactif
//   npm run setup -- --defaults       accepte toutes les réponses par défaut
//   npm run setup -- --dry-run        affiche ce qui serait fait, sans rien modifier
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { expandHome, loadConfig } from '../lib/config.js';
import { isAppleSilicon, isVoiceInstalled } from '../lib/voice/availability.js';
import * as oral from './oral.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_FILE = path.join(ROOT, 'config.json');
const TTS_DIR = path.join(ROOT, 'tts');
const SERVICE = path.join(ROOT, 'scripts', 'service.sh');
const PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.claude-ui.server.plist');
const HF_CACHE = process.env.HF_HUB_CACHE || path.join(process.env.HF_HOME || path.join(os.homedir(), '.cache', 'huggingface'), 'hub');

const MIN_NODE = 20;
// Version de claude avec laquelle claude-ui est testé (questionnaires, permissions et plans
// passent par --permission-prompt-tool stdio). Plus ancienne : avertissement, pas blocage.
const MIN_CLAUDE = '2.1.333';

const ENGINES = {
  voxtral: { label: 'Voxtral', size: '~3,5 Go', note: 'voix naturelle ; licence des poids CC-BY-NC : usage non commercial uniquement' },
  kokoro: { label: 'Kokoro', size: '~300 Mo', note: 'voix plus plate, plus léger ; licence Apache 2.0' },
};

const args = new Set(process.argv.slice(2));
const DEFAULTS = args.has('--defaults');
const DRY = args.has('--dry-run');

// ---------- Affichage ----------

const tty = process.stdout.isTTY;
const color = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = color('1');
const dim = color('2');
const green = color('32');
const yellow = color('33');
const red = color('31');

const ok = (msg) => console.log(`  ${green('✓')} ${msg}`);
const warn = (msg, fix) => console.log(`  ${yellow('!')} ${msg}${fix ? `\n      ${dim('→')} ${fix}` : ''}`);
const fail = (msg, fix) => console.log(`  ${red('✗')} ${msg}${fix ? `\n      ${dim('→')} ${fix}` : ''}`);
const title = (msg) => console.log(`\n${bold(msg)}`);

// ---------- Questions ----------
// Lignes lues dans une file : fonctionne aussi avec des réponses envoyées par un pipe.

const lines = [];
let waiting = null;
let rl = null;
let inputClosed = false;
function startInput() {
  rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on('line', (l) => (waiting ? (waiting(l), (waiting = null)) : lines.push(l)));
  rl.on('close', () => { inputClosed = true; waiting?.(null); });
}

async function ask(question, def) {
  const hint = def === undefined || def === '' ? '' : dim(` [${def}]`);
  process.stdout.write(`  ${question}${hint} `);
  if (DEFAULTS) {
    console.log(def ?? '');
    return def ?? '';
  }
  const line = lines.length ? lines.shift() : await new Promise((r) => { waiting = r; });
  if (line === null) {
    console.log(def ?? '');
    return def ?? ''; // fin de l'entrée : réponse par défaut
  }
  if (!process.stdin.isTTY) console.log(line); // réponse venue d'un pipe : on l'affiche
  return line.trim() || def || '';
}

async function confirm(question, def) {
  for (;;) {
    const a = (await ask(`${question} (o/n)`, def ? 'o' : 'n')).toLowerCase();
    if (['o', 'oui', 'y', 'yes'].includes(a)) return true;
    if (['n', 'non', 'no'].includes(a)) return false;
    invalid('réponds o ou n');
  }
}

// ---------- Outils ----------

const which = (cmd) => {
  const r = spawnSync('/bin/sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
};

const versionGte = (a, b) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return true;
};

const brew = (pkg) => (which('brew') ? `brew install ${pkg}` : `installe Homebrew (https://brew.sh), puis brew install ${pkg}`);

/** Réponse invalide alors qu'on ne peut plus en demander une autre : on s'arrête plutôt que boucler. */
function invalid(msg) {
  console.log(`    ${dim(msg)}`);
  if (DEFAULTS || inputClosed) {
    console.log(red('\nRéponse invalide, installation interrompue.'));
    process.exit(1);
  }
}

/** Lance une commande en affichant sa sortie ; résout avec le code de sortie. */
function run(cmd, cmdArgs, opts = {}) {
  if (DRY) {
    console.log(`    ${dim(`(dry-run) ${cmd} ${cmdArgs.join(' ')}`)}`);
    return Promise.resolve(0);
  }
  return new Promise((resolve) => {
    const p = spawn(cmd, cmdArgs, { stdio: 'inherit', ...opts });
    p.on('error', () => resolve(127));
    p.on('exit', (code) => resolve(code ?? 1));
  });
}

function act(label, fn) {
  if (DRY) {
    console.log(`    ${dim(`(dry-run) ${label}`)}`);
    return null;
  }
  return fn();
}

const engineModel = (engine) => {
  const src = fs.readFileSync(path.join(TTS_DIR, 'engines', `${engine}.py`), 'utf8');
  return process.env.CLAUDE_UI_TTS_MODEL || src.match(/MODEL = os\.environ\.get\("CLAUDE_UI_TTS_MODEL", "([^"]+)"\)/)?.[1];
};
const modelCacheDir = (model) => path.join(HF_CACHE, `models--${model.replace('/', '--')}`);
const homeRelative = (p) => (p === os.homedir() ? '~' : p.startsWith(os.homedir() + path.sep) ? `~${p.slice(os.homedir().length)}` : p);

// ---------- 1. Prérequis ----------

function checkPrerequisites() {
  title('1. Prérequis');
  const result = { blocking: false };

  const node = Number(process.versions.node.split('.')[0]);
  if (node >= MIN_NODE) ok(`Node ${process.versions.node}`);
  else {
    fail(`Node ${process.versions.node} : il faut Node ${MIN_NODE} ou plus`, brew('node'));
    result.blocking = true;
  }

  const claude = which('claude');
  if (!claude) {
    fail('Claude Code (commande claude) introuvable', 'installation : https://claude.com/claude-code, puis lance claude une fois pour te connecter');
    result.blocking = true;
  } else {
    const version = spawnSync(claude, ['--version'], { encoding: 'utf8' }).stdout?.match(/\d+\.\d+\.\d+/)?.[0];
    if (!version) warn('Claude Code : version illisible');
    else if (versionGte(version, MIN_CLAUDE)) ok(`Claude Code ${version}`);
    else warn(`Claude Code ${version} : claude-ui est testé avec ${MIN_CLAUDE} ou plus (questionnaires, permissions, plans)`, 'claude update');

    // Seul loggedIn est lu : la sortie contient aussi le compte.
    const auth = spawnSync(claude, ['auth', 'status'], { encoding: 'utf8', timeout: 15_000 });
    let loggedIn = null;
    try { loggedIn = JSON.parse(auth.stdout).loggedIn; } catch {}
    if (loggedIn === true) ok('Claude Code connecté');
    else if (loggedIn === false) warn('Claude Code n’est pas connecté', 'lance claude dans un terminal et connecte-toi');
    else warn('Claude Code : connexion non vérifiée', 'si les agents ne démarrent pas, lance claude une fois pour te connecter');
  }

  result.appleSilicon = isAppleSilicon();
  if (result.appleSilicon) ok('Mac Apple Silicon : la voix est possible');
  else warn('Pas un Mac Apple Silicon : la voix ne sera pas proposée (le reste fonctionne)');
  return result;
}

// ---------- 2. Questions ----------

async function askQuestions(prev, { appleSilicon }) {
  title('2. Réglages');
  const answers = {};

  for (;;) {
    const dir = expandHome(await ask('Dossier de travail proposé à la création d’un agent :', homeRelative(prev.defaultCwd)));
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) { answers.defaultCwd = dir; break; }
    invalid(`${dir} n’existe pas`);
  }

  for (;;) {
    const port = Number(await ask('Port du serveur :', String(prev.port)));
    if (Number.isInteger(port) && port >= 1024 && port <= 65535) { answers.port = port; break; }
    invalid('un nombre entre 1024 et 65535');
  }

  answers.voice = false;
  if (appleSilicon) {
    console.log(`\n  ${bold('Voix')} ${dim('(optionnelle)')} : avec le comportement « Voix » ou la commande /oral, les réponses te sont lues à voix haute.`);
    console.log(`  ${dim('Demande ~1,3 Go pour Python et ses librairies, plus le modèle de voix.')}`);
    answers.voice = await confirm('Installer la voix ?', prev.voice.enabled);
    if (answers.voice) {
      console.log('  Moteurs :');
      for (const [id, e] of Object.entries(ENGINES)) console.log(`    ${id.padEnd(8)} ${e.size.padEnd(8)} ${dim(e.note)}`);
      for (;;) {
        const engine = (await ask('Moteur (voxtral ou kokoro) :', prev.voice.engine)).toLowerCase();
        if (ENGINES[engine]) { answers.engine = engine; break; }
        invalid('voxtral ou kokoro');
      }
    }
  }

  console.log();
  answers.service = await confirm('Lancer claude-ui automatiquement à l’ouverture de session ?', fs.existsSync(PLIST));
  return answers;
}

// ---------- 3. Installation ----------

function writeConfig(prev, answers) {
  const file = fs.existsSync(CONFIG_FILE) ? JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) : {};
  const next = {
    ...file,
    port: answers.port,
    defaultCwd: homeRelative(answers.defaultCwd),
    voice: {
      ...prev.voice,
      ...file.voice,
      inboxDir: file.voice?.inboxDir ?? homeRelative(prev.voice.inboxDir),
      enabled: answers.voice,
      engine: answers.engine || file.voice?.engine || prev.voice.engine,
    },
  };
  act(`écrire ${CONFIG_FILE}`, () => fs.writeFileSync(CONFIG_FILE, `${JSON.stringify(next, null, 2)}\n`));
  ok(`config.json écrit`);
}

/** @returns {Promise<boolean>} true si la voix est prête. */
async function installVoice(engine) {
  const missing = [];
  if (!which('uv')) missing.push('uv');
  if (!which('espeak-ng')) missing.push('espeak-ng');
  if (missing.length) {
    fail(`voix : ${missing.join(' et ')} manquant${missing.length > 1 ? 's' : ''}`, `${brew(missing.join(' '))}, puis relance npm run setup`);
    return false;
  }
  ok('uv et espeak-ng présents');

  console.log(`  ${dim('Environnement Python (uv sync)…')}`);
  if ((await run('uv', ['sync', '--project', TTS_DIR])) !== 0) {
    fail('uv sync a échoué (voir ci-dessus)', 'corrige puis relance npm run setup');
    return false;
  }
  ok('environnement Python prêt');

  const model = engineModel(engine);
  const cached = fs.existsSync(modelCacheDir(model));
  if (engine === 'voxtral' && !cached) {
    console.log(`  ${yellow('!')} Les poids de Voxtral sont sous licence CC-BY-NC : usage non commercial uniquement.`);
    if (!(await confirm('Télécharger Voxtral (~3,5 Go) ?', true))) {
      warn('modèle non téléchargé : il le sera à la première lecture (plusieurs minutes, sans progression)');
      return true;
    }
  }
  console.log(`  ${dim(cached ? `Modèle ${model} : vérification du cache…` : `Téléchargement de ${model} (${ENGINES[engine].size})…`)}`);
  const py = 'import sys; from huggingface_hub import snapshot_download; snapshot_download(sys.argv[1])';
  if ((await run('uv', ['run', '--project', TTS_DIR, 'python', '-c', py, model], { cwd: TTS_DIR })) !== 0) {
    warn('téléchargement du modèle interrompu : il reprendra à la prochaine lecture ou en relançant npm run setup');
  } else ok(`modèle ${model} prêt`);
  return true;
}

async function removeVoice(prev) {
  const st = oral.status();
  if (st !== 'absent') act('retirer /oral', () => oral.uninstall());
  if (st !== 'absent') ok('/oral retiré');

  const venv = isVoiceInstalled(TTS_DIR);
  const models = Object.keys(ENGINES).map(engineModel).map(modelCacheDir).filter((d) => fs.existsSync(d));
  if (!venv && !models.length) return;
  const what = [venv && 'l’environnement Python (tts/.venv, ~1,3 Go)', models.length && `le${models.length > 1 ? 's' : ''} modèle${models.length > 1 ? 's' : ''} de voix`].filter(Boolean).join(' et ');
  if (!(await confirm(`Supprimer ${what} pour libérer de la place ?`, false))) return;
  // Les modèles d'abord, avec l'outil de cache de huggingface_hub (il a besoin de tts/.venv).
  if (models.length) {
    const ids = Object.keys(ENGINES).map(engineModel);
    const py = [
      'import sys; from huggingface_hub import scan_cache_dir',
      'c = scan_cache_dir(); ids = set(sys.argv[1:])',
      'revs = [r.commit_hash for repo in c.repos if repo.repo_id in ids for r in repo.revisions]',
      's = c.delete_revisions(*revs); print("    modèles supprimés :", s.expected_freed_size_str); s.execute()',
    ].join('\n');
    const code = venv ? await run('uv', ['run', '--project', TTS_DIR, 'python', '-c', py, ...ids], { cwd: TTS_DIR }) : 1;
    if (code !== 0) for (const d of models) act(`supprimer ${d}`, () => fs.rmSync(d, { recursive: true, force: true }));
  }
  if (venv) act('supprimer tts/.venv', () => fs.rmSync(path.join(TTS_DIR, '.venv'), { recursive: true, force: true }));
  ok('espace libéré');
}

async function main() {
  console.log(bold('claude-ui · installation') + (DRY ? dim('  (dry-run : rien ne sera modifié)') : ''));
  if (!DEFAULTS) startInput();

  let prev;
  try {
    prev = loadConfig(ROOT);
  } catch (err) {
    fail(err.message);
    process.exit(1);
  }

  const pre = checkPrerequisites();
  if (pre.blocking) {
    console.log(`\n${red('Installe les éléments marqués ✗ puis relance npm run setup.')}`);
    process.exit(1);
  }

  const answers = await askQuestions(prev, pre);

  title('3. Installation');
  writeConfig(prev, answers);

  let voiceReady = false;
  if (answers.voice) {
    voiceReady = await installVoice(answers.engine);
    if (voiceReady) {
      const r = act('installer /oral', () => oral.install());
      ok(r ? r.message : '/oral installé');
      if (!which('ffmpeg')) warn('ffmpeg absent : le partage audio (bouton ⤴) ne marchera pas, le reste de la voix oui', brew('ffmpeg'));
      else ok('ffmpeg présent (partage audio)');
    }
  } else if (prev.voice.enabled || oral.status() !== 'absent' || isVoiceInstalled(TTS_DIR)) {
    await removeVoice(prev);
  }

  if (answers.service) {
    // install remplace le service existant : il redémarre avec la nouvelle config.
    if ((await run(SERVICE, ['install'])) === 0) ok('lancement au démarrage installé (logs : ~/Library/Logs/claude-ui/server.log)');
    else fail('installation du service impossible (voir ci-dessus)');
  } else if (fs.existsSync(PLIST)) {
    if ((await run(SERVICE, ['uninstall'])) === 0) ok('lancement au démarrage retiré');
  }

  title('C’est prêt');
  const url = `http://127.0.0.1:${answers.port}`;
  if (answers.service) console.log(`  claude-ui tourne en arrière-plan : ${bold(url)}`);
  else console.log(`  Lance ${bold('npm start')}, puis ouvre ${bold(url)}`);
  if (answers.voice && !voiceReady) console.log(`  ${yellow('Voix pas encore prête :')} installe ce qui manque, puis relance npm run setup.`);
  console.log(`  ${dim('Dans Chrome : menu ⋮ → « Caster, enregistrer et partager » → « Installer la page en tant qu’appli ».')}`);
  rl?.close();
}

main().catch((err) => {
  console.error(red(err.stack || err.message));
  process.exit(1);
});
