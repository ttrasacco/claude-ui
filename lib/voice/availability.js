import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * La voix est optionnelle : les moteurs passent par MLX (Apple Silicon uniquement), et
 * l'environnement Python (tts/.venv, ~1,3 Go) n'est créé que si on l'installe via `npm run setup`.
 * Sans voix, l'appli fonctionne normalement : le worker n'est pas lancé et le panneau
 * « Voix » l'explique.
 */

/** true sur un Mac Apple Silicon, y compris quand Node tourne sous Rosetta (où os.arch() vaut 'x64'). */
export function isAppleSilicon() {
  if (process.platform !== 'darwin') return false;
  const r = spawnSync('/usr/sbin/sysctl', ['-n', 'hw.optional.arm64'], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() === '1';
}

export const isVoiceInstalled = (ttsDir) => fs.existsSync(path.join(ttsDir, '.venv'));

/**
 * { available: true } ou { available: false, reason, label, hint } :
 * - unsupported : Mac Intel (ou autre que macOS) ;
 * - disabled : voix désactivée dans config.json ;
 * - not-installed : activée, mais environnement Python absent.
 */
export function voiceAvailability({ enabled, ttsDir }) {
  if (!isAppleSilicon()) {
    return { available: false, reason: 'unsupported', label: 'non disponible', hint: 'La voix demande un Mac Apple Silicon (M1 ou plus récent).' };
  }
  if (!enabled) {
    return { available: false, reason: 'disabled', label: 'voix non installée', hint: 'Pour installer la voix : npm run setup, puis redémarre claude-ui.' };
  }
  if (!isVoiceInstalled(ttsDir)) {
    return { available: false, reason: 'not-installed', label: 'voix non installée', hint: 'La voix est activée mais pas installée : relance npm run setup, puis redémarre claude-ui.' };
  }
  return { available: true };
}

/** ffmpeg (conversion en .m4a pour le partage) : vérifié à la demande, il peut être installé pendant que le serveur tourne. */
export function hasFfmpeg() {
  const r = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  return !r.error && r.status === 0;
}
