#!/usr/bin/env node
// Serveur MCP (stdio, sans dépendance) qui donne à l'agent d'une session « ticket » ses outils de suivi :
// résumé, étapes, dépôts et MR, specs et leur couverture par dépôt. Chaque appel est transmis à
// claude-ui (POST /api/agents/<agent>/ticket/tool), qui met à jour le panneau de droite.
// Lancé par claude via --mcp-config (voir ticketLaunch dans server.js) avec CLAUDE_UI_AGENT_ID et CLAUDE_UI_PORT.
import readline from 'node:readline';

const AGENT = process.env.CLAUDE_UI_AGENT_ID;
const PORT = process.env.CLAUDE_UI_PORT || '4317';

const STEP = { type: 'string', enum: ['branch', 'essence', 'plan', 'dev', 'mr', 'review'] };
const TOOLS = [
  {
    name: 'ticket_get',
    description: "État actuel du suivi du ticket (résumé, étapes, dépôts, MR, specs et leur couverture). À lire avant de mettre à jour.",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'ticket_set_info',
    description: "Le ticket suivi : clé (PROJ-123), titre et lien. À appeler quand le ticket est choisi (panneau « ticket à choisir »), ou pour compléter le titre et le lien lus dans Jira.",
    inputSchema: {
      type: 'object',
      required: ['key'],
      properties: {
        key: { type: 'string', description: 'Clé Jira, ex. PROJ-123 (un lien Jira est aussi accepté).' },
        title: { type: 'string' },
        url: { type: 'string', description: 'Lien du ticket dans Jira.' },
      },
    },
  },
  {
    name: 'ticket_set_summary',
    description: "Résumé du ticket, en haut du panneau, écrit pour l'utilisateur qui découvre le sujet (voir « Écrire pour l'utilisateur » dans tes consignes). Chaque champ fourni remplace l'ancien.",
    inputSchema: {
      type: 'object',
      properties: {
        context: { type: 'string', description: "Le contexte, en 3 à 6 phrases : comment ça marche aujourd'hui, ce qui pose problème et pour qui, pourquoi on le change maintenant. Les termes du métier et les noms de services sont expliqués." },
        goal: { type: 'string', description: "Ce qu'on veut, en 2 à 4 phrases complètes : ce qui sera différent à la fin, concrètement, du point de vue de l'utilisateur." },
        who: { type: 'string', description: 'Qui est concerné : les utilisateurs (rôles), puis les services touchés, chacun avec une phrase sur son rôle dans le ticket.' },
        out_of_scope: { type: 'string', description: "Ce qui n'est pas demandé, avec pour chaque point la raison ou le ticket qui s'en occupe." },
        open_questions: { type: 'array', items: { type: 'string' }, description: 'Points flous à trancher avec l’utilisateur avant de coder, chacun formulé comme une vraie question, avec les options possibles.' },
      },
    },
  },
  {
    name: 'ticket_set_step',
    description: "Avancement d'une étape du workflow : branch (branches créées), essence (résumé + specs extraits), plan (plan validé), dev, mr (MR créées), review.",
    inputSchema: {
      type: 'object',
      required: ['step', 'status'],
      properties: {
        step: STEP,
        status: { type: 'string', enum: ['todo', 'doing', 'done', 'blocked'] },
        note: { type: 'string', description: 'Une ligne de contexte (ex. ce qui bloque).' },
      },
    },
  },
  {
    name: 'ticket_set_repo',
    description: 'Un dépôt touché par le ticket : chemin, branche, MR (lien, état, CI). Crée le dépôt s’il n’est pas encore listé.',
    inputSchema: {
      type: 'object',
      required: ['repo'],
      properties: {
        repo: { type: 'string', description: 'Nom court du dépôt (ex. edge-monitoring).' },
        path: { type: 'string' },
        branch: { type: 'string' },
        mr_url: { type: 'string' },
        mr_state: { type: 'string', enum: ['draft', 'open', 'merged', 'closed'] },
        ci: { type: 'string', enum: ['pending', 'running', 'success', 'failed'] },
      },
    },
  },
  {
    name: 'spec_upsert',
    description: "Crée une spec (sans id) ou modifie une spec existante. Une spec est un critère vérifiable du fonctionnel attendu. "
      + "Statuts : proposed (à valider), validated (validée par l'utilisateur, seulement s'il l'a dit), modified (changée, à revalider), "
      + "in_progress, done (implémentée), verified (contrôlée en review), dropped (sortie du périmètre). "
      + "Toujours donner `reason` quand le texte change ou que la spec est abandonnée.",
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'S1, S2… ; absent pour créer une spec.' },
        zone: { type: 'string', description: 'Regroupement : API, Front, Données, Droits…' },
        text: { type: 'string', description: 'Le critère, formulé de façon vérifiable, en une ou deux phrases.' },
        status: { type: 'string', enum: ['proposed', 'validated', 'modified', 'in_progress', 'done', 'verified', 'dropped'] },
        reason: { type: 'string' },
        origin: { type: 'string', description: 'D’où vient la spec : « ticket », « décision dans le chat »…' },
      },
    },
  },
  {
    name: 'spec_set_coverage',
    description: "Couverture d'une spec dans un dépôt (case de la matrice specs × dépôts) : todo (à faire), doing, done (implémentée), verified (contrôlée en review), na (ce dépôt n'est pas concerné par cette spec).",
    inputSchema: {
      type: 'object',
      required: ['id', 'repo', 'status'],
      properties: {
        id: { type: 'string' },
        repo: { type: 'string' },
        status: { type: 'string', enum: ['todo', 'doing', 'done', 'verified', 'na'] },
        note: { type: 'string', description: 'Fichier, commit ou test qui en fait la preuve.' },
      },
    },
  },
];

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

async function callTool(name, args) {
  const res = await fetch(`http://127.0.0.1:${PORT}/api/agents/${encodeURIComponent(AGENT)}/ticket/tool`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tool: name, args: args || {} }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { content: [{ type: 'text', text: `Erreur : ${data.error || res.statusText}` }], isError: true };
  return { content: [{ type: 'text', text: data.text || 'ok' }] };
}

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (id === undefined) return; // notifications (initialized…) : rien à répondre
  try {
    if (method === 'initialize') {
      reply(id, {
        protocolVersion: params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'claude-ui-ticket', version: '1.0.0' },
      });
    } else if (method === 'tools/list') reply(id, { tools: TOOLS });
    else if (method === 'tools/call') reply(id, await callTool(params?.name, params?.arguments));
    else if (method === 'ping') reply(id, {});
    else fail(id, -32601, `méthode inconnue : ${method}`);
  } catch (err) {
    reply(id, { content: [{ type: 'text', text: `Erreur : ${err.message}` }], isError: true });
  }
});
