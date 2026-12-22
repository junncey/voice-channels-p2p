'use strict';

// npx mocha tests/test-admin-login.js --exit
//
// 管理后台登录（specs/admin-login.md）：图形验证码 + 用户名 + 密码。
// 这里起一个只挂了 admin REST 面的独立 express 实例——
// test-server.js 的真实实例里 admin 与 host 登录共用一个按 IP
// 计数的限流器（5 次 / 15 分钟），失败路径的用例放这边才不会
// 烧掉那边的额度。验证码挑战的时间与随机由本文件注入（不依赖
// 真实等待），答案经 captcha.peek 取得——测试不做 OCR。

require('should');

const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');

const { registerAdminApi } = require('../app/src/adminApi');
const { createCaptchaStore } = require('../app/src/captcha');
const ChannelStore = require('../app/src/channelStore');

const SECRET = 'admin-login-test-secret';
const PASSWORD = 's3cret-pw';
const CLIENT_IP = '203.0.113.7';

/**
 * 起一个只注册了 /api/admin/* 与 /api/host/* 的实例。
 * `adminUsername` 传 undefined 即模拟早于该键的旧 config.js。
 * @returns {Promise<{url: string, logs: Array, captcha: object, clock: {now: number}, close: () => Promise<void>}>}
 */
async function startConsole({ adminUsername, adminPassword = PASSWORD, consoleEnabled = true } = {}) {
    const app = express();
    app.use(express.json());
    const logs = [];
    const record =
        (level) =>
        (...args) =>
            logs.push([level, ...args]);
    const clock = { now: 1_700_000_000_000 }; // 验证码挑战用的可拨时钟
    const captcha = createCaptchaStore({ now: () => clock.now });
    registerAdminApi(app, {
        rooms: {},
        channelStore: {},
        chatStore: {},
        audit: { tail: () => [], record() {} },
        log: { info: record('info'), warn: record('warn'), error: record('error') },
        consoleEnabled,
        channelsCfg: { adminUsername, adminPassword, adminJwtSecret: SECRET },
        tempRoomsEnabled: () => true,
        loginLimiter: (req, res, next) => next(),
        captcha,
        signConsoleToken: (payload) => jwt.sign(payload, SECRET, { algorithm: 'HS256', expiresIn: '1h' }),
        verifyConsoleToken: (token) => {
            try {
                return jwt.verify(token, SECRET, { algorithms: ['HS256'] });
            } catch {
                return null;
            }
        },
        safeEqualStrings: ChannelStore.constantTimeEquals,
        getIP: () => CLIENT_IP,
        scheduledBackup: null,
    });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return {
        url: `http://127.0.0.1:${server.address().port}`,
        logs,
        captcha,
        clock,
        close: () => new Promise((resolve) => server.close(resolve)),
    };
}

function postLogin(svc, body) {
    const init = { method: 'POST', headers: { 'Content-Type': 'application/json' } };
    return fetch(svc.url + '/api/admin/login', body === undefined ? init : { ...init, body: JSON.stringify(body) });
}

/** 去掉全部配色后的 SVG 标记——两份配色的几何必须完全一致。 */
const stripColors = (svg) => svg.replace(/#[0-9a-f]{6}/gi, 'C');

/** 取一个新挑战并经 peek 拿到答案；顺带断言签发形状（验收 12）。 */
async function solveCaptcha(svc) {
    const res = await fetch(svc.url + '/api/admin/captcha');
    res.status.should.equal(200);
    res.headers.get('cache-control').should.equal('no-store');
    const { id, imageDark, imageLight } = await res.json();
    id.should.be.a.String();
    imageDark.should.startWith('data:image/svg+xml;base64,');
    imageLight.should.startWith('data:image/svg+xml;base64,');
    const darkSvg = Buffer.from(imageDark.slice(imageDark.indexOf(',') + 1), 'base64').toString('utf8');
    const lightSvg = Buffer.from(imageLight.slice(imageLight.indexOf(',') + 1), 'base64').toString('utf8');
    for (const svg of [darkSvg, lightSvg]) {
        svg.should.not.containEql('<text'); // 答案只以描边路径存在（验收 12）
        svg.should.containEql('<path');
    }
    darkSvg.should.containEql('#26241f'); // 深色主题：深底浅字
    lightSvg.should.containEql('#ffffff'); // 浅色主题：白底黑字
    stripColors(darkSvg).should.equal(stripColors(lightSvg));
    const text = svc.captcha.peek(id);
    text.should.be.a.String().and.have.length(4);
    return { captchaId: id, captchaText: text };
}

/** 带一组有效验证码的登录；body 里的字段优先（验证码字段原样保留）。 */
async function postLoginOk(svc, body = {}) {
    const solved = await solveCaptcha(svc);
    return postLogin(svc, { username: 'ops', password: PASSWORD, ...solved, ...body });
}

describe('test-admin-login (captcha + username + password)', () => {
    let svc;
    afterEach(async () => {
        if (svc) await svc.close();
        svc = null;
    });

    describe('with a configured username', () => {
        beforeEach(async () => {
            svc = await startConsole({ adminUsername: 'ops' });
        });

        it('should issue a token when the captcha, username and password all match', async () => {
            const res = await postLoginOk(svc);
            res.status.should.equal(200);
            const { token } = await res.json();
            should.exist(token);
            // 签出来的 token 必须真的能打开受保护的管理端路由
            const guarded = await fetch(svc.url + '/api/admin/audit', {
                headers: { Authorization: `Bearer ${token}` },
            });
            guarded.status.should.equal(200);
        });

        it('should reject a wrong username even when the password is right', async () => {
            (await postLoginOk(svc, { username: 'root' })).status.should.equal(401);
        });

        it('should reject a wrong password even when the username is right', async () => {
            (await postLoginOk(svc, { password: 'nope' })).status.should.equal(401);
        });

        it('should answer a wrong username and a wrong password identically', async () => {
            const wrongUser = await postLoginOk(svc, { username: 'root' });
            const wrongPass = await postLoginOk(svc, { password: 'nope' });
            wrongPass.status.should.equal(wrongUser.status);
            (await wrongPass.text()).should.equal(await wrongUser.text());
        });

        it('should trim the submitted username but never the password', async () => {
            (await postLoginOk(svc, { username: '  ops \n' })).status.should.equal(200);
            (await postLoginOk(svc, { password: ` ${PASSWORD}` })).status.should.equal(401);
        });

        it('should log the submitted username on failure and the matched one on success', async () => {
            await postLoginOk(svc, { username: 'root' });
            await postLoginOk(svc);
            svc.logs.should.matchEach(function (entry) {
                return ['warn', 'info'].includes(entry[0]);
            });
            svc.logs[0].should.eql(['warn', 'Admin login failed', { ip: CLIENT_IP, username: 'root' }]);
            svc.logs[1].should.eql(['info', 'Admin login ok', { ip: CLIENT_IP, username: 'ops' }]);
        });

        it('should still issue a bare { role: "admin" } token', async () => {
            const { token } = await (await postLoginOk(svc)).json();
            jwt.decode(token).should.have.properties({ role: 'admin' });
        });
    });

    describe('request shape', () => {
        beforeEach(async () => {
            svc = await startConsole({ adminUsername: 'ops' });
        });

        it('should 400 when only a password is sent (the pre-username client shape)', async () => {
            const solved = await solveCaptcha(svc);
            const res = await postLogin(svc, { password: PASSWORD, ...solved });
            res.status.should.equal(400);
            (await res.json()).error.should.equal('Missing username or password');
        });

        it('should 400 when the username is missing, empty, or not a string', async () => {
            for (const body of [
                {},
                { username: '', password: PASSWORD },
                { username: 42, password: PASSWORD },
                { username: ['ops'], password: PASSWORD },
                { username: { toString: () => 'ops' }, password: PASSWORD },
            ]) {
                const res = await postLogin(svc, body);
                res.status.should.equal(400, JSON.stringify(body));
            }
        });

        it('should 400 when the password is missing or not a string', async () => {
            for (const body of [{ username: 'ops' }, { username: 'ops', password: 1234 }]) {
                const res = await postLogin(svc, body);
                res.status.should.equal(400, JSON.stringify(body));
            }
        });

        it('should 400 when there is no JSON body at all', async () => {
            (await postLogin(svc, undefined)).status.should.equal(400);
        });

        it('should treat an over-long username as a plain mismatch (401)', async () => {
            (await postLoginOk(svc, { username: 'x'.repeat(65) })).status.should.equal(401);
        });
    });

    describe('login captcha', () => {
        beforeEach(async () => {
            svc = await startConsole({ adminUsername: 'ops' });
        });

        it('should issue theme variants of one geometry without machine-readable text', async () => {
            // 双变体 data URL、无 <text>、两份去色后一致——断言都在辅助函数里
            await solveCaptcha(svc);
        });

        it('should 400 with a dedicated error when the captcha fields are missing or not strings', async () => {
            for (const extra of [
                {},
                { captchaId: null, captchaText: null },
                { captchaId: 42 },
                { captchaText: 42 },
                { captchaId: ['x'] },
            ]) {
                const res = await postLogin(svc, { username: 'ops', password: PASSWORD, ...extra });
                res.status.should.equal(400, JSON.stringify(extra));
                (await res.json()).error.should.equal('Missing captcha');
            }
        });

        it('should 400 when the answer is wrong', async () => {
            const solved = await solveCaptcha(svc);
            const wrong = solved.captchaText.slice(0, 3) + (solved.captchaText[3] === 'A' ? 'B' : 'A');
            const res = await postLogin(svc, { username: 'ops', password: PASSWORD, ...solved, captchaText: wrong });
            res.status.should.equal(400);
            (await res.json()).error.should.equal('invalid captcha');
        });

        it('should 400 for an unknown challenge id', async () => {
            const res = await postLogin(svc, {
                username: 'ops',
                password: PASSWORD,
                captchaId: 'no-such-id',
                captchaText: 'AAAA',
            });
            res.status.should.equal(400);
            (await res.json()).error.should.equal('invalid captcha');
        });

        it('should accept the answer case-insensitively', async () => {
            const solved = await solveCaptcha(svc);
            const res = await postLogin(svc, {
                username: 'ops',
                password: PASSWORD,
                captchaId: solved.captchaId,
                captchaText: solved.captchaText.toLowerCase(),
            });
            res.status.should.equal(200);
        });

        it('should consume a challenge after a failed try even when the next answer is right', async () => {
            const solved = await solveCaptcha(svc);
            const wrong = solved.captchaText.slice(0, 3) + (solved.captchaText[3] === 'A' ? 'B' : 'A');
            (
                await postLogin(svc, { username: 'ops', password: PASSWORD, ...solved, captchaText: wrong })
            ).status.should.equal(400);
            (await postLogin(svc, { username: 'ops', password: PASSWORD, ...solved })).status.should.equal(400);
        });

        it('should not accept a challenge twice after a successful login', async () => {
            const solved = await solveCaptcha(svc);
            (await postLogin(svc, { username: 'ops', password: PASSWORD, ...solved })).status.should.equal(200);
            (await postLogin(svc, { username: 'ops', password: PASSWORD, ...solved })).status.should.equal(400);
        });

        it('should reject an expired challenge', async () => {
            const solved = await solveCaptcha(svc);
            svc.clock.now += 5 * 60 * 1000 + 1;
            const res = await postLogin(svc, { username: 'ops', password: PASSWORD, ...solved });
            res.status.should.equal(400);
            (await res.json()).error.should.equal('invalid captcha');
        });

        it('should only reach the credentials when the captcha passes', async () => {
            // 验证码对、凭证错 → 401（而不是 400）：验证码先过才进凭证比对
            const solved = await solveCaptcha(svc);
            (await postLogin(svc, { username: 'root', password: PASSWORD, ...solved })).status.should.equal(401);
        });

        it('should 404 the captcha endpoint when the console is disabled', async () => {
            await svc.close();
            svc = await startConsole({ adminUsername: 'ops', consoleEnabled: false });
            (await fetch(svc.url + '/api/admin/captcha')).status.should.equal(404);
            // 直接发登录请求（postLoginOk 会先取验证码，在这里必然 404）
            (await postLogin(svc, { username: 'ops', password: PASSWORD })).status.should.equal(404);
        });
    });

    describe('username source', () => {
        it('should fall back to "admin" when the config key is absent (an old config.js)', async () => {
            svc = await startConsole({ adminUsername: undefined });
            (await postLoginOk(svc, { username: 'admin' })).status.should.equal(200);
            (await postLoginOk(svc, { username: 'ops' })).status.should.equal(401);
        });

        it('should fall back to "admin" when the configured value is blank', async () => {
            for (const adminUsername of ['', '   ']) {
                await svc?.close();
                svc = await startConsole({ adminUsername });
                (await postLoginOk(svc, { username: 'admin' })).status.should.equal(200);
            }
        });

        it('should strip surrounding whitespace from the configured value', async () => {
            svc = await startConsole({ adminUsername: ' ops ' });
            (await postLoginOk(svc, { username: 'ops' })).status.should.equal(200);
            (await postLoginOk(svc, { username: 'admin' })).status.should.equal(401);
        });

        it('should compare the configured username verbatim, never through checkXSS', async () => {
            // 含标记字符的用户名：若被 DOMPurify 清洗就永远对不上
            svc = await startConsole({ adminUsername: 'a<b>&c' });
            (await postLoginOk(svc, { username: 'a<b>&c' })).status.should.equal(200);
        });
    });

    describe('disabled console', () => {
        beforeEach(async () => {
            svc = await startConsole({ adminUsername: 'ops', consoleEnabled: false });
        });

        it('should 404 regardless of the credentials sent', async () => {
            for (const body of [
                { username: 'ops', password: PASSWORD },
                { username: 'nope', password: 'nope' },
                undefined,
            ]) {
                const res = await postLogin(svc, body);
                res.status.should.equal(404, JSON.stringify(body));
            }
        });
    });
});
