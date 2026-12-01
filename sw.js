/* 导航页 Service Worker
 * 策略：页面走 network-first（保证改动立刻可见，离线回退缓存）
 *      /api/* 走 network-first 且不参与预缓存（云端配置改动即时生效）
 *      静态资源与跨域 CDN 走 stale-while-revalidate（秒开，后台更新）
 * 发新版只需要改 CACHE 名里的版本号。
 */
const CACHE = 'smartnav-v3';

const SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/favicon-32.png?v=2',
  '/favicon-16.png?v=2',
  '/icon-192.png?v=2',
  '/icon-512.png?v=2',
  '/apple-touch-icon.png?v=2'
];

// 首次访问就能离线的关键：Tailwind 与图标字体是跨域资源，不预缓存的话
// 断网打开只有裸 HTML。opaque 响应无法用 cache.add()，这里手工 fetch + put。
const CDN = [
  'https://cdn.tailwindcss.com',
  'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/webfonts/fa-solid-900.woff2'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(
      SHELL.map((url) => cache.add(new Request(url, { cache: 'reload' })).catch(() => {}))
    );
    await Promise.all(
      CDN.map(async (url) => {
        try {
          const res = await fetch(new Request(url, { mode: 'no-cors', credentials: 'omit' }));
          if (res) await cache.put(url, res);
        } catch (err) {}
      })
    );
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

const withTimeout = (promise, ms) =>
  Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))
  ]);

async function networkFirst(request, ms, fallbackUrl) {
  const cache = await caches.open(CACHE);
  try {
    const res = await withTimeout(fetch(request), ms);
    if (res && (res.ok || res.type === 'opaque')) cache.put(request, res.clone()).catch(() => {});
    return res;
  } catch (err) {
    const hit = await cache.match(request, { ignoreSearch: true });
    if (hit) return hit;
    if (fallbackUrl) {
      const shell = await cache.match(fallbackUrl);
      if (shell) return shell;
    }
    return new Response('当前处于离线状态，且没有可用缓存。', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  const network = fetch(request)
    .then((res) => {
      if (res && (res.ok || res.type === 'opaque')) cache.put(request, res.clone()).catch(() => {});
      return res;
    })
    .catch(() => null);
  if (hit) return hit;
  const res = await network;
  return res || new Response('', { status: 504, statusText: 'Offline' });
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // 云端配置与登录态：始终先问网络，失败才用上次的副本（离线可看，但不能写）
  if (url.origin === self.location.origin && url.pathname.startsWith('/api/')) {
    event.respondWith(networkFirst(request, 6000));
    return;
  }

  // 页面导航：先网络（4 秒超时），失败用缓存首页
  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request, 4000, '/index.html'));
    return;
  }

  event.respondWith(staleWhileRevalidate(request));
});
