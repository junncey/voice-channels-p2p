# 管理后台登录：用户名 + 密码

管理后台（`/admin`）的登录凭证是**一对**值：用户名与密码，两者同时命中才签发 admin JWT。此前只校验密码。本文是这条规则的单一来源；实现在 `app/src/adminApi.js`（`POST /api/admin/login`）与 `public/js/pages/admin.js`（登录表单）。

## 背景

后台是单管理员模型：凭证全部来自环境变量，不落盘、无账户表。密码 `CHANNEL_ADMIN_PASSWORD` 同时是后台的启用开关——它与 `CHANNEL_ADMIN_JWT_SECRET` 任一缺失时 `/admin` 与全部 `/api/admin/*` 一律 404。用户名不是启用条件：未配置时回落为 `admin`，存量部署升级后无需改 `.env` 即可登录。

## 规则

**R1 用户名来源。** `CHANNEL_ADMIN_USERNAME`，首尾空白剔除；未设置或剔完为空 → `admin`。最大 64 个字符。提交的用户名同样先剔首尾空白（输入法常自动补一个尾随空格），密码则一个字符都不动。

**R2 原文比对。** 用户名与密码都与 env 值**原文**常数时间比对，绝不过 `checkXSS`——与频道/主持人密码同一理由：DOMPurify 会改写含 `<`、`>`、`&` 的字符串，改写后永远对不上。config.js 里缺失 `adminUsername` 键（早于本规则的旧配置文件）同样回落 `admin`，无需重建。

**R3 两者都对才通过。** 用户名错或密码错都是 `401 unauthorized`，响应体完全一致；两项比对都执行完才判定，不因用户名先错而提前返回——响应时间不泄露用户名是否命中。

**R4 请求形状。** `username`、`password` 缺失或非字符串 → `400 Missing username or password`。剔除空白后超过 64 字符的用户名视同不匹配（`401`），不进入比对。

**R5 限流不变。** 登录端点仍挂 admin/host 共用的 `loginLimiter`（按 IP 计数——客户端提供的用户名每次可变，不能进限流键）。

**R6 token 不变。** 签发的 admin JWT 仍只含 `{ role: 'admin' }`，`requireAdmin` 不增复查；已签发 token 的有效期不因改用户名或改密码而提前失效（与改密码的现状一致，到期自然换发）。

**R7 审计。** 登录成功/失败的日志带 `username` 字段；失败时记录的是**提交的**用户名（截断到 64 字符），成功时记录命中的用户名。

**R8 界面。** 登录表单依次为用户名（`#adminUser`，`autocomplete="username"`）与密码（`#adminPass`，`autocomplete="current-password"`），初始焦点落在用户名；错误文案同时覆盖「用户名或密码错误」与「登录过于频繁」。登录页不展示、不暗示当前用户名。

## 状态所有者

| 状态             | 所有者                                                              |
| :--------------- | :------------------------------------------------------------------ |
| 期望的用户名     | `config.channels.adminUsername`（由 `CHANNEL_ADMIN_USERNAME` 播种） |
| 兜底默认 `admin` | `adminApi.js`（`registerAdminApi` 入口处解析一次）                  |
| 登录态 JWT       | 浏览器 `sessionStorage`（`vc_admin_token`，见 `js/core/api.js`）    |
| 失败次数 / 冷却  | `loginLimiter`（server.js 装配，admin/host 共享）                   |

## 接口

- `POST /api/admin/login`，请求体 `{ "username": string, "password": string }`；响应 `{ token }`（200）/ `400` / `401` / `404`（后台未启用）。
- `api.adminLogin(username, password)`（`public/js/core/api.js`）。
- 文案键：`admin.username`、`admin.password`、`admin.loginFailed`（zh/en 两词典同步）。

## 验收

1. 用户名与密码都命中 → `200`，token 可访问 `/api/admin/channels`。
2. 用户名错、密码对 → `401`；用户名对、密码错 → `401`；两种响应体一致。
3. 只提交密码（旧客户端形状）→ `400`。
4. `username` 为数字、数组等非字符串 → `400`。
5. 自定义用户名（`CHANNEL_ADMIN_USERNAME=ops`）→ `admin` 登录失败、`ops` 成功；用户名带首尾空白的环境值与剔除后等价。
6. config 缺 `adminUsername` 键 → `admin` 可登录。
7. 后台未启用（密码或 JWT secret 缺失）→ `404`，与请求体无关。
8. 登录页有用户名与密码两个字段，初始焦点在用户名；`npm run lint` 通过，`test-i18n` 两词典键集对齐。

1–7 的机器断言在 `tests/test-admin-login.js`（独立的 express 实例 + 独立限流器，不消耗 `test-server.js` 真实实例的登录额度）；真实装配下的成功登录由 `tests/test-server.js` 的 `before` 钩子覆盖。
