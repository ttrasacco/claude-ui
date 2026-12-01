# claude-ui

Lance des agents Claude Code, discute avec eux depuis une app web (**channels**) et envoie leur output ailleurs que dans le terminal (**mods**).

## Installer en 5 minutes (macOS)

### Prérequis

| Élément | Pourquoi | Installation |
|---|---|---|
| Node 20 ou plus | fait tourner le serveur | `brew install node` |
| Claude Code, connecté | chaque agent est un `claude` lancé avec ton propre compte ; aucun identifiant ne vit dans le repo | [claude.com/claude-code](https://claude.com/claude-code), puis lancer `claude` une fois pour se connecter |
| *Voix seulement :* uv | installe Python 3.12 et le moteur vocal | `brew install uv` |
| *Voix seulement :* espeak-ng | phonétisation du français | `brew install espeak-ng` |
| *Partage audio seulement :* ffmpeg | conversion en `.m4a` (bouton ⤴) | `brew install ffmpeg` |

`npm run setup` vérifie tout ça et donne la commande à lancer pour ce qui manque.

### Installation

```bash
git clone https://github.com/ttrasacco/claude-ui.git && cd claude-ui
npm install
npm run setup
npm start            # inutile si tu as choisi le lancement au démarrage
```

Puis ouvrir http://127.0.0.1:4317 (ou le port choisi).

### Ce que demande `npm run setup`

| Question | Effet |
|---|---|
| Dossier de travail | proposé par défaut à la création d'un agent (modifiable à chaque fois) |
| Port | port du serveur, `4317` par défaut |
| Voix (optionnelle, Mac Apple Silicon) | installe l'environnement Python (~1,3 Go), télécharge le modèle choisi et la commande `/oral`. Sans voix, tout le reste fonctionne : le panneau « Voix » affiche « voix non installée » |
| Moteur de voix | **Voxtral** (~3,5 Go, voix naturelle, licence non commerciale) ou **Kokoro** (~300 Mo, voix plus plate, Apache 2.0) |
| Lancement au démarrage | service macOS : claude-ui démarre à l'ouverture de session et redémarre s'il plante |

Les réponses sont enregistrées dans `config.json` et reproposées au lancement suivant : relancer `npm run setup` pour changer d'avis (ajouter ou retirer la voix, changer de port…). `--dry-run` affiche ce qui serait fait sans rien modifier.

### Limites de la voix

- **Mac Apple Silicon uniquement** (M1 et suivants) : les moteurs passent par MLX. Sur un Mac Intel, la voix n'est pas proposée.
- **Voxtral : licence CC-BY-NC**, usage non commercial uniquement. Kokoro n'a pas cette restriction.

### Mettre à jour

```bash
git pull
npm install
npm run setup        # entrée à chaque question pour garder les réponses ; met /oral à jour et redémarre le service
```

Sans service, redémarrer `npm start`.

### Désinstaller

```bash
npm run setup        # répondre non à la voix (propose de supprimer Python et les modèles) et au lancement au démarrage
cd .. && rm -rf claude-ui
```

Restent sur le Mac, à supprimer à la main si besoin : `~/voice-inbox/` (messages oraux) et `~/Library/Logs/claude-ui/` (logs).

## Fonctionnement

Chaque agent est un process `claude -p --input-format stream-json --output-format stream-json --permission-prompt-tool stdio`, avec son dossier de travail, son modèle, son mode de permissions et son rôle (system prompt). La session est sauvegardée dans `data/` et reprise (`--resume`) après un redémarrage.

Nom par défaut : `agent-N`.

## Configuration

Les réglages propres à chaque Mac sont dans `config.json`, à la racine. Ce fichier est local et ignoré par git ; `config.example.json` en donne le format :

| Clé | Défaut | Variable d'environnement |
|---|---|---|
| `port` | `4317` | `PORT` |
| `defaultCwd` : dossier de travail proposé à la création d'un agent | `~` | `CLAUDE_UI_CWD` |
| `voice.enabled` | `false` | `CLAUDE_UI_VOICE` (`0` / `1`) |
| `voice.engine` : `voxtral` ou `kokoro` | `voxtral` | `CLAUDE_UI_TTS` |
| `voice.voice` : `null` pour la voix par défaut du moteur | `null` | `CLAUDE_UI_TTS_VOICE` |
| `voice.inboxDir` | `~/voice-inbox` | `CLAUDE_UI_VOICE_INBOX` |

Une variable d'environnement l'emporte sur `config.json`, qui l'emporte sur la valeur par défaut. Sans `config.json`, l'appli démarre avec les valeurs par défaut.

## En arrière-plan (lancé au démarrage)

Installé par `npm run setup`, ou à la main :

```bash
scripts/service.sh install    # LaunchAgent macOS : démarre au login, relancé s'il plante
scripts/service.sh restart    # après une mise à jour du code
scripts/service.sh status | logs | uninstall
```

Les logs sont dans `~/Library/Logs/claude-ui/server.log`. Le chemin de `node` et le `PATH` (claude, uv, espeak-ng) sont figés à l'installation : relancer `install` après un changement de version de node. Les variables d'environnement du shell ne sont pas transmises : les ajouter dans `EnvironmentVariables` du plist si besoin.

## Installer comme une app

Dans Chrome, menu ⋮ → « Caster, enregistrer et partager » → « Installer la page en tant qu'appli » : l'UI s'ouvre alors dans sa propre fenêtre, avec une icône dans le Dock.

## Reprendre une session existante

À la création d'un agent, le bloc « Session » permet de choisir « Reprendre une session existante » : la liste montre les sessions Claude Code du dossier de travail saisi (lues dans `~/.claude/projects/`), avec leur premier message, leur dernier message et leur date. L'agent est alors lancé avec `--resume <id>` et connaît toute la conversation précédente, même si elle n'est pas affichée dans l'app. Une session déjà reprise par un autre agent est grisée.

## Questionnaires et permissions

Les agents sont lancés avec `--permission-prompt-tool stdio` : quand un agent veut poser des questions (outil `AskUserQuestion`) ou utiliser un outil que son mode de permissions n'autorise pas d'avance, `claude` envoie une demande à claude-ui et attend. La demande s'affiche dans le chat sous forme de carte, et l'agent passe à l'état « attend ta réponse » (point orange dans la barre latérale).

- Questionnaire : un onglet par question, choix unique ou multiple, réponse libre « Autre », aperçu à côté des options quand l'agent en fournit. « Ne pas répondre » le signale à l'agent.
- Permission : la commande, le fichier modifié (avec le diff) ou l'URL concernée, puis « Autoriser », « Toujours autoriser » (ajoute la règle proposée par claude dans `.claude/settings.local.json` du dossier de travail) ou « Refuser » avec une raison facultative.
- Interrompre (bouton ou Échap) refuse les demandes en attente. Une demande restée ouverte quand le process s'arrête est marquée « sans réponse ».

## Templates (agents préfaits)

« + Agent » propose de partir de zéro ou d'un template. Le template pré-remplit le formulaire (dossier, modèle, permissions, outils, rôle, channels, mods), qu'on peut encore modifier avant de créer l'agent. Pour créer un template, ouvrir un agent puis cliquer sur « Créer un template » et lui donner un nom. Les templates sont dans `data/templates.json`. Supprimer un template (bouton × dans la liste) ne change pas les agents déjà créés avec.

## Concepts

| | Sens | Rôle |
|---|---|---|
| **Channel** | ⇄ | Parler à l'agent depuis ailleurs que le terminal. L'UI web est le channel par défaut. |
| **Mod** | → | Écrire l'output de l'agent ailleurs : fichiers, webhook… |

Si plusieurs channels envoient des messages pendant que l'agent travaille, ces messages sont mis en file d'attente : chaque message reçoit exactement une réponse.

### Fournis

- `channels/folder.js` : dépose un `.md`/`.txt` dans `<dir>/inbox/`, la réponse arrive dans `<dir>/outbox/` sous le même nom.
- `mods/file.js` : `per-turn` (un fichier par réponse), `transcript` (toute la conversation dans un fichier), `latest` (un fichier écrasé à chaque réponse).
- `mods/webhook.js` : POST JSON vers une URL (n8n, Slack…).

Les chemins relatifs sont résolus depuis le dossier de travail de l'agent.

## Écrire un plugin

Déposer un fichier dans `channels/` ou `mods/`. Il est chargé au démarrage et son formulaire apparaît automatiquement dans l'UI.

```js
export default {
  name: 'mon-mod',
  description: 'Ce qu’il fait',
  options: [{ key: 'dir', label: 'Dossier', default: './out' }],
  create(options, agent, { send }) {   // send(text, channelName) : réservé aux channels
    return {
      onEvent(evt) { /* user | text | tool_use | tool_result | result | log */ },
      stop() {},
    };
  },
};
```

## Voix : réponses orales à la demande

La commande `/oral` fait répondre Claude à l'oral : `/oral <question>` répond à la question, `/oral` seul reprend sa dernière réponse. L'explication passe entièrement par la voix ; le chat ne reçoit qu'une ligne de confirmation et, si l'oral y renvoie, des annexes numérotées (tableaux, schémas, code). Le texte oral est écrit dans `~/voice-inbox/<YYYYMMDD-HHMMSS>.txt`, puis `curl -X POST http://127.0.0.1:4317/voice/play` le fait lire par le Mac, même si l'onglet est fermé. Le panneau « Voix » de la barre latérale montre l'état et les derniers messages, et permet de les relire.

La commande vit dans le repo, sous `claude/commands/oral.md`. C'est un modèle : le port et le dossier voix y sont remplis depuis `config.json` à l'installation, qui l'écrit dans `~/.claude/commands/oral.md`.

```bash
npm run oral install      # après une mise à jour du repo ou un changement de port / dossier voix
npm run oral status       # à jour, différent ou absent
npm run oral uninstall
```

Pour modifier `/oral`, modifier le modèle du repo puis relancer `install` : une version modifiée directement dans `~/.claude/commands/` serait remplacée (l'ancienne est gardée dans `oral.md.bak`). Au démarrage, le serveur signale un `/oral` absent ou pas à jour quand la voix est activée.

L'installation (environnement Python dans `tts/.venv`, modèle dans le cache Hugging Face `~/.cache/huggingface/hub`) passe par `npm run setup`. Sans elle, ou sur un Mac Intel, le serveur ne lance pas le moteur et le comportement « Voix » n'est pas proposé.

- Moteur par défaut : Voxtral 4B TTS (Mistral, 6 bits) via mlx-audio, voix `fr_female`, en mode continu (premier son en environ 0,5 s). Le texte lui est envoyé paragraphe par paragraphe, pour qu'il place lui-même l'intonation et les pauses. ⚠️ Les poids sont sous licence CC-BY-NC (usage non commercial).
- Alternative plus légère et plus rapide, mais voix plus plate : `CLAUDE_UI_TTS=kokoro` (Kokoro-82M, voix `ff_siwis`, Apache 2.0).
- Le moteur tourne dans un process Python lancé par le serveur (`tts/worker.py`) et n'est chargé qu'une fois.
- Variables : `CLAUDE_UI_VOICE_INBOX` (défaut `~/voice-inbox`), `CLAUDE_UI_TTS` (moteur), `CLAUDE_UI_TTS_VOICE` (ex. `fr_male`), `CLAUDE_UI_TTS_MODEL`, `CLAUDE_UI_TTS_STREAM_INTERVAL` (Voxtral, défaut 0,8 s), `CLAUDE_UI_TTS_SPEED` (Kokoro).
- Changer de moteur : créer `tts/engines/<nom>.py` avec une classe `Engine` (`sample_rate`, `max_chars`, `synthesize(text) -> np.ndarray` et, en option, `stream(text)` qui renvoie l'audio morceau par morceau), puis lancer avec `CLAUDE_UI_TTS=<nom>`.
- Seuls les 50 messages les plus récents de chaque conversation sont gardés.
- Partage : le bouton ⤴ d'un message fabrique `~/voice-inbox/<id>.m4a` (la première fois, quelques secondes), puis propose (il faut `ffmpeg`) : Copier pour Slack (le fichier va dans le presse-papiers du Mac, ⌘V dans Slack), Partager… (feuille de partage du système), Afficher dans le Finder, Télécharger. Copier et Finder n'apparaissent que si l'app est ouverte sur le Mac du serveur.

## Structure

```
server.js            démarrage : services, routes Hono, écoute
lib/                 agent.js, manager.js, config.js, modes.js, plugins.js, sessions.js, templates.js, events.js (bus SSE), voice/ (service, worker, partage, disponibilité)
routes/              agents.js, modes.js, templates.js (/api), events.js (SSE), voice.js (/voice)
scripts/             setup.js (npm run setup), oral.js (npm run oral), service.sh (lancement au démarrage)
claude/commands/     modèle de la commande /oral
tts/                 worker Python + engines/
public/js/           front en modules ES : main, api, agents, chat, dialog, sessions, templates, voice, voice-share
```

## API

`GET /api/agents` · `POST /api/agents` · `PATCH|DELETE /api/agents/:id` · `GET /api/agents/:id/history` · `POST /api/agents/:id/messages {text}` · `POST /api/agents/:id/{start,stop,interrupt}` · `POST /api/agents/:id/asks/:requestId {decision: answer|allow|always|deny, answers?, message?}` · `GET /api/events` (SSE)

`GET /api/sessions?cwd=<dossier>` · `GET|POST /api/modes` · `PATCH|DELETE /api/modes/:id` · `GET /api/templates` · `POST /api/templates {name, description?, fromAgent | config}` · `DELETE /api/templates/:id`

`POST /voice/play` · `POST /voice/play/:id` · `POST /voice/prev` · `POST /voice/stop` · `GET /voice/status` · `GET /voice/messages` · `DELETE /voice/messages/:id` · `POST|GET /voice/messages/:id/audio` · `POST /voice/messages/:id/{copy,reveal}`

⚠️ Les agents exécutent des commandes sur ta machine et l'API n'a pas d'authentification : le serveur n'écoute que sur `127.0.0.1`, sans option pour l'exposer.
