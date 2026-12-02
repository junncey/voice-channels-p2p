'use strict';

// npx mocha tests/test-admin-login.js --exit
//
// 管理后台登录（specs/admin-login.md）：用户名 + 密码成对校验。
// 这里起一个只挂了 admin REST 面的独立 express 实例——
// test-server.js 的真实实例里 admin 与 host 登录共用一个按 IP
// 计数的限流器（5 次 / 15 分钟），失败路径的用例放这边才不会
// 烧掉那边的额度。

require('should');

const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');

const { registerAdminApi } = require('../app/src/adminApi');
const ChannelStore = require('../app/src/channelStore');

const SECRET = 'admin-login-test-secret';
const PASSWORD = 's3cret-pw';
const CLIENT_IP = '203.0.113.7';

/**
 * 起一个只注册了 /api/admin/* 与 /api/host/* 的实例。
 * `adminUsername` 传 undefined 即模拟早于该键的旧 config.js。
 * @returns {Promise<{url: string, logs: Array, close: () => Promise<void>}>}
 */
async function startConsole({ adminUsername, adminPassword = PASSWORD, consoleEnabled = true } = {}) {
    const app = express();
    app.use(express.json());
    const logs = [];
    const record =
        (level) =>
        (...args) =>
            logs.push([level, ...args]);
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
        close: () => new Promise((resolve) => server.close(resolve)),
    };
}

function postLogin(url, body) {
    const init = { method: 'POST', headers: { 'Content-Type': 'application/json' } };
    return fetch(url + '/api/admin/login', body === undefined ? init : { ...init, body: JSON.stringify(body) });
}

describe('test-admin-login (username + password)', () => {
    let svc;
    afterEach(async () => {
        if (svc) await svc.close();
        svc = null;
    });

    describe('with a configured username', () => {
        beforeEach(async () => {
            svc = await startConsole({ adminUsername: 'ops' });
        });

        it('should issue a token when both the username and the password match', async () => {
            const res = await postLogin(svc.url, { username: 'ops', password: PASSWORD });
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
            const res = await postLogin(svc.url, { username: 'root', password: PASSWORD });
            res.status.should.equal(401);
        });

        it('should reject a wrong password even when the username is right', async () => {
            const res = await postLogin(svc.url, { username: 'ops', password: 'nope' });
            res.status.should.equal(401);
        });

        it('should answer a wrong username and a wrong password identically', async () => {
            const wrongUser = await postLogin(svc.url, { username: 'root', password: PASSWORD });
            const wrongPass = await postLogin(svc.url, { username: 'ops', password: 'nope' });
            wrongPass.status.should.equal(wrongUser.status);
            (await wrongPass.text()).should.equal(await wrongUser.text());
        });

        it('should trim the submitted username but never the password', async () => {
            (await postLogin(svc.url, { username: '  ops \n', password: PASSWORD })).status.should.equal(200);
            (await postLogin(svc.url, { username: 'ops', password: ` ${PASSWORD}` })).status.should.equal(401);
        });

        it('should log the submitted username on failure and the matched one on success', async () => {
            await postLogin(svc.url, { username: 'root', password: PASSWORD });
            await postLogin(svc.url, { username: 'ops', password: PASSWORD });
            svc.logs.should.matchEach(function (entry) {
                return ['warn', 'info'].includes(entry[0]);
            });
            svc.logs[0].should.eql(['warn', 'Admin login failed', { ip: CLIENT_IP, username: 'root' }]);
            svc.logs[1].should.eql(['info', 'Admin login ok', { ip: CLIENT_IP, username: 'ops' }]);
        });

        it('should still issue a bare { role: "admin" } token', async () => {
            const { token } = await (await postLogin(svc.url, { username: 'ops', password: PASSWORD })).json();
            jwt.decode(token).should.have.properties({ role: 'admin' });
        });
    });

    describe('request shape', () => {
        beforeEach(async () => {
            svc = await startConsole({ adminUsername: 'ops' });
        });

        it('should 400 when only a password is sent (the pre-username client shape)', async () => {
            const res = await postLogin(svc.url, { password: PASSWORD });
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
                const res = await postLogin(svc.url, body);
                res.status.should.equal(400, JSON.stringify(body));
            }
        });

        it('should 400 when the password is missing or not a string', async () => {
            for (const body of [{ username: 'ops' }, { username: 'ops', password: 1234 }]) {
                const res = await postLogin(svc.url, body);
                res.status.should.equal(400, JSON.stringify(body));
            }
        });

        it('should 400 when there is no JSON body at all', async () => {
            (await postLogin(svc.url)).status.should.equal(400);
        });

        it('should treat an over-long username as a plain mismatch (401)', async () => {
            const res = await postLogin(svc.url, { username: 'x'.repeat(65), password: PASSWORD });
            res.status.should.equal(401);
        });
    });

    describe('username source', () => {
        it('should fall back to "admin" when the config key is absent (an old config.js)', async () => {
            svc = await startConsole({ adminUsername: undefined });
            (await postLogin(svc.url, { username: 'admin', password: PASSWORD })).status.should.equal(200);
            (await postLogin(svc.url, { username: 'ops', password: PASSWORD })).status.should.equal(401);
        });

        it('should fall back to "admin" when the configured value is blank', async () => {
            for (const adminUsername of ['', '   ']) {
                await svc?.close();
                svc = await startConsole({ adminUsername });
                (await postLogin(svc.url, { username: 'admin', password: PASSWORD })).status.should.equal(200);
            }
        });

        it('should strip surrounding whitespace from the configured value', async () => {
            svc = await startConsole({ adminUsername: ' ops ' });
            (await postLogin(svc.url, { username: 'ops', password: PASSWORD })).status.should.equal(200);
            (await postLogin(svc.url, { username: 'admin', password: PASSWORD })).status.should.equal(401);
        });

        it('should compare the configured username verbatim, never through checkXSS', async () => {
            // 含标记字符的用户名：若被 DOMPurify 清洗就永远对不上
            svc = await startConsole({ adminUsername: 'a<b>&c' });
            (await postLogin(svc.url, { username: 'a<b>&c', password: PASSWORD })).status.should.equal(200);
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
                const res = await postLogin(svc.url, body);
                res.status.should.equal(404, JSON.stringify(body));
            }
        });
    });
});
