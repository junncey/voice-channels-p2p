'use strict';

// npx mocha test-ip-access.js
//
// IP 白名单在 socket.io 握手侧的判定（specs/ip-whitelist.md）：
// 与 Express 中间件同一份判定——地址解析语义、精确匹配与拒绝文案
// 都要对齐。握手用假 socket 驱动；真实实例上的两条通道由
// test-server.js 覆盖。

require('should');

const { createSocketWhitelist, handshakeIp, DENIED_MESSAGE } = require('../app/src/ipAccess');

/** 假的 socket.io 握手：传输层地址 + 请求头。 */
function fakeSocket(address, headers = {}) {
    return { handshake: { address, headers } };
}

/** 跑一次中间件，返回 next 收到的参数（undefined = 放行）。 */
function run(guard, socket) {
    let called = false;
    let got;
    guard(socket, (err) => {
        called = true;
        got = err;
    });
    return { called, err: got };
}

function memoryLog() {
    const lines = [];
    return { info: (...args) => lines.push(args), lines };
}

describe('test-ip-access (socket.io whitelist gate)', () => {
    describe('handshakeIp', () => {
        it('uses the transport address when the proxy is not trusted', () => {
            const socket = fakeSocket('10.0.0.9', { 'x-forwarded-for': '203.0.113.7' });
            handshakeIp(socket, false).should.equal('10.0.0.9');
        });

        it('takes the left-most hop of X-Forwarded-For when the proxy is trusted', () => {
            const socket = fakeSocket('10.0.0.9', { 'x-forwarded-for': ' 203.0.113.7 , 10.0.0.1' });
            handshakeIp(socket, true).should.equal('203.0.113.7');
        });

        it('falls back to the transport address when the header is missing or its left-most hop is empty', () => {
            handshakeIp(fakeSocket('10.0.0.9'), true).should.equal('10.0.0.9');
            handshakeIp(fakeSocket('10.0.0.9', { 'x-forwarded-for': '' }), true).should.equal('10.0.0.9');
            handshakeIp(fakeSocket('10.0.0.9', { 'x-forwarded-for': ' , 10.0.0.1' }), true).should.equal('10.0.0.9');
        });

        it('answers an empty string rather than throwing on a malformed handshake', () => {
            handshakeIp({}, true).should.equal('');
            handshakeIp({ handshake: {} }, false).should.equal('');
        });
    });

    describe('createSocketWhitelist', () => {
        const allowed = ['127.0.0.1', '::1', '::ffff:127.0.0.1', '203.0.113.7'];
        const make = (overrides = {}) =>
            createSocketWhitelist({ enabled: true, allowed, trustProxy: false, log: memoryLog(), ...overrides });

        it('lets every handshake through when disabled', () => {
            const guard = make({ enabled: false });
            for (const address of ['127.0.0.1', '203.0.113.7', '198.51.100.9']) {
                run(guard, fakeSocket(address)).called.should.be.true();
                should.equal(run(guard, fakeSocket(address)).err, undefined);
            }
        });

        it('lets listed addresses through and rejects the rest with the HTTP message', () => {
            const guard = make();
            should.equal(run(guard, fakeSocket('::1')).err, undefined);
            should.equal(run(guard, fakeSocket('::ffff:127.0.0.1')).err, undefined);
            const denied = run(guard, fakeSocket('198.51.100.9'));
            denied.called.should.be.true();
            denied.err.should.be.an.Error();
            denied.err.message.should.equal(DENIED_MESSAGE);
            DENIED_MESSAGE.should.equal('Access denied from this IP address.');
        });

        it('matches exactly — no wildcard, no prefix, no case folding', () => {
            const guard = make();
            for (const address of ['203.0.113.70', '127.0.0.10', '127.0.0.1 ', '203.0.113.7 ']) {
                run(guard, fakeSocket(address)).err.should.be.an.Error();
            }
        });

        it('resolves the address with the trusted-proxy semantics', () => {
            const guard = make({ trustProxy: true });
            // 传输层地址在列表里，但伪造的转发头不在 → 拒绝
            run(guard, fakeSocket('127.0.0.1', { 'x-forwarded-for': '198.51.100.9' })).err.should.be.an.Error();
            // 反之：传输层地址不在列表里，转发头声明的是列表内地址 → 放行
            // （这正是 TRUST_PROXY=true 的含义：以反代声明的来源为准）
            should.equal(run(guard, fakeSocket('10.0.0.9', { 'x-forwarded-for': '203.0.113.7' })).err, undefined);
            // 不信任代理时转发头不起作用
            run(
                make({ trustProxy: false }),
                fakeSocket('10.0.0.9', { 'x-forwarded-for': '203.0.113.7' })
            ).err.should.be.an.Error();
        });

        it('logs the rejection like the HTTP middleware does', () => {
            const log = memoryLog();
            const guard = createSocketWhitelist({ enabled: true, allowed, trustProxy: false, log });
            run(guard, fakeSocket('::1'));
            run(guard, fakeSocket('198.51.100.9'));
            log.lines.should.have.length(1); // 放行不记日志
            log.lines[0][0].should.equal('Forbidden: Access denied from this IP address');
            log.lines[0][1].should.have.properties({ clientIP: '198.51.100.9', transport: 'socket.io' });
        });

        it('denies everything when enabled without a usable allow list', () => {
            const guard = make({ allowed: undefined });
            run(guard, fakeSocket('127.0.0.1')).err.should.be.an.Error();
        });
    });
});
