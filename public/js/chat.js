import { markAskDone, renderAsk } from './asks.js';
import { $ } from './dom.js';
import { attachEdit } from './edit.js';
import { renderTurnChanges, resetTurn, trackToolResult, trackToolUse } from './changes.js';
import { copyButton, fillMarkdown } from './markdown.js';

// ---------- Journal de la conversation ----------

const toolBlocks = new Map();

export function renderEvent(evt) {
  const log = $('#log');
  // Ton propre message envoyé depuis l'appli : on descend toujours jusqu'à lui.
  const stick = (evt.type === 'user' && evt.channel === 'web') || log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  // Travail d'un sous-agent (outil Agent) : rangé dans le bloc de son appel, pas dans le fil principal.
  const host = evt.parent && toolBlocks.get(evt.parent);
  if (host && (evt.type === 'text' || evt.type === 'tool_use')) {
    renderSubagentEvent(host, evt);
    if (stick) log.scrollTop = log.scrollHeight;
    return;
  }
  let el;
  switch (evt.type) {
    case 'user':
      resetTurn();
      el = bubble('user', evt.replay ? 'Version orale de la dernière réponse' : evt.text);
      if (evt.channel !== 'web') el.dataset.channel = evt.channel;
      if (evt.voice) el.classList.add('voice'); // envoyé en mode voix : réponse à l'oral
      else if (evt.mode) el.dataset.mode = evt.mode.name; // envoyé dans un mode perso
      if (evt.replay) el.classList.add('replay');
      if (evt.ts) el.dataset.ts = evt.ts; // heure affichée dans le sommaire des messages
      // Modifiable si on connaît le point de reprise de l'agent juste avant ce message.
      if (evt.resumeAt && evt.channel === 'web' && !evt.replay && evt.text) attachEdit(el, evt);
      if (evt.images?.length) {
        const row = document.createElement('div');
        row.className = 'msg-images';
        for (const file of evt.images) {
          const a = document.createElement('a');
          a.href = `/api/agents/${encodeURIComponent(evt.agentId)}/images/${encodeURIComponent(file)}`;
          a.target = '_blank';
          a.rel = 'noopener';
          const img = document.createElement('img');
          img.src = a.href;
          img.alt = 'Image envoyée';
          // L'image agrandit la bulle une fois chargée : si le fil était en bas avant, on y reste.
          img.onload = () => {
            const log = $('#log');
            if (log.scrollHeight - log.scrollTop - log.clientHeight - img.offsetHeight < 60) log.scrollTop = log.scrollHeight;
          };
          a.append(img);
          row.append(a);
        }
        el.prepend(row);
        if (!evt.text) el.classList.add('images-only');
      }
      break;
    case 'text':
      el = bubble('assistant', evt.text);
      break;
    case 'tool_use': {
      trackToolUse(evt);
      el = toolElement(evt);
      // Un sous-agent a son propre bloc, où s'affiche son travail : jamais fondu dans un groupe.
      if (isSubagentCall(evt.name)) {
        el.classList.add('subagent');
        el.querySelector('b').textContent = `Sous-agent${evt.input?.subagent_type ? ` ${evt.input.subagent_type}` : ''}`;
        el.querySelector('code').textContent = evt.input?.description || summarize(evt.input);
        el.querySelector('summary').append(Object.assign(document.createElement('span'), { className: 'sub-state' }));
        el.querySelector('.input').after(Object.assign(document.createElement('div'), { className: 'sub-items' }));
        break;
      }
      // Outils à la suite : regroupés sur une ligne repliée, pour que le fil montre surtout la conversation.
      if (addToToolGroup(log, el)) {
        if (stick) log.scrollTop = log.scrollHeight;
        return;
      }
      break;
    }
    case 'tool_result': {
      trackToolResult(evt);
      const tool = toolBlocks.get(evt.toolUseId);
      const pre = document.createElement('pre');
      pre.className = `output ${evt.isError ? 'error' : ''}`;
      pre.textContent = evt.content.length > 5000 ? evt.content.slice(0, 5000) + '\n…' : evt.content;
      if (tool) {
        tool.append(pre);
        tool.classList.remove('pending');
        if (evt.isError) tool.classList.add('error');
        const group = tool.closest('.tool-group');
        if (group && evt.isError) splitAtError(group, tool);
        else if (group) updateToolGroup(group);
        const sub = tool.parentElement?.closest('.tool.subagent');
        if (sub) updateSubagent(sub);
        if (tool.classList.contains('subagent')) updateSubagent(tool);
        return;
      }
      el = pre;
      break;
    }
    case 'ask':
      el = renderAsk(evt);
      break;
    case 'ask_done':
      markAskDone(evt);
      return;
    case 'result':
      // Fin de tour : un outil resté sans résultat (interrompu) n'est plus « en cours ».
      for (const t of log.querySelectorAll('.tool.pending')) {
        t.classList.remove('pending');
        const group = t.closest('.tool-group');
        if (group) updateToolGroup(group);
      }
      for (const s of log.querySelectorAll('.tool.subagent')) updateSubagent(s);
      {
        const changes = renderTurnChanges(); // fichiers modifiés pendant ce tour, juste avant la ligne de fin
        if (changes) log.append(changes);
      }
      el = document.createElement('div');
      el.className = `result ${evt.isError ? 'error' : ''}`;
      {
        const costs = costLabels(evt);
        el.textContent = [
          evt.isError ? 'erreur' : 'terminé',
          evt.durationMs && `${(evt.durationMs / 1000).toFixed(1)}s`,
          ...costs,
        ].filter(Boolean).join(' · ') + (costs.length ? ' (estimation en pay-as-you-go)' : '');
        // Calculé par claude au tarif de l'API : facturé tel quel avec une clé API, pas avec un abonnement.
        if (costs.length) el.title = 'Coût estimé par Claude Code au tarif de l’API, pour ce tour et pour toute la session. '
          + 'C’est ce que tu paierais en pay-as-you-go (clé API) ; avec un abonnement Claude, tu n’es pas facturé au token.';
      }
      break;
    case 'log':
      el = document.createElement('div');
      el.className = 'syslog';
      el.textContent = evt.text;
      break;
    default:
      return;
  }
  log.append(el);
  if (stick) log.scrollTop = log.scrollHeight;
}

/** Coût estimé du tour et cumul de la session. Les anciens événements n'ont que le cumul (dans costUsd). */
function costLabels(evt) {
  const usd = (v) => `$${v < 0.01 ? v.toFixed(4) : v.toFixed(2)}`;
  if (typeof evt.sessionCostUsd === 'number') return [usd(evt.costUsd || 0), `session : ${usd(evt.sessionCostUsd)}`];
  return evt.costUsd ? [`session : ${usd(evt.costUsd)}`] : [];
}

// ---------- Outils et sous-agents ----------

function toolElement(evt) {
  const el = document.createElement('details');
  el.className = 'tool pending';
  el.dataset.name = evt.name;
  el.innerHTML = `<summary><b></b> <code></code></summary><pre class="input"></pre>`;
  el.querySelector('b').textContent = toolName(evt.name);
  el.querySelector('code').textContent = summarize(evt.input);
  el.querySelector('.input').textContent = JSON.stringify(evt.input, null, 2);
  toolBlocks.set(evt.id, el);
  return el;
}

const isSubagentCall = (name) => name === 'Agent' || name === 'Task';

/** Texte ou outil d'un sous-agent, dans le bloc de son appel (ses outils y sont groupés comme dans le fil). */
function renderSubagentEvent(host, evt) {
  const items = host.querySelector('.sub-items');
  if (!items) return;
  if (evt.type === 'text') {
    const p = document.createElement('div');
    p.className = 'sub-text';
    fillMarkdown(p, evt.text);
    items.append(p);
  } else {
    trackToolUse(evt);
    const el = toolElement(evt);
    if (!addToToolGroup(items, el)) items.append(el);
  }
  updateSubagent(host);
}

/** Résumé d'un sous-agent : nombre d'actions, et ce qu'il fait en ce moment. */
function updateSubagent(host) {
  const tools = [...host.querySelectorAll('.sub-items .tool')];
  const running = host.classList.contains('pending') ? tools.filter((t) => t.classList.contains('pending')).at(-1) : null;
  const errors = tools.filter((t) => t.classList.contains('error')).length;
  const parts = [`${tools.length} action${tools.length > 1 ? 's' : ''}`];
  if (errors) parts.push(`${errors} échec${errors > 1 ? 's' : ''}`);
  if (running) parts.push(`en cours : ${running.querySelector('b').textContent} ${running.querySelector('code').textContent.split('\n')[0]}`.trim());
  else if (host.classList.contains('pending')) parts.push('travaille…');
  const state = host.querySelector(':scope > summary .sub-state');
  if (state) state.textContent = parts.join(' · ');
}

// ---------- Groupes d'outils ----------
// Une rafale d'outils (au moins deux à la suite) tient sur une ligne :
//   ▸ 7 actions · Bash ×4 · Read ×2 · Edit                 ✓   (ou « en cours : … », ou « ✕ 1 échec »)
// Un clic la déplie et montre chaque outil, lui-même dépliable comme avant.

/** mcp__github__create_issue → github · create_issue */
const toolName = (name) => name.replace(/^mcp__([^_]+(?:_[^_]+)*?)__/, '$1 · ');

function addToToolGroup(log, tool) {
  const last = log.lastElementChild;
  // Un groupe coupé par un échec reste tel quel ; un outil en échec reste seul (voir splitAtError).
  if (last?.classList.contains('tool-group') && !last.classList.contains('sealed')) {
    last.querySelector('.tool-items').append(tool);
    updateToolGroup(last);
    return true;
  }
  if (last?.classList.contains('tool') && last.tagName === 'DETAILS' && !last.classList.contains('error') && !last.classList.contains('subagent')) {
    const group = makeToolGroup();
    last.replaceWith(group);
    group.querySelector('.tool-items').append(last, tool);
    updateToolGroup(group);
    return true;
  }
  return false;
}

function makeToolGroup() {
  const group = document.createElement('details');
  group.className = 'tool-group';
  group.innerHTML = '<summary><span class="count"></span><span class="kinds"></span><span class="state"></span></summary><div class="tool-items"></div>';
  return group;
}

/** Des outils à la suite : un groupe s'ils sont plusieurs, l'outil seul sinon. */
function toolRun(tools, { sealed = false } = {}) {
  if (tools.length === 1) return tools[0];
  const group = makeToolGroup();
  if (sealed) group.classList.add('sealed');
  group.querySelector('.tool-items').append(...tools);
  updateToolGroup(group);
  return group;
}

/**
 * Un outil du groupe échoue : on coupe le groupe là. Ce qui précède reste groupé (et ne passe pas au rouge),
 * l'outil en échec s'affiche seul, et ce qui suit (déjà lancé, ou à venir) forme un nouveau groupe.
 */
function splitAtError(group, tool) {
  const items = [...group.querySelectorAll(':scope > .tool-items > .tool')];
  const i = items.indexOf(tool);
  const parts = [];
  if (i > 0) parts.push(toolRun(items.slice(0, i), { sealed: true }));
  parts.push(tool);
  if (i < items.length - 1) parts.push(toolRun(items.slice(i + 1)));
  if (group.open && parts[0] !== tool && parts[0].tagName === 'DETAILS') parts[0].open = true;
  group.replaceWith(...parts);
}

function updateToolGroup(group) {
  const tools = [...group.querySelectorAll(':scope > .tool-items > .tool')];
  const counts = new Map();
  for (const t of tools) counts.set(t.dataset.name, (counts.get(t.dataset.name) || 0) + 1);
  group.querySelector('.count').textContent = `${tools.length} actions`;
  group.querySelector('.kinds').textContent = [...counts]
    .sort((a, b) => b[1] - a[1])
    .map(([name, n]) => `${toolName(name)}${n > 1 ? ` ×${n}` : ''}`)
    .join(' · ');
  const pending = tools.filter((t) => t.classList.contains('pending'));
  const errors = tools.filter((t) => t.classList.contains('error')).length;
  const state = group.querySelector('.state');
  const running = pending.at(-1);
  group.classList.toggle('running', !!running);
  group.classList.toggle('error', errors > 0);
  state.textContent = running
    ? `en cours : ${running.querySelector('b').textContent} ${running.querySelector('code').textContent.split('\n')[0]}`.trim()
    : errors ? `✕ ${errors} échec${errors > 1 ? 's' : ''}` : '✓';
}

export function clearLog() {
  $('#log').innerHTML = '';
  toolBlocks.clear();
  resetTurn();
}

function bubble(role, text) {
  const div = document.createElement('div');
  div.className = `msg ${role}`;
  // Les réponses de l'agent sont en markdown ; les messages de l'utilisateur restent en texte brut.
  if (role !== 'assistant') {
    div.textContent = text;
    return div;
  }
  // Réponse de l'agent : le markdown rendu, plus un bouton pour copier le texte source (markdown).
  const body = document.createElement('div');
  fillMarkdown(body, text);
  const wrap = document.createElement('div');
  wrap.className = 'msg-wrap';
  div.append(body);
  wrap.append(div, copyButton(() => text, 'Copier la réponse (markdown)'));
  return wrap;
}

function summarize(input = {}) {
  const v = input.command || input.file_path || input.pattern || input.url || input.description || input.prompt;
  return v ? String(v).slice(0, 140) : '';
}

// ---------- Rester collé en bas du fil ----------
// Si le fil était tout en bas et que sa zone visible rétrécit (indicateur « Travaille… » qui apparaît,
// zone de saisie qui s'agrandit, fenêtre redimensionnée), on y reste au lieu de laisser le bas caché.
{
  const log = $('#log');
  let atBottom = true;
  log.addEventListener('scroll', () => {
    atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  }, { passive: true });
  new ResizeObserver(() => { if (atBottom) log.scrollTop = log.scrollHeight; }).observe(log);
}
