'use strict';

// npx mocha test-sw.js
// service worker 缓存编排的回归（specs/static-freshness.md）。sw.js 是经典
// 脚本：在 vm 沙箱里装上假的 CacheStorage / fetch，直接驱动真实的
// fetch / message / activate 处理器——SW 的错误在浏览器里是静默的，
// 这里把「部署后普通打开拿到的一定是新 build」钉成断言。

require('should');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ORIGIN = 'http://localhost:3000';
const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
const A = 'aaaa1111aaaa';
const B = 'bbbb2222bbbb';
const PREFIX = 'vc-static-v4-';
const APP = '/js/app.js';
const assetBody = (build) => `// ${APP} @ ${build}\n`;

/** 极简 CacheStorage：名字 → { url → Response }。对齐真身的两点语义：
 *  put 拒绝非 200（抛 TypeError）；桶被 delete 之后，先前拿到的 Cache
 *  句柄一律报错（真身是 InvalidStateError）。 */
function fakeCaches() {
    const store = new Map();
    const keyOf = (request) => (typeof request === 'string' ? request : request.url);
    const makeCache = (name) => {
        const entries = new Map();
        const cache = {
            async match(request) {
                if (store.get(name) !== cache) throw new Error('InvalidStateError');
                const hit = entries.get(keyOf(request));
                return hit ? hit.clone() : undefined;
            },
            async put(request, response) {
                if (store.get(name) !== cache) throw new Error('InvalidStateError');
                if (response.status !== 200) throw new TypeError('Only 200 responses may be stored');
                entries.set(keyOf(request), response.clone());
            },
        };
        return cache;
    };
    return {
        keys: async () => [...store.keys()],
        open: async (name) => {
            if (!store.has(name)) store.set(name, makeCache(name));
            return store.get(name);
        },
        delete: async (name) => store.delete(name),
    };
}

/** 假服务器：页面路由按当前 build 烙 meta（/raw.html 例外——裸文件没有），
 *  其它路径回一段带 build 的文本。记录每个请求的 cache 模式。用例直接
 *  改返回对象上的字段来模拟部署/离线——fetch 读的就是同一个对象。 */
function fakeServer() {
    const server = { build: A, calls: [], offline: false, status: 200, bodies: {} };
    const isPage = (p) => p === '/' || p.startsWith('/c/') || p === '/admin' || p === '/raw.html';
    server.fetch = async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input.url);
        server.calls.push({ path: url.pathname, cache: (init && init.cache) || 'default' });
        if (server.offline) throw new TypeError('Failed to fetch');
        if (isPage(url.pathname)) {
            const meta = url.pathname === '/raw.html' ? '' : `<meta name="vc-build" content="${server.build}" />`;
            return new Response(`<!doctype html><html><head>${meta}</head><body>${url.pathname}</body></html>`);
        }
        return new Response(server.bodies[url.pathname] ?? assetBody(server.build), { status: server.status });
    };
    return server;
}

/** 导航请求。undici 不允许构造 mode 为 navigate 的 Request（只有浏览器会
 *  产生这种请求），在实例上遮蔽 mode 字段即可——SW 只读 method/url/mode。 */
function navigationRequest(url) {
    const request = new Request(url);
    Object.defineProperty(request, 'mode', { value: 'navigate' });
    return request;
}

/** 在沙箱里启动一个 SW 实例：caches 共享、内存（当前桶名）独立——
 *  再 boot 一次就等于浏览器把 SW 杀掉重启。 */
function bootSW(caches, fetch) {
    const listeners = {};
    const sandbox = {
        self: {
            location: { origin: ORIGIN },
            addEventListener: (type, fn) => (listeners[type] = fn),
            skipWaiting() {},
            clients: { claim: async () => {} },
        },
        caches,
        fetch,
        URL,
    };
    vm.createContext(sandbox);
    vm.runInContext(SOURCE, sandbox, { filename: 'sw.js' });

    /** 触发一次 fetch 事件：respondWith 收到的 Promise；直通请求为 undefined */
    const dispatch = async (request) => {
        let responded;
        listeners.fetch({ request, respondWith: (p) => (responded = Promise.resolve(p)) });
        return responded;
    };
    return {
        navigate: (p) => dispatch(navigationRequest(ORIGIN + p)),
        asset: (p, init) => dispatch(new Request(p.startsWith('http') ? p : ORIGIN + p, init)),
        async purge() {
            const posted = [];
            let done = Promise.resolve();
            listeners.message({
                data: { type: 'vc-purge-static' },
                ports: [{ postMessage: (msg) => posted.push(msg) }],
                waitUntil: (p) => (done = p),
            });
            await done;
            return posted;
        },
        async activate() {
            let done = Promise.resolve();
            listeners.activate({ waitUntil: (p) => (done = p) });
            await done;
        },
    };
}

/** 让 SW 里不 awaited 的后台刷新落完（它只排微任务，一个宏任务就够）。 */
const settle = () => new Promise((r) => setTimeout(r, 5));

describe('test-sw (public/sw.js — 静态缓存按 build 分桶)', () => {
    let caches, server, sw;
    const bucketNames = async () => (await caches.keys()).filter((n) => n.startsWith(PREFIX));
    const callsFor = (p) => server.calls.filter((c) => c.path === p);

    beforeEach(() => {
        caches = fakeCaches();
        server = fakeServer();
        sw = bootSW(caches, server.fetch);
    });

    it("a page opened after a deploy never gets the previous build's assets", async () => {
        await (await sw.navigate('/')).text();
        (await (await sw.asset(APP)).text()).should.equal(assetBody(A));
        (await bucketNames()).should.eql([PREFIX + A]);

        // 部署：build 变了。普通打开一次——HTML 是新的，随后的 js 也必须是新的，
        // 且没有「下一次刷新」可等
        server.build = B;
        await (await sw.navigate('/')).text();
        (await bucketNames()).should.eql([PREFIX + B]);
        (await (await sw.asset(APP)).text()).should.equal(assetBody(B));
    });

    it('every static fetch revalidates with the server instead of trusting the HTTP cache', async () => {
        await (await sw.navigate('/')).text();
        await (await sw.asset(APP)).text();
        callsFor(APP)
            .map((c) => c.cache)
            .should.eql(['no-cache']);
    });

    it('within one build the bucket serves instantly and refreshes in the background', async () => {
        await (await sw.navigate('/')).text();
        await (await sw.asset(APP)).text();

        // 同 build 再次导航：不换桶、旧桶不动
        await (await sw.navigate('/')).text();
        (await bucketNames()).should.eql([PREFIX + A]);

        // 桶里有：先端缓存，同时后台带条件头回源
        server.bodies[APP] = '// revalidated\n';
        const served = await sw.asset(APP);
        (await served.text()).should.equal(assetBody(A));
        callsFor(APP).at(-1).cache.should.equal('no-cache');
        // 后台刷新落桶：下一次就是新字节
        await settle();
        (await (await sw.asset(APP)).text()).should.equal('// revalidated\n');
    });

    it('a restarted worker (no memory) keeps using the existing bucket', async () => {
        await (await sw.navigate('/')).text();
        await (await sw.asset(APP)).text();
        const reborn = bootSW(caches, server.fetch);
        // 离线也能端出来 = 确实命中了现存桶，而不是回源
        server.offline = true;
        (await (await reborn.asset(APP)).text()).should.equal(assetBody(A));
        (await bucketNames()).should.eql([PREFIX + A]); // 没有冒出 unknown 桶
    });

    it('assets requested before any navigation land in a temporary bucket that the first build-tagged navigation reclaims', async () => {
        await (await sw.asset(APP)).text();
        (await bucketNames()).should.eql([PREFIX + 'unknown']);
        await (await sw.navigate('/')).text();
        (await bucketNames()).should.eql([PREFIX + A]);
    });

    it('a navigation response without a build id keeps the current bucket', async () => {
        await (await sw.navigate('/')).text();
        await (await sw.navigate('/raw.html')).text();
        (await bucketNames()).should.eql([PREFIX + A]);
        const stored = await (await caches.open(PREFIX + A)).match(ORIGIN + '/raw.html');
        (stored === undefined).should.be.false();
    });

    it('vc-purge-static drops every static bucket and acks', async () => {
        await (await sw.navigate('/')).text();
        await (await sw.asset(APP)).text();
        // ack 对象诞生在沙箱 realm，should 的 eql 会比原型——只看字段
        const posted = await sw.purge();
        posted.length.should.equal(1);
        posted[0].ok.should.be.true();
        (await bucketNames()).should.be.empty();
    });

    it("activate drops the previous strategy's bucket but keeps per-build and image buckets", async () => {
        await caches.open('vc-static-v3');
        await caches.open('vc-img-v2');
        await caches.open(PREFIX + A);
        await sw.activate();
        (await caches.keys()).sort().should.eql(['vc-img-v2', PREFIX + A].sort());
    });

    it('/api/**, /socket.io/**, non-GET and cross-origin requests never reach the cache logic', async () => {
        const untouched = async (promise) => ((await promise) === undefined).should.be.true();
        await untouched(sw.asset('/api/version'));
        await untouched(sw.asset('/socket.io/?EIO=4'));
        await untouched(sw.asset(APP, { method: 'POST' }));
        await untouched(sw.asset('https://cdn.example.com/x.js'));
        server.calls.should.be.empty();
        (await bucketNames()).should.be.empty();
    });

    it('a 206 partial response is passed through but never cached', async () => {
        await (await sw.navigate('/')).text();
        server.status = 206;
        const res = await sw.asset('/sounds/ding.ogg');
        res.status.should.equal(206);
        const stored = await (await caches.open(PREFIX + A)).match(ORIGIN + '/sounds/ding.ogg');
        (stored === undefined).should.be.true();
    });

    it('offline: navigations fall back to the cached shell and cached assets win', async () => {
        await (await sw.navigate('/c/room')).text();
        await (await sw.asset(APP)).text();
        server.offline = true;
        (await (await sw.navigate('/c/room')).text()).should.containEql('/c/room');
        (await (await sw.navigate('/c/never-opened')).text()).should.containEql('<head>'); // shell
        (await (await sw.asset(APP)).text()).should.equal(assetBody(A));
        await sw.asset('/js/missing.js').should.be.rejected();
    });
});
