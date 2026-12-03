import fs from 'node:fs';
import path from 'node:path';
import { HTTPException } from 'hono/http-exception';

/**
 * Suivi d'un ticket (session « ticket ») : l'état que l'agent tient à jour avec ses outils (voir
 * mcp/ticket-server.js) et que le panneau de droite affiche. Un fichier par agent : data/<agent>.ticket.json.
 *
 *   key, title, url
 *   steps    : { branch, essence, plan, dev, mr, review } → { status, note, at }
 *   summary  : { context, goal, who, outOfScope, questions: [{ id, text, status: open|answered, answer, answeredAt }] }
 *   repos    : [{ name, path, branch, mr: { url, state, ci } }]
 *   specs    : [{ id, zone, text, status, origin, coverage: { <dépôt>: { status, note } }, history: [] }]
 */
export const STEPS = ['branch', 'essence', 'plan', 'dev', 'mr', 'review'];
export const STEP_STATUSES = ['todo', 'doing', 'waiting', 'done', 'blocked'];
export const SPEC_STATUSES = ['proposed', 'validated', 'modified', 'in_progress', 'done', 'verified', 'dropped'];
export const COVERAGE_STATUSES = ['todo', 'doing', 'done', 'verified', 'na'];
export const MR_STATES = ['draft', 'open', 'merged', 'closed'];
export const CI_STATES = ['pending', 'running', 'success', 'failed'];

/**
 * Clé d'un ticket à partir de « PROJ-123 », d'un lien Jira (…/browse/PROJ-123, …?selectedIssue=PROJ-123)
 * ou de rien : '' si vide (ticket à choisir), undefined si illisible.
 */
export function parseKey(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  const m = s.match(/(?:browse\/|selectedIssue=)([A-Za-z][A-Za-z0-9]+-\d+)/) || s.match(/^([A-Za-z][A-Za-z0-9]+-\d+)$/);
  return m ? m[1].toUpperCase() : undefined;
}

/**
 * Questions ouvertes : l'agent envoie la liste à jour (des textes) ; une question déjà connue garde son id
 * et la réponse de l'utilisateur, une nouvelle reçoit le prochain id (Q1, Q2…), une absente est retirée
 * (l'agent l'a tranchée). Les anciennes listes de simples textes sont reprises telles quelles.
 */
export const normalizeQuestions = (list = []) => list.map((q, i) => (typeof q === 'string' ? { id: `Q${i + 1}`, text: q, status: 'open' } : q));

function mergeQuestions(previous, incoming) {
  const old = normalizeQuestions(previous);
  let next = Math.max(0, ...old.map((q) => Number(q.id.slice(1)) || 0));
  return (Array.isArray(incoming) ? incoming : [incoming])
    .map((q) => {
      // Une question : un texte, ou { question, options: [{ label, description }] } (réponses proposées).
      const body = typeof q === 'string' ? q : q?.question;
      const options = (typeof q === 'object' && Array.isArray(q?.options) ? q.options : [])
        .map((o) => ({ label: String(o?.label ?? '').trim().slice(0, 120), description: String(o?.description ?? '').trim().slice(0, 300) }))
        .filter((o) => o.label).slice(0, 6);
      return { text: String(body ?? '').trim().slice(0, 500), options };
    })
    .filter((q) => q.text)
    .map(({ text: body, options }) => {
      const known = old.find((o) => o.text === body);
      return known ? { ...known, options: options.length ? options : known.options || [] } : { id: `Q${++next}`, text: body, status: 'open', options };
    });
}

const text = (v, max = 2000) => (v == null ? '' : String(v).trim().slice(0, max));
const oneOf = (v, list, what) => {
  if (!list.includes(v)) throw new HTTPException(400, { message: `${what} invalide : ${v} (attendu : ${list.join(', ')})` });
  return v;
};

export class TicketStore {
  constructor({ dataDir, onChange = () => {} }) {
    this.dataDir = dataDir;
    this.onChange = onChange; // (agentId, ticket) : publié aux pages ouvertes
  }

  file(agentId) {
    return path.join(this.dataDir, `${agentId}.ticket.json`);
  }

  get(agentId) {
    try { return JSON.parse(fs.readFileSync(this.file(agentId), 'utf8')); } catch { return null; }
  }

  #require(agentId) {
    const t = this.get(agentId);
    if (!t) throw new HTTPException(404, { message: 'cette session ne suit pas de ticket' });
    return t;
  }

  #save(agentId, t) {
    t.updatedAt = new Date().toISOString();
    fs.writeFileSync(this.file(agentId), JSON.stringify(t, null, 2));
    this.onChange(agentId, t);
    return t;
  }

  /** Fait de la session une session ticket (ou met à jour la clé / le titre). */
  /**
   * Fait de la session une session ticket (ou met à jour la clé / le titre). Sans clé, le ticket est
   * « à choisir » : l'agent propose les tickets assignés à l'utilisateur et enregistre son choix (setInfo).
   */
  enable(agentId, { key, title, url }) {
    // Une clé ou un lien donné mais illisible est refusé ; rien du tout : ticket à choisir.
    const fromKey = parseKey(key);
    const fromUrl = parseKey(url);
    if (fromKey === undefined || (fromUrl === undefined && !fromKey)) {
      throw new HTTPException(400, { message: 'clé de ticket invalide (ex. PROJ-123, ou le lien Jira du ticket)' });
    }
    key = fromKey || fromUrl;
    const t = this.get(agentId) || {
      steps: Object.fromEntries(STEPS.map((s) => [s, { status: 'todo' }])),
      summary: { context: '', goal: '', who: '', outOfScope: '', questions: [] },
      repos: [],
      specs: [],
      createdAt: new Date().toISOString(),
    };
    Object.assign(t, { key: key || t.key || '', title: text(title, 200) || t.title || '', url: text(url, 500) || t.url || '' });
    return this.#save(agentId, t);
  }

  /** Clé, titre et lien du ticket choisi (outil ticket_set_info de l'agent). */
  setInfo(agentId, { key, title, url }) {
    const t = this.#require(agentId);
    const k = parseKey(key) || parseKey(url);
    if (!k) throw new HTTPException(400, { message: `clé de ticket invalide : ${key || '(vide)'}` });
    Object.assign(t, { key: k, title: text(title, 200) || t.title, url: text(url, 500) || t.url });
    return this.#save(agentId, t);
  }

  disable(agentId) {
    fs.rmSync(this.file(agentId), { force: true });
    this.onChange(agentId, null);
  }

  // ---------- Opérations des outils de l'agent ----------

  setSummary(agentId, { context, goal, who, out_of_scope: outOfScope, open_questions: questions }) {
    const t = this.#require(agentId);
    if (context !== undefined) t.summary.context = text(context, 4000);
    if (goal !== undefined) t.summary.goal = text(goal);
    if (who !== undefined) t.summary.who = text(who);
    if (outOfScope !== undefined) t.summary.outOfScope = text(outOfScope);
    if (questions !== undefined) t.summary.questions = mergeQuestions(t.summary.questions, questions);
    return this.#save(agentId, t);
  }

  setStep(agentId, { step, status, note }) {
    const t = this.#require(agentId);
    oneOf(step, STEPS, 'étape');
    t.steps[step] = { status: oneOf(status, STEP_STATUSES, 'statut d’étape'), note: text(note, 300), at: new Date().toISOString() };
    return this.#save(agentId, t);
  }

  setRepo(agentId, { repo, path: repoPath, branch, mr_url: mrUrl, mr_state: mrState, ci, review_pending: reviewPending }) {
    const t = this.#require(agentId);
    const name = text(repo, 100);
    if (!name) throw new HTTPException(400, { message: 'repo requis' });
    let r = t.repos.find((x) => x.name === name);
    if (!r) t.repos.push((r = { name, path: '', branch: '', mr: null }));
    if (repoPath !== undefined) r.path = text(repoPath, 500);
    if (branch !== undefined) r.branch = text(branch, 200);
    if (mrUrl !== undefined || mrState !== undefined || ci !== undefined) {
      r.mr = r.mr || { url: '', state: 'open', ci: '' };
      if (mrUrl !== undefined) r.mr.url = text(mrUrl, 500);
      if (mrState !== undefined) r.mr.state = oneOf(mrState, MR_STATES, 'état de MR');
      if (ci !== undefined) r.mr.ci = ci === '' ? '' : oneOf(ci, CI_STATES, 'état de CI');
    }
    if (reviewPending !== undefined && reviewPending !== null) {
      const n = Number(reviewPending);
      if (!Number.isInteger(n) || n < 0) throw new HTTPException(400, { message: 'review_pending : un entier positif ou nul' });
      r.review = { pending: n, at: new Date().toISOString() };
    }
    return this.#save(agentId, t);
  }

  /** Crée ou modifie une spec. Sans id : nouvelle spec (S1, S2…). Chaque changement est gardé dans son historique. */
  upsertSpec(agentId, { id, zone, text: body, status, reason, origin }, by = 'agent') {
    const t = this.#require(agentId);
    let spec = id ? t.specs.find((s) => s.id === id) : null;
    // Un id inconnu avec un texte : création sous cet id (S7…), s'il est bien formé.
    if (id && !spec && !(text(body) && /^S\d+$/.test(id))) throw new HTTPException(404, { message: `spec inconnue : ${id}` });
    if (status !== undefined) oneOf(status, SPEC_STATUSES, 'statut de spec');
    const at = new Date().toISOString();
    if (!spec) {
      if (!text(body)) throw new HTTPException(400, { message: 'texte de la spec requis' });
      const n = Math.max(0, ...t.specs.map((s) => Number(s.id.slice(1)) || 0)) + 1;
      spec = {
        id: id || `S${n}`, zone: text(zone, 80) || 'Général', text: text(body), status: status || 'proposed',
        origin: text(origin, 200) || 'ticket', coverage: {}, history: [{ at, by, event: 'créée', status: status || 'proposed', reason: text(reason, 500) }],
      };
      t.specs.push(spec);
    } else {
      const entry = { at, by };
      if (body !== undefined && text(body) && text(body) !== spec.text) {
        entry.before = spec.text;
        spec.text = text(body);
        // Une spec déjà validée dont le texte change redevient « modifiée » : à revalider.
        if (status === undefined && ['validated', 'in_progress', 'done', 'verified'].includes(spec.status)) spec.status = 'modified';
      }
      if (zone !== undefined && text(zone)) spec.zone = text(zone, 80);
      if (status !== undefined) spec.status = status;
      entry.status = spec.status;
      if (reason) entry.reason = text(reason, 500);
      spec.history.push(entry);
    }
    return { ticket: this.#save(agentId, t), spec };
  }

  /**
   * Specs que « Tout valider » valide : à valider ou modifiées, sauf celles que l'utilisateur vient de
   * contester (elles attendent la reformulation de l'agent).
   */
  pendingSpecs(t) {
    return t.specs.filter((s) => {
      if (s.status !== 'proposed' && s.status !== 'modified') return false;
      const last = s.history.at(-1);
      return !(last?.by === 'utilisateur' && String(last.reason || '').startsWith('contestée'));
    });
  }

  /** Réponses de l'utilisateur aux questions ouvertes ({ Q1: 'réponse', … }) ; renvoie les questions répondues. */
  answerQuestions(agentId, answers = {}) {
    const t = this.#require(agentId);
    t.summary.questions = normalizeQuestions(t.summary.questions);
    const answered = [];
    for (const q of t.summary.questions) {
      const answer = text(answers[q.id], 2000);
      if (!answer) continue;
      Object.assign(q, { status: 'answered', answer, answeredAt: new Date().toISOString() });
      answered.push(q);
    }
    if (answered.length) this.#save(agentId, t);
    return answered;
  }

  /** Valide d'un coup les specs en attente ; renvoie leurs ids. */
  validateAll(agentId) {
    const t = this.#require(agentId);
    const ids = this.pendingSpecs(t).map((s) => s.id);
    for (const id of ids) this.upsertSpec(agentId, { id, status: 'validated' }, 'utilisateur');
    return ids;
  }

  setCoverage(agentId, { id, repo, status, note, cells }) {
    const t = this.#require(agentId);
    // Plusieurs cases d'un coup : toutes vérifiées avant d'en écrire une, un seul enregistrement.
    const list = Array.isArray(cells) && cells.length ? cells : [{ id, repo, status, note }];
    const updates = list.map((c) => {
      const spec = t.specs.find((s) => s.id === c.id);
      if (!spec) throw new HTTPException(404, { message: `spec inconnue : ${c.id}` });
      const name = text(c.repo, 100);
      if (!name) throw new HTTPException(400, { message: 'repo requis' });
      return { spec, name, cell: { status: oneOf(c.status, COVERAGE_STATUSES, 'statut de couverture'), note: text(c.note, 300), at: new Date().toISOString() } };
    });
    for (const { spec, name, cell } of updates) {
      if (!t.repos.some((r) => r.name === name)) t.repos.push({ name, path: '', branch: '', mr: null });
      spec.coverage[name] = cell;
    }
    return this.#save(agentId, t);
  }

}
