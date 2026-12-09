import fs from 'node:fs';
import path from 'node:path';
import { HTTPException } from 'hono/http-exception';

const ID = /^[\w-]+$/;
const PREVIEW_CHARS = 160;

/**
 * Messages oraux : des .txt déposés dans l'inbox par la commande /oral, nommés
 * <YYYYMMDD-HHMMSS>.txt. L'ordre alphabétique des noms est l'ordre chronologique.
 *
 * Chaque message est rattaché à la conversation (l'agent claude-ui) qui l'a écrit, dans <id>.json
 * à côté du texte : { agentId, agentName, sessionId }. Sans ce fichier (message écrit depuis le
 * terminal), il est « hors claude-ui ». Les listes et « Lire » / « Précédent » peuvent se limiter
 * à une conversation.
 *
 * Le service choisit quoi lire, délègue la synthèse/lecture au worker et publie
 * son état sur le bus ({ type: 'voice', … }) à chaque changement.
 */
export class VoiceService {
  constructor({ inboxDir, keep = 50, worker, bus, availability = { available: true }, settingsFile = null }) {
    this.inboxDir = inboxDir;
    // Réglages gardés d'une session à l'autre (data/voice.json) : vitesse de lecture.
    this.settingsFile = settingsFile;
    this.speed = 1;
    try { this.speed = clampSpeed(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).speed); } catch {}
    worker.speed = this.speed;
    this.availability = availability; // voir availability.js : sans voix, le worker n'est jamais lancé
    this.agentName = () => null; // nom actuel d'un agent (branché par server.js) ; null s'il a été fermé
    this.keep = keep;
    this.worker = worker;
    this.bus = bus;
    this.status = 'idle'; // idle | speaking | paused
    this.current = null; // id du message en cours de lecture
    this.progress = null; // { index, total } : phrase en cours
    this.lastPlayed = null; // référence pour « Précédent »
    this.lastError = null;
    this.sharing = null; // VoiceSharing, branché par server.js

    worker.on('state', () => this.publish());
    worker.on('message', (msg) => this.onWorkerMessage(msg));
  }

  get available() {
    return this.availability.available;
  }

  /** 503 avec l'explication (Mac non compatible, voix non installée) quand la voix n'est pas disponible. */
  assertAvailable() {
    if (!this.available) throw new HTTPException(503, { message: this.availability.hint });
  }

  init() {
    if (!this.available) return;
    fs.mkdirSync(this.inboxDir, { recursive: true });
    this.prune();
    this.worker.start();
  }

  // ---------- Inbox ----------

  ids() {
    if (!fs.existsSync(this.inboxDir)) return []; // voix jamais installée : pas d'inbox
    return fs.readdirSync(this.inboxDir)
      .filter((f) => f.endsWith('.txt') && ID.test(f.slice(0, -4)))
      .map((f) => f.slice(0, -4))
      .sort()
      .reverse();
  }

  file(id) {
    if (!ID.test(id)) throw new HTTPException(400, { message: `id invalide : ${id}` });
    return path.join(this.inboxDir, `${id}.txt`);
  }

  read(id) {
    const file = this.file(id);
    if (!fs.existsSync(file)) throw new HTTPException(404, { message: `message inconnu : ${id}` });
    return fs.readFileSync(file, 'utf8');
  }

  // ---------- Conversation d'origine ----------

  /** Rattache un message (déjà écrit ou en cours d'écriture) à la conversation qui l'écrit. */
  attribute(id, { agentId, agentName, sessionId }) {
    if (!ID.test(id)) return;
    const meta = path.join(this.inboxDir, `${id}.json`);
    if (fs.existsSync(meta)) return; // le premier qui l'écrit est son auteur
    fs.writeFileSync(meta, JSON.stringify({ agentId, agentName, sessionId: sessionId || null }));
  }

  /** Si `file` est un message de l'inbox, son id (sinon null). */
  idOfFile(file) {
    if (!file || path.dirname(path.resolve(file)) !== path.resolve(this.inboxDir)) return null;
    const name = path.basename(file);
    return name.endsWith('.txt') && ID.test(name.slice(0, -4)) ? name.slice(0, -4) : null;
  }

  meta(id) {
    try { return JSON.parse(fs.readFileSync(path.join(this.inboxDir, `${id}.json`), 'utf8')); } catch { return null; }
  }

  /** Messages d'une conversation ; `agent` = 'none' pour ceux écrits hors claude-ui ; sans `agent`, tous. */
  idsFor(agent) {
    const ids = this.ids();
    if (!agent) return ids;
    return ids.filter((id) => (this.meta(id)?.agentId || 'none') === agent);
  }

  /** Ne garde que les `keep` messages les plus récents de chaque conversation (texte, origine, audio exporté). */
  prune() {
    const seen = new Map();
    for (const id of this.ids()) {
      const group = this.meta(id)?.agentId || 'none';
      const n = (seen.get(group) || 0) + 1;
      seen.set(group, n);
      if (n <= this.keep) continue;
      for (const ext of ['txt', 'json', 'm4a', 'wav']) fs.rmSync(path.join(this.inboxDir, `${id}.${ext}`), { force: true });
    }
  }

  messages({ limit, agent } = {}) {
    const ids = this.idsFor(agent);
    return ids.slice(0, limit || ids.length).map((id) => {
      const text = this.read(id).replace(/\s+/g, ' ').trim();
      const meta = this.meta(id);
      const current = meta?.agentId ? this.agentName(meta.agentId) : null;
      return {
        id,
        createdAt: parseId(id) || fs.statSync(this.file(id)).mtime.toISOString(),
        preview: text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text,
        hasAudio: fs.existsSync(path.join(this.inboxDir, `${id}.m4a`)),
        // Conversation d'origine : son nom actuel, ou celui qu'elle avait si elle a été fermée.
        agentId: meta?.agentId || null,
        agentName: current || meta?.agentName || null,
        agentClosed: !!meta?.agentId && !current,
      };
    });
  }

  /** Supprime un message (texte, origine, audio exporté) ; arrête sa lecture s'il est en cours. */
  remove(id) {
    this.read(id); // 404 si inconnu
    if (this.current === id) this.stop();
    for (const ext of ['txt', 'json', 'm4a', 'wav']) fs.rmSync(path.join(this.inboxDir, `${id}.${ext}`), { force: true });
    if (this.lastPlayed === id) this.lastPlayed = null;
    this.publish();
    return this.snapshot();
  }

  /** Vitesse de lecture (0,75 à 2), sans changer la hauteur de la voix ; prend effet dès le bloc audio suivant (~0,8 s). */
  setSpeed(speed) {
    this.speed = clampSpeed(speed);
    this.worker.setSpeed(this.speed);
    if (this.settingsFile) fs.writeFileSync(this.settingsFile, JSON.stringify({ speed: this.speed }, null, 2));
    this.publish();
    return this.snapshot();
  }

  // ---------- Lecture ----------

  /** `id` : ce message ; sinon le plus récent (de la conversation `agent` si elle est donnée). */
  play(id, agent) {
    this.assertAvailable();
    this.prune();
    id ??= this.idsFor(agent)[0];
    if (!id) throw new HTTPException(404, { message: `aucun message dans ${this.inboxDir}` });
    const text = this.read(id).trim();
    if (!text) throw new HTTPException(422, { message: `message vide : ${id}` });
    if (!this.worker.ensureStarted()) {
      throw new HTTPException(503, { message: this.worker.error || 'moteur vocal indisponible' });
    }
    // État mis à jour tout de suite (le worker confirme ensuite par 'started') : la réponse HTTP
    // reflète déjà la nouvelle lecture, et le 'stopped' de l'ancienne sera ignoré.
    Object.assign(this, { status: 'speaking', current: id, progress: null, lastPlayed: id, lastError: null });
    // Le son du message est gardé dans <id>.wav une fois entièrement généré : réécoute instantanée,
    // déplacement libre, et le partage n'a plus à le regénérer.
    this.timeline = null;
    this.worker.send({ cmd: 'play', id, text, cache: path.join(this.inboxDir, `${id}.wav`) });
    this.publish();
    return this.snapshot();
  }

  /** Message précédant le dernier lu (ou l'avant-dernier si rien n'a encore été lu), dans la conversation `agent` si donnée. */
  prev(agent) {
    this.assertAvailable();
    const ids = this.idsFor(agent);
    const idx = this.lastPlayed ? ids.indexOf(this.lastPlayed) : -1;
    const target = idx >= 0 ? ids[idx + 1] : ids[1];
    if (!target) throw new HTTPException(404, { message: 'pas de message précédent' });
    return this.play(target);
  }

  stop() {
    if (!this.available) return this.snapshot();
    this.worker.send({ cmd: 'stop' });
    Object.assign(this, { status: 'idle', current: null, progress: null });
    this.publish();
    return this.snapshot();
  }

  /** Met en pause la lecture en cours (le son déjà généré est gardé, la génération continue). */
  pause() {
    if (this.status !== 'speaking') throw new HTTPException(409, { message: 'aucune lecture en cours' });
    this.worker.send({ cmd: 'pause' });
    this.status = 'paused';
    this.publish();
    return this.snapshot();
  }

  /** Reprend la lecture mise en pause, là où elle s'était arrêtée. */
  resume() {
    if (this.status !== 'paused') throw new HTTPException(409, { message: 'aucune lecture en pause' });
    this.worker.send({ cmd: 'resume' });
    this.status = 'speaking';
    this.publish();
    return this.snapshot();
  }

  /** Se déplacer dans la lecture en cours : `to` (secondes) ou `delta` (± secondes), temps du message à 1×. */
  seek({ to, delta } = {}) {
    if (this.status !== 'speaking' && this.status !== 'paused') throw new HTTPException(409, { message: 'aucune lecture en cours' });
    if (Number.isFinite(Number(to))) this.worker.send({ cmd: 'seek', to: Number(to) });
    else if (Number.isFinite(Number(delta))) this.worker.send({ cmd: 'seek', delta: Number(delta) });
    else throw new HTTPException(400, { message: 'to ou delta requis' });
    return { ok: true };
  }

  onWorkerMessage(msg) {
    // Progression (4 fois par seconde) : événement léger à part, sans recalculer tout l'état.
    if (msg.type === 'progress') {
      if (msg.id !== this.current) return;
      this.timeline = { position: msg.position, buffered: msg.buffered, total: msg.total, final: msg.final };
      this.bus.publish({ type: 'voice-progress', id: msg.id, ...this.timeline });
      return;
    }
    switch (msg.type) {
      case 'started':
        // play() a déjà désigné le message courant : un 'started' d'une lecture remplacée est ignoré.
        if (msg.id !== this.current) return;
        Object.assign(this, { status: this.status === 'paused' ? 'paused' : 'speaking', progress: { index: 0, total: msg.total } });
        break;
      case 'paused':
      case 'resumed':
        if (msg.id === this.current) this.status = msg.type === 'paused' ? 'paused' : 'speaking';
        break;
      case 'sentence':
        if (msg.id === this.current) this.progress = { index: msg.index, total: msg.total };
        break;
      case 'done':
      case 'stopped':
      case 'error':
        if (msg.type === 'error') this.lastError = msg.message;
        if (msg.id === this.current || msg.type === 'error') {
          Object.assign(this, { status: 'idle', current: null, progress: null, timeline: null });
        }
        break;
      default:
        return;
    }
    this.publish();
  }

  snapshot() {
    const { available, reason, label, hint } = this.availability;
    return {
      available,
      ...(!available && { unavailable: { reason, label, hint } }),
      status: this.status,
      current: this.current,
      progress: this.progress,
      lastPlayed: this.lastPlayed,
      latest: this.ids()[0] || null,
      count: this.ids().length, // change aussi quand un message ancien est supprimé : les listes se rafraîchissent
      engine: { name: this.worker.engine, state: this.worker.state, error: this.worker.error },
      error: this.lastError,
      exporting: this.sharing?.exporting() || [],
      speed: this.speed,
      timeline: this.timeline || null, // position / généré / durée de la lecture en cours (voir voice-progress)
    };
  }

  publish() {
    this.bus.publish({ type: 'voice', ...this.snapshot() });
  }

  shutdown() {
    this.worker.shutdown();
  }
}

/** Vitesse acceptée : 0,75 à 2, au centième ; sinon 1. */
function clampSpeed(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(Math.min(2, Math.max(0.75, n)) * 100) / 100 : 1;
}

/** 20261126-143012 → ISO (heure locale), sinon null. */
function parseId(id) {
  const m = id.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  return new Date(y, mo - 1, d, h, mi, s).toISOString();
}
