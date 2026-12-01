import { markAskDone, renderAsk } from './asks.js';
import { $ } from './dom.js';
import { copyButton, fillMarkdown } from './markdown.js';

// ---------- Journal de la conversation ----------

const toolBlocks = new Map();

export function renderEvent(evt) {
  const log = $('#log');
  // Ton propre message envoyé depuis l'appli : on descend toujours jusqu'à lui.
  const stick = (evt.type === 'user' && evt.channel === 'web') || log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  let el;
  switch (evt.type) {
    case 'user':
      el = bubble('user', evt.replay ? 'Version orale de la dernière réponse' : evt.text);
      if (evt.channel !== 'web') el.dataset.channel = evt.channel;
      if (evt.voice) el.classList.add('voice'); // envoyé en mode voix : réponse à l'oral
      if (evt.replay) el.classList.add('replay');
      if (evt.ts) el.dataset.ts = evt.ts; // heure affichée dans le sommaire des messages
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
      el = document.createElement('details');
      el.className = 'tool';
      el.innerHTML = `<summary><b></b> <code></code></summary><pre class="input"></pre>`;
      el.querySelector('b').textContent = evt.name;
      el.querySelector('code').textContent = summarize(evt.input);
      el.querySelector('.input').textContent = JSON.stringify(evt.input, null, 2);
      toolBlocks.set(evt.id, el);
      break;
    }
    case 'tool_result': {
      const tool = toolBlocks.get(evt.toolUseId);
      const pre = document.createElement('pre');
      pre.className = `output ${evt.isError ? 'error' : ''}`;
      pre.textContent = evt.content.length > 5000 ? evt.content.slice(0, 5000) + '\n…' : evt.content;
      if (tool) { tool.append(pre); if (evt.isError) tool.classList.add('error'); return; }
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
      el = document.createElement('div');
      el.className = `result ${evt.isError ? 'error' : ''}`;
      el.textContent = [
        evt.isError ? 'erreur' : 'terminé',
        evt.durationMs && `${(evt.durationMs / 1000).toFixed(1)}s`,
        ...costLabels(evt),
      ].filter(Boolean).join(' · ');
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

export function clearLog() {
  $('#log').innerHTML = '';
  toolBlocks.clear();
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
