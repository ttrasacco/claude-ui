import { api } from './api.js';
import { fillMarkdown } from './markdown.js';

// ---------- Demandes de l'agent : questionnaires (AskUserQuestion) et permissions d'outil ----------
// L'agent attend la réponse : rien ne se passe côté claude tant que la carte n'est pas validée.

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

/** Carte interactive pour un événement `ask`. */
export function renderAsk(evt) {
  const card = el('div', 'ask');
  card.dataset.requestId = evt.requestId;
  const body = el('div', 'ask-body');
  const actions = el('div', 'ask-actions');
  const error = el('span', 'ask-error');
  card.append(body, actions);

  const submit = async (payload) => {
    card.classList.add('sending');
    error.textContent = '';
    try {
      await api('POST', `/api/agents/${evt.agentId}/asks/${encodeURIComponent(evt.requestId)}`, payload);
      // La carte passe à l'état « répondu » à la réception de l'événement ask_done.
    } catch (err) {
      card.classList.remove('sending');
      error.textContent = err.message;
    }
  };

  if (evt.toolName === 'AskUserQuestion') buildQuestions(body, actions, evt.input, submit);
  else if (evt.toolName === 'ExitPlanMode') { card.classList.add('plan'); buildPlan(body, actions, evt.input, submit); }
  else buildPermission(body, actions, evt, submit);
  actions.append(error);
  return card;
}

/** Fige la carte une fois la demande close (réponse envoyée, annulée, agent arrêté). */
export function markAskDone(evt) {
  const card = document.querySelector(`#log .ask[data-request-id="${CSS.escape(evt.requestId)}"]`);
  if (!card) return;
  card.classList.remove('sending');
  card.classList.add('done', evt.outcome);
  card.querySelector('.ask-body').inert = true;
  card.querySelector('.ask-actions').remove();
  const out = el('div', 'ask-outcome');
  switch (evt.outcome) {
    case 'answered':
      out.textContent = '✓ Réponses envoyées';
      for (const [q, a] of Object.entries(evt.answers || {})) {
        const line = el('div', 'ask-answer');
        line.append(el('span', 'q', q), el('b', null, a));
        out.append(line);
      }
      break;
    case 'approved': out.textContent = `✓ Plan approuvé · la suite en ${PLAN_MODES.find((m) => m.mode === evt.mode)?.label || evt.mode}`; break;
    case 'allowed': out.textContent = '✓ Autorisé cette fois'; break;
    case 'always': out.textContent = `✓ Toujours autorisé : ${(evt.rules || []).join(', ')}`; break;
    case 'denied':
      out.textContent = card.classList.contains('plan')
        ? `✕ Plan non approuvé${evt.message && !evt.message.startsWith("L'utilisateur n'approuve") ? ` : ${evt.message}` : ''}`
        : `✕ Refusé${evt.message ? ` : ${evt.message}` : ''}`;
      break;
    case 'cancelled': out.textContent = "Annulé par l'agent"; break;
    default: out.textContent = 'Sans réponse : agent arrêté entre-temps';
  }
  card.append(out);
}

// ---------- Plan proposé (ExitPlanMode) ----------
// Comme dans le terminal : le plan, puis l'approuver en choisissant le mode de la suite, ou continuer à planifier.

const PLAN_MODES = [
  { mode: 'auto', label: 'mode auto', button: 'Approuver · mode auto', hint: "L'agent décide seul de ce qui est sans risque, comme dans le terminal" },
  { mode: 'acceptEdits', label: 'éditions auto', button: 'Approuver · éditions auto', hint: 'Les modifications de fichiers passent sans demande, le reste demande' },
  { mode: 'default', label: 'tout demander', button: 'Approuver · tout demander', hint: 'Chaque modification ou commande non autorisée passe par une demande' },
];

function buildPlan(body, actions, input, submit) {
  body.append(el('div', 'ask-head', '📋 Plan proposé'));
  const plan = el('div', 'ask-plan');
  fillMarkdown(plan, input.plan || '(plan vide)');
  body.append(plan);

  PLAN_MODES.forEach(({ mode, button, hint }, i) => {
    const b = el('button', i === 0 ? 'primary' : null, button);
    b.type = 'button';
    b.title = hint;
    b.onclick = () => submit({ decision: 'approve_plan', mode });
    actions.append(b);
  });

  const feedback = el('input', 'ask-reason');
  feedback.placeholder = 'Ce qu’il faut changer (optionnel)';
  feedback.autocomplete = 'off';
  const keep = el('button', null, 'Continuer à planifier');
  keep.type = 'button';
  keep.onclick = () => submit({ decision: 'deny', message: feedback.value });
  feedback.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); keep.click(); } };
  actions.append(feedback, keep);
}

// ---------- Questionnaire ----------

function buildQuestions(body, actions, input, submit) {
  const questions = input.questions || [];
  // Par question : labels choisis, et texte libre « Autre » (null = non choisi).
  const picked = questions.map(() => new Set());
  const other = questions.map(() => null);

  body.append(el('div', 'ask-head', questions.length > 1 ? `❓ ${questions.length} questions de l'agent` : "❓ Question de l'agent"));

  const tabs = el('div', 'ask-tabs');
  tabs.setAttribute('role', 'tablist');
  if (questions.length > 1) body.append(tabs);

  const answered = (i) => picked[i].size > 0 || !!other[i]?.trim();
  const send = el('button', 'primary', 'Envoyer');
  send.type = 'button';
  const skip = el('button', null, 'Ne pas répondre');
  skip.type = 'button';

  const panels = questions.map((q, i) => {
    const panel = el('div', 'ask-panel');
    panel.setAttribute('role', 'tabpanel');
    panel.append(el('p', 'ask-q', q.question));
    if (q.multiSelect) panel.append(el('p', 'ask-hint', 'Plusieurs choix possibles.'));

    const main = el('div', 'ask-main');
    const list = el('div', 'ask-options');
    list.setAttribute('role', q.multiSelect ? 'group' : 'radiogroup');
    const preview = el('pre', 'ask-preview');
    const hasPreview = (q.options || []).some((o) => o.preview);
    preview.hidden = true;
    main.append(list);
    if (hasPreview) { main.classList.add('with-preview'); main.append(preview); }
    panel.append(main);

    const showPreview = (opt) => {
      if (!hasPreview) return;
      const text = opt?.preview || (q.options || []).find((o) => picked[i].has(o.label))?.preview;
      preview.hidden = !text;
      preview.textContent = text || '';
    };

    const buttons = [];
    const refresh = () => {
      for (const { btn, opt } of buttons) btn.setAttribute('aria-checked', String(picked[i].has(opt.label)));
      otherRow.classList.toggle('checked', other[i] !== null);
      showPreview();
      update();
    };

    for (const opt of q.options || []) {
      const btn = el('button', 'ask-option');
      btn.type = 'button';
      btn.setAttribute('role', q.multiSelect ? 'checkbox' : 'radio');
      btn.append(el('span', 'mark'), el('span', 'label', opt.label));
      if (opt.description) btn.append(el('span', 'desc', opt.description));
      btn.onmouseenter = btn.onfocus = () => showPreview(opt);
      btn.onmouseleave = () => showPreview();
      btn.onclick = () => {
        if (q.multiSelect) {
          if (picked[i].has(opt.label)) picked[i].delete(opt.label); else picked[i].add(opt.label);
        } else {
          picked[i] = new Set([opt.label]);
          other[i] = null;
          otherInput.value = '';
        }
        refresh();
        // Choix unique : on passe directement à la question suivante sans réponse.
        if (!q.multiSelect) {
          const next = questions.findIndex((_, j) => j > i && !answered(j));
          if (next >= 0) select(next);
        }
      };
      buttons.push({ btn, opt });
      list.append(btn);
    }

    // « Autre » : réponse libre, comme dans le terminal.
    const otherRow = el('label', 'ask-option ask-other');
    otherRow.setAttribute('role', q.multiSelect ? 'checkbox' : 'radio');
    const otherInput = el('input');
    otherInput.placeholder = 'Autre : écris ta réponse…';
    otherInput.autocomplete = 'off';
    otherRow.append(el('span', 'mark'), otherInput);
    otherInput.oninput = () => {
      other[i] = otherInput.value;
      if (!q.multiSelect && otherInput.value) picked[i].clear();
      if (!otherInput.value) other[i] = null;
      refresh();
    };
    otherInput.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); if (!send.disabled) send.click(); } };
    list.append(otherRow);
    return panel;
  });

  const tabButtons = questions.map((q, i) => {
    const t = el('button', 'ask-tab', q.header || `Question ${i + 1}`);
    t.type = 'button';
    t.setAttribute('role', 'tab');
    t.onclick = () => select(i);
    tabs.append(t);
    return t;
  });

  function select(i) {
    panels.forEach((p, j) => { p.hidden = j !== i; });
    tabButtons.forEach((t, j) => t.setAttribute('aria-selected', String(j === i)));
  }

  function update() {
    tabButtons.forEach((t, i) => t.classList.toggle('answered', answered(i)));
    const missing = questions.filter((_, i) => !answered(i)).length;
    send.disabled = missing > 0;
    send.title = missing ? `Encore ${missing} question${missing > 1 ? 's' : ''} sans réponse` : '';
  }

  body.append(...panels);
  select(0);
  update();

  send.onclick = () => {
    const answers = {};
    questions.forEach((q, i) => {
      const parts = [...picked[i]];
      if (other[i]?.trim()) parts.push(other[i].trim());
      answers[q.question] = parts.join(', ');
    });
    submit({ decision: 'answer', answers });
  };
  skip.onclick = () => submit({ decision: 'deny' });
  actions.append(send, skip);
}

// ---------- Permission d'outil ----------

function buildPermission(body, actions, evt, submit) {
  const { toolName, input = {} } = evt;
  const head = el('div', 'ask-head');
  head.append('🔐 Autoriser ', el('b', null, toolName), ' ?');
  body.append(head);
  if (evt.description) body.append(el('p', 'ask-desc', evt.description));

  const detail = describeTool(toolName, input);
  if (detail) body.append(detail);
  if (evt.blockedPath) body.append(el('p', 'ask-hint', `Fichier concerné : ${evt.blockedPath}`));

  const raw = el('details', 'ask-raw');
  raw.append(el('summary', null, 'Paramètres complets'), el('pre', null, JSON.stringify(input, null, 2)));
  body.append(raw);

  const allow = el('button', 'primary', 'Autoriser');
  allow.type = 'button';
  allow.onclick = () => submit({ decision: 'allow' });
  actions.append(allow);

  if (evt.rules?.length) {
    const always = el('button', null, 'Toujours autoriser');
    always.type = 'button';
    always.title = `Ajoute ${evt.rules.join(', ')} aux permissions du dossier (.claude/settings.local.json)`;
    always.onclick = () => submit({ decision: 'always' });
    actions.append(always);
  }

  const reason = el('input', 'ask-reason');
  reason.placeholder = 'Raison du refus (optionnel)';
  reason.autocomplete = 'off';
  const deny = el('button', 'danger', 'Refuser');
  deny.type = 'button';
  deny.onclick = () => submit({ decision: 'deny', message: reason.value });
  reason.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); deny.click(); } };
  actions.append(reason, deny);
}

/** Ce qui compte pour décider : la commande, le fichier et le changement, l'URL… */
function describeTool(name, input) {
  const box = el('div', 'ask-detail');
  const pre = (text, cls = '') => box.append(el('pre', cls, text));
  const diff = (oldText = '', newText = '') => {
    const p = el('pre', 'ask-diff');
    for (const line of String(oldText).split('\n')) p.append(el('span', 'del', `- ${line}\n`));
    for (const line of String(newText).split('\n')) p.append(el('span', 'ins', `+ ${line}\n`));
    box.append(p);
  };
  const clip = (s, n = 4000) => (s.length > n ? `${s.slice(0, n)}\n…` : s);

  if (name === 'Bash' && input.command) pre(input.command);
  else if (name === 'Edit' && input.file_path) { box.append(el('p', 'ask-file', input.file_path)); diff(input.old_string, input.new_string); }
  else if (name === 'MultiEdit' && input.file_path) {
    box.append(el('p', 'ask-file', input.file_path));
    for (const e of input.edits || []) diff(e.old_string, e.new_string);
  } else if (name === 'Write' && input.file_path) { box.append(el('p', 'ask-file', input.file_path)); pre(clip(String(input.content ?? ''))); }
  else {
    const v = input.url || input.file_path || input.path || input.pattern || input.query || input.command;
    if (!v) return null;
    pre(String(v));
  }
  return box;
}
