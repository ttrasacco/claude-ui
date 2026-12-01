// Service worker minimal : rend l'app installable et affiche les notifications des agents.
// Pas de cache hors ligne : les données vivent sur le Mac et n'ont de sens qu'en ligne.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});

// Clic sur une notification : on revient sur l'app (onglet existant de préférence) et on ouvre l'agent.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const agentId = e.notification.data?.agentId;
  e.waitUntil((async () => {
    const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const tab = tabs.find((c) => new URL(c.url).origin === self.location.origin);
    if (tab) {
      await tab.focus();
      tab.postMessage({ type: 'open-agent', agentId });
    } else {
      await self.clients.openWindow(agentId ? `/?agent=${encodeURIComponent(agentId)}` : '/');
    }
  })());
});
