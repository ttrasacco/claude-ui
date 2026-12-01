/**
 * Mod "webhook" : POST chaque réponse finale (ou chaque événement) en JSON vers une URL.
 * Pratique pour brancher n8n, Slack incoming webhooks, un autre service…
 */
export default {
  name: 'webhook',
  description: 'POST les réponses de l’agent en JSON vers une URL',
  options: [
    { key: 'url', label: 'URL', default: '' },
    { key: 'events', label: 'Événements', default: 'result', choices: ['result', 'all'] },
  ],

  create({ url, events }, agent) {
    if (!url) throw new Error('url requise');
    return {
      onEvent(evt) {
        if (evt.type === 'status' || (events === 'result' && evt.type !== 'result')) return;
        fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ agent: agent.name, ...evt }),
        }).catch((err) => console.error(`[webhook ${agent.name}] ${err.message}`));
      },
    };
  },
};
