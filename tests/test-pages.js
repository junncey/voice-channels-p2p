'use strict';

// npx mocha tests/test-pages.js --exit
//
// 页面级回归：把真实的页面 HTML 装进 jsdom，加载真实的页面模块
// （index.js / admin.js），用可改写的 fetch 桩驱动。页面模块在 import
// 时就 boot，所以一切从外部观察 DOM。覆盖只存在于页面装配层的两类行为：
// 模态的 Esc / Tab / 焦点归还接线（specs/ui-design-system.md「键盘与读屏」），
// 以及「轮询结果没变就不重绘」（否则列表里的键盘焦点被周期性摧毁）。

require('should');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const CHANNELS = [
    {
        id: 'night-talk',
        name: '周五夜聊',
        description: 'd',
        public: true,
        online: 1,
        maxParticipants: 8,
        hasPassword: false,
        temporary: false,
    },
    {
        id: 'lobby',
        name: 'Lobby',
        description: '',
        public: true,
        online: 0,
        maxParticipants: 8,
        hasPassword: true,
        temporary: true,
    },
];

/** 等条件成立（页面 boot 是异步的）。 */
async function until(cond, what) {
    for (let i = 0; i < 300; i++) {
        if (cond()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`timed out waiting for ${what}`);
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

/**
 * 装起一个页面：真实 HTML + 浏览器全局门面 + 按路由应答的 fetch 桩 +
 * 被捕获的 setInterval（轮询由测试手动触发）。全局在 restore() 里
 * 逐个还原——其他 jsdom 套件各管各的，不能把这里的门面留给它们。
 * @param {string} htmlFile 如 'index.html'
 * @param {function(string, object): object|null} respond 返回响应体；null = 404
 */
async function openPage(htmlFile, respond) {
    const dom = new JSDOM(read(`public/${htmlFile}`), { url: 'http://localhost/', pretendToBeVisual: true });
    const win = dom.window;
    const saved = new Map();
    const set = (key, value) => {
        saved.set(key, Object.getOwnPropertyDescriptor(global, key));
        Object.defineProperty(global, key, { value, configurable: true, writable: true });
    };
    set('document', win.document);
    set('window', win);
    set('HTMLElement', win.HTMLElement);
    set('location', win.location); // i18n 的 resolveLang 读 location.search
    set('localStorage', win.localStorage);
    set('sessionStorage', win.sessionStorage);
    set('MutationObserver', win.MutationObserver);
    const calls = [];
    set('fetch', async (url, init = {}) => {
        calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {} });
        // 词典刻意不应答（404 → 页面回退为键名）：i18n 的词典是模块级缓存，
        // 加载一次会泄漏给同一进程里后面的套件——test-share-sound 断言的是
        // 词典缺席时 t() 回退的键名。这里的断言都不依赖译文
        const body = /\/lang\/[a-z]{2}\.json$/.test(url) ? null : respond(String(url), init);
        // 每次应答都像真实 JSON 一样给一份新对象：页面靠「与上次响应逐字段
        // 相等」判断是否重绘，共享引用会让变化对它不可见
        const json = async () => (body ? JSON.parse(JSON.stringify(body)) : {});
        return { ok: !!body, status: body ? 200 : 404, json };
    });
    const timers = [];
    set('setInterval', (fn, ms) => (timers.push({ fn, ms }), 0));
    return {
        win,
        doc: win.document,
        calls,
        timers,
        /** 触发页面以给定间隔登记的轮询（POLL_MS）。 */
        poll: (ms) => timers.find((timer) => timer.ms === ms).fn(),
        restore() {
            for (const [key, descriptor] of saved) {
                if (descriptor) Object.defineProperty(global, key, descriptor);
                else delete global[key];
            }
        },
    };
}

describe('test-pages (index / admin page wiring)', () => {
    let win;
    let doc;
    let page;

    /** 在当前活动元素上按键（模拟用户），返回事件以便检查 defaultPrevented。 */
    function press(key, { shiftKey = false } = {}) {
        const event = new win.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true });
        doc.activeElement.dispatchEvent(event);
        return event;
    }

    /** 像用户那样激活按钮：真实浏览器里被点/被回车的按钮带着焦点，
     *  程序化 click() 不会移动焦点——而焦点归还的正是打开瞬间的活动元素。 */
    function activate(id) {
        const node = doc.getElementById(id);
        node.focus();
        node.click();
    }

    /** 弹层里按文档顺序可聚焦的控件（隐藏分支除外）——Tab 序的独立参照。 */
    function tabStops(overlayId) {
        return [
            ...doc.querySelectorAll(
                `#${overlayId} button, #${overlayId} input:not([type="hidden"]), #${overlayId} select, #${overlayId} textarea, #${overlayId} a[href]`
            ),
        ].filter((node) => !node.disabled && !node.closest('.hidden'));
    }

    /** 模态的通用契约：焦点移入、Tab 两端绕回、Esc 关闭后焦点归还。 */
    async function assertModalContract(overlayId, { trigger, focused = null, settle = null }) {
        shown(overlayId).should.be.true();
        const dialog = doc.querySelector(`#${overlayId} [role="dialog"]`);
        dialog.contains(doc.activeElement).should.be.true();
        if (focused) doc.activeElement.id.should.equal(focused);
        if (settle) await settle();

        const stops = tabStops(overlayId);
        const first = stops[0];
        const last = stops.at(-1);
        last.focus();
        press('Tab').defaultPrevented.should.be.true(); // 末位再往前 → 绕回首个
        doc.activeElement.should.equal(first);
        press('Tab', { shiftKey: true }).defaultPrevented.should.be.true(); // 首位再往后 → 绕到末位
        doc.activeElement.should.equal(last);

        press('Escape').defaultPrevented.should.be.true();
        shown(overlayId).should.be.false();
        doc.activeElement.id.should.equal(trigger);
    }

    function shown(id) {
        return !doc.getElementById(id).classList.contains('hidden');
    }

    describe('index page', () => {
        let data;

        before(async () => {
            data = []; // 首屏就是空列表——首次拿到数据必须渲染（空态靠它落位）
            page = await openPage('index.html', (url) =>
                url === '/api/channels' ? { channels: data, settings: { tempRooms: true } } : null
            );
            ({ win, doc } = page);
            await require('./helpers').importBrowserModule('public/js/pages/index.js');
            await until(() => shown('emptyState'), 'the empty state on first load');
        });

        after(() => page.restore());

        it('renders the empty state on the very first load', () => {
            doc.querySelectorAll('#channelGrid .channel-card').should.have.length(0);
            shown('liveSummary').should.be.true();
        });

        it('renders cards once a poll brings channels', async () => {
            data.push(...CHANNELS);
            await page.poll(15000);
            doc.querySelectorAll('#channelGrid .channel-card').should.have.length(2);
            shown('emptyState').should.be.false();
        });

        it('does not re-render when a poll returns the same data', async () => {
            // 焦点落在第一张卡片的收藏按钮上——重绘会把它丢回 body
            const card = doc.querySelector('#channelGrid .channel-card');
            const fav = card.querySelector('.fav-btn');
            fav.focus();
            const before = page.calls.length;
            await page.poll(15000);
            page.calls.length.should.be.above(before); // 确实轮询过
            doc.querySelector('#channelGrid .channel-card').should.equal(card);
            doc.activeElement.should.equal(fav);
        });

        it('re-renders when the data changes', async () => {
            const before = doc.querySelector('#channelGrid .channel-card');
            data[1].online = 3;
            await page.poll(15000);
            doc.querySelector('#channelGrid .channel-card').should.not.equal(before);
            const lobby = [...doc.querySelectorAll('#channelGrid .channel-card')].find(
                (node) => node.getAttribute('href') === '/c/lobby'
            );
            lobby.querySelector('.channel-online').classList.contains('on').should.be.true();
        });

        it('reads the favorites once per render instead of once per card', () => {
            // 三张卡片（两张全量 + 一张收藏行）：切换收藏时读一次、
            // 随后的渲染再读一次——此前渲染是逐卡片各解析一遍 localStorage
            const reads = [];
            const real = global.localStorage;
            global.localStorage = {
                getItem: (key) => (reads.push(key), real.getItem(key)),
                setItem: (key, value) => real.setItem(key, value),
                removeItem: (key) => real.removeItem(key),
            };
            try {
                doc.querySelector('#channelGrid .channel-card .fav-btn').click(); // 收藏第一张卡片
            } finally {
                global.localStorage = real;
            }
            reads.filter((key) => key === 'vc_fav_channels').should.have.length(2);
            doc.querySelectorAll('#favGrid .channel-card').should.have.length(1);
            doc.querySelector('#favGrid .fav-btn').classList.contains('on').should.be.true();
        });

        describe('clear-data modal', () => {
            it('opens with focus on the lightest option', async () => {
                activate('clearDataBtn');
                doc.activeElement.id.should.equal('clearNickBtn'); // 「仅清除用户名」排在最前
                await assertModalContract('clearModal', { trigger: 'clearDataBtn' });
            });

            it('is announced as a dialog labelled by its heading', () => {
                const dialog = doc.querySelector('#clearModal [role="dialog"]');
                dialog.getAttribute('aria-modal').should.equal('true');
                doc.getElementById(dialog.getAttribute('aria-labelledby')).tagName.should.equal('H2');
            });
        });
    });

    describe('admin page', () => {
        let data;

        before(async () => {
            data = { channels: [], temps: [], settings: {} }; // 首屏空表：首次渲染不可跳过
            page = await openPage('admin.html', (url) => {
                if (url === '/api/admin/channels') return data;
                if (url.startsWith('/api/admin/stats')) {
                    return {
                        registeredChannels: 1,
                        tempRooms: 0,
                        onlineTotal: 1,
                        historyFiles: 1,
                        historyBytes: 2048,
                        retentionHours: 24,
                        uptimeSec: 90,
                        appVersion: '1.0',
                        nodeVersion: '24',
                        activeChannels: [],
                    };
                }
                if (url.startsWith('/api/admin/audit')) return { events: [] };
                return null;
            });
            ({ win, doc } = page);
            global.sessionStorage.setItem('vc_admin_token', 'test-token');
            await require('./helpers').importBrowserModule('public/js/pages/admin.js');
            await until(() => shown('adminEmpty'), 'the empty table on first load');
        });

        after(() => page.restore());

        const callsWith = (method) => page.calls.filter((call) => call.method === method);

        it('renders the empty table on the very first load, with the bearer token', () => {
            doc.getElementById('loginView').classList.contains('hidden').should.be.true();
            page.calls
                .find((call) => call.url === '/api/admin/channels')
                .headers.Authorization.should.equal('Bearer test-token');
        });

        it('renders rows once a poll brings channels, and keeps them while the data is unchanged', async () => {
            data.channels.push({
                id: 'talk',
                name: 'Talk',
                public: true,
                online: 1,
                maxParticipants: 8,
                hosts: ['alice'],
                updatedAt: '2026-12-01T00:00:00.000Z',
                hasPassword: false,
            });
            await page.poll(10000);
            shown('adminEmpty').should.be.false();
            const row = doc.querySelector('#channelRows tr');
            const del = row.querySelector('.actions-cell .btn.danger');
            del.focus();

            await page.poll(10000); // 数据没变
            doc.querySelector('#channelRows tr').should.equal(row);
            doc.activeElement.should.equal(del);

            data.channels[0].online = 5;
            await page.poll(10000); // 数据变了
            doc.querySelector('#channelRows tr').should.not.equal(row);
            doc.querySelector('#channelRows .count-toggle').textContent.should.equal('5');
        });

        const MODALS = [
            { id: 'settingsModal', trigger: 'tempSettingsBtn' },
            {
                id: 'editorModal',
                trigger: 'newChannelBtn',
                focused: 'fId', // 新建频道：焦点落在 ID 字段
            },
            {
                id: 'statsModal',
                trigger: 'statsBtn',
                settle: () => until(() => doc.querySelector('#statsBody .stats-cards'), 'the stats cards'),
            },
            { id: 'auditModal', trigger: 'auditBtn' },
        ];

        for (const modal of MODALS) {
            describe(modal.id, () => {
                it('takes focus, cycles Tab and gives focus back on Escape', async () => {
                    activate(modal.trigger);
                    await assertModalContract(modal.id, modal);
                });
            });
        }

        it('keeps focus on the Refresh button when the audit panel reloads in place', () => {
            activate('auditBtn');
            const refresh = doc.getElementById('auditRefreshBtn');
            refresh.focus();
            refresh.click(); // 面板开着再「刷新」：重新走打开流程，不得把焦点拽走
            doc.activeElement.should.equal(refresh);
            shown('auditModal').should.be.true();
            press('Escape');
            shown('auditModal').should.be.false();
            doc.activeElement.id.should.equal('auditBtn');
        });

        it('focuses Cancel on a delete confirmation, and Escape cancels without deleting', async () => {
            const del = doc.querySelector('#channelRows .actions-cell .btn.danger');
            del.focus();
            del.click();
            doc.activeElement.id.should.equal('confirmCancel'); // 破坏性确认的稳妥缺省
            shown('confirmModal').should.be.true();

            press('Escape');
            shown('confirmModal').should.be.false();
            doc.activeElement.should.equal(del);

            // Esc 即取消：之后点「确认」什么也不做
            doc.getElementById('confirmOk').click();
            await tick();
            callsWith('DELETE').should.have.length(0);
        });

        it('gives the restore confirmation an explicit trigger and drops the file on Escape', async () => {
            // 经文件选择器打开：那一刻没有活动元素可记
            doc.activeElement.blur();
            const input = doc.getElementById('restoreFileInput');
            Object.defineProperty(input, 'files', {
                value: [new win.File(['tar'], 'backup.tar.gz', { type: 'application/gzip' })],
                configurable: true,
            });
            input.dispatchEvent(new win.Event('change'));

            shown('restoreModal').should.be.true();
            doc.activeElement.id.should.equal('restoreCancel');
            press('Escape');
            shown('restoreModal').should.be.false();
            doc.activeElement.id.should.equal('restoreBtn');

            // 取消后待恢复的归档已丢弃：再点「确认」不会上传
            doc.getElementById('restoreOk').click();
            await tick();
            callsWith('POST')
                .filter((call) => call.url.includes('/restore'))
                .should.have.length(0);
        });
    });
});
