import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLAUDE_BIN = process.env.CLAUDE_BIN || 'claude';
const STALE_MS = 5 * 60 * 1000; // au-delà, la liste est rafraîchie en arrière-plan
const TIMEOUT_MS = 90 * 1000;

const PROMPT = 'Avec l\'outil searchJiraIssuesUsingJql de Jira (JQL : assignee = currentUser() AND statusCategory != Done '
  + 'ORDER BY updated DESC ; 30 résultats au plus ; champs summary, status, updated), réponds UNIQUEMENT par un tableau JSON '
  + '[{"key", "title", "status", "url"}] (url : lien /browse/ du ticket), sans aucun texte autour. '
  + 'Si Jira n\'est pas accessible, réponds {"error": "<raison en une phrase>"}.';
const TOOLS = ['mcp__claude_ai_Atlassian_MCP__searchJiraIssuesUsingJql', 'mcp__claude_ai_Atlassian_MCP__getAccessibleAtlassianResources'];

/**
 * Les tickets Jira assignés à l'utilisateur et pas terminés, pour le champ « Commencer un ticket ».
 * Pas d'accès Jira dans claude-ui : un appel claude court (haiku, connecteur Atlassian de l'utilisateur) les liste.
 * La liste est gardée (data/jira-assigned.json), servie aussitôt, et rafraîchie en arrière-plan quand elle date.
 */
export class JiraAssigned {
  constructor({ dataDir, onChange }) {
    this.file = path.join(dataDir, 'jira-assigned.json');
    this.onChange = onChange;
    this.loading = null;
    try { this.state = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.state = { items: [], at: 0 }; }
  }

  get() {
    return { items: this.state.items || [], at: this.state.at || 0, error: this.state.error || null, loading: !!this.loading };
  }

  /** Rafraîchit si la liste date (ou si `force`) ; renvoie tout de suite l'état courant. */
  refresh({ force = false } = {}) {
    if (!this.loading && (force || Date.now() - (this.state.at || 0) > STALE_MS)) {
      this.loading = this.fetch()
        .then((items) => { this.state = { items, at: Date.now() }; })
        .catch((err) => { this.state = { ...this.state, error: err.message }; })
        .finally(() => {
          this.loading = null;
          try { fs.writeFileSync(this.file, JSON.stringify(this.state, null, 1)); } catch {}
          this.onChange?.(this.get());
        });
      this.onChange?.(this.get());
    }
    return this.get();
  }

  fetch() {
    return new Promise((resolve, reject) => {
      const args = ['-p', PROMPT, '--model', 'haiku', '--output-format', 'json', '--allowedTools', TOOLS.join(',')];
      const proc = spawn(CLAUDE_BIN, args, { cwd: os.homedir(), env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      proc.stdout.on('data', (d) => { out += d; });
      proc.stderr.on('data', (d) => { err += d; });
      const timer = setTimeout(() => proc.kill(), TIMEOUT_MS);
      proc.on('error', (e) => { clearTimeout(timer); reject(e); });
      proc.on('close', (code) => {
        clearTimeout(timer);
        try {
          if (code !== 0) throw new Error(err.trim().split('\n').pop() || `claude s'est arrêté (code ${code})`);
          resolve(parse(JSON.parse(out).result));
        } catch (e) {
          reject(new Error(`liste des tickets Jira indisponible : ${e.message}`));
        }
      });
    });
  }
}

function parse(text) {
  const raw = String(text || '');
  const json = raw.slice(Math.min(...['[', '{'].map((c) => raw.indexOf(c)).filter((i) => i >= 0)));
  const data = JSON.parse(json.slice(0, Math.max(json.lastIndexOf(']'), json.lastIndexOf('}')) + 1));
  if (!Array.isArray(data)) throw new Error(data?.error || 'réponse inattendue');
  return data
    .filter((t) => t && /^[A-Z][A-Z0-9]+-\d+$/.test(t.key))
    .map((t) => ({ key: t.key, title: String(t.title || ''), status: String(t.status || ''), url: String(t.url || '') }));
}
