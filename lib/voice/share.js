import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { HTTPException } from 'hono/http-exception';
import { hasFfmpeg } from './availability.js';

const run = promisify(execFile);
const RENDER_TIMEOUT_MS = 10 * 60_000;

/**
 * Partage des messages oraux : fabrique à la demande un fichier audio (<id>.m4a, AAC)
 * à côté du .txt, puis le met dans le presse-papiers du Mac ou le montre dans le Finder.
 *
 * Le fichier est gardé (les partages suivants sont immédiats) et supprimé avec son .txt
 * quand l'inbox dépasse sa limite (voir VoiceService.prune).
 */
export class VoiceSharing {
  constructor({ voice, worker }) {
    this.voice = voice;
    this.worker = worker;
    this.pending = new Map(); // id -> Promise<path> (export en cours)
    this.waiting = new Map(); // id -> { resolve, reject } (réponse attendue du worker)

    worker.on('message', (msg) => {
      const wait = this.waiting.get(msg.id);
      if (!wait) return;
      if (msg.type === 'rendered') wait.resolve(msg.path);
      else if (msg.type === 'render_error') wait.reject(new Error(msg.message));
    });
    worker.on('state', (state) => {
      if (state !== 'failed') return;
      for (const wait of this.waiting.values()) wait.reject(new Error(worker.error || 'worker TTS arrêté'));
    });
  }

  audioPath(id) {
    return this.voice.file(id).replace(/\.txt$/, '.m4a');
  }

  exporting() {
    return [...this.pending.keys()];
  }

  /** Chemin du .m4a, fabriqué s'il n'existe pas encore (un seul export à la fois par message). */
  ensureAudio(id) {
    const m4a = this.audioPath(id);
    if (fs.existsSync(m4a)) return Promise.resolve(m4a);
    this.voice.assertAvailable();
    // Vérifié avant la synthèse (jusqu'à une minute) plutôt qu'après.
    if (!this.pending.has(id) && !hasFfmpeg()) {
      throw new HTTPException(503, { message: 'Le partage audio a besoin de ffmpeg : brew install ffmpeg (pas besoin de redémarrer claude-ui).' });
    }
    if (!this.pending.has(id)) {
      const job = this.#render(id, m4a).finally(() => {
        this.pending.delete(id);
        this.voice.publish();
      });
      this.pending.set(id, job);
      this.voice.publish();
    }
    return this.pending.get(id);
  }

  async #render(id, m4a) {
    const text = this.voice.read(id).trim();
    if (!text) throw new HTTPException(422, { message: `message vide : ${id}` });
    if (!this.worker.ensureStarted()) {
      throw new HTTPException(503, { message: this.worker.error || 'moteur vocal indisponible' });
    }
    // <id>.wav : le son du message, gardé par la lecture une fois entièrement généré (sinon fabriqué ici).
    const wav = m4a.replace(/\.m4a$/, '.wav');
    try {
      if (!fs.existsSync(wav)) await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('export audio trop long')), RENDER_TIMEOUT_MS);
        this.waiting.set(id, {
          resolve: (v) => { clearTimeout(timer); resolve(v); },
          reject: (e) => { clearTimeout(timer); reject(e); },
        });
        this.worker.send({ cmd: 'render', id, text, path: wav });
      });
      const tmp = `${m4a}.part.m4a`;
      await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', wav, '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', tmp]);
      fs.renameSync(tmp, m4a);
      return m4a;
    } catch (err) {
      if (err.code === 'ENOENT') throw new HTTPException(500, { message: 'ffmpeg introuvable (brew install ffmpeg)' });
      throw new HTTPException(500, { message: `export audio impossible : ${err.message}` });
    } finally {
      this.waiting.delete(id); // le .wav est gardé : il sert aux réécoutes
    }
  }

  /** Met le fichier dans le presse-papiers comme le ferait ⌘C dans le Finder (⌘V dans Slack l'envoie). */
  async copy(id) {
    const file = await this.ensureAudio(id);
    const script = `ObjC.import('AppKit');
      const pb = $.NSPasteboard.generalPasteboard;
      pb.clearContents;
      pb.writeObjects($([$.NSURL.fileURLWithPath(${JSON.stringify(file)})]));`;
    await run('osascript', ['-l', 'JavaScript', '-e', script]);
    return { ok: true, path: file };
  }

  async reveal(id) {
    const file = await this.ensureAudio(id);
    await run('open', ['-R', file]);
    return { ok: true, path: file };
  }

  /** Supprime les fichiers audio d'un message (appelé quand son .txt est supprimé). */
  removeAudio(id) {
    const m4a = this.audioPath(id);
    for (const f of [m4a, m4a.replace(/\.m4a$/, '.wav')]) fs.rmSync(f, { force: true });
  }
}
