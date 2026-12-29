// service-worker.js - STABLE (OneSignal + notifications natives + actions)
console.log('[Service Worker] Chargement');

// ✅ OneSignal désactivé pour l’instant : évite les handlers de click qui ouvrent "/"
// (à réactiver quand ton backend OneSignal sera prêt)
/*
try {
  importScripts('https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js');
  console.log('[SW] OneSignal SDK chargé');
} catch (error) {
  console.log('[SW] OneSignal non chargé (Firefox protection)');
}
*/

const CACHE_NAME = 'evolution-cache-v1.2.3';
const AUDIO_CACHE_NAME = 'reconnexion-audiobooks-v1';
const DEFAULT_ICON = '/core/assets/icons/default-192.png';

const urlsToCache = [
  '/',
  '/index.html',
  '/config.js',
  '/manifest.json',
  '/theme.css',
  '/data/defis.js',
  '/core/style.css',
  '/core/app.js',
  '/core/notifications.js',
  '/assets/pictures/BG_Marbre.webp',
  '/assets/pictures/BG_Basalte.webp',
  '/core/assets/fonts/Cinzel-Medium.ttf',
  '/core/assets/fonts/Lora-Regular.ttf'
];



self.addEventListener('install', (event) => {
  console.log('[SW] Installation');
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);

    for (const url of urlsToCache) {
      try {
        await cache.add(url);
        console.log('[SW] Cache OK:', url);
      } catch (e) {
        console.warn('[SW] Cache impossible:', url, e);
      }
    }
    await self.skipWaiting();
  })());
});


self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter(key => key !== CACHE_NAME && key !== AUDIO_CACHE_NAME)
        .map(key => caches.delete(key))
    );
    await self.clients.claim();
  })());
});

async function rangedResponse(response, rangeHeader) {
  const bytes = await response.arrayBuffer();
  const size = bytes.byteLength;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader || '');
  if (!match) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  let start = match[1] ? Number(match[1]) : null;
  let end = match[2] ? Number(match[2]) : null;
  if (start === null) { const suffix = end || size; start = Math.max(size - suffix, 0); end = size - 1; }
  else if (end === null || end >= size) end = size - 1;
  if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  const headers = new Headers(response.headers);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  headers.set('Content-Length', String(end - start + 1));
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'audio/flac');
  return new Response(bytes.slice(start, end + 1), { status: 206, statusText: 'Partial Content', headers });
}

self.addEventListener('fetch', (event) => {
  if (event.request.url.includes('onesignal.com')) return;
  const request = event.request;
  const url = new URL(request.url);
  const isAudio = request.method === 'GET' && url.origin === self.location.origin && url.pathname.startsWith('/manus-storage/public/') && url.pathname.endsWith('.flac');
  if (isAudio) {
    event.respondWith((async () => {
      const cache = await caches.open(AUDIO_CACHE_NAME);
      const cached = await cache.match(url.href);
      if (cached) return request.headers.has('Range') ? rangedResponse(cached, request.headers.get('Range')) : cached;
      if (request.headers.has('Range')) {
        const fullResponse = await fetch(new Request(url.href, { method: 'GET', credentials: request.credentials, mode: request.mode }));
        if (!fullResponse.ok) return fullResponse;
        await cache.put(url.href, fullResponse.clone());
        return rangedResponse(fullResponse, request.headers.get('Range'));
      }
      const response = await fetch(request);
      if (response.ok && response.type !== 'opaque') await cache.put(url.href, response.clone());
      return response;
    })());
    return;
  }
  event.respondWith(caches.match(request).then(r => r || fetch(request)));
});

// Notifications natives (quotidienne + test)
self.addEventListener('message', (event) => {
  try {
    const data = event.data || {};
    if (data.action !== 'SEND_NOTIFICATION') return;

    const {
      appId,
      appName,
      jour,
      titre,
      description,
      isTest,
      icon,
      badge,
      url,
      tag
    } = data;

    const notifTitle = isTest
      ? `🎯 ${appName} - Test - Jour ${jour} - ${titre}`
      : `${appName} - Jour ${jour} - ${titre}`;

    // Transforme toujours les chemins reçus en URL absolues.
    const notificationIcon = new URL(
      icon || DEFAULT_ICON,
      self.location.origin
    ).href;

    const notificationBadge = badge
      ? new URL(
          badge,
          self.location.origin
        ).href
      : undefined;

    self.registration.showNotification(notifTitle, {
      body: (description || '').substring(0, 240),
      icon: notificationIcon,
      badge: notificationBadge,
      tag: tag || `${appId || 'app'}-jour-${jour}`,
      requireInteraction: true,
      data: { jour: String(jour), url: url || self.location.origin },
      actions: [
        { action: 'view', title: '👁️ Voir' },
        { action: 'mark-done', title: '✅ Marquer' },
        { action: 'settings', title: '⚙️ Paramètres' },
      ],
    });

    console.log('[SW] Notification affichée:', notifTitle);
  } catch (e) {
    console.error('[SW] Erreur message:', e);
  }
});

self.addEventListener('notificationclick', (event) => {
  const action = event.action;
  const data = event.notification.data || {};
  const appUrl = data.url || self.location.origin;

  console.log('[SW] Clic notification :', {
    action,
    jour: data.jour,
    url: appUrl
  });

  event.notification.close();

  event.waitUntil((async () => {
    const windowClients = await clients.matchAll({
      type: 'window',
      includeUncontrolled: true
    });

    // ✅ Marquer le défi, sans remettre l’application au premier plan
    if (action === 'mark-done') {
      windowClients.forEach((client) => {
        client.postMessage({
          action: 'MARK_DONE',
          jour: data.jour
        });
      });

      return;
    }

    // ⚙️ Ouvrir directement la zone de dépannage / paramètres
    if (action === 'settings') {
      const targetClient = windowClients.find((client) => {
        return client.url === appUrl;
      });

      if (targetClient) {
        targetClient.postMessage({
          action: 'OPEN_NOTIFICATION_SETTINGS'
        });

        await clients.openWindow(appUrl);
        return;
      }

      await clients.openWindow(`${appUrl}#notification-settings`);
      return;
    }

    // 👁️ Bouton Voir, ou clic sur le corps de la notification
    if (action === 'view' || action === '') {
      const targetClient = windowClients.find((client) => {
        return client.url === appUrl;
      });

      const isAndroid = /Android/i.test(self.navigator.userAgent);

      if (targetClient) {
        let activeClient = targetClient;

        if (isAndroid) {
          // Sur Android, focus() peut ne pas ramener réellement la PWA au premier plan.
          // openWindow() est alors utilisé pour ouvrir ou réactiver l’application.
          const openedClient = await clients.openWindow(appUrl);

          if (openedClient) {
            activeClient = openedClient;
          }
        } else {
          // Sur ordinateur, focus() fonctionne correctement.
          const focusedClient = await targetClient.focus();

          if (focusedClient) {
            activeClient = focusedClient;
          }
        }

        // Attendre que l’application soit effectivement visible
        await new Promise((resolve) => setTimeout(resolve, 250));

        activeClient.postMessage({
          action: 'VIEW_CHALLENGE',
          jour: data.jour
        });

        return;
      }

      // Aucune fenêtre existante : ouvrir l’application
      await clients.openWindow(`${appUrl}#challenge`);
      return;
    }

    // Sécurité : une action inconnue ne valide jamais le défi
    console.warn('[SW] Action de notification inconnue :', action);
      })().catch((error) => {
        console.error('[SW] Erreur notificationclick:', error);
      }));
    });
