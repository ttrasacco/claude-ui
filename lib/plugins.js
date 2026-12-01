import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Charge tous les plugins d'un dossier (channels/ ou mods/).
 *
 * Un plugin est un module ESM qui exporte par défaut :
 *   {
 *     name: 'file',
 *     description: '…',
 *     options: [{ key, label, default?, choices? }],   // décrit le formulaire dans l'UI
 *     create(options, agent, ctx) -> { onEvent?(evt), stop?() }
 *   }
 *
 * - Un **channel** est bidirectionnel : il peut appeler ctx.send(text) pour parler à l'agent
 *   et reçoit tous ses événements via onEvent pour renvoyer les réponses.
 * - Un **mod** est en sortie seulement : il reçoit les événements et les écrit ailleurs.
 */
export async function loadPlugins(dir) {
  const plugins = {};
  if (!fs.existsSync(dir)) return plugins;
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort()) {
    const mod = (await import(pathToFileURL(path.join(dir, file)).href)).default;
    if (!mod?.name || typeof mod.create !== 'function') {
      console.warn(`[plugins] ${file} ignoré : export default { name, create } attendu`);
      continue;
    }
    plugins[mod.name] = mod;
  }
  return plugins;
}

export function describePlugins(plugins) {
  return Object.values(plugins).map(({ name, description, options }) => ({ name, description, options: options || [] }));
}

export function withDefaults(plugin, options = {}) {
  const out = {};
  for (const opt of plugin.options || []) out[opt.key] = options[opt.key] ?? opt.default;
  return { ...out, ...options };
}
