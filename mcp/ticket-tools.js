// Définition des outils du panneau ticket (noms, descriptions, paramètres), partagée par le serveur MCP
// (mcp/ticket-server.js) et par server.js, qui en tire une empreinte : elle entre dans le nom du serveur
// d'outils, pour qu'une session reprise voie les nouvelles descriptions quand elles changent.
const STEP = { type: 'string', enum: ['branch', 'essence', 'plan', 'dev', 'mr', 'review'] };
export const TOOLS = [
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
        open_questions: {
          type: 'array',
          description: "La liste à jour des points flous à trancher avec l'utilisateur. Chaque question : une vraie question, et 2 à 4 réponses proposées (ta recommandation en premier, avec « (recommandé) » dans son libellé). L'utilisateur choisit une proposition ou répond librement depuis le panneau ; une question reprise à l'identique garde sa réponse, une question absente de la liste est retirée (une fois tranchée).",
          items: {
            type: 'object',
            required: ['question'],
            properties: {
              question: { type: 'string' },
              options: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['label'],
                  properties: {
                    label: { type: 'string', description: 'La réponse, en quelques mots.' },
                    description: { type: 'string', description: 'Ce que ce choix implique, en une phrase.' },
                  },
                },
              },
            },
          },
        },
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
        status: {
          type: 'string',
          enum: ['todo', 'doing', 'waiting', 'done', 'blocked'],
          description: "doing : tu travailles dessus. waiting : tu t'arrêtes mais l'étape n'est pas finie, il faut une action de l'utilisateur "
            + '(valider, répondre, traiter des retours de review) : dis laquelle dans note. done : terminée. blocked : impossible d’avancer (échec, accès manquant).',
        },
        note: { type: 'string', description: "Une ligne pour l'utilisateur : ce qu'on attend de lui (waiting), ce qui bloque (blocked), ou le résultat." },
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
        review_pending: {
          type: 'integer', minimum: 0,
          description: 'Retours de review encore à traiter sur cette MR (fils ouverts) : à donner après la review, puis à chaque retour traité ; 0 quand il n’en reste plus.',
        },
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
    description: "Couverture d'une spec dans un dépôt (case de la matrice specs × dépôts, que l'utilisateur voit avancer en direct) : "
      + "todo (à faire), doing (tu travailles dessus maintenant), done (implémentée), verified (contrôlée en review), na (dépôt non concerné). "
      + 'Une case (id, repo, status) ou plusieurs d’un coup (cells).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        repo: { type: 'string' },
        status: { type: 'string', enum: ['todo', 'doing', 'done', 'verified', 'na'] },
        note: { type: 'string', description: 'Fichier, commit ou test qui en fait la preuve.' },
        cells: {
          type: 'array',
          description: 'Plusieurs cases à la fois (ex. finir une case et commencer la suivante).',
          items: {
            type: 'object',
            required: ['id', 'repo', 'status'],
            properties: {
              id: { type: 'string' },
              repo: { type: 'string' },
              status: { type: 'string', enum: ['todo', 'doing', 'done', 'verified', 'na'] },
              note: { type: 'string' },
            },
          },
        },
      },
    },
  },
];

