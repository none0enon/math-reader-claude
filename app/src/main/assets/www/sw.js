// Service Worker：保证每次打开应用都是最新版本。
// 不保存离线副本，只让页面和脚本在使用浏览器缓存前先向服务器确认有没有更新：
// 没变化时服务器只回一个 304，不会重复下载。

// 安装时跳过等待，立即激活
self.addEventListener('install', () => self.skipWaiting());

// 激活时清除所有旧版本遗留的缓存，然后接管页面
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const APP_FILES = new Set(['document', 'script', 'worker', 'style', 'manifest']);
const SLOW_NETWORK_MS = 4000;

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || !APP_FILES.has(request.destination)) return;
  if (new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(latest(request));
});

async function latest(request) {
  const network = fetch(request, { cache: 'no-cache' });
  network.catch(() => {});
  try {
    return await Promise.race([
      network,
      new Promise((_, reject) => setTimeout(reject, SLOW_NETWORK_MS))
    ]);
  } catch (e) {
    // 断网或网络太慢：浏览器缓存里还有就先用，没有再继续等网络
    try {
      const cached = await fetch(new Request(request.url, { mode: 'same-origin', cache: 'only-if-cached' }));
      if (cached.ok) return cached;
    } catch (_) {}
    return network;
  }
}
