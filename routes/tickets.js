import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { parseKey } from '../lib/tickets.js';
import { ticketThreads } from '../lib/mr-threads.js';

const body = (c) => c.req.json().catch(() => ({}));

// Ce que chaque étape doit produire (repris dans le message envoyé à l'agent quand on la lance ou relance).
export const STEP_GOALS = {
  branch: 'crée ou vérifie la branche du ticket dans chaque dépôt concerné, et déclare-les dans le panneau.',
  essence: 'relis le ticket (description, commentaires, liens), relance le repérage des antécédents (sous-agent panel-scout, en arrière-plan) '
    + 'et réécris le résumé et les specs du panneau ; intègre le repérage avant de me rendre la main pour validation.',
  plan: 'propose un plan d’exécution qui cite les specs couvertes, et renseigne la couverture prévue par dépôt ; attends mon accord.',
  dev: 'implémente ce qui reste à faire, en mettant à jour la couverture des specs au fil de l’eau.',
  mr: 'prépare ou mets à jour les MR de chaque dépôt ; montre-moi leur description avant de les créer.',
  review: 'délègue la review au sous-agent panel-reviewer (outil Agent, run_in_background: false), avec pour seul prompt « Review du ticket <clé> » et rien de ton travail ; '
    + 'puis rends la main avec son compte rendu.',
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

/** Enquête demandée par « Je ne sais pas » (question ou spec). */
const UNKNOWN_BRIEF = 'Enquête avant de me proposer quoi que ce soit : les tickets Jira d’origine et liés, ceux qui ont touché aux mêmes champs ou règles '
  + '(bugs, incidents, retours en arrière), l’historique git des identifiants concernés (git log -S), et le code de tous les endroits qui appliquent la règle. '
  + 'Ne lis jamais de données de production : si un comptage en base serait utile, propose la requête (comptages seulement, sans lire les valeurs). '
  + 'Ajoute au résumé ce que tu as trouvé d’important.';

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
    ticket_set_background: (id, a) => ({ text: brief(tickets.setBackground(id, a)) }),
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
        + 'puis relance la review en la déléguant au sous-agent panel-reviewer (run_in_background: false ; seul prompt : « Review du ticket <clé> »).'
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
    // Décisions préparées dans le panneau (réponses, « je ne sais pas », validations, contestations), envoyées
    // d'un coup : un seul message à l'agent, qui ne se relance donc pas à chaque clic.
    .post('/agents/:id/ticket/decisions', async (c) => {
      const agent = agentOr404(c);
      const { answers = {}, unknownQuestions = [], specs = {} } = await body(c);
      const t = tickets.get(agent.id);
      if (!t) throw new HTTPException(404, { message: 'cette session ne suit pas de ticket' });
      // Tout est vérifié avant d'écrire quoi que ce soit.
      const specIds = new Set(t.specs.map((x) => x.id));
      for (const [id, d] of Object.entries(specs)) {
        if (!specIds.has(id)) throw new HTTPException(404, { message: `spec inconnue : ${id}` });
        if (!['validate', 'contest', 'unknown'].includes(d?.action)) throw new HTTPException(400, { message: `décision inconnue pour ${id}` });
        if (d.action === 'contest' && !String(d.comment || '').trim()) throw new HTTPException(400, { message: `dis ce qui ne va pas dans ${id}` });
      }
      const lines = [];
      const answered = tickets.answerQuestions(agent.id, answers);
      if (answered.length) lines.push('Réponses aux questions ouvertes :', ...answered.map((q) => `- ${q.id} « ${q.text} » : ${q.answer}`));
      const unknownQ = unknownQuestions.map((id) => tickets.questionUnknown(agent.id, id));
      const by = (a) => Object.entries(specs).filter(([, d]) => d.action === a).map(([id, d]) => ({ id, note: String(d.comment || '').trim() }));
      const validated = by('validate');
      for (const v of validated) tickets.upsertSpec(agent.id, { id: v.id, status: 'validated', reason: v.note || undefined }, 'utilisateur');
      if (validated.length) lines.push(`Specs validées : ${validated.map((v) => v.id + (v.note ? ` (commentaire : ${v.note})` : '')).join(', ')}.`);
      const contested = by('contest');
      for (const v of contested) tickets.upsertSpec(agent.id, { id: v.id, status: 'modified', reason: `contestée : ${v.note}` }, 'utilisateur');
      if (contested.length) lines.push('Specs contestées (propose une nouvelle formulation avec spec_upsert, ou explique pourquoi la garder) :', ...contested.map((v) => `- ${v.id} : ${v.note}`));
      const unknownS = by('unknown');
      for (const v of unknownS) tickets.upsertSpec(agent.id, { id: v.id, reason: `à vérifier : je ne sais pas si elle est juste${v.note ? ` (${v.note})` : ''}` }, 'utilisateur');
      if (unknownQ.length || unknownS.length) {
        lines.push('Je ne sais pas :',
          ...unknownQ.map((q) => `- ${q.id} « ${q.text} »`),
          ...unknownS.map((v) => `- ${v.id}${v.note ? ` (${v.note})` : ''}`),
          `${UNKNOWN_BRIEF} Puis, pour chaque question, repose-la (ticket_set_summary, même texte) avec dans \`checked\` ce que tu as trouvé, ta recommandation en premier et dans \`decider\` qui peut trancher, ou retire-la si l'enquête suffit ; `
          + 'pour chaque spec, reformule-la (spec_upsert, reason : ce que tu as trouvé) ou garde-la en expliquant dans reason pourquoi elle tient.');
      }
      if (!lines.length) throw new HTTPException(400, { message: 'rien à envoyer' });
      agent.send(`[ticket] Mes décisions depuis le panneau :\n${lines.join('\n')}\n`
        + 'Mets à jour les specs et le résumé en conséquence et retire les questions tranchées (ticket_set_summary). '
        + 'Si toutes les specs sont validées et toutes les questions tranchées, termine l’étape essence et enchaîne.', 'ticket');
      return c.json(tickets.get(agent.id));
    })
    // « Je ne sais pas » sur une question : l'agent enquête, puis la repose avec ce qu'il a trouvé (ou la tranche).
    .post('/agents/:id/ticket/questions/:q/unknown', (c) => {
      const agent = agentOr404(c);
      const q = tickets.questionUnknown(agent.id, c.req.param('q'));
      agent.send(`[ticket] Je ne sais pas répondre à ${q.id} « ${q.text} ». ${UNKNOWN_BRIEF}`
        + ' Puis repose la question (ticket_set_summary, même texte) avec dans `checked` ce que tu as trouvé, ta recommandation en premier et dans `decider` qui peut trancher ; '
        + 'ou, si l’enquête suffit à trancher, retire-la et mets les specs à jour en expliquant pourquoi.', 'ticket');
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
      } else if (action === 'unknown') {
        tickets.upsertSpec(agent.id, { id, reason: `à vérifier : je ne sais pas si elle est juste${note ? ` (${note})` : ''}` }, 'utilisateur');
        agent.send(`[ticket] Je ne sais pas si ${id} est juste${note ? ` (${note})` : ''}. ${UNKNOWN_BRIEF}`
          + ` Puis reformule ${id} (spec_upsert, avec en reason ce que tu as trouvé) ou garde-la en expliquant dans reason pourquoi elle tient ; `
          + 's’il reste une inconnue que seul quelqu’un d’autre peut lever, pose une question ouverte avec checked et decider.', 'ticket');
      } else {
        throw new HTTPException(400, { message: `action inconnue : ${action}` });
      }
      return c.json(tickets.get(agent.id));
    });
}
