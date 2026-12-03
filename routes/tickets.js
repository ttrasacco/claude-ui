import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { parseKey } from '../lib/tickets.js';
import { ticketThreads } from '../lib/mr-threads.js';

const body = (c) => c.req.json().catch(() => ({}));

// Ce que chaque étape doit produire (repris dans le message envoyé à l'agent quand on la lance ou relance).
export const STEP_GOALS = {
  branch: 'crée ou vérifie la branche du ticket dans chaque dépôt concerné, et déclare-les dans le panneau.',
  essence: 'relis le ticket (description, commentaires, liens) et réécris le résumé et les specs du panneau.',
  plan: 'propose un plan d’exécution qui cite les specs couvertes, et renseigne la couverture prévue par dépôt ; attends mon accord.',
  dev: 'implémente ce qui reste à faire, en mettant à jour la couverture des specs au fil de l’eau.',
  mr: 'prépare ou mets à jour les MR de chaque dépôt ; montre-moi leur description avant de les créer.',
  review: 'contrôle le ticket dans son ensemble : chaque spec sur l’ensemble des dépôts, les contrats entre dépôts et l’ordre de déploiement. '
    + 'Ce qui demande une action ou une décision : un fil à résoudre par sujet sur la MR concernée ; ce qui ne demande rien (synthèse, information, '
    + 'problème préexistant hors périmètre) : un simple commentaire. S’il y a des fils à résoudre, passe review à waiting, sinon à done.',
};

/**
 * Routes du suivi de ticket (voir lib/tickets.js) :
 * - GET / POST / DELETE /api/agents/:id/ticket : lire, activer (clé, titre, lien), arrêter le suivi ;
 * - POST /api/agents/:id/ticket/tool : appels des outils de l'agent (mcp/ticket-server.js) ;
 * - POST /api/agents/:id/ticket/specs/:spec : l'utilisateur valide ou conteste une spec depuis le panneau.
 */
/** Premier message à l'agent d'une session ticket : choisir le ticket, ou commencer par branch et essence. */
function kickoffMessage(ticket, kickoff) {
  if (!ticket.key) {
    // Ticket à choisir : l'agent propose ceux qui sont assignés à l'utilisateur (voir les consignes du mode ticket).
    return '[ticket] Choisis avec moi le ticket à suivre : propose-moi les tickets Jira qui me sont assignés et pas terminés, '
      + 'enregistre mon choix avec ticket_set_info'
      + (kickoff ? ', puis enchaîne sur les étapes branch et essence.' : ', puis attends mes instructions.');
  }
  if (!kickoff) return null;
  return `[ticket] Cette session suit maintenant le ticket ${ticket.key}${ticket.url ? ` (${ticket.url})` : ''}. `
    + 'Commence par les étapes branch et essence : lis le ticket, crée les branches, puis remplis le panneau (résumé, specs, dépôts).';
}

export function ticketRoutes({ manager, tickets, jira }) {
  const agentOr404 = (c) => {
    const agent = manager.get(c.req.param('id'));
    if (!agent) throw new HTTPException(404, { message: 'agent inconnu' });
    return agent;
  };

  // Réponse textuelle courte renvoyée à l'agent après chaque outil (il peut relire l'état avec ticket_get).
  const brief = (t) => {
    const count = (st) => t.specs.filter((s) => s.status === st).length;
    const steps = Object.entries(t.steps).map(([k, v]) => `${k}:${v.status}`).join(' ');
    return `ok · étapes ${steps} · specs ${t.specs.length} (${count('validated')} validées, ${count('proposed')} à valider) · dépôts ${t.repos.map((r) => r.name).join(', ') || 'aucun'}`;
  };

  const tools = {
    ticket_get: (id) => ({ text: JSON.stringify(tickets.get(id), null, 1) }),
    ticket_set_info: (id, a) => ({ text: brief(tickets.setInfo(id, a)) }),
    ticket_set_summary: (id, a) => ({ text: brief(tickets.setSummary(id, a)) }),
    ticket_set_step: (id, a) => ({ text: brief(tickets.setStep(id, a)) }),
    ticket_set_repo: (id, a) => ({ text: brief(tickets.setRepo(id, a)) }),
    spec_upsert: (id, a) => {
      const { ticket, spec } = tickets.upsertSpec(id, a);
      return { text: `${spec.id} (${spec.status}) · ${brief(ticket)}` };
    },
    spec_set_coverage: (id, a) => ({ text: brief(tickets.setCoverage(id, a)) }),
  };

  return new Hono()
    // Tickets Jira assignés à l'utilisateur (champ « Commencer un ticket ») ; ?refresh=1 force une nouvelle recherche.
    .get('/jira/assigned', (c) => c.json(jira.refresh({ force: c.req.query('refresh') === '1' })))
    // Commencer un ticket : une nouvelle session qui le suit (ou celle qui le suit déjà), et qui commence par branch et essence.
    .post('/tickets/start', async (c) => {
      const { key, title, url } = await body(c);
      const k = parseKey(String(key || '').trim()) || parseKey(String(url || '').trim());
      if (!k) throw new HTTPException(400, { message: 'clé ou lien de ticket non reconnu (ex. PROJ-123, ou https://…/browse/PROJ-123)' });
      const existing = manager.list().find((a) => a.ticket?.key === k);
      if (existing) return c.json({ agentId: existing.id, existing: true });
      let ticket;
      // Mode auto, comme dans le terminal : l'agent enchaîne lectures, commandes et modifications sans demander à chaque fois.
      const agent = manager.create({ name: k, permissionMode: 'auto' }, {
        beforeStart: (a) => { ticket = tickets.enable(a.id, { key: k, title, url: url || (String(key).startsWith('http') ? key : undefined) }); },
      });
      agent.send(kickoffMessage(ticket, true), 'ticket');
      return c.json({ agentId: agent.id, ticket });
    })
    .get('/agents/:id/ticket', (c) => c.json(tickets.get(agentOr404(c).id)))
    .post('/agents/:id/ticket', async (c) => {
      const agent = agentOr404(c);
      const { key, title, url, kickoff } = await body(c);
      const wasTicket = !!tickets.get(agent.id);
      const ticket = tickets.enable(agent.id, { key, title, url });
      // Les outils et les consignes du suivi sont donnés au lancement de claude : on le relance (même session).
      if (!wasTicket) agent.restartWhenIdle();
      const msg = kickoffMessage(ticket, kickoff);
      if (msg) agent.send(msg, 'ticket');
      return c.json(ticket);
    })
    .delete('/agents/:id/ticket', (c) => {
      const agent = agentOr404(c);
      tickets.disable(agent.id);
      agent.restartWhenIdle();
      return c.json({ ok: true });
    })
    // Fils à résoudre de chaque MR du ticket, lus dans GitLab (glab) : { dépôt: { open, resolved } | { error } }.
    .get('/agents/:id/ticket/threads', async (c) => c.json(await ticketThreads(tickets.get(agentOr404(c).id))))
    .post('/agents/:id/ticket/tool', async (c) => {
      const agent = agentOr404(c);
      const { tool, args } = await body(c);
      if (!tools[tool]) throw new HTTPException(400, { message: `outil inconnu : ${tool}` });
      return c.json(tools[tool](agent.id, args || {}));
    })
    // Lancer ou relancer une étape depuis le panneau (comme un job de pipeline).
    .post('/agents/:id/ticket/steps/:step', async (c) => {
      const agent = agentOr404(c);
      const step = c.req.param('step');
      const { instruction } = await body(c);
      const t = tickets.get(agent.id);
      if (!t) throw new HTTPException(404, { message: 'cette session ne suit pas de ticket' });
      if (!STEP_GOALS[step]) throw new HTTPException(400, { message: `étape inconnue : ${step}` });
      const again = t.steps[step]?.status !== 'todo';
      tickets.setStep(agent.id, { step, status: 'doing', note: again ? 'relancée depuis le panneau' : 'lancée depuis le panneau' });
      const note = String(instruction || '').trim();
      agent.send(`[ticket] ${again ? 'Relance' : 'Lance'} l'étape ${step} : ${STEP_GOALS[step]}${note ? ` Consigne de l'utilisateur : ${note}` : ''}`, 'ticket');
      return c.json(tickets.get(agent.id));
    })
    // « Développer les retours de la review » : comme relancer le job dev d'une pipeline, puis la review.
    // L'utilisateur a répondu aux fils de review dans les MR ; l'agent corrige ce qu'il a validé.
    .post('/agents/:id/ticket/review/apply', async (c) => {
      const agent = agentOr404(c);
      const { instruction } = await body(c);
      if (!tickets.get(agent.id)) throw new HTTPException(404, { message: 'cette session ne suit pas de ticket' });
      tickets.setStep(agent.id, { step: 'dev', status: 'doing', note: 'corrections des retours de review' });
      tickets.setStep(agent.id, { step: 'review', status: 'todo', note: 'à relancer après les corrections' });
      const note = String(instruction || '').trim();
      agent.send('[ticket] Développe les retours de la review. Dans chaque MR, relis les fils de discussion de la review et les réponses que j’y ai faites. '
        + 'Corrige les points que j’ai validés ; pour ceux que j’ai refusés ou discutés, réponds dans le fil sans corriger. '
        + 'Pousse les corrections, résous les fils traités, mets à jour la couverture des specs, passe dev à done, '
        + 'puis relance la review (ce qui a changé et les fils encore ouverts) et mets-la à jour comme d’habitude.'
        + (note ? ` Consigne de l'utilisateur : ${note}` : ''), 'ticket');
      return c.json(tickets.get(agent.id));
    })
    // Réponses aux questions ouvertes, envoyées d'un coup à l'agent.
    .post('/agents/:id/ticket/questions/answer', async (c) => {
      const agent = agentOr404(c);
      const { answers } = await body(c);
      const answered = tickets.answerQuestions(agent.id, answers || {});
      if (!answered.length) throw new HTTPException(400, { message: 'aucune réponse à envoyer' });
      agent.send(`[ticket] Réponses de l'utilisateur aux questions ouvertes :\n${answered.map((q) => `- ${q.id} « ${q.text} » : ${q.answer}`).join('\n')}\n`
        + 'Mets à jour les specs et le résumé en conséquence, puis retire de la liste les questions tranchées (ticket_set_summary).', 'ticket');
      return c.json(tickets.get(agent.id));
    })
    // « Tout valider » : les specs en attente d'un coup, un seul message à l'agent.
    .post('/agents/:id/ticket/specs/validate-all', (c) => {
      const agent = agentOr404(c);
      const ids = tickets.validateAll(agent.id);
      if (!ids.length) throw new HTTPException(409, { message: 'aucune spec à valider' });
      agent.send(`[ticket] L'utilisateur a validé les specs ${ids.join(', ')}.`, 'ticket');
      return c.json(tickets.get(agent.id));
    })
    .post('/agents/:id/ticket/specs/:spec', async (c) => {
      const agent = agentOr404(c);
      const id = c.req.param('spec');
      const { action, comment } = await body(c);
      const note = String(comment || '').trim();
      if (action === 'validate') {
        tickets.upsertSpec(agent.id, { id, status: 'validated', reason: note || undefined }, 'utilisateur');
        agent.send(`[ticket] ${id} validée par l'utilisateur.${note ? ` Commentaire : ${note}` : ''}`, 'ticket');
      } else if (action === 'contest') {
        if (!note) throw new HTTPException(400, { message: 'dis ce qui ne va pas dans cette spec' });
        tickets.upsertSpec(agent.id, { id, status: 'modified', reason: `contestée : ${note}` }, 'utilisateur');
        agent.send(`[ticket] ${id} contestée par l'utilisateur : ${note}. Propose une nouvelle formulation (spec_upsert) ou explique pourquoi la garder.`, 'ticket');
      } else {
        throw new HTTPException(400, { message: `action inconnue : ${action}` });
      }
      return c.json(tickets.get(agent.id));
    });
}
