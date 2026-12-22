// Service Worker：只用来安装为主屏幕应用，不拦截任何请求。
// 不要在这里监听 fetch：只要有监听，页面的每个请求都会经过这里，WebKit 会留住上传的内容，
// 很久都不释放。写笔记时反复上传 metadata.json，内存越积越多，页面最后会被系统关掉。
// 新版本由页面自己检查，见 index.html 的“自动更新”。

// 安装时跳过等待，立即激活
self.addEventListener('install', () => self.skipWaiting());

// 激活时清除所有旧版本遗留的缓存，然后接管页面
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
