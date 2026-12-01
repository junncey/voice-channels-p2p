# 前端资源新鲜度：部署后拿到的一定是新代码

部署（`public/` 变更 + 服务重启）之后，用户**正常打开或刷新**页面就必须运行新 build 的 HTML 与 js/css，不需要硬刷新；只有「部署时页面正开着」这一种情况才依赖更新横幅。本文是这条规则的单一来源，实现在 `public/sw.js`（缓存编排）、`public/js/core/version.js`（横幅）、`public/js/core/theme-boot.js`（注册）与 `app/src/server.js` 的页面路由/静态头。

## 问题

旧实现的链路：

- 页面经路由下发：`Cache-Control: no-cache` + `<meta name="vc-build">`（`app/src/version.js` 注入，build = `public/` 内容指纹）。
- js/css/lang：`max-age=300, must-revalidate`。
- service worker：导航 network-first；其余同源 GET stale-while-revalidate，**单一静态桶**，不分版本。

三个漏洞，都表现为「部署后必须 Ctrl+F5」：

| 漏洞                                | 现象                                                                                                         |
| :---------------------------------- | :----------------------------------------------------------------------------------------------------------- |
| 部署后首次打开                      | HTML 是新的（build 与服务器一致）→ 横幅不弹；js/css 却从旧桶秒出 → **新 HTML + 旧 js**，要到下一次刷新才一致 |
| 横幅「立即刷新」落在部署后 5 分钟内 | purge 清掉了 SW 桶，但回源 fetch 走 HTTP 缓存的新鲜窗口，拿回的还是旧字节并重新入桶                          |
| SW 脚本自身                         | `sw.js` 也走 5 分钟缓存，新 SW 最迟 5 分钟后才接管                                                           |

根因：静态缓存只有一个「不分版本」的桶，而「是否有更新」只看 HTML 的 build——HTML 永远是新的。

## 规则

**R1 静态缓存按 build 分桶。** 桶名 `vc-static-v4-<build>`。导航（network-first）拿到 HTML 后读出 `vc-build`：与当前桶不同 → 打开该 build 的桶并删除其它所有静态桶；相同 → 不动。于是一次页面加载期间的 js/css 请求只会命中「本 build 的桶」或网络，不可能拿到上一个 build 的字节。

**R2 桶内 stale-while-revalidate。** 命中秒出、后台刷新；未命中走同一个刷新请求。刷新一律 `cache: 'no-cache'`（带条件头回源，没变就是 304）——HTTP 缓存的新鲜窗口永远不会把部署前的字节回填进桶。同一个 build 内文件内容不变，所以「先端缓存」不会出错。

**R3 导航响应没有 build**（裸 `.html` 直达、非页面响应）：不切桶，写入当前桶。

**R4 桶名解析。** SW 实例的内存缓存；为空（SW 刚被浏览器重启）时按 `caches.keys()` 找现存的静态桶；一个都没有（注册 SW 的页面在首次导航之前就要资源）用临时桶 `vc-static-v4-unknown`，下一次带 build 的导航回收它。

**R5 离线。** 导航失败 → 当前桶里的路由 URL，其次 shell；静态资源刷新失败且有缓存 → 缓存赢；无缓存 → 失败。

**R6 `vc-purge-static`**（横幅「立即刷新」前发出）：删除全部静态桶并 ack。导航本身已按 build 切桶，它是兜底而不是依赖。

**R7 activate** 保留 `vc-static-v4-*` 与 `vc-img-v2`，其余缓存名（含旧的 `vc-static-v3`）删除——升级到本策略的用户在 activate 时丢掉可能装着旧字节的旧桶。

**R8 不变的部分。** `/images/**` cache-first（服务端 7 天 immutable，图标不原地变更）；`/api/**`、`/socket.io/**`、非 GET、跨域直通；只有完整 200 入缓存（`/sounds/**` 的 206 不入）。

**R9 SW 脚本注册 `updateViaCache: 'none'`**：每次导航触发的更新检查直接回源，新 SW 不被 HTTP 缓存拖延。

**R10 横幅（version.js）职责不变**：只负责「部署时页面正开着」——HTML 烙的 build ≠ 服务器 build → 提示刷新；「立即刷新」先发 `vc-purge-static` 再 reload。

## 边界

- 未受 SW 控制的客户端（SW 被策略禁用等）：js/css 仍可能从 HTTP 缓存拿到 ≤5 分钟前的旧字节（`max-age=300`），行为不变。
- 裸 `.html` 直达（如 `/channel.html`）不经页面路由：无 build 烙印、`max-age=300`。应用内没有任何流程走这条路。
- 部署时开着的旧标签页：它后续的资源请求（语言包/音效/图片）可能拿到新 build 的文件；前端没有动态 `import()`，不存在模块混版。横幅会提示它刷新。

## 状态所有者

| 状态             | 所有者                                                                          |
| :--------------- | :------------------------------------------------------------------------------ |
| 当前静态桶名     | `sw.js` 模块内存（`staticBucket`），真身是 CacheStorage 里的桶名                |
| 桶内容           | CacheStorage（只有 SW 读写；页面不直接访问）                                    |
| 「本页 build」   | HTML `<meta name="vc-build">`（服务端注入），`version.js` 读取                  |
| 「服务器 build」 | `GET /api/version`（`app/src/version.js` 启动时计算、记忆化——所以部署必须重启） |

## 接口

- `sw.js` fetch 事件的路由不变；消息 `{ type: 'vc-purge-static' }` → 经 MessageChannel ack `{ ok: true }`。
- `theme-boot.js`：`navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })`。

## 验收

1. build A 下打开页面并加载 js；部署 build B；**普通打开** → js 为 B（不能是 A），无横幅。
2. 同 build 再次打开：js 从桶秒出；后台刷新请求带 `cache: 'no-cache'`。
3. SW 重启后（无内存）资源请求仍落在现存桶，不产生 unknown 桶。
4. 无 build 的导航不切桶。
5. `vc-purge-static` 删全部静态桶并 ack。
6. activate 删 `vc-static-v3`，保留 v4 桶与图片桶。
7. `/api/**`、`/socket.io/**`、非 GET、跨域不进 SW。
8. 206 不入缓存。
9. 离线：导航回退到桶内 shell；静态资源缓存赢。

1–9 的机器断言在 `tests/test-sw.js`（vm 沙箱里用假 CacheStorage/fetch 跑真实的 fetch 处理器）；1 另有真机验证（内置浏览器里改 `public/` + 重启模拟部署，普通刷新后资源为新内容）。
