import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Agent } from './agent.js';
import { expandHome } from './config.js';
import { withDefaults } from './plugins.js';
import { projectDir } from './sessions.js';

// Réglages passés en arguments à `claude` (voir Agent.start).
const LAUNCH_FIELDS = ['model', 'permissionMode', 'systemPrompt', 'allowedTools', 'cwd'];

/** Registre des agents : création, persistance, branchement des channels et mods. */
export class AgentManager extends EventEmitter {
  constructor({ dataDir, defaultCwd, channels, mods }) {
    super();
    this.defaultCwd = defaultCwd;
    this.dataDir = dataDir;
    this.registryFile = path.join(dataDir, 'agents.json');
    this.channels = channels;
    this.mods = mods;
    this.agents = new Map();
    this.attached = new Map(); // agentId -> instances de plugins
    fs.mkdirSync(dataDir, { recursive: true });
  }

  restore() {
    if (!fs.existsSync(this.registryFile)) return;
    for (const config of JSON.parse(fs.readFileSync(this.registryFile, 'utf8'))) this.register(new Agent(config, this));
  }

  save() {
    fs.writeFileSync(this.registryFile, JSON.stringify([...this.agents.values()].map((a) => a.toJSON()), null, 2));
  }

  /** Informations ajoutées à chaque agent de la liste (branché par server.js, ex. le ticket suivi). */
  agentInfo = () => ({});

  list() {
    return [...this.agents.values()].map((a) => ({ ...a.toJSON(), ...this.agentInfo(a) }));
  }

  get(id) {
    return this.agents.get(id);
  }

  defaultName() {
    const names = new Set([...this.agents.values()].map((a) => a.name));
    let n = 1;
    while (names.has(`agent-${n}`)) n++;
    return `agent-${n}`;
  }

  /** Crée et démarre un agent ; `beforeStart(agent)` prépare ce qui doit exister à son lancement (ex. le suivi d'un ticket). */
  create(config, { beforeStart } = {}) {
    const agent = new Agent({
      channels: [],
      mods: [],
      ...config,
      name: config.name?.trim() || this.defaultName(),
      cwd: expandHome(config.cwd?.trim() || this.defaultCwd),
    }, this);
    this.register(agent);
    beforeStart?.(agent);
    this.save();
    if (agent.sessionId) {
      agent.emitEvent({ type: 'log', text: `Reprise de la session Claude Code ${agent.sessionId} (--resume). L'historique précédent n'est pas affiché ici, mais l'agent le connaît.` });
    }
    agent.start();
    return agent;
  }

  /**
   * Ajouts au lancement de chaque agent : { systemPrompt, allowedTools, mcpConfig } (branché par server.js,
   * ex. pour une session ticket). Par défaut, rien.
   */
  launchExtras = () => ({});

  register(agent) {
    this.agents.set(agent.id, agent);
    agent.launchExtras = () => this.launchExtras(agent);
    agent.on('event', (evt) => {
      for (const p of this.attached.get(agent.id) || []) {
        try { p.instance.onEvent?.(evt); }
        catch (err) { console.error(`[${p.kind}:${p.name}] ${err.message}`); }
      }
      this.emit('event', evt);
    });
    agent.on('session', () => this.save());
    this.attachPlugins(agent);
  }

  attachPlugins(agent) {
    for (const p of this.attached.get(agent.id) || []) p.instance.stop?.();
    const instances = [];
    const ctx = { send: (text, channel) => agent.send(text, channel) };
    for (const [kind, registry] of [['channel', this.channels], ['mod', this.mods]]) {
      for (const spec of agent.config[`${kind}s`] || []) {
        const plugin = registry[spec.type];
        if (!plugin) { console.warn(`[${agent.name}] ${kind} inconnu : ${spec.type}`); continue; }
        try {
          const instance = plugin.create(withDefaults(plugin, spec.options), agent, ctx) || {};
          instances.push({ kind, name: spec.type, instance });
        } catch (err) {
          console.error(`[${agent.name}] ${kind} ${spec.type} : ${err.message}`);
        }
      }
    }
    this.attached.set(agent.id, instances);
  }

  update(id, patch) {
    const agent = this.agents.get(id);
    const before = LAUNCH_FIELDS.map((k) => agent.config[k]);
    const oldName = agent.config.name;
    Object.assign(agent.config, patch, { id });
    agent.config.name = agent.config.name?.trim() || this.defaultName();
    if (agent.config.name !== oldName) this.renameSession(agent);
    agent.config.cwd = expandHome(agent.config.cwd?.trim() || this.defaultCwd);
    this.attachPlugins(agent);
    this.save();
    // Ces réglages sont passés à `claude` au lancement : le process en cours doit redémarrer pour les prendre.
    // Vide, absent ou null : même valeur (le formulaire envoie '' là où une session rapide n'avait rien).
    const same = (a, b) => (a ?? '') === (b ?? '');
    const changed = LAUNCH_FIELDS.filter((k, i) => !same(agent.config[k], before[i]) && k !== 'permissionMode');
    // Le mode de permissions, lui, est pris à chaud par claude, sans redémarrer (même en plein travail) : appliqué dès
    // qu'il diffère de celui du process, y compris quand d'autres réglages changent en même temps (ceux-là
    // attendent que l'agent ait fini pour redémarrer).
    if (!same(agent.config.permissionMode, agent.appliedMode)) agent.setPermissionMode();
    if (changed.length) agent.restartWhenIdle();
    return agent;
  }

  /**
   * Reporte le nom de l'agent sur sa session Claude Code, comme /rename dans le terminal :
   * il apparaît alors dans /resume et dans « Reprendre une session existante ».
   */
  renameSession(agent) {
    if (!agent.sessionId) return;
    const file = path.join(projectDir(agent.config.cwd), `${agent.sessionId}.jsonl`);
    if (!fs.existsSync(file)) return;
    try {
      fs.appendFileSync(file, `${JSON.stringify({ type: 'custom-title', customTitle: agent.config.name, sessionId: agent.sessionId })}\n`);
    } catch (err) {
      console.warn(`[agents] nom de session non mis à jour : ${err.message}`);
    }
  }

  remove(id) {
    const agent = this.agents.get(id);
    if (!agent) return;
    agent.stop();
    for (const p of this.attached.get(id) || []) p.instance.stop?.();
    this.attached.delete(id);
    this.agents.delete(id);
    fs.rmSync(agent.historyFile, { force: true });
    fs.rmSync(path.join(this.dataDir, `${agent.id}.ticket.json`), { force: true }); // suivi de ticket éventuel
    // Parties du fil retirées par « modifier » (archivées à côté de l'historique).
    for (const f of fs.readdirSync(this.dataDir)) if (f.startsWith(`${agent.id}.rewound-`)) fs.rmSync(path.join(this.dataDir, f), { force: true });
    fs.rmSync(agent.imageDir, { recursive: true, force: true });
    this.save();
  }

  shutdown() {
    for (const agent of this.agents.values()) agent.stop();
  }
}
