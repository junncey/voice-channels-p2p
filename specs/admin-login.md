# 管理后台登录：图形验证码 + 用户名 + 密码

管理后台（`/admin`）的登录凭证是**三要素**：图形验证码、用户名、密码——验证码先过，用户名与密码同时命中才签发 admin JWT。此前只校验密码，2026-12 加入验证码作为防自动化爆破的额外一道闸（与按 IP 限流互补）。本文是这些规则的单一来源；实现在 `app/src/captcha.js`（挑战存储与 SVG 渲染）、`app/src/adminApi.js`（`POST /api/admin/login` 与 `GET /api/admin/captcha`）与 `public/js/pages/admin.js`（登录表单）。

## 背景

后台是单管理员模型：凭证全部来自环境变量，不落盘、无账户表。密码 `CHANNEL_ADMIN_PASSWORD` 同时是后台的启用开关——它与 `CHANNEL_ADMIN_JWT_SECRET` 任一缺失时 `/admin` 与全部 `/api/admin/*` 一律 404（验证码端点也在内）。用户名不是启用条件：未配置时回落为 `admin`，存量部署升级后无需改 `.env` 即可登录。验证码没有配置开关：后台启用即必开；不支持环境的部署（读屏用户）无法登录后台——若有此需求须另立规则，不得悄悄绕过。

## 规则

**R1 用户名来源。** `CHANNEL_ADMIN_USERNAME`，首尾空白剔除；未设置或剔完为空 → `admin`。最大 64 个字符。提交的用户名同样先剔首尾空白（输入法常自动补一个尾随空格），密码则一个字符都不动。

**R2 原文比对。** 用户名与密码都与 env 值**原文**常数时间比对，绝不过 `checkXSS`——与频道/主持人密码同一理由：DOMPurify 会改写含 `<`、`>`、`&` 的字符串，改写后永远对不上。config.js 里缺失 `adminUsername` 键（早于本规则的旧配置文件）同样回落 `admin`，无需重建。

**R3 两者都对才通过。** 用户名错或密码错都是 `401 unauthorized`，响应体完全一致；两项比对都执行完才判定，不因用户名先错而提前返回——响应时间不泄露用户名是否命中。

**R4 请求形状。** `username`、`password` 缺失或非字符串 → `400 Missing username or password`。剔除空白后超过 64 字符的用户名视同不匹配（`401`），不进入比对。

**R5 限流不变。** 登录端点仍挂 admin/host 共用的 `loginLimiter`（按 IP 计数——客户端提供的用户名每次可变，不能进限流键）。

**R6 token 不变。** 签发的 admin JWT 仍只含 `{ role: 'admin' }`，`requireAdmin` 不增复查；已签发 token 的有效期不因改用户名或改密码而提前失效（与改密码的现状一致，到期自然换发）。

**R7 审计。** 登录成功/失败的日志带 `username` 字段；失败时记录的是**提交的**用户名（截断到 64 字符），成功时记录命中的用户名。

**R8 界面。** 登录表单依次为用户名（`#adminUser`，`autocomplete="username"`）、密码（`#adminPass`，`autocomplete="current-password"`）与验证码（`#adminCaptcha`），初始焦点落在用户名；错误文案同时覆盖「用户名或密码错误」与「登录过于频繁」，验证码错误有独立文案。登录页不展示、不暗示当前用户名。

**R9 验证码必填。** 登录请求体必须携带字符串形状的 `captchaId` 与 `captchaText`——缺失或非字符串 → `400 { error: 'Missing captcha' }`；验证不通过（id 不存在、已过期、答案不符）→ `400 { error: 'invalid captcha' }`。验证通过才进入用户名/密码比对（R1–R4 不变）。前端对这两类 400 显示验证码专属文案，401/429 仍用登录失败文案。

**R10 挑战语义。** 挑战状态由 `app/src/captcha.js` 的内存 Map 持有（生产单例，server.js 注入）：

- 答案 4 个字符，取自无歧义字符集（数字与不含 0/1/I/L/O/Q 的大写字母）；比对前对提交值 trim 并转大写——**大小写不敏感**。
- **单次消费**：`verify` 无论成败都删除该挑战，一个挑战绝不能试第二次。
- TTL 5 分钟；容量上限 512 条，超限先惰性清扫过期项、仍满则丢最老（无常驻定时器，模式同 joinFlow 的防爆破计数）。
- 不绑定 IP——挑战是短命的一次性票据，绑定只会在共享出口（NAT/代理）下制造无谓的失败。
- 签发端点 `GET /api/admin/captcha` 返回 `{ id, imageDark, imageLight }`——同一挑战（答案与几何完全一致）的两套配色 data URL SVG（`data:image/svg+xml;base64,…`，CSP `imgSrc` 已允许）：深色主题深底浅字、浅色主题白底黑字。img 内取不到页面 CSS 令牌，且应用主题是手动开关（img 内嵌的 `prefers-color-scheme` 媒体查询只跟系统走），故由服务端一次签发双套、前端按主题选用。响应 `Cache-Control: no-store`；后台未启用时与 `/api/admin/*` 一致返回 404。该端点照常计入全局 `/api` 限流。
- `loginLimiter` 前置于登录处理器：验证码失败的 POST 与凭证失败的 POST 一样计入按 IP 的 5 次/15 分钟额度。
- `peek(id)`（不消费读答案）是服务端内部 API，仅供测试取答案用（`test-server.js` 不做 OCR），绝不经 HTTP 暴露。

**R11 界面与换图。** 验证码行在密码之后：输入框与验证码图并排、**同高对齐**（与 `.input` 的 36px 一致），**点击图片即换一张**——没有独立的刷新按钮；图按当前主题（`html[data-theme]`）选用深/浅配色，**监听 data-theme 变化即时换色**——换的仍是同一挑战（不重新签发、不清输入）。无障碍名与悬停提示走词典，图在登录视图出现时加载。**任何登录失败（400/401/429）之后都自动换一张新图并清空验证码输入**——挑战已被消费，旧图必然无效。

## 状态所有者

| 状态             | 所有者                                                              |
| :--------------- | :------------------------------------------------------------------ |
| 挑战状态         | `app/src/captcha.js` 内存 Map（生产单例，server.js 注入 adminApi）  |
| 期望的用户名     | `config.channels.adminUsername`（由 `CHANNEL_ADMIN_USERNAME` 播种） |
| 兜底默认 `admin` | `adminApi.js`（`registerAdminApi` 入口处解析一次）                  |
| 登录态 JWT       | 浏览器 `sessionStorage`（`vc_admin_token`，见 `js/core/api.js`）    |
| 失败次数 / 冷却  | `loginLimiter`（server.js 装配，admin/host 共享）                   |

## 接口

- `GET /api/admin/captcha` → `{ id, imageDark, imageLight }`（200）/ `404`（后台未启用）。
- `POST /api/admin/login`，请求体 `{ "captchaId": string, "captchaText": string, "username": string, "password": string }`；响应 `{ token }`（200）/ `400`（`Missing username or password` / `Missing captcha` / `invalid captcha`）/ `401` / `404`（后台未启用）。
- `api.getCaptcha()`、`api.adminLogin(username, password, captchaId, captchaText)`（`public/js/core/api.js`）。
- 文案键：`admin.username`、`admin.password`、`admin.captcha`、`admin.captchaAlt`（验证码图 alt 与悬停提示）、`admin.captchaFailed`、`admin.loginFailed`（zh/en 两词典同步）。

## 验收

1. 先取验证码，用户名与密码都命中 → `200`，token 可访问 `/api/admin/channels`。
2. 用户名错、密码对 → `401`；用户名对、密码错 → `401`；两种响应体一致。
3. 只提交密码（旧客户端形状）→ `400 Missing username or password`。
4. `username` 为数字、数组等非字符串 → `400`。
5. 自定义用户名（`CHANNEL_ADMIN_USERNAME=ops`）→ `admin` 登录失败、`ops` 成功；用户名带首尾空白的环境值与剔除后等价。
6. config 缺 `adminUsername` 键 → `admin` 可登录。
7. 后台未启用（密码或 JWT secret 缺失）→ 登录与验证码端点都是 `404`，与请求体无关。
8. 登录页有用户名、密码、验证码三个字段，初始焦点在用户名；`npm run lint` 通过，`test-i18n` 两词典键集对齐。
9. 缺 `captchaId`/`captchaText` 或非字符串 → `400 Missing captcha`；答案错误/不存在的 id → `400 invalid captcha`。
10. 一个挑战用过一次（无论成败）后，再次提交（哪怕答案正确）→ `400 invalid captcha`；过期的挑战同样 `400 invalid captcha`。
11. 提交答案大小写不敏感（正确答案的小写形式可通过验证）。
12. `GET /api/admin/captcha` 返回的 `imageDark` 与 `imageLight` 都是 `data:image/svg+xml;base64,` 开头的 SVG，均不含 `<text>` 之类的机器可读明文（答案只以描边路径存在），且两份去掉配色后的标记完全一致（同一几何）。

1–11 的机器断言在 `tests/test-admin-login.js`（独立的 express 实例 + 独立限流器，不消耗 `test-server.js` 真实实例的登录额度；时间与随机注入，过期用例不靠真实等待）；真实装配下的成功登录由 `tests/test-server.js` 的 `before` 钩子覆盖（经 `captcha.peek(id)` 取答案）。
