'use strict';

// npx mocha test-chat-gateway.js
//
// 聊天 socket 域的单元测试：图片批次的落盘规则
// （specs/chat-history.md 的 R4）与洪泛守卫
// （specs/signaling-flood-guards.md）。用真实的 rooms / chatStore，
// 假的 socket 与频道注册表驱动——不起新实例、不占用端口；
// 两条通道上的真实接线由 test-server.js 覆盖。

require('should');

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ChatStore = require('../app/src/chatStore');

let createRooms;
let createChatGateway;
let makeRateGuard;

// ⚠️ rooms.js 在装载期按 env 读取幽灵宽限。mocha 按字母序加载文件，本文件
// 排在 test-server.js 之前——装载期 require 会让它抢先以默认的 15s 宽限
// 被缓存，进程内实例的幽灵用例随即全部超时。与「测试文件里不得提前
// require config.js」是同一类陷阱：延迟到钩子里（此时全部文件已装载、
// env 预设已落定）再加载
before(() => {
    ({ createRooms } = require('../app/src/rooms'));
    ({ createChatGateway, makeRateGuard } = require('../app/src/chatGateway'));
});

const IMG = (tag) => `data:image/png;base64,${tag}${'A'.repeat(32)}`;

function tempDir(name) {
    const dir = path.join(os.tmpdir(), `mirotalk-chat-gateway-${process.pid}-${name}`);
    fs.rmSync(dir, { recursive: true, force: true });
    return dir;
}

/** 假的 socket.io socket：只记事件处理器与发出的事件。 */
function fakeSocket() {
    const handlers = {};
    const sent = [];
    return {
        id: crypto.randomUUID(),
        connected: true,
        channels: {},
        sent,
        on(event, fn) {
            handlers[event] = fn;
        },
        emit(event, data) {
            sent.push([event, data]);
        },
        /** 驱动该 socket 上的服务端处理器。 */
        receive(event, data) {
            return handlers[event]?.(data);
        },
    };
}

/** 让 socket 以已加入成员的身份落座（绕过 join 流程，直接写房间状态）。 */
function seat(rooms, socket, room, name) {
    const uuid = crypto.randomUUID();
    socket.channels = { [room]: { uuid } };
    rooms.sockets[socket.id] = socket;
    rooms.peers[room] = { ...(rooms.peers[room] || {}), [uuid]: { peer_name: name, socket_id: socket.id } };
    rooms.channels[room] = { ...(rooms.channels[room] || {}), [socket.id]: socket };
    return uuid;
}

function quietLog() {
    return { debug() {}, info() {}, warn() {}, error() {} };
}

describe('test-chat-gateway (image batches + flood guards)', () => {
    let dir;
    let chatStore;
    let channelStore;
    let rooms;
    let gateway;

    beforeEach(() => {
        dir = tempDir('main');
        fs.mkdirSync(dir, { recursive: true });
        chatStore = new ChatStore({ dir, sweepMs: 0 });
        // 频道注册表的替身：chan1 是持久频道，tmp1 是进行中的临时房间
        channelStore = {
            registered: new Set(['chan1']),
            temps: new Set(['tmp1']),
            isTemp: (id) => channelStore.temps.has(id),
            get: (id) => (channelStore.registered.has(id) ? { id } : null),
            removeTempIfEmpty: () => false,
        };
        rooms = createRooms({ channelStore, chatStore, audit: { record() {} }, log: quietLog() });
        gateway = createChatGateway({ rooms, chatStore, channelStore, audit: { record() {} }, log: quietLog() });
    });

    afterEach(() => {
        chatStore.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    describe('image batches', () => {
        it('should store a completed batch with every image and ack the authoritative ts', () => {
            const s = fakeSocket();
            seat(rooms, s, 'chan1', 'alice');
            gateway.register(s);
            s.receive('chat', { room_id: 'chan1', msg: 'look', imgs: 2, batch: 'b1' });
            s.receive('chat', { room_id: 'chan1', batch: 'b1', img: IMG('one=') });
            s.receive('chat', { room_id: 'chan1', batch: 'b1', img: IMG('two=') });

            const rows = chatStore.exportAll('chan1');
            rows.should.have.length(1);
            rows[0].text.should.equal('look');
            rows[0].imgs.should.eql([IMG('one='), IMG('two=')]);
            s.sent.filter(([event]) => event === 'chatAck').should.have.length(1);
        });

        it('should finalize a pending batch when the sender disconnects', () => {
            // 与 TTL 清扫同一结局：图片没到齐也不丢消息的文字部分
            const s = fakeSocket();
            seat(rooms, s, 'chan1', 'alice');
            gateway.register(s);
            s.receive('chat', { room_id: 'chan1', msg: 'half sent', imgs: 3, batch: 'b1' });
            s.receive('chat', { room_id: 'chan1', batch: 'b1', img: IMG('one=') });
            gateway.onDisconnect(s);

            const rows = chatStore.exportAll('chan1');
            rows.should.have.length(1);
            rows[0].text.should.equal('half sent');
            rows[0].imgs.should.eql([IMG('one=')]);
        });

        it('should keep a pending batch of a live temp room in memory only', () => {
            const s = fakeSocket();
            seat(rooms, s, 'tmp1', 'alice');
            gateway.register(s);
            s.receive('chat', { room_id: 'tmp1', msg: 'still here', imgs: 2, batch: 'b1' });
            gateway.onDisconnect(s);

            chatStore.history('tmp1', { persistent: false }).messages.should.have.length(1);
            fs.readdirSync(dir).should.be.empty();
        });

        it('should drop a pending batch whose temp room is already gone', () => {
            // 临时房间随末位成员销毁。此时 isTemp 已为假——落盘会被
            // 当成持久频道写进磁盘，必须在落盘前拦下
            const s = fakeSocket();
            seat(rooms, s, 'tmp1', 'alice');
            gateway.register(s);
            s.receive('chat', { room_id: 'tmp1', msg: 'last words', imgs: 2, batch: 'b1' });
            channelStore.temps.delete('tmp1');
            chatStore.removeChannel('tmp1');
            gateway.onDisconnect(s);

            chatStore.channels.has('tmp1').should.be.false();
            fs.readdirSync(dir).should.be.empty();
        });
    });

    describe('flood guards', () => {
        it('should drop the history copy past the per-socket chat budget', () => {
            const s = fakeSocket();
            seat(rooms, s, 'chan1', 'alice');
            gateway.register(s);
            for (let i = 0; i < 25; i++) s.receive('chat', { room_id: 'chan1', msg: `m${i}` });
            chatStore.exportAll('chan1').should.have.length(24);
        });

        it("should forget a socket's windows when it goes away", () => {
            const first = fakeSocket();
            seat(rooms, first, 'chan1', 'alice');
            gateway.register(first);
            for (let i = 0; i < 24; i++) first.receive('chat', { room_id: 'chan1', msg: `m${i}` });
            gateway.onDisconnect(first);

            // 新 socket（同一个人重连）有全新的额度
            const second = fakeSocket();
            seat(rooms, second, 'chan1', 'alice');
            gateway.register(second);
            second.receive('chat', { room_id: 'chan1', msg: 'fresh' });
            chatStore.exportAll('chan1').should.have.length(25);
        });
    });

    describe('makeRateGuard', () => {
        it('should count per key within a sliding window and forget on demand', () => {
            const guard = makeRateGuard({ max: 2, windowMs: 60 * 1000 });
            guard('a').should.be.false();
            guard('a').should.be.false();
            guard('a').should.be.true();
            guard('b').should.be.false(); // 额度按 key 计
            guard.forget('a');
            guard('a').should.be.false();
        });

        it('should release the budget once the window has elapsed', () => {
            const guard = makeRateGuard({ max: 1, windowMs: 40 });
            guard('a').should.be.false();
            guard('a').should.be.true();
            return new Promise((resolve) =>
                setTimeout(() => {
                    guard('a').should.be.false();
                    resolve();
                }, 90)
            );
        });
    });
});
