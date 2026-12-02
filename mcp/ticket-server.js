#!/usr/bin/env node
// Serveur MCP (stdio, sans dépendance) qui donne à l'agent d'une session « ticket » ses outils de suivi :
// résumé, étapes, dépôts et MR, specs et leur couverture par dépôt. Chaque appel est transmis à
// claude-ui (POST /api/agents/<agent>/ticket/tool), qui met à jour le panneau de droite.
// Lancé par claude via --mcp-config (voir ticketLaunch dans server.js) avec CLAUDE_UI_AGENT_ID et CLAUDE_UI_PORT.
import readline from 'node:readline';
import { TOOLS } from './ticket-tools.js';

const AGENT = process.env.CLAUDE_UI_AGENT_ID;
const PORT = process.env.CLAUDE_UI_PORT || '4317';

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
