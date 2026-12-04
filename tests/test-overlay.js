'use strict';

// npx mocha tests/test-overlay.js --exit
//
// 弹层的键盘与读屏可达性（specs/ui-design-system.md「键盘与读屏」）：
// 模态经 openOverlay / closeOverlay 开关——Esc 关闭、Tab 在弹层内循环、
// 关闭后焦点归还；页面标记里的对话框角色、词典驱动的无障碍名，
// 以及图片灯箱的焦点管理。用 jsdom 驱动真实的 core 模块。
//
// 这里刻意**不**加载词典（不调用 initI18n）：i18n 的词典是模块级缓存，
// 加载一次会泄漏给同一进程里后面的套件——test-share-sound 断言的就是
// 词典缺席时 t() 回退的键名。词典键的存在性直接读 zh/en 文件核对。

require('should');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const dict = (lang) => JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'lang', `${lang}.json`), 'utf8'));
const zh = dict('zh');
const en = dict('en');
const page = (name) => fs.readFileSync(path.join(ROOT, 'public', name), 'utf8');

const FIXTURE = `<!doctype html><html><body>
    <button id="openBtn" type="button">open</button>
    <div id="one" class="overlay hidden">
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="oneTitle">
            <h2 id="oneTitle">One</h2>
            <button id="hiddenBtn" type="button" class="hidden">hidden</button>
            <div class="hidden"><button id="branchBtn" type="button">in a hidden branch</button></div>
            <button id="disabledBtn" type="button" disabled>disabled</button>
            <input id="first" class="input" />
            <button id="mid" type="button">mid</button>
            <button id="last" type="button">last</button>
        </div>
    </div>
    <div id="two" class="overlay hidden"><div class="modal"><button id="twoBtn" type="button">two</button></div></div>
    <div id="toasts" class="toasts" role="status" aria-live="polite"></div>
</body></html>`;

describe('test-overlay (modal keyboard & screen-reader access)', () => {
    let overlay;
    let i18n;
    let doc;
    let win;

    /** 在节点上派发键盘事件（模拟用户按键），返回事件以便检查 defaultPrevented。 */
    function press(target, key, { shiftKey = false } = {}) {
        const event = new win.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        return event;
    }

    before(async () => {
        // 全局设置放在套件钩子里：加载期设置会被其他 jsdom 套件
        // 在 mocha 的文件装载阶段覆盖
        const dom = new JSDOM(FIXTURE, { url: 'http://localhost/', pretendToBeVisual: true });
        global.document = doc = dom.window.document;
        global.window = win = dom.window;
        global.HTMLElement = dom.window.HTMLElement;
        const { importBrowserModule } = require('./helpers');
        overlay = await importBrowserModule('public/js/core/overlay.js');
        i18n = await importBrowserModule('public/js/core/i18n.js');
    });

    afterEach(() => {
        // 模块级的登记表跨用例存活：每个用例从干净状态出发
        for (const id of ['one', 'two']) overlay.closeOverlay(doc.getElementById(id));
    });

    describe('openOverlay / closeOverlay', () => {
        it('moves focus to the first focusable control and gives it back to the trigger on close', () => {
            const trigger = doc.getElementById('openBtn');
            trigger.focus();
            overlay.openOverlay(doc.getElementById('one'));

            doc.getElementById('one').classList.contains('hidden').should.be.false();
            // 被 hidden 类藏起的按钮（单个与整支）和禁用控件都不算
            doc.activeElement.id.should.equal('first');

            overlay.closeOverlay(doc.getElementById('one'));
            doc.getElementById('one').classList.contains('hidden').should.be.true();
            doc.activeElement.should.equal(trigger);
        });

        it('honours an explicit focus target', () => {
            overlay.openOverlay(doc.getElementById('one'), { focus: doc.getElementById('last') });
            doc.activeElement.id.should.equal('last');
        });

        it('restores focus to an explicit trigger when the opener had no focus', () => {
            // 后台的「恢复备份」经文件选择器打开：那一刻没有活动元素可记
            doc.activeElement.blur();
            should.equal(doc.activeElement, doc.body);
            overlay.openOverlay(doc.getElementById('one'), { trigger: doc.getElementById('openBtn') });
            overlay.closeOverlay(doc.getElementById('one'));
            doc.activeElement.id.should.equal('openBtn');
        });

        it('does not move focus when an already-open overlay is opened again', () => {
            // 审计面板内的「刷新」重新走打开流程——焦点必须留在刷新按钮上
            const trigger = doc.getElementById('openBtn');
            trigger.focus();
            overlay.openOverlay(doc.getElementById('one'));
            doc.getElementById('last').focus();

            overlay.openOverlay(doc.getElementById('one'), { focus: doc.getElementById('first') });
            doc.activeElement.id.should.equal('last');

            overlay.closeOverlay(doc.getElementById('one'));
            doc.activeElement.should.equal(trigger); // 触发元素不被弹层内的活动元素顶替
        });
    });

    describe('document-level keys (bindOverlayKeys)', () => {
        before(() => overlay.bindOverlayKeys());

        it('Escape runs the close action the caller registered, then focus returns', () => {
            let closes = 0;
            const one = doc.getElementById('one');
            doc.getElementById('openBtn').focus();
            overlay.openOverlay(one, {
                onClose: () => {
                    closes++;
                    overlay.closeOverlay(one);
                },
            });

            const event = press(doc.activeElement, 'Escape');
            event.defaultPrevented.should.be.true();
            closes.should.equal(1);
            one.classList.contains('hidden').should.be.true();
            doc.activeElement.id.should.equal('openBtn');
        });

        it('lets a leaf popup that swallows Escape keep the modal open', () => {
            // dropdown.js 的捕获阶段处理器 stopPropagation：Esc 只关最上面的一层
            let closes = 0;
            const one = doc.getElementById('one');
            overlay.openOverlay(one, { onClose: () => void closes++ });
            const swallow = (event) => event.key === 'Escape' && event.stopPropagation();
            doc.addEventListener('keydown', swallow, true);
            try {
                press(doc.activeElement, 'Escape');
            } finally {
                doc.removeEventListener('keydown', swallow, true);
            }
            closes.should.equal(0);
            one.classList.contains('hidden').should.be.false();
        });

        it('leaves an overlay without a registered close action alone on Escape', () => {
            const two = doc.getElementById('two');
            overlay.openOverlay(two);
            const event = press(doc.activeElement, 'Escape');
            event.defaultPrevented.should.be.false();
            two.classList.contains('hidden').should.be.false();
        });

        it('cycles Tab inside the top overlay and never reaches the page behind', () => {
            const trigger = doc.getElementById('openBtn');
            trigger.focus();
            overlay.openOverlay(doc.getElementById('one'));
            const inside = doc.getElementById('one').querySelector('.modal');

            // 中段交给浏览器（jsdom 不实现 Tab 的默认焦点遍历，只断言事件没被拦）
            press(doc.activeElement, 'Tab').defaultPrevented.should.be.false();
            doc.activeElement.id.should.equal('first');

            // 末位再往前 → 绕回首个
            doc.getElementById('last').focus();
            press(doc.activeElement, 'Tab').defaultPrevented.should.be.true();
            doc.activeElement.id.should.equal('first');

            // 首位再往后 → 绕到末位
            press(doc.activeElement, 'Tab', { shiftKey: true }).defaultPrevented.should.be.true();
            doc.activeElement.id.should.equal('last');

            // 连按多轮仍在弹层内
            for (let i = 0; i < 5; i++) press(doc.activeElement, 'Tab');
            inside.contains(doc.activeElement).should.be.true();
            doc.activeElement.tagName.should.not.equal('HTML');

            overlay.closeOverlay(doc.getElementById('one'));
            doc.activeElement.should.equal(trigger);
        });

        it('only manages overlays opened through the helper', () => {
            // 未登记的弹层不受 Esc / Tab 处理器影响
            const stray = doc.createElement('div');
            stray.className = 'overlay';
            stray.innerHTML = '<button id="strayBtn" type="button">stray</button>';
            doc.body.append(stray);
            try {
                stray.querySelector('#strayBtn').focus();
                press(doc.activeElement, 'Tab').defaultPrevented.should.be.false();
                press(doc.activeElement, 'Escape').defaultPrevented.should.be.false();
                stray.classList.contains('hidden').should.be.false();
            } finally {
                stray.remove();
            }
        });
    });

    describe('lightbox (chatShared.createLightbox)', () => {
        it('is a dialog that takes focus and gives it back to the image', async () => {
            const { createLightbox } = await require('./helpers').importBrowserModule('public/js/core/chatShared.js');
            const image = doc.createElement('img');
            image.tabIndex = 0;
            doc.body.append(image);
            image.focus();

            const lightbox = createLightbox('Save');
            lightbox.open('data:image/png;base64,AAAA', 'a photo');
            const node = doc.querySelector('.lightbox');
            should.exist(node);
            node.getAttribute('role').should.equal('dialog');
            node.getAttribute('aria-modal').should.equal('true');
            node.getAttribute('aria-label').should.equal('a photo');
            const download = node.querySelector('.lightbox-bar a');
            doc.activeElement.should.equal(download);

            // Tab 留在灯箱里（下载按钮是唯一的可聚焦控件）
            press(download, 'Tab').defaultPrevented.should.be.true();
            doc.activeElement.should.equal(download);

            press(download, 'Escape');
            should.equal(doc.querySelector('.lightbox'), null);
            doc.activeElement.should.equal(image);

            // 点背景同样关闭并归还
            lightbox.open('data:image/png;base64,AAAA', 'a photo');
            doc.querySelector('.lightbox').click();
            should.equal(doc.querySelector('.lightbox'), null);
            doc.activeElement.should.equal(image);
            image.remove();
        });
    });

    describe('message rows (chat.js)', () => {
        const IMG = 'data:image/png;base64,iVBORw0KGgo=';
        let chat;

        beforeEach(async () => {
            const mod = await require('./helpers').importBrowserModule('public/js/core/chat.js');
            const list = doc.createElement('div');
            list.id = 'list';
            doc.body.append(list);
            chat = mod.initChat(list, {
                emptyText: 'empty',
                deletedText: 'recalled',
                editedText: '(edited)',
                mentionNames: () => [],
                selfName: () => 'QA',
                onReply() {},
                onReact() {},
                onEdit() {},
                onDelete() {},
                // 页面经词典给出的名称（channel.js 的装配）
                actionLabels: {
                    reply: '回复这条消息',
                    react: '添加回应',
                    edit: '编辑消息',
                    recall: '撤回消息',
                },
            });
        });

        afterEach(() => doc.getElementById('list')?.remove());

        it('names the icon-only row actions with the translated labels', () => {
            chat.add({ name: 'QA', text: 'hello', self: true, time: new Date(1000) });
            const labelled = [...doc.querySelectorAll('#list .msg-action-btn')].map(
                (btn) => `${btn.getAttribute('aria-label')}|${btn.title}`
            );
            labelled.should.eql([
                '回复这条消息|回复这条消息',
                '添加回应|添加回应',
                '编辑消息|编辑消息',
                '撤回消息|撤回消息',
            ]);
        });

        it('falls back to the bare key when the page supplies no label', async () => {
            const mod = await require('./helpers').importBrowserModule('public/js/core/chat.js');
            const list = doc.createElement('div');
            doc.body.append(list);
            const bare = mod.initChat(list, { onReply() {}, mentionNames: () => [], selfName: () => 'QA' });
            bare.add({ name: 'bob', text: 'hi', time: new Date(1000) });
            list.querySelector('.msg-action-btn').getAttribute('aria-label').should.equal('reply');
            list.remove();
        });

        it('exposes images as buttons that open the lightbox from the keyboard', () => {
            chat.addImage({ name: 'bob', src: IMG, alt: 'bob 的图片', time: new Date(1000) });
            const image = doc.querySelector('#list .msg-image');
            image.getAttribute('role').should.equal('button');
            image.getAttribute('tabindex').should.equal('0');
            image.getAttribute('alt').should.equal('bob 的图片');

            image.focus();
            press(image, 'Enter').defaultPrevented.should.be.true();
            const lightbox = doc.querySelector('.lightbox');
            should.exist(lightbox);
            lightbox.getAttribute('aria-label').should.equal('bob 的图片');
            doc.activeElement.should.equal(lightbox.querySelector('.lightbox-bar a'));

            press(doc.activeElement, 'Escape');
            should.equal(doc.querySelector('.lightbox'), null);
            doc.activeElement.should.equal(image);
        });
    });

    describe('static markup', () => {
        const PAGES = ['index.html', 'channel.html', 'admin.html'];

        it('marks every modal as a dialog labelled by its own heading', () => {
            const modals = [];
            for (const name of PAGES) {
                const dom = new JSDOM(page(name));
                for (const overlayEl of dom.window.document.querySelectorAll('.overlay.hidden')) {
                    const dialog = overlayEl.querySelector('[role="dialog"]');
                    should.exist(dialog, `${name}: #${overlayEl.id} has no role="dialog"`);
                    dialog.getAttribute('aria-modal').should.equal('true', `${name}: #${overlayEl.id}`);
                    const heading = dom.window.document.getElementById(dialog.getAttribute('aria-labelledby') || '');
                    should.exist(heading, `${name}: #${overlayEl.id} aria-labelledby points nowhere`);
                    heading.tagName.should.equal('H2', `${name}: #${overlayEl.id}`);
                    dialog.contains(heading).should.be.true(`${name}: #${overlayEl.id}`);
                    modals.push(`${name}#${overlayEl.id}`);
                }
            }
            // 首页一个 + 频道页三个 + 后台六个——新增模态时在这里登记
            modals.should.eql([
                'index.html#clearModal',
                'channel.html#hostModal',
                'channel.html#renameModal',
                'channel.html#settingsModal',
                'admin.html#editorModal',
                'admin.html#settingsModal',
                'admin.html#confirmModal',
                'admin.html#statsModal',
                'admin.html#auditModal',
                'admin.html#restoreModal',
            ]);
        });

        it('announces toasts through a status live region on every page', () => {
            for (const name of PAGES) {
                const box = new JSDOM(page(name)).window.document.getElementById('toasts');
                should.exist(box, name);
                box.getAttribute('role').should.equal('status', name);
                box.getAttribute('aria-live').should.equal('polite', name);
            }
        });

        it('never hard-codes the language of an accessible name', () => {
            // aria-label 压过 title：写死英文的话中文用户的读屏会念 "deafen"
            page('channel.html').should.not.match(/aria-label="/);
            page('admin.html').should.not.match(/aria-label="/);
            page('index.html').should.not.match(/aria-label="/);
        });

        it('resolves every data-i18n-aria key in both dictionaries', () => {
            let seen = 0;
            for (const name of PAGES) {
                for (const [, key] of page(name).matchAll(/data-i18n-aria="([^"]+)"/g)) {
                    seen++;
                    should.exist(zh[key], `zh is missing ${key} (${name})`);
                    should.exist(en[key], `en is missing ${key} (${name})`);
                }
            }
            seen.should.be.above(0);
        });

        it('carries the dictionary entries the page code asks for', () => {
            // 只靠标记扫描抓不到脚本里 t() 的键
            for (const key of [
                'chat.actionReply',
                'chat.actionReact',
                'chat.actionEdit',
                'chat.actionRecall',
                'chat.removeImage',
                'chat.sendImageShort',
                'channel.userVolume',
            ]) {
                should.exist(zh[key], `zh is missing ${key}`);
                should.exist(en[key], `en is missing ${key}`);
            }
        });

        it('writes aria-label through the dictionary lookup (applyStaticTranslations)', () => {
            // 词典缺席时 t() 回退为键名——足以证明 data-i18n-aria 经 t() 写入
            // aria-label，且与 data-i18n-title 走同一条路
            const button = doc.createElement('button');
            button.setAttribute('data-i18n-aria', 'channel.search');
            button.setAttribute('data-i18n-title', 'channel.search');
            doc.body.append(button);
            try {
                i18n.applyStaticTranslations();
                button.getAttribute('aria-label').should.equal('channel.search');
                button.getAttribute('title').should.equal('channel.search');
                button.textContent.should.equal(''); // 名称不靠可见文字
            } finally {
                button.remove();
            }
        });
    });
});
