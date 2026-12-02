import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';

// Logs bavards des librairies Python, inutiles dans la console du serveur.
const NOISE = /Loaded Mistral tokenizer|Fetching \d+ files|WARNING:phonemizer|EspeakG2P|Creating new KokoroPipeline|UserWarning|warnings\.warn/;

/**
 * Process Python qui synthétise et joue l'audio (tts/worker.py), piloté en JSON ligne à ligne.
 * Le modèle est chargé une fois au lancement. Si le worker meurt, il est relancé à la demande
 * (au prochain play), jamais en boucle.
 *
 * Événements : 'message' (ligne JSON du worker), 'state' (off | starting | ready | failed).
 */
export class TTSWorker extends EventEmitter {
  constructor({ dir, engine, voice = null }) {
    super();
    this.dir = dir;
    this.engine = engine;
    this.voice = voice;
    this.state = 'off';
    this.error = null;
    this.proc = null;
  }

  setState(state, error = null) {
    this.state = state;
    this.error = error;
    this.emit('state', state);
  }

  start() {
    if (this.proc) return;
    this.setState('starting');
    const env = { ...process.env, PYTHONUNBUFFERED: '1', CLAUDE_UI_TTS: this.engine };
    if (this.voice) env.CLAUDE_UI_TTS_VOICE = this.voice;
    env.CLAUDE_UI_VOICE_SPEED = String(this.speed); // vitesse de lecture (voir tts/stretch.py)
    const proc = spawn('uv', ['run', '--project', this.dir, 'python', 'worker.py'], { cwd: this.dir, env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc = proc;

    readline.createInterface({ input: proc.stdout }).on('line', (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return console.log(`[tts] ${line}`); }
      if (msg.type === 'ready') this.setState('ready');
      else if (msg.type === 'fatal') this.setState('failed', msg.message);
      this.emit('message', msg);
    });
    readline.createInterface({ input: proc.stderr }).on('line', (line) => {
      if (line.trim() && !NOISE.test(line)) console.error(line.startsWith('[tts]') ? line : `[tts] ${line}`);
    });
    proc.stdin.on('error', () => {}); // le process peut mourir pendant une écriture
    proc.on('error', (err) => {
      // typiquement : uv introuvable
      this.proc = null;
      this.setState('failed', `impossible de lancer le worker TTS : ${err.message}`);
    });
    proc.on('exit', (code, signal) => {
      if (this.proc !== proc) return;
      this.proc = null;
      if (this.state !== 'off') this.setState('failed', this.error || `worker TTS arrêté (${signal || `code ${code}`})`);
    });
  }

  speed = 1; // vitesse de lecture, réglée par VoiceService.setSpeed

  /** Vitesse de lecture : transmise au worker en cours (et à ceux lancés ensuite, via l'environnement). */
  setSpeed(speed) {
    this.speed = speed;
    this.send({ cmd: 'speed', value: speed });
  }

  /** Relance le worker s'il est mort. @returns {boolean} true si une commande peut être envoyée. */
  ensureStarted() {
    if (!this.proc) this.start();
    return !!this.proc;
  }

  send(cmd) {
    if (!this.proc) return false;
    // Pendant le chargement du modèle, la commande attend dans le pipe et sera lue une fois prêt.
    this.proc.stdin.write(JSON.stringify(cmd) + '\n');
    return true;
  }

  shutdown() {
    if (!this.proc) return;
    this.state = 'off';
    this.proc.kill();
    this.proc = null;
  }
}
