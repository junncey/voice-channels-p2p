# IP 白名单：HTTP 与信令握手

`IP_WHITELIST_ENABLED=true` 时，只有 `IP_WHITELIST_ALLOWED` 列表里的客户端地址可以访问。本文是覆盖范围、地址解析语义、拒绝形态、接口与验收场景的单一来源；实现在 `app/src/server.js`（Express 中间件与 `io.use` 装配）、`app/src/ipAccess.js`（握手侧的解析与判定工厂）、`app/src/joinFlow.js`（join 防爆破计数复用同一份解析）。

## 问题

白名单曾只是一个 Express 中间件。socket.io 以纯 WebSocket 挂在同一个 HTTP server 上，engine.io 直接接管 `/socket.io/` 的请求与协议升级，不经过 Express 中间件链——被挡在 REST 之外的客户端仍可完成握手、join、收发聊天与信令。`.env.template` 里「Restricts access to the listed IPs」的承诺只兑现了一半，而且 HTTP 侧确实生效，运营者很难察觉。

## 规则

**R1 同一份判定覆盖两条通道。** HTTP 请求（Express 中间件）与 socket.io 握手（`io.use`）都做同一个判定：解析出的客户端地址**精确匹配** `allowed` 列表（区分形式，不做 CIDR 或通配）。

**R2 客户端地址解析。** `TRUST_PROXY=true` 时取 `X-Forwarded-For` 的最左一跳（该头缺失或最左一跳为空时回落传输层地址）；否则一律用传输层地址。HTTP 侧由 Express 的 `trust proxy` 设置给出（`req.ip`），握手侧由 `handshakeIp` 按同一语义实现。

**R3 拒绝形态。** HTTP → `403 { error: 'Forbidden', message: 'Access denied from this IP address.' }`；socket.io → 握手以 Error 结束，客户端收到 `connect_error`，文案相同。两条通道都记 `log.info('Forbidden: Access denied from this IP address')`。

**R4 启动护栏不变。** 白名单开启要求 `TRUST_PROXY=true`，或显式设置 `IP_WHITELIST_ALLOW_UNTRUSTED_PROXY=true`。

**R5 未启用时握手中间件直接放行。**

## 已知局限

`X-Forwarded-For` 的最左一跳在反代「追加」该头的部署下可被客户端伪造（见 `docs/optimization-audit.md` 的 B2）。本文只记录现状，收紧方案需要可信代理跳数的配置项。

## 状态所有者

| 状态         | 所有者                                                             |
| ------------ | ------------------------------------------------------------------ |
| 开关与地址表 | `config.ipWhitelist`（由 env 播种，启动时读取一次）                |
| 信任代理     | `config.server.trustProxy` → Express 的 `trust proxy` 与握手侧解析 |

## 接口

- `createSocketWhitelist({ enabled, allowed, trustProxy, log })` → `(socket, next)`。
- `handshakeIp(socket, trustProxy)` → string。
- `DENIED_MESSAGE`：两条通道共用的拒绝文案。

## 验收场景

1. `tests/test-ip-access.js`：未启用放行；列表内放行、列表外以 `Error` 拒绝且文案与 HTTP 一致；`trustProxy` 为假时忽略 `X-Forwarded-For`；为真时取最左一跳，头缺失或最左一跳为空时回落传输层地址。
2. `tests/test-server.js`（进程内实例开启白名单）：伪造列表之外 `X-Forwarded-For` 的 socket 收到 `connect_error`，带同一请求头的 HTTP 请求得到 403；列表之内的地址照常使用——套件的其余用例全部走这条路。
