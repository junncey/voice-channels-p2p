/*
IP 白名单在 socket.io 握手侧的落点（规则见 specs/ip-whitelist.md）。

白名单曾只是 server.js 里的一个 Express 中间件。socket.io 以纯
WebSocket 挂在同一个 HTTP server 上——engine.io 直接接管 /socket.io/
的请求与协议升级，到不了 Express 中间件链，被挡在 REST 之外的客户端
照样能 join、收发聊天与信令。

握手请求没有 req.ip（那是 Express 按 trust proxy 设置算出来的），地址
要在这里按同一语义手写；join 的防爆破计数与本模块共用这一份解析。
*/

'use strict';

/** 两条通道共用的拒绝文案（HTTP 的 403 响应体与握手的 Error 一致）。 */
const DENIED_MESSAGE = 'Access denied from this IP address.';

/**
 * socket.io 握手的客户端地址——与 Express `trust proxy = true` 时的
 * req.ip 同语义：TRUST_PROXY 开启时取 X-Forwarded-For 的最左一跳，
 * 否则（或该头缺失、最左一跳为空时）用传输层地址。
 */
function handshakeIp(socket, trustProxy) {
    if (trustProxy) {
        // Node 会把进来的头名转小写
        const forwarded = socket.handshake?.headers?.['x-forwarded-for'];
        const first = typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : '';
        if (first) return first;
    }
    return socket.handshake?.address || '';
}

/**
 * socket.io 握手门：与 Express 的 IP 白名单中间件同一份判定——
 * 地址精确匹配 allowed 列表。被拒的握手以 Error 结束，客户端收到
 * connect_error；未启用时直接放行。
 */
function createSocketWhitelist({ enabled, allowed, trustProxy, log }) {
    const set = new Set(Array.isArray(allowed) ? allowed : []);
    return (socket, next) => {
        if (!enabled) return next();
        const clientIP = handshakeIp(socket, trustProxy);
        if (set.has(clientIP)) return next();
        log.info('Forbidden: Access denied from this IP address', { clientIP, transport: 'socket.io' });
        next(new Error(DENIED_MESSAGE));
    };
}

module.exports = { DENIED_MESSAGE, handshakeIp, createSocketWhitelist };
