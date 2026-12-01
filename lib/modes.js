import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { HTTPException } from 'hono/http-exception';

/**
 * Comportements (« modes ») de conversation, appliqués à chaque message tapé dans l'appli.
 * - Par défaut : aucun changement (le message part tel quel) ;
 * - Voix : via la commande /oral ;
 * - modes perso (data/modes.json) : soit une commande ou un skill (« /<commande> <message> »),
 *   soit une consigne ajoutée avant le message (invisible dans la bulle).
 * Le mode actif est un réglage de chaque agent (config.mode).
 */
export const BUILTIN_MODES = [
  { id: 'text', name: 'Par défaut', builtin: true, description: 'Aucun changement : ton message part tel quel.' },
  {
    id: 'voice', name: 'Voix', command: 'oral', builtin: true,
    description: 'La réponse t’est lue à voix haute (via /oral). L’écrit ne garde que les annexes : tableaux, schémas, code.',
  },
];

const MAX_CUSTOM = 9; // raccourcis ⌥1 à ⌥9

export class ModeStore {
  constructor({ dataDir, voiceAvailable = true }) {
    // Sans voix (Mac non compatible, voix non installée), le comportement Voix n'est pas proposé ;
    // un agent réglé sur Voix repasse alors sur Par défaut (voir forAgent).
    this.voiceAvailable = voiceAvailable;
    this.file = path.join(dataDir, 'modes.json');
    this.custom = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : [];
  }

  save() {
    fs.writeFileSync(this.file, JSON.stringify(this.custom, null, 2));
  }

  list() {
    const builtins = this.voiceAvailable ? BUILTIN_MODES : BUILTIN_MODES.filter((m) => m.id !== 'voice');
    return [...builtins, ...this.custom];
  }

  get(id) {
    return this.list().find((m) => m.id === id) || null;
  }

  /** Mode d'un agent ; l'ancien réglage voiceMode vaut le mode Voix ; un mode supprimé redevient Texte. */
  forAgent(config) {
    return this.get(config.mode ?? (config.voiceMode ? 'voice' : 'text')) || BUILTIN_MODES[0];
  }

  /** Nom requis et unique ; exactement un comportement : une commande, ou une consigne ; description facultative. */
  validate({ name, command, instruction, description }, id = null) {
    name = String(name ?? '').trim();
    description = String(description ?? '').trim().slice(0, 400);
    command = String(command ?? '').trim().replace(/^\//, '');
    instruction = String(instruction ?? '').trim();
    if (!name) throw new HTTPException(400, { message: 'nom du comportement requis' });
    if (this.list().some((m) => m.id !== id && m.name.toLowerCase() === name.toLowerCase())) {
      throw new HTTPException(409, { message: `un comportement « ${name} » existe déjà` });
    }
    if (!command && !instruction) throw new HTTPException(400, { message: 'choisis une commande ou écris une consigne' });
    if (command && !/^[\w:.-]+$/.test(command)) throw new HTTPException(400, { message: `commande invalide : ${command}` });
    return { name, ...(command ? { command } : { instruction }), ...(description && { description }) };
  }

  create(fields) {
    if (this.custom.length >= MAX_CUSTOM) throw new HTTPException(400, { message: `${MAX_CUSTOM} comportements perso au maximum` });
    const mode = { id: crypto.randomBytes(4).toString('hex'), ...this.validate(fields) };
    this.custom.push(mode);
    this.save();
    return mode;
  }

  update(id, fields) {
    const i = this.custom.findIndex((m) => m.id === id);
    if (i < 0) throw new HTTPException(404, { message: BUILTIN_MODES.some((m) => m.id === id) ? 'comportement fourni : non modifiable' : 'comportement inconnu' });
    this.custom[i] = { id, ...this.validate(fields, id) };
    this.save();
    return this.custom[i];
  }

  remove(id) {
    if (!this.custom.some((m) => m.id === id)) throw new HTTPException(404, { message: 'comportement inconnu' });
    this.custom = this.custom.filter((m) => m.id !== id);
    this.save();
  }
}
