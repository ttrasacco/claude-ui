import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { HTTPException } from 'hono/http-exception';

/** Champs d'un agent repris dans un template (pas l'identité ni l'état : id, name, session, status). */
export const TEMPLATE_FIELDS = ['cwd', 'model', 'permissionMode', 'allowedTools', 'systemPrompt', 'channels', 'mods'];

const pick = (config) => Object.fromEntries(
  TEMPLATE_FIELDS.filter((k) => config[k] !== undefined).map((k) => [k, structuredClone(config[k])]),
);

/**
 * Templates d'agents (« agents préfaits ») : une config nommée, à partir de laquelle on crée
 * de nouveaux agents. Sauvegardés dans data/templates.json.
 */
export class TemplateStore {
  constructor({ dataDir }) {
    this.file = path.join(dataDir, 'templates.json');
    this.templates = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : [];
  }

  save() {
    fs.writeFileSync(this.file, JSON.stringify(this.templates, null, 2));
  }

  list() {
    return [...this.templates].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  }

  get(id) {
    const template = this.templates.find((t) => t.id === id);
    if (!template) throw new HTTPException(404, { message: 'template inconnu' });
    return template;
  }

  create({ name, description, config }) {
    name = name?.trim();
    if (!name) throw new HTTPException(400, { message: 'nom du template requis' });
    if (this.templates.some((t) => t.name.toLowerCase() === name.toLowerCase())) {
      throw new HTTPException(409, { message: `un template « ${name} » existe déjà` });
    }
    const template = {
      id: crypto.randomBytes(4).toString('hex'),
      name,
      description: description?.trim() || '',
      createdAt: new Date().toISOString(),
      config: pick(config),
    };
    this.templates.push(template);
    this.save();
    return template;
  }

  /** Modifie nom, description et config (la config est remplacée en entier, comme à la création). */
  update(id, { name, description, config }) {
    const template = this.get(id);
    if (name !== undefined) {
      name = name.trim();
      if (!name) throw new HTTPException(400, { message: 'nom du template requis' });
      if (this.templates.some((t) => t.id !== id && t.name.toLowerCase() === name.toLowerCase())) {
        throw new HTTPException(409, { message: `un template « ${name} » existe déjà` });
      }
      template.name = name;
    }
    if (description !== undefined) template.description = description?.trim() || '';
    if (config) template.config = pick(config);
    template.updatedAt = new Date().toISOString();
    this.save();
    return template;
  }

  remove(id) {
    this.get(id);
    this.templates = this.templates.filter((t) => t.id !== id);
    this.save();
  }
}
