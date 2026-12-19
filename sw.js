const CACHE = 'nowdothis-v37';
const PRESENCE_CACHE = 'nowdothis-presence-v1';
const ASSETS = ['./', './index.html', './manifest.webmanifest', './icon-180.png', './icon-192.png', './icon-512.png'];
const VAPID_PUBLIC_KEY = 'BCOOBAzp9v6NPDZs3MuP96QRR1AX6RF2uz5bdWPLN0HdS-COqkN6yucxkcXBIwerw8qW00ez-3ITUrKON08SJmQ';

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const critical = ['./', './index.html'];
    for (const asset of critical) {
      const response = await fetch(asset, { cache: 'reload' });
      if (!response.ok) throw new Error(`Failed to cache ${asset}`);
      await cache.put(asset, response);
    }
    await Promise.allSettled(ASSETS.slice(critical.length).map(async (asset) => {
      const response = await fetch(asset, { cache: 'no-cache' });
      if (response.ok) await cache.put(asset, response);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith('nowdothis-') && key !== CACHE && key !== PRESENCE_CACHE)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

async function appIsVisible() {
  try {
    const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const checks = clientList.map((client) => new Promise((resolve) => {
      if (client.visibilityState === 'visible') {
        resolve(true);
        return;
      }
      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => done(false), 120);
      const channel = new MessageChannel();
      channel.port1.onmessage = (event) => done(!!(event.data && event.data.visible));
      try {
        client.postMessage({ type: 'visibility-query' }, [channel.port2]);
      } catch {
        done(false);
      }
    }));
    if ((await Promise.all(checks)).some(Boolean)) return true;
    if (clientList.length) return false;
    const cache = await caches.open(PRESENCE_CACHE);
    const cached = await cache.match('/visible');
    if (!cached) return false;
    const timestamp = Number(await cached.text());
    return Number.isFinite(timestamp) && Date.now() - timestamp < 12000;
  } catch {
    return false;
  }
}

self.addEventListener('push', (event) => {
  let data = { title: 'Nowdothis', body: '', tag: 'nowdothis-alarm' };
  try {
    if (event.data) {
      const parsed = event.data.json();
      data = {
        title: typeof parsed.title === 'string' ? parsed.title.slice(0, 120) : 'Nowdothis',
        body: typeof parsed.body === 'string' ? parsed.body.slice(0, 240) : '',
        tag: typeof parsed.tag === 'string' && parsed.tag ? parsed.tag.slice(0, 80) : 'nowdothis-alarm',
      };
    }
  } catch {}
  event.waitUntil((async () => {
    if (await appIsVisible()) return;
    await self.registration.showNotification(data.title || 'Nowdothis', {
      body: data.body,
      icon: new URL('./icon-192.png', self.registration.scope).href,
      badge: new URL('./icon-192.png', self.registration.scope).href,
      tag: data.tag,
      data: { url: new URL('./', self.registration.scope).href },
    });
  })());
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    try {
      await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      });
      const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of list) client.postMessage({ type: 'push-resubscribed' });
    } catch {}
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = new URL((event.notification.data && event.notification.data.url) || './', self.registration.scope).href;
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const scoped = clients.filter((c) => c.url.startsWith(self.registration.scope));
    const client = scoped.find((c) => c.url === targetUrl) || scoped[0];
    if (client) {
      try {
        await client.focus();
        if (client.url !== targetUrl && 'navigate' in client) {
          try { await client.navigate(targetUrl); } catch {}
        }
        return;
      } catch {}
    }
    await self.clients.openWindow(targetUrl);
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    const network = fetch(request, { cache: 'no-cache' }).then((response) => {
      if (response && response.status === 200 && response.type === 'basic' && !response.redirected) {
        const copyIndex = response.clone();
        const copyRoot = response.clone();
        event.waitUntil(
          caches.open(CACHE)
            .then((cache) => Promise.all([
              cache.put('./index.html', copyIndex),
              cache.put('./', copyRoot),
            ]))
            .catch(() => {})
        );
      }
      return response;
    });
    event.respondWith((async () => {
      let timer = 0;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('offline')), 3000);
      });
      try {
        return await Promise.race([network, timeout]);
      } catch {
        const cache = await caches.open(CACHE);
        const cached = (await cache.match('./index.html')) || (await cache.match('./'));
        if (cached) return cached;
        return network;
      } finally {
        clearTimeout(timer);
      }
    })());
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.status === 200 && response.type === 'basic') {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {}));
        }
        return response;
      });
    })
  );
});
