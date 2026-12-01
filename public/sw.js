/*
Minimal service worker — the PWA's offline shell + second-open speedup.
Registered from theme-boot.js (every page) at window load; scope '/' per
manifest.webmanifest.

Strategies (per roadmap item 22, kept deliberately minimal — runtime caching
only, no precache list to maintain):

  navigations      network-first. HTML is no-cache server-side and carries the
                   build id in <meta name="vc-build">; that id decides which
                   static bucket every following asset request is served from
                   (see "Buckets"), so a page is never assembled from another
                   build's js/css. A successful navigation is cached under
                   BOTH the route URL and its shell asset path, so an offline
                   visit to a never-opened /c/<id> route still finds a shell.
  /images/**       cache-first. The server already sends 7-day immutable for
                   them; the SW only adds offline survival.
  other same-origin stale-while-revalidate: js/css/lang/manifest serve instantly
  GETs             from the bucket and refresh in the background. The refresh
                   always revalidates with the server (cache: 'no-cache'), so
                   the HTTP cache's freshness window can never refill a bucket
                   with bytes from before a deploy. /sounds/** falls here too,
                   and media elements ask for them with Range headers — the
                   server answers 206 Partial Content, which cache.put()
                   refuses. Only full 200 responses are ever cached, and a
                   refused put must never break the response.

/api/**, /socket.io/**, non-GET and cross-origin requests pass straight
through — API responses and the signaling stream must never come from a cache.

Buckets. Static assets live in a per-build bucket, vc-static-v4-<build>. A
navigation whose HTML carries a build the SW has not seen opens that build's
bucket and deletes every other static bucket. Before (one shared bucket) the
first page opened after a deploy got fresh HTML but the previous build's js
from cache — and no update banner, because version.js compares the fresh
HTML's build id with the server and finds them equal. Rules and acceptance:
specs/static-freshness.md.

Cache names carry a manual version: bump the suffix when the strategy or the
asset layout changes so activate() drops the old buckets.
*/

'use strict';

// SW 的全部逻辑包在一个 IIFE 里：顶层只有 self.addEventListener 注册，
// 其余（缓存名/助手）保持局部——不向 SW 全局作用域漏任何隐式声明
(() => {
    // v4：静态缓存按 build 分桶（见文件头「Buckets」）；v3 的单一桶在
    // activate 时被丢弃。图片桶不变。
    const STATIC_PREFIX = 'vc-static-v4-';
    const IMAGE_CACHE = 'vc-img-v2';
    // 尚未见过任何带 build 的导航时的临时桶：SW 刚被浏览器重启、或注册
    // 它的页面在首次导航之前就要资源。下一次带 build 的导航回收它
    const UNKNOWN_BUCKET = STATIC_PREFIX + 'unknown';
    const isStaticBucket = (name) => name.startsWith(STATIC_PREFIX);

    // 当前桶名。SW 随时会被浏览器杀掉重启，所以为空时按 caches.keys()
    // 重新解析——桶名本身就是持久状态，不另存
    let staticBucket = null;

    self.addEventListener('install', () => {
        // take over from an older worker immediately — activate() drops the
        // previous strategy's buckets, and the next navigation re-fills the
        // current build's bucket from the network
        self.skipWaiting();
    });

    self.addEventListener('activate', (event) => {
        event.waitUntil(
            (async () => {
                const names = await caches.keys();
                await Promise.all(
                    names.filter((n) => !isStaticBucket(n) && n !== IMAGE_CACHE).map((n) => caches.delete(n))
                );
                await self.clients.claim();
            })()
        );
    });

    self.addEventListener('message', (event) => {
        if (event.data?.type !== 'vc-purge-static') return;
        event.waitUntil(
            purgeStatic().then(() => {
                // ack over the MessageChannel the page transferred, when present —
                // version.js resolves its reload on this
                event.ports[0]?.postMessage({ ok: true });
            })
        );
    });

    self.addEventListener('fetch', (event) => {
        const request = event.request;
        if (request.method !== 'GET') return;

        const url = new URL(request.url);
        if (url.origin !== self.location.origin) return;
        // live data must never be served from a cache
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io/')) return;

        if (request.mode === 'navigate') {
            event.respondWith(navigate(request, url));
        } else if (url.pathname.startsWith('/images/')) {
            event.respondWith(cacheFirst(request, IMAGE_CACHE));
        } else {
            event.respondWith(staleWhileRevalidate(request));
        }
    });

    /** Only a complete 200 may enter a Cache — partial (206) replies to
     *  media Range probes make cache.put() throw, and must not be kept. */
    function cacheable(response) {
        return response.status === 200;
    }

    /** Network-first for page loads; offline it serves the cached shell. */
    async function navigate(request, url) {
        let fresh;
        try {
            fresh = await fetch(request);
        } catch {
            return offlineShell(request, url);
        }
        // 收缓存尽力而为：桶出任何问题都不能把已经到手的页面换成缓存副本
        if (cacheable(fresh)) await cacheNavigation(fresh, request, url).catch(() => {});
        return fresh;
    }

    /** 导航成功的收尾：按 HTML 的 build 选桶，页面同时存为路由 URL 与 shell。 */
    async function cacheNavigation(fresh, request, url) {
        const bucket = await bucketForNavigation(fresh.clone());
        await put(bucket, request, fresh);
        const shell = shellFor(url.pathname);
        if (shell !== url.pathname) await put(bucket, shell, fresh);
    }

    /** 离线时从当前桶找页面：先路由 URL，再 shell。 */
    async function offlineShell(request, url) {
        const bucket = await openCurrentBucket();
        const cached = await matchIn(bucket, request);
        if (cached) return cached;
        const shell = await matchIn(bucket, shellFor(url.pathname));
        if (shell) return shell;
        throw new Error('offline: no shell cached');
    }

    /**
     * 导航响应归属的静态桶。HTML 烙了 build：是新 build 就切到它的桶并
     * 回收其它 build 的桶——本次页面加载随后的 js/css 请求只会命中本
     * build 的桶或网络。没有 build（裸 .html、非页面响应）则维持当前桶。
     */
    async function bucketForNavigation(html) {
        const build = await bakedBuild(html);
        if (!build) return openCurrentBucket();
        const name = STATIC_PREFIX + build;
        if (staticBucket !== name) {
            await Promise.all(
                (await caches.keys()).filter((n) => isStaticBucket(n) && n !== name).map((n) => caches.delete(n))
            );
            staticBucket = name;
        }
        return caches.open(name);
    }

    /** 页面 <head> 里烙的 build id（app/src/version.js 注入的 meta）。 */
    async function bakedBuild(html) {
        try {
            const match = /<meta\s+name=["']vc-build["']\s+content=["']([\w-]+)["']/i.exec(await html.text());
            return match ? match[1] : null;
        } catch {
            return null; // 读不了正文就当不知道 build：不切桶
        }
    }

    /** 当前静态桶（不存在就建）。 */
    async function openCurrentBucket() {
        if (!staticBucket) {
            const known = (await caches.keys()).filter(isStaticBucket);
            staticBucket = known[0] || UNKNOWN_BUCKET;
        }
        return caches.open(staticBucket);
    }

    /** The static asset behind a server-rendered route, for offline fallback. */
    function shellFor(pathname) {
        if (pathname === '/admin' || pathname === '/admin.html') return '/admin.html';
        if (pathname.startsWith('/c/') || pathname === '/channel.html') return '/channel.html';
        return '/index.html';
    }

    /** Serve from cache, fall back to network (and fill the cache). */
    async function cacheFirst(request, cacheName) {
        const cache = await caches.open(cacheName);
        const cached = await matchIn(cache, request);
        if (cached) return cached;
        const fresh = await fetch(request);
        if (cacheable(fresh)) await put(cache, request, fresh);
        return fresh;
    }

    /** Respond from the bucket immediately; refresh the entry in the background. */
    async function staleWhileRevalidate(request) {
        const cache = await openCurrentBucket();
        const cached = await matchIn(cache, request);
        // no-cache：带条件头回源验证（没变就是 304）。默认模式下 HTTP 缓存
        // 的新鲜窗口会把部署前的字节当「新鲜」端回来、再被重新入桶
        const refreshing = fetch(request, { cache: 'no-cache' })
            .then((fresh) => {
                if (cacheable(fresh)) put(cache, request, fresh);
                return fresh;
            })
            .catch(() => null); // offline with a cached copy: the stale answer wins
        if (cached) {
            return cached; // `refreshing` settles on its own and never rejects
        }
        const fresh = await refreshing;
        if (!fresh) throw new Error('offline: not cached');
        return fresh;
    }

    /** 丢弃全部静态桶。版本横幅的「立即刷新」靠它兜底：导航本身也会按
     *  build 切桶（bucketForNavigation），这里不承担一致性。 */
    async function purgeStatic() {
        staticBucket = null;
        await Promise.all((await caches.keys()).filter(isStaticBucket).map((n) => caches.delete(n)));
    }

    /** 桶在匹配途中被回收（另一个标签页的导航切了 build）不算错误，按未命中处理。 */
    async function matchIn(cache, request) {
        try {
            return await cache.match(request);
        } catch {
            return undefined;
        }
    }

    /** Cache a successful response clone under the exact request URL.
     *  Best effort: a refused put (quota, engine quirks, a bucket deleted
     *  mid-flight) must never break the live response — rejections are
     *  swallowed, never floated. */
    async function put(cache, request, response) {
        const snapshot = response.clone(); // clone before the caller consumes the body
        try {
            await cache.put(request, snapshot);
        } catch {
            /* best effort — serving beats caching */
        }
    }
})();
