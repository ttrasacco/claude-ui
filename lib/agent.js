import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const CLAUDE_BIN = process.env.CLAUDE_BIN || 'claude';
// Modes proposés à l'approbation d'un plan (sortie du mode plan).
const PLAN_EXIT_MODES = ['auto', 'acceptEdits', 'default'];

/**
 * Un agent = un process `claude -p` en mode stream-json, piloté via stdin/stdout.
 *
 * Il émet des événements normalisés ('event') :
 *   { type: 'user',      text, channel, images? } message envoyé à l'agent (images : noms de fichiers, voir imageDir)
 *   { type: 'text',      text }                   texte de l'assistant
 *   { type: 'tool_use',  id, name, input }
 *   (text, tool_use, tool_result : `parent` = id de l'appel Agent quand c'est le travail d'un sous-agent)
 *   { type: 'tool_result', toolUseId, content, isError }
 *   { type: 'result',    text, costUsd, sessionCostUsd, durationMs, isError }   fin de tour
 *                         costUsd : coût estimé de ce tour ; sessionCostUsd : cumul depuis le démarrage du process
 *   { type: 'ask',       requestId, toolName, input, toolUseId, description, blockedPath, rules }
 *                         l'agent attend une réponse : questionnaire (AskUserQuestion) ou permission d'outil
 *   { type: 'ask_done',  requestId, outcome, answers?, message?, rules? }
 *                         outcome : answered | allowed | always | denied | cancelled | abandoned
 *   { type: 'status',    status }                 idle | busy | waiting | stopped | error
 *   { type: 'log',       text }                   stderr / infos système
 */
export class Agent extends EventEmitter {
  constructor(config, { dataDir }) {
    super();
    this.id = config.id || randomUUID().slice(0, 8);
    this.config = { ...config, id: this.id };
    this.sessionId = config.sessionId || null;
    this.status = 'stopped';
    this.history = [];
    this.queue = [];
    this.background = 0; // sous-agents lancés en arrière-plan qui tournent encore
    this.pending = new Map(); // requestId -> demande can_use_tool en attente de réponse
    this.sessionCost = 0; // dernier coût cumulé connu (voir loadHistory et turnCost)
    this.commands = null; // commandes et skills disponibles, envoyés par claude à l'initialisation (palette « / »)
    this.historyFile = path.join(dataDir, `${this.id}.jsonl`);
    this.imageDir = path.join(dataDir, 'images', this.id); // images collées dans les messages
    this.proc = null;
    this.loadHistory();
  }

  get name() { return this.config.name; }

  loadHistory() {
    if (!fs.existsSync(this.historyFile)) return;
    for (const line of fs.readFileSync(this.historyFile, 'utf8').split('\n')) {
      if (line.trim()) this.history.push(JSON.parse(line));
    }
    // claude renvoie le coût cumulé de la session Claude Code, y compris après un --resume :
    // on repart du dernier cumul connu pour calculer le coût de chaque tour (voir turnCost).
    this.restoreMarkers();
    // Demandes restées sans réponse (serveur arrêté entre-temps) : le process qui attendait n'existe plus.
    const done = new Set(this.history.filter((e) => e.type === 'ask_done').map((e) => e.requestId));
    for (const e of this.history.filter((e) => e.type === 'ask' && !done.has(e.requestId))) {
      this.emitEvent({ type: 'ask_done', requestId: e.requestId, outcome: 'abandoned' });
    }
  }

  emitEvent(evt) {
    const full = { ts: Date.now(), agentId: this.id, ...evt };
    if (evt.type !== 'status') {
      this.history.push(full);
      fs.appendFileSync(this.historyFile, JSON.stringify(full) + '\n');
    }
    this.emit('event', full);
  }

  setStatus(status) {
    // Début du tour en cours (pour le compteur « Travaille… N s » de l'UI) ; l'attente d'une réponse en fait partie.
    const active = (s) => s === 'busy' || s === 'waiting';
    if (active(status) && !active(this.status)) this.turnStartedAt = Date.now();
    if (!active(status)) this.turnStartedAt = null;
    this.status = status;
    this.emitEvent({ type: 'status', status, turnStartedAt: this.turnStartedAt, background: this.background });
  }

  /**
   * Tour que claude commence de lui-même, sans message : un sous-agent lancé en arrière-plan a fini et son
   * résultat est remis à l'agent. On le compte comme un tour (statut busy jusqu'à son « result ») : un message
   * envoyé pendant ce temps attend son tour au lieu de se mélanger à celui-ci.
   */
  autonomousTurn() {
    if (this.status !== 'idle') return;
    this.emitEvent({ type: 'log', text: 'une tâche en arrière-plan a fini : l’agent reprend la main' });
    this.setStatus('busy');
  }

  start() {
    if (this.proc) return;
    const { model, permissionMode, systemPrompt, allowedTools, cwd } = this.config;
    // `--permission-prompt-tool stdio` : les demandes de permission et les questionnaires (AskUserQuestion)
    // arrivent sur stdout en `control_request` et attendent notre réponse (voir handleControlRequest).
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--permission-prompt-tool', 'stdio'];
    if (model) args.push('--model', model);
    if (permissionMode) args.push('--permission-mode', permissionMode);
    this.appliedMode = permissionMode || ''; // mode dans lequel tourne le process (voir setPermissionMode)
    // Ajouts au lancement selon la session (ex. suivi de ticket : outils MCP et consignes), voir manager.launchExtras.
    const extras = this.launchExtras?.() || {};
    const prompt = [systemPrompt, extras.systemPrompt].filter(Boolean).join('\n\n');
    const tools = [allowedTools, ...(extras.allowedTools || [])].filter(Boolean).join(' ');
    if (prompt) args.push('--append-system-prompt', prompt);
    if (tools) args.push('--allowedTools', tools);
    if (extras.mcpConfig) args.push('--mcp-config', JSON.stringify(extras.mcpConfig));
    if (extras.agents) args.push('--agents', JSON.stringify(extras.agents)); // sous-agents propres à la session
    if (this.sessionId) args.push('--resume', this.sessionId);
    if (this.sessionId && this.resumeAt) args.push('--resume-session-at', this.resumeAt, '--fork-session'); // après « modifier »
    this.resumeAt = null;

    this.proc = spawn(CLAUDE_BIN, args, { cwd: cwd || process.cwd(), env: process.env });
    this.proc.stdin.on('error', () => {}); // process mort : l'erreur est déjà signalée par 'exit'
    this.initRequestId = randomUUID();
    this.write({ type: 'control_request', request_id: this.initRequestId, request: { subtype: 'initialize' } });
    this.setStatus('idle');

    let buf = '';
    this.proc.stdout.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try { this.handleMessage(JSON.parse(line)); }
        catch { this.emitEvent({ type: 'log', text: line }); }
      }
    });
    this.proc.on('error', (err) => {
      this.proc = null;
      this.queue = [];
      this.background = 0;
      this.closePending('abandoned');
      this.emitEvent({ type: 'log', text: `impossible de lancer claude dans ${cwd} : ${err.message}` });
      this.setStatus('error');
    });
    this.proc.stderr.on('data', (d) => this.emitEvent({ type: 'log', text: d.toString() }));
    const proc = this.proc;
    proc.on('exit', (code) => {
      if (this.proc !== proc) return; // un nouveau process a déjà été lancé entre-temps
      this.proc = null;
      this.queue = [];
      this.background = 0;
      this.closePending('abandoned');
      // Un arrêt demandé (Stop) fait sortir claude avec le code 143 : ce n'est pas une erreur.
      const ok = proc.stopRequested || code === 0 || code === null;
      this.setStatus(ok ? 'stopped' : 'error');
      if (!ok) this.emitEvent({ type: 'log', text: `process exited with code ${code}` });
    });
  }

  stop() {
    if (!this.proc) return;
    this.proc.stopRequested = true;
    this.proc.kill('SIGTERM');
  }

  /**
   * Relance `claude` pour appliquer une nouvelle config (mode de permission, modèle…), sans couper un tour :
   * tout de suite si l'agent est au repos, sinon à la fin du tour. La session continue (--resume).
   */
  /** Repères déduits de l'historique : dernier coût cumulé, dernier message de l'agent (point de reprise). */
  restoreMarkers() {
    const last = [...this.history].reverse().find((e) => e.type === 'result' && typeof (e.sessionCostUsd ?? e.costUsd) === 'number');
    this.sessionCost = last ? (last.sessionCostUsd ?? last.costUsd) : 0;
    this.lastAssistantUuid = [...this.history].reverse().find((e) => e.uuid)?.uuid || null;
  }

  /**
   * Modifier un de tes messages et le renvoyer : l'agent repart du point juste avant ce message
   * (nouvelle branche de la session Claude Code, --resume-session-at + --fork-session), la suite est
   * retirée du fil (archivée à côté de l'historique), puis le message corrigé est envoyé.
   */
  rewind(ts, text, mode = null) {
    if (this.status === 'busy' || this.status === 'waiting') throw new Error("l'agent est en train de répondre : interromps-le d'abord");
    const idx = this.history.findIndex((e) => e.type === 'user' && e.ts === ts);
    if (idx < 0) throw new Error('message introuvable');
    const { resumeAt } = this.history[idx];
    if (!resumeAt) throw new Error('ce message date d’avant la fonction « modifier » : impossible de revenir à ce point');

    // La suite est archivée, pas supprimée.
    const removed = this.history.slice(idx);
    fs.writeFileSync(`${this.historyFile.replace(/\.jsonl$/, '')}.rewound-${Date.now()}.jsonl`, removed.map((e) => JSON.stringify(e)).join('\n') + '\n');
    this.history = this.history.slice(0, idx);
    fs.writeFileSync(this.historyFile, this.history.map((e) => JSON.stringify(e)).join('\n') + (this.history.length ? '\n' : ''));
    this.restoreMarkers();

    // Le process en cours connaît la suite : on le remplace par un process repris au bon endroit.
    if (this.proc) {
      const old = this.proc;
      old.stopRequested = true;
      this.proc = null;
      old.kill('SIGTERM');
    }
    this.closePending('abandoned');
    if (resumeAt === 'start') { this.sessionId = null; this.resumeAt = null; } // premier message d'une session neuve
    else this.resumeAt = resumeAt;
    this.emit('event', { ts: Date.now(), agentId: this.id, type: 'rewound' }); // les pages rechargent le fil
    this.send(text, 'web', [], { mode });
  }

  /** Applique config.permissionMode au process en cours (control_request set_permission_mode) ; false s'il n'y en a pas. */
  setPermissionMode() {
    if (!this.proc) return false;
    // Pas de mode choisi : celui de claude par défaut (« default »).
    this.write({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'set_permission_mode', mode: this.config.permissionMode || 'default' } });
    this.appliedMode = this.config.permissionMode || '';
    // Passer en auto (ou sans permissions), c'est dire « ne me demande plus » : les autorisations déjà posées avant
    // le changement sont accordées. Les questionnaires et l'approbation d'un plan restent : ce sont des questions.
    if (['auto', 'bypassPermissions'].includes(this.config.permissionMode)) {
      for (const [id, ask] of [...this.pending]) {
        if (ask.toolName === 'AskUserQuestion' || ask.toolName === 'ExitPlanMode') continue;
        this.respond(id, { decision: 'allow' });
        this.emitEvent({ type: 'log', text: `${ask.toolName} autorisé : la session est passée en mode ${this.config.permissionMode}` });
      }
    }
    return true;
  }

  restartWhenIdle() {
    if (!this.proc) return;
    if (this.status === 'busy' || this.status === 'waiting') { this.restartPending = true; return; }
    this.restartPending = false;
    const old = this.proc;
    old.stopRequested = true;
    this.proc = null; // le prochain message lance un nouveau process ; l'ancien s'éteint sans changer le statut
    old.kill('SIGTERM');
    this.emitEvent({ type: 'log', text: 'Config modifiée : claude relancé avec les nouveaux réglages (même session).' });
  }

  write(obj) {
    if (!this.proc) this.start();
    this.proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  /**
   * Envoie un message à l'agent. `channel` indique d'où il vient (web, folder, …).
   * Si l'agent est déjà en train de répondre, le message est mis en file d'attente :
   * on garantit ainsi exactement un événement 'result' par message.
   */
  /**
   * `mode` : mode de conversation appliqué à ce message (voir lib/modes.js) — une commande (« /<commande> <message> »)
   * ou une consigne ajoutée avant le message. `replay` : version orale de la dernière réponse (/oral seul).
   */
  send(text, channel = 'web', images = [], { mode = null, replay = false } = {}) {
    if (this.status === 'busy' || this.status === 'waiting') {
      this.queue.push({ text, channel, images, opts: { mode, replay } });
      this.emitEvent({ type: 'log', text: `message de ${channel} en file d'attente (${this.queue.length})` });
      return;
    }
    if (!this.proc) this.start();
    const saved = images.map((img) => this.saveImage(img));
    // L'historique garde ton texte tel quel ; le mode ne change que ce qui part à claude.
    // Point de reprise pour « modifier » : le dernier message de l'agent avant celui-ci, ou le début d'une session neuve.
    const resumeAt = this.lastAssistantUuid || (!this.sessionId ? 'start' : null);
    const active = mode && mode.id !== 'text' ? mode : null;
    const voice = replay || active?.id === 'voice';
    this.emitEvent({
      type: 'user', text, channel, ...(saved.length && { images: saved }), ...(voice && { voice: true }),
      ...(active && { mode: { id: active.id, name: active.name } }), ...(replay && { replay: true }), ...(resumeAt && { resumeAt }),
    });
    this.interrupted = false;
    this.setStatus('busy');
    const body = text || (images.length ? 'Décris les images jointes.' : '');
    const prompt = replay ? '/oral' // réécoute : version orale de la dernière réponse
      : active?.command ? `/${active.command} ${body}`.trim() // ex. mode Voix : /oral <message>
        : active?.instruction ? `${active.instruction}\n\n${body}` // consigne ajoutée avant le message
          : text;
    // Avec des images, le message devient une liste de blocs : les images d'abord, puis le texte.
    const content = images.length
      ? [
        ...images.map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } })),
        ...(prompt ? [{ type: 'text', text: prompt }] : []),
      ]
      : prompt;
    this.write({ type: 'user', message: { role: 'user', content } });
  }

  /** Garde une copie de l'image pour l'historique affiché ; renvoie son nom de fichier. */
  saveImage({ mediaType, data }) {
    fs.mkdirSync(this.imageDir, { recursive: true });
    const file = `${Date.now()}-${randomUUID().slice(0, 8)}.${mediaType.split('/')[1].replace('jpeg', 'jpg')}`;
    fs.writeFileSync(path.join(this.imageDir, file), Buffer.from(data, 'base64'));
    return file;
  }

  interrupt() {
    if (!this.proc) return;
    this.interrupted = true; // tour arrêté par l'utilisateur (ne pas enchaîner automatiquement derrière)
    // Une demande en attente bloque le tour : on la refuse en demandant à claude de s'arrêter là.
    for (const requestId of [...this.pending.keys()]) {
      this.respond(requestId, { decision: 'deny', message: "Interrompu par l'utilisateur.", interrupt: true });
    }
    this.write({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } });
  }

  // ---------- Questionnaires et permissions (control_request can_use_tool) ----------

  handleControlRequest(msg) {
    const req = msg.request || {};
    if (req.subtype !== 'can_use_tool') {
      this.write({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: `${req.subtype} non pris en charge par claude-ui` } });
      return;
    }
    // Règles proposées par claude pour « toujours autoriser » (écrites dans .claude/settings.local.json du dossier).
    const suggestions = (req.permission_suggestions || []).filter((s) => s.type === 'addRules' && s.behavior === 'allow');
    const rules = suggestions.flatMap((s) => s.rules.map((r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName)));
    this.pending.set(msg.request_id, { toolName: req.tool_name, input: req.input || {}, suggestions, rules });
    this.emitEvent({
      type: 'ask',
      requestId: msg.request_id,
      toolName: req.tool_name,
      input: req.input || {},
      toolUseId: req.tool_use_id,
      description: req.description,
      blockedPath: req.blocked_path,
      rules,
    });
    this.setStatus('waiting');
  }

  /**
   * Réponse de l'utilisateur à une demande en attente.
   * Questionnaire : { decision: 'answer', answers: { [question]: réponse } } ou { decision: 'deny' }.
   * Plan (ExitPlanMode) : { decision: 'approve_plan', mode: 'auto' | 'acceptEdits' | 'default' } ou { decision: 'deny', message? }.
   * Permission : { decision: 'allow' | 'always' | 'deny', message? }.
   */
  respond(requestId, { decision, answers, message, mode, interrupt = false } = {}) {
    const ask = this.pending.get(requestId);
    if (!ask) return false;
    let response;
    let done;
    if (decision === 'approve_plan' && ask.toolName === 'ExitPlanMode') {
      // Plan approuvé : on sort du mode plan vers le mode choisi, pour le reste de la session (comme le terminal).
      if (!PLAN_EXIT_MODES.includes(mode)) throw new Error(`mode invalide : ${mode}`);
      response = { behavior: 'allow', updatedInput: ask.input, updatedPermissions: [{ type: 'setMode', mode, destination: 'session' }] };
      done = { outcome: 'approved', mode };
    } else if (decision === 'answer' && ask.toolName === 'AskUserQuestion') {
      const clean = Object.fromEntries(Object.entries(answers || {}).map(([q, a]) => [q, String(a)]));
      response = { behavior: 'allow', updatedInput: { ...ask.input, answers: clean } };
      done = { outcome: 'answered', answers: clean };
    } else if (decision === 'allow' || (decision === 'always' && ask.suggestions.length)) {
      response = { behavior: 'allow', updatedInput: ask.input };
      if (decision === 'always') response.updatedPermissions = ask.suggestions;
      done = decision === 'always' ? { outcome: 'always', rules: ask.rules } : { outcome: 'allowed' };
    } else if (decision === 'deny') {
      const text = message?.trim() || ({
        AskUserQuestion: "L'utilisateur a préféré ne pas répondre à ce questionnaire.",
        ExitPlanMode: "L'utilisateur n'approuve pas encore ce plan : reste en mode plan et demande-lui ce qu'il faut changer.",
      }[ask.toolName] ?? "Refusé par l'utilisateur depuis claude-ui.");
      // Remarques sur un plan : on précise à claude qu'il reste en mode plan.
      const toClaude = ask.toolName === 'ExitPlanMode' && message?.trim()
        ? `Plan non approuvé. Reste en mode plan et révise-le selon ces remarques de l'utilisateur : ${message.trim()}`
        : text;
      response = { behavior: 'deny', message: toClaude, ...(interrupt && { interrupt: true }) };
      done = { outcome: 'denied', message: text };
    } else {
      throw new Error(`décision invalide : ${decision}`);
    }
    this.pending.delete(requestId);
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
    this.emitEvent({ type: 'ask_done', requestId, ...done });
    if (!this.pending.size && this.status === 'waiting') this.setStatus('busy');
    return true;
  }

  /** Clôt les demandes en attente sans réponse (claude les a annulées, ou le process s'est arrêté). */
  closePending(outcome, requestId) {
    for (const id of requestId ? [requestId] : [...this.pending.keys()]) {
      if (!this.pending.delete(id)) continue;
      this.emitEvent({ type: 'ask_done', requestId: id, outcome });
    }
    if (!this.pending.size && this.status === 'waiting') this.setStatus('busy');
  }

  handleMessage(msg) {
    switch (msg.type) {
      case 'control_request':
        this.handleControlRequest(msg);
        break;
      case 'control_response':
        // Réponse à l'initialisation : on garde la liste des commandes pour la palette « / ».
        if (msg.response?.request_id === this.initRequestId && Array.isArray(msg.response.response?.commands)) {
          this.commands = msg.response.response.commands.map(({ name, description, argumentHint, aliases, builtin }) => ({
            name, description: description || '', argumentHint: argumentHint || '', aliases: aliases || [], builtin: !!builtin,
          }));
          this.emit('commands');
        }
        break;
      case 'control_cancel_request':
        this.closePending('cancelled', msg.request_id);
        break;
      case 'system':
        if (msg.subtype === 'init' && msg.session_id) {
          this.sessionId = msg.session_id;
          this.emit('session', msg.session_id);
        }
        // Sous-agents lancés en arrière-plan (outil Agent, run_in_background) : leur nombre, pour l'affichage.
        if (msg.subtype === 'background_tasks_changed' && Array.isArray(msg.tasks)) {
          this.background = msg.tasks.length;
          this.emitEvent({ type: 'status', status: this.status, turnStartedAt: this.turnStartedAt, background: this.background });
        }
        break;
      case 'assistant': {
        if (!msg.parent_tool_use_id) this.autonomousTurn();
        // Travail d'un sous-agent (outil Agent) : rattaché à son appel, et jamais point de reprise de la conversation.
        const parent = msg.parent_tool_use_id || undefined;
        for (const block of msg.message?.content || []) {
          if (block.type === 'text' && block.text) this.emitEvent({ type: 'text', text: block.text, uuid: msg.uuid, parent });
          else if (block.type === 'tool_use') this.emitEvent({ type: 'tool_use', id: block.id, name: block.name, input: block.input, uuid: msg.uuid, parent });
        }
        if (msg.uuid && !parent) this.lastAssistantUuid = msg.uuid;
        break;
      }
      case 'user':
        for (const block of Array.isArray(msg.message?.content) ? msg.message.content : []) {
          if (block.type !== 'tool_result') continue;
          const content = Array.isArray(block.content)
            ? block.content.map((c) => c.text ?? `[${c.type}]`).join('\n')
            : String(block.content ?? '');
          this.emitEvent({ type: 'tool_result', toolUseId: block.tool_use_id, content, isError: !!block.is_error, parent: msg.parent_tool_use_id || undefined });
        }
        break;
      case 'result':
        this.emitEvent({
          type: 'result',
          text: msg.result ?? '',
          ...this.turnCost(msg.total_cost_usd),
          durationMs: msg.duration_ms,
          isError: !!msg.is_error,
        });
        this.closePending('cancelled'); // fin de tour : plus rien ne peut attendre de réponse
        this.setStatus('idle');
        if (this.restartPending) this.restartWhenIdle();
        if (this.queue.length) {
          const next = this.queue.shift();
          this.send(next.text, next.channel, next.images, next.opts);
        }
        break;
    }
  }

  /** Coût du tour = écart avec le cumul précédent (si le cumul a baissé, c'est une nouvelle session : il repart de zéro). */
  turnCost(total) {
    if (typeof total !== 'number') return {};
    const turn = total >= this.sessionCost ? total - this.sessionCost : total;
    this.sessionCost = total;
    return { costUsd: turn, sessionCostUsd: total };
  }

  toJSON() {
    return {
      ...this.config, sessionId: this.sessionId, status: this.status, turnStartedAt: this.turnStartedAt || null,
      background: this.background || 0, // sous-agents qui tournent en arrière-plan
      lastEventAt: this.history.at(-1)?.ts || null, // dernière activité (affichée sous le nom de l'agent)
    };
  }
}
