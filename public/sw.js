// Service worker minimal : rend l'app installable. Pas de cache hors ligne,
// les données vivent sur le Mac et n'ont de sens qu'en ligne.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
