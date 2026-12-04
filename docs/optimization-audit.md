# 优化审查：问题汇总与修复进度

> 整理日期：2026-12-04。来源：对全仓的一次只读审查（服务端协议与 REST、聊天与频道存储、WebRTC 与音频、页面与 UI，另含 Rust 助手与 CI）。每条「现状」均已对照当时代码核实；标注**实测**的条目在隔离的临时目录里用真实模块量过。审查起点：v1.16.0，421 passing。
>
> 与 `specs/` 的关系：本文是**问题台账**，只记录「问题是什么、证据、怎么处理、状态」；行为规则以各项对应的 spec 为准，这里只给链接。全部条目处理完后按惯例删除本文（先例：`docs/deferred-engineering.md`）。
>
> **实施状态（2026-12-04）**：🔜 项已全部处理，或转入 ⏸ / ❌。全量测试 421 → 508 passing，`npm run lint` 通过。各条的处理结果与验证方式见条目内的「处理结果」与文末「实施记录」。

**状态图例**

| 状态 | 含义                                                |
| ---- | --------------------------------------------------- |
| ✅   | 已修复，有回归用例                                  |
| 🔜   | 已认可价值、待处理（按优先级排列）                  |
| ⏸    | 暂缓：需要产品决策、真实网络/真机验证或部署形态确认 |
| ❌   | 审查结论经核对不成立，已撤回                        |
| 🔧   | 已修复，靠实测或人工核对（没有自动化用例）          |

## 总览

| #   | 问题                                             | 领域     | 价值 | 工作量 | 状态 |
| --- | ------------------------------------------------ | -------- | ---- | ------ | ---- |
| A1  | 聊天历史预算饱和后每条图片消息一次同步全量重写   | 存储     | 高   | 小     | ✅   |
| A2  | 一条 9 图 GIF 消息可抹掉整个频道的历史           | 存储     | 高   | 小     | ✅   |
| A3  | 断线时待决图片批次连文字一起丢弃                 | 存储     | 中   | 小     | ✅   |
| D1  | 重连期间漏掉的聊天消息补不回来                   | 前端     | 高   | 中     | ✅   |
| B1  | IP 白名单不覆盖信令通道                          | 安全     | 高   | 小     | ✅   |
| B3  | `peerAvatar` 无节流                              | 安全     | 中   | 小     | ✅   |
| B5  | 审计轮转在 Docker 单文件挂载下必然失败           | 运维     | 中   | 小     | ✅   |
| E1  | 键盘与读屏用户用不了核心操作                     | 无障碍   | 高   | 中     | ✅   |
| E2  | 消息行与成员行的悬停操作组对键盘不可达           | 无障碍   | 高   | 中     | ⏸    |
| T1  | test-server 不还原预先存在的 `channels.json.bak` | 测试     | 中   | 极小   | ✅   |
| B4  | 主持人管理动作不进审计                           | 审计     | 中   | 小     | ✅   |
| C2  | 定时备份直写最终文件名                           | 运维     | 中   | 小     | ✅   |
| C3  | 没有健康检查                                     | 运维     | 中   | 小     | ✅   |
| B6  | `X-Powered-By` 未移除                            | 安全     | 低   | 极小   | ✅   |
| B7  | coturn 模板缺临时凭证示例与加固项                | 部署     | 中   | 极小   | 🔧   |
| F6  | 首页/后台轮询无变化也整表重绘                    | 界面     | 低   | 小     | ✅   |
| G4  | CSS 重复声明                                     | 卫生     | 低   | 极小   | ✅   |
| G9  | `NumpadEnter` 有词条无映射                       | 卫生     | 低   | 极小   | ✅   |
| A9  | 恢复接受含重复 id 的注册表                       | 存储     | 低   | 极小   | ✅   |
| B2  | `X-Forwarded-For` 取最左值可被伪造               | 安全     | 高   | 小     | ⏸    |
| A4  | 同昵称成员可互相编辑、撤回消息                   | 安全     | 中   | 中     | ⏸    |
| C1  | 没有优雅关闭                                     | 运维     | 中   | 小     | ⏸    |
| A5  | 全局留存为 0 时临时房间的内存历史也消失          | 产品规则 | 低   | 小     | ⏸    |
| A10 | 内存条目零淘汰                                   | 存储     | 低   | 中     | ⏸    |
| A8  | 单文件挂载下原子写退化为非原子覆盖               | 部署     | 低   | 中     | ⏸    |
| A6  | 备份迭代与过期擦除之间的竞态                     | 存储     | 低   | 小     | ⏸    |
| A7  | 时钟回拨破坏 ts 单调假设                         | 存储     | 低   | 极小   | ⏸    |
| F1  | 图片批次被最慢链路拖住，失败即中止整批           | WebRTC   | 中   | 中     | ⏸    |
| F2  | 语音模式 RED 常开、码率无人数分级                | WebRTC   | 中   | 中     | ⏸    |
| F3  | 图片压缩在主线程同步编码                         | WebRTC   | 中   | 小     | ⏸    |
| F4  | 电平回调后台不降频                               | 音频     | 低   | 小     | ⏸    |
| F5  | 「一起听」无人声优先的压低                       | 音频     | 中   | 小     | ⏸    |
| G1  | 移动端无软键盘/安全区处理                        | 界面     | 中   | 小     | ⏸    |
| C4  | `HOST` 不控制绑定地址                            | 部署     | 低   | 小     | ⏸    |
| F7  | `channelStore.get` 线性扫描                      | 服务端   | 低   | 小     | ⏸    |
| G6  | Rust 助手空闲时每 500ms 全量进程快照             | 助手     | 低   | 小     | ⏸    |
| G7  | Rust 助手 CORS 对任意来源开放                    | 助手     | 中   | 中     | ⏸    |
| G2  | 词典 7 个死键                                    | 卫生     | 低   | 极小   | ⏸    |
| G3  | 404 页硬编码中文                                 | 卫生     | 低   | 小     | ⏸    |
| G8  | Dockerfile 带 vim、经 npm 启动                   | 部署     | 低   | 极小   | ⏸    |
| H\* | 功能缺口（见 H 节）                              | 产品     | —    | —      | ⏸    |
| X\* | 核对后撤回的结论（见 X 节）                      | —        | —    | —      | ❌   |

---

## A. 聊天与频道存储

### A1. 预算饱和后每条图片消息一次同步全量重写 ✅

**现状**：`chatStore.js` 的 `save()` 在文件越过 12MB 硬预算时把最旧的行丢到「刚好低于预算」为止，没有滞回；收缩循环每丢一行就把剩余全部行重新序列化一遍（O(k·N)）。

**证据（实测）**：铺满 12MB 后追加 30 条同尺寸图片，触发 30 次全量重写，中位 55ms/条，期间事件循环完全阻塞。头注释「即使是一个 12MB、图片为主的频道也以 O(1) 变更」在这个稳态下不成立。现有基准 `tests/test-chatstore-perf.js` 刻意停在 11.2MB，没有覆盖该稳态。

**处理**：收缩只序列化一次（按行计字节、后缀和定位切点）；越过硬预算后收缩到软线（90%）以下，留出滞回。规则见 `specs/chat-history.md`。

**处理结果（✅）**：`save()` 改为逐行只序列化一次、按行计字节定位切点；越过硬预算后收缩到软线（90%）以下留出滞回；合并压缩改为边沿触发（`entry.dirty`，无脏行不再每秒重写）。基准：饱和态连发 60 条图片只触发 2 次全量重写、每次每行只序列化一次（`tests/test-chatstore-perf.js`）。

### A2. 一条 9 图 GIF 消息可抹掉整个频道的历史 ✅

**现状**：单图上限 1.6MB × 9 张约 14MB，超过每频道 12MB 预算；`chatGateway.js` 组装批次时没有单条总量上限。GIF 不压缩，普通用户凑够 9 张大图就能触发。

**证据（实测）**：频道原有 40 条历史，一条这样的消息入档时阻塞 903ms，历史只剩这 1 行；按分页规则「最新一行总是随行」，下一条消息到来前每个进频道的人都会收到这 14MB 的历史页。

**处理**：入口按「单条消息序列化字节 ≤ 预算的三分之一」设闸，超限的图片不入档（文字与能容纳的前几张保留）；收缩时独占预算仍装不下的一行按不可收纳丢弃。规则见 `specs/chat-history.md`。

**处理结果（✅）**：入口 `capImages` 按「单条消息序列化字节 ≤ 预算的三分之一」截断图片（从最后一张起丢、至少留一张）；收缩时独占预算仍装不下的一行按不可收纳丢弃。回归：单条上限下保留 2 张 1.6MB GIF，且此前 40 条历史不丢（`tests/test-chatStore.js` 第 8/9 组）。

### A3. 断线时待决图片批次连文字一起丢弃 ✅

**现状**：`chatGateway.js` 的超时清扫会把过期批次的文字部分落盘，`onDisconnect` 却直接 `chatBatches.delete`——同一处境两种结局。落盘时还有一个潜在问题：临时房间随末位成员销毁后，批次若被落盘会被当成持久频道写进磁盘。

**处理**：断线时逐个落盘；落盘前确认房间仍然存在。

**处理结果（✅）**：`onDisconnect` 逐个落盘待决批次；落盘前确认房间仍然存在，已销毁的临时房间不落盘。回归：`tests/test-chat-gateway.js`。

### A4. 同昵称成员可互相编辑、撤回消息 ⏸

**现状**：编辑/撤回按昵称鉴权（`chatGateway.js`），行身份是 `ts + 昵称`（`chatEvents.js` 的 `findRowIn`），而 join 不强制昵称唯一。

**暂缓原因**：根治需要给消息行加服务端 id（存储格式演进），或在 join 时强制昵称唯一（产品行为变更）——两者都需要先定产品规则。

### A5. 全局留存为 0 时临时房间的内存历史也消失 ⏸

**现状**：留存解析器只查持久注册表，临时房间落到全局设置；`append`/`history` 在留存 ≤ 0 时直接早退，临时房间给迟到者的内存补发也一并消失。现有注释写的是「0 = 一律不保留」，与「临时房间历史只存内存」的意图存在张力。

**暂缓原因**：需要先明确 0 对临时房间的语义。

### A6. 备份迭代与过期擦除之间的竞态 ⏸

**现状**：`scheduledBackup.js` 的 `collectEntries` 预检之后，`backup.js` 按路径 `openSync`；期间 sweep 擦掉一个刚全过期的文件会抛 ENOENT，管理端下载拿到截断的 gzip。窗口很窄。

### A7. 时钟回拨破坏 ts 单调假设 ⏸

**现状**：`prune` 与分页都假设行按 ts 非降序；NTP 步进校时会让新消息 ts 小于既有行，导致少量行提前过期或分页重复。触发需要时钟步进证据。

### A8. 单文件挂载下原子写退化为非原子覆盖 ⏸

**现状**：`fsUtil.js` 的 `writeFileAtomic` 在 rename 失败（EBUSY/EXDEV/EPERM）时回退为 `copyFileSync`。compose 模板把 `channels.json` 作为单文件挂载，正是这条路径。

**暂缓原因**：根治是数据目录化（一个可整体挂载的目录），属于部署形态决策。

### A9. 恢复接受含重复 id 的注册表 ✅

**现状**：`channelStore.js` 的 `readRegistryFile` 只按 id 形状过滤，不去重；外部构造的归档可含重复 id，载入后 `get()` 恒取第一条、`update()` 只改第一条。

**处理结果（✅）**：`readRegistryFile`（启动加载与备份恢复共用的闸口）对重复 id 只保留第一条，并把 `hosts` 归一为对象数组——修复中发现同一入口还接受没有 `hosts`、或 `hosts` 里混入 null 的频道，之后 `isHost` / `verifyHost` / `update` 会抛 TypeError。回归：`tests/test-channelStore.js` 第 7 组两条。

### A10. 内存条目零淘汰 ⏸

**现状**：`chatStore.js` 的 `entry()` 惰性加载后没有任何 LRU/总量淘汰，只有房间销毁、admin 删除、恢复或留存关闭才会移除。上界是「被触碰过的频道数 × 12MB」，中等规模下无感。

---

## B. 访问控制与安全

### B1. IP 白名单不覆盖信令通道 ✅

**现状**：白名单只是 Express 中间件（`server.js`），而 socket.io 以纯 WebSocket 挂在同一个 HTTP server 上，握手请求不经过 Express；全仓库没有任何 `io.use`。开了 `IP_WHITELIST_ENABLED=true` 的实例，被挡在 REST 之外的客户端仍可 join、收发聊天和信令。

**处理**：`io.use` 握手中间件复用同一份判定。规则见 `specs/ip-whitelist.md`。

**处理结果（✅）**：`io.use(createSocketWhitelist())` 与 Express 中间件共用 `ipAccess.js` 里的同一份判定与地址解析。回归：`tests/test-ip-access.js`（10 条）与 `tests/test-server.js` 第 8 组（反向验证成立——关掉握手门后用例因 connect_error 超时而失败）。B2 仍待处理，已作为已知局限写进 `specs/ip-whitelist.md`。

### B2. `X-Forwarded-For` 取最左值可被伪造 ⏸

**现状**：`joinFlow.js` 的 `getSocketIP` 取 XFF 最左值；Express 侧 `trust proxy = true` 同样取最左。反代若是追加而不是覆盖该头（nginx 的 `proxy_add_x_forwarded_for` 就是追加），客户端可自带一个假的最左地址，绕过 join 冷却、临时房间配额乃至 REST 侧白名单。

**暂缓原因**：可利用性取决于反代配置。改取最右一跳在「CDN → nginx」双跳部署下会让所有用户共享一个 IP，正确做法需要引入可信代理跳数的配置项。

### B3. `peerAvatar` 无节流 ✅

**现状**：`signaling.js` 的 `peerAvatar` 处理器对 96KB 载荷向房间内每个成员原样重播，没有任何限速；`relaySDP`/`relayICE` 有预算、chat 有洪泛门控，唯独它没有。

**处理**：按 socket 的冷却。规则见 `specs/signaling-flood-guards.md`。

**处理结果（✅）**：`peerAvatar` 每 socket 10 次 / 10 秒冷却，超限静默丢弃并记 debug 日志，断开时清账。回归：`tests/test-server.js` 第 9 组。

### B4. 主持人管理动作不进审计 ✅

**现状**：审计覆盖了成员进出、踢人、频道增删改与备份恢复，但主持人的加锁/设密码/解锁/加入锁/改他人昵称/强制静音/驱逐都没有记录。

**处理**：补 `audit.record`。事件清单见 `specs/audit-trail.md`。

**处理结果（✅）**：`roomAction` / `peerRename` / `peerAction` 成功后记 `hostRoomAction` / `hostRename` / `hostPeerAction`。回归：`tests/test-server.js` 第 10 组；事件清单在 `specs/audit-trail.md`。

### B5. 审计轮转在 Docker 单文件挂载下必然失败 ✅

**现状**：`audit.js` 的轮转是裸 `renameSync`，而 compose 模板把 `audit.jsonl` 作为单文件 bind mount——rename 挂载点会失败（`fsUtil.js` 的注释已记录这一行为）。按代码路径，超过 5MB 后每条审计都做一次 stat + 失败的 rename + warn，宿主机文件无限增长。未在 Docker 里实测。

**处理**：rename 失败时回退为「复制出 `.1` 再截断原文件」。

**处理结果（✅）**：`rename` 失败且错误码为 EBUSY / EXDEV / EPERM 时回退为「复制出 `.1` 再截断原文件」，其他错误不动文件。回归：`tests/test-audit.js` 的 rotation 三条（注入失败的 rename 模拟单文件挂载）。仍未在真实 Docker 单文件挂载里实测。

### B6. `X-Powered-By` 未移除 ✅

**现状**：helmet 是逐项启用（CSP/noSniff/referrerPolicy/HSTS），漏了 `hidePoweredBy`。

**处理结果（✅）**：`app.disable('x-powered-by')`；`tests/test-server.js` 第 11 组断言响应头不再带它。

### B7. coturn 模板缺临时凭证示例与加固项 🔧

**现状**：`coturn/turnserver.template.conf` 与 `coturn/README.md` 只示范静态长期凭证——应用侧（`server.js` 注释）明确标注该模式「公网上有风险」、REST/HMAC 才是首选。模板也没有 `denied-peer-ip`/`no-multicast-peers`：而 TURN 凭证会下发给每个 join 的客户端，没有这两项时凭证持有者可借中转访问服务器内网。

**处理结果（🔧）**：`coturn/turnserver.template.conf` 改为默认临时凭证模式（`use-auth-secret` + `static-auth-secret`，静态账号降为注释里的备选），并加入 `denied-peer-ip`（环回 / 私有 / 链路本地 / CGNAT 网段）与 `no-multicast-peers`；`coturn/README.md` 与 `docs/coturn.md` 同步说明。本机没有 Docker，这份配置没有对真实 coturn 验证过——选项名取自 coturn 的文档。

---

## C. 健壮性与运维

### C1. 没有优雅关闭 ⏸

**现状**：SIGINT/SIGTERM 处理器直接 `process.exit()`，客户端拿不到断开帧，在途的异步处理器被截断。

**暂缓原因**：Windows 上无法向 Node 进程投递可被处理器捕获的 SIGTERM，本机验证不了；C2 落地后「残缺备份占坑」这一支已消除，剩余收益是干净的断开帧。

### C2. 定时备份直写最终文件名 ✅

**现状**：`scheduledBackup.js` 直接以最终文件名 `createWriteStream`。进程在写入中途被停，残缺的 tar.gz 带着最新时间戳留在备份目录，下一次 prune 把它算作「最新的一份」，挤掉一份好备份。

**处理**：先写 `.part`，成功后 rename 才可见；清扫残留的 `.part`。规则见 `specs/server-ops.md`。

**处理结果（✅）**：归档先写 `.part`、成功后 rename 才可见；清扫时一并删除残留的 `.part`。回归：`tests/test-scheduled-backup.js`。

### C3. 没有健康检查 ✅

**现状**：Dockerfile 无 `HEALTHCHECK`、compose 模板无 `healthcheck`，也没有专用健康端点。`restart: unless-stopped` 只对进程退出有效，发现不了假死。

**处理**：新增 `GET /healthz`（不占 `/api` 限流额度），Dockerfile 加 `HEALTHCHECK`。

**处理结果（✅）**：新增 `GET /healthz`（`Cache-Control: no-store`，不受白名单约束、不占 `/api` 限流）；Dockerfile 加 `HEALTHCHECK`（用 `process.exitCode` 加 4 秒超时，避开 `process.exit()` 在 Windows 上的 libuv 断言）。回归：`tests/test-server.js` 第 11 组；探测命令在本机逐字执行过（应答 200 → 退出码 0，连接被拒 → 1，挂起 → 约 4 秒后 1）。镜像本身没有构建验证；compose 模板不另写 healthcheck，服务继承镜像的 HEALTHCHECK。

### C4. `HOST` 不控制绑定地址 ⏸

**现状**：`server.js` 的 `listen(port, null)` 恒绑全网卡，`HOST` 只用于启动日志。想做「只绑 127.0.0.1」的部署没有入口。属于新配置项。

---

## D. 重连与消息可达性

### D1. 重连期间漏掉的聊天消息补不回来 ✅

**现状**：`socketEvents.js` 的 `chatHistorySeen` 置位后，服务器在重连时重放的历史被整体忽略；`chatPage` 只有 `before` 游标，只能往更老的方向翻。一旦触发 B1 信令重连或断线超过幽灵宽限，DataChannel 断掉期间的消息 ts 比已加载的最旧行新，永远拉不到——对话直接跳段，只能刷新页面。

**处理**：`chatPage` 增加下界游标 `after`；重连后以已渲染最新行的 ts 为下界正向补拉。规则见 `specs/chat-history.md`。

**处理结果（✅）**：`chatPage` 新增 `after` 正向游标（`historyAfter`）；客户端重连后以已渲染的最新行为界、回看 5 分钟正向补拉（最多 40 页），按「昵称 + 正文 + 图片签名」与实时行去重，断线期间的编辑 / 撤回 / 回应对回唯一邻近行。回归：`tests/test-server.js` 第 12 组、`tests/test-chat-dom.js` 的 catch-up 七条。

---

## E. 键盘与读屏

### E1. 键盘与读屏用户用不了核心操作 ✅（遗留一支见 E2）

**现状**

- 消息的回复/回应/编辑/撤回靠 `:hover` 或 `:focus-within` 展开，但操作组是 `display:none`、消息行内没有别的可聚焦元素，`:focus-within` 永远触发不了（`channel-messages.css`）；成员行的音量与主持人按钮同理（`channel.css`）。
- 各页的模态都没有 Esc 关闭与焦点管理。
- 「发送方式」菜单的单选框是 `display:none`（`channel-widgets.css`），键盘无法选择。
- 按钮的无障碍名是硬编码英文：`channel.html` 7 处、`chat.js` 4 处、`composer.js` 1 处；`applyStaticTranslations` 不处理 `aria-label`。中文用户的读屏会念出 "reply"、"deafen"。
- toast 容器没有 live region，错误提示对读屏完全静默。

**处理结果（✅）**

- 十个模态（首页 1、频道页 3、后台 6——盘点时漏了首页的「清除本机数据」）统一经 `js/core/overlay.js` 开关：Esc 关闭、Tab / Shift+Tab 在弹层内循环、关闭后焦点归还；破坏性确认把焦点放在「取消」上。新增模态必须在 `tests/test-overlay.js` 登记。
- 遮罩下的 `.modal` 带 `role="dialog"` 与 `aria-modal="true"`，经 `aria-labelledby` 指向自己的标题。
- 图标按钮的无障碍名全部走词典：静态标记用 `data-i18n-aria`，脚本创建的经 `chat.js` 的 `actionLabels` 或 `t()`；`channel.html` 不再有任何硬编码的 `aria-label`。
- 「发送方式」的单选框改为视觉隐藏但可聚焦，方向键 / 空格可选，聚焦环画在自定义圆点上。
- 图片灯箱按对话框处理（打开时焦点落在下载按钮上，Esc 关闭后归还）；消息里的图片成为可聚焦的按钮（Enter / 空格打开灯箱）。
- toast 容器 `role="status"`。

**验证**：`tests/test-overlay.js`（19 条，含逐页登记十个模态的静态标记契约）与 `tests/test-pages.js`（16 条，真实 HTML + 真实页面模块装进 jsdom）；另在仓库外的隔离实例上用真实浏览器按键实测：首页的清除数据弹窗、频道页的设置弹窗（真实 Tab 连按 34 次未逃出）、后台四个弹窗、单选框菜单。**未实测**：频道页的主持人登录 / 改名弹窗（需要主持人与第二个成员；与设置弹窗走同一助手）、图片灯箱（需要上传图片，内嵌浏览器不支持，只有 jsdom 用例）。键盘聚焦环的可见性在自动化里观察不到（合成按键不触发 `:focus-visible`），只核对了已加载样式表里的规则。

规则见 `specs/ui-design-system.md`「键盘与读屏」。

### E2. 消息行与成员行的悬停操作组对键盘不可达 ⏸

**现状**：E1 的第一支没有动。`.msg-actions` 是 `display:none`，`:focus-within` 永远触发不了（行内没有可聚焦元素）；成员行的音量与主持人按钮同理。回复 / 回应 / 编辑 / 撤回、按用户音量、改名 / 静音 / 驱逐，这些操作键盘用户仍然够不着。

**暂缓原因**：长列表里给每一行增加焦点停靠点会拖垮 Tab 导航（三百行历史就是上千个停靠点），需要先定「列表键盘导航」的交互（方向键 + 虚拟光标）。本轮只补齐了按钮的无障碍名与单选框，行级的键盘导航另案处理。

---

## F. 性能

### F1. 图片批次被最慢链路拖住，失败即中止整批 ⏸

**现状**：`webrtc.js` 的 `sendChat` 对所有 peer 循环发送，任何一个已打开的 DataChannel 发送失败即整体抛错；`drainChat` 等的是全部 peer 的缓冲都降到低水位。N 人房间里一张图的发送节奏由最慢链路决定，慢链路最终撑爆时其余人收到半批（表现为「图片损坏」）。

**暂缓原因**：退化幅度需要弱网多端实测。

### F2. 语音模式 RED 常开、码率无人数分级 ⏸

**现状**：语音模式下 `audio/red` 恒排首位，`maxaveragebitrate` 只由用户滑杆决定，全仓库没有任何按 `members.size` 分级的逻辑。RED 让线路速率约为编码目标的 2 倍，8 人房上行约等于 7 × 2 倍码率。

**暂缓原因**：门控方案需要重协商，收益需要真实网络验证。

### F3. 图片压缩在主线程同步编码 ⏸

**现状**：`images.js` 的 `compressToJpeg` 用 3 档尺寸 × 3 档质量的同步 `canvas.toDataURL`，最坏 9 次 JPEG 编码，期间界面卡住、说话环冻结。

### F4. 电平回调后台不降频 ⏸

**现状**：`audio.js` 的 `_tick` 每 100ms 触发，`channel.js` 的回调无条件写 DOM，页面在后台（有音频播放的标签页不受定时器节流）照跑。

### F5. 「一起听」无人声优先的压低 ⏸

**现状**：`audio.js` 的 `attachShare` 用 unity 增益接入，注释写着「留作日后电平控制的把手」。

### F6. 首页/后台轮询无变化也整表重绘 ✅

**现状**：`index.js` 每 15s、`admin.js` 每 10s 轮询后无条件 `replaceChildren`，数据没变也重绘，落在列表里的键盘焦点被周期性摧毁。

**处理结果（✅）**：首页与后台的轮询结果与上次逐字段相同时直接返回，不再 `replaceChildren`（首次拿到数据必渲染——空态靠它落位）；首页收藏从「每张卡片解析一次 localStorage」改为每次渲染一次。回归：`tests/test-pages.js`。

### F7. `channelStore.get` 线性扫描 ⏸

**现状**：注册表是数组，`get` 是 `find`；`signaling.js` 的 `relayBudget` 对每条中转事件都调用它。当前规模无感。

---

## G. 小修与卫生

| #   | 问题                                   | 现状                                                                                                                                                                                          |
| --- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G1  | 移动端无软键盘/安全区处理 ⏸            | 全仓没有 `visualViewport`、`safe-area`、`interactive-widget`；iOS 键盘可能盖住输入框，需真机验证                                                                                              |
| G2  | 词典 7 个死键 ⏸                        | `index.loading`、`common.loading`、`index.retry`、`channel.lockedBadge`、`admin.tempRoomsHint`、`notFound.title`、`notFound.desc` 零引用；可能为预留，未删                                    |
| G3  | 404 页硬编码中文 ⏸                     | 不走词典；CSP 无 `unsafe-inline`，内联脚本会被拦，需要独立模块                                                                                                                                |
| G4  | CSS 重复声明 ✅（一半撤回）            | `.msg-text.tombstone` 与 `.msg.recalled .msg-text` 声明完全相同——已删前者（墓碑节点只出现在 `.recalled` 行内）；`.btn.danger` 的两行 `border-color` 是 `color-mix` 的渐进回退、不是重复，保留 |
| G5  | README 漂移 ✅                         | 用例数（508）、镜像示例（`:1.16.0`）与「架构」一节已同步到模块化现状；AGENTS.md 同步了 specs 索引、新套件与新增的测试污染陷阱                                                                 |
| G6  | Rust 助手空闲时每 500ms 全量进程快照 ⏸ | `wasapi.rs` 在被分享应用不出声时每 500ms 调 `pid_alive`，后者是全系统快照；可换按 PID 的等待句柄                                                                                              |
| G7  | Rust 助手 CORS 对任意来源开放 ⏸        | 文档化的取舍；收紧需小工具、`share.js`、内嵌页三端同步                                                                                                                                        |
| G8  | Dockerfile 带 vim、经 npm 启动 ⏸       | 上游遗留的运维便利；改动涉及部署习惯                                                                                                                                                          |
| G9  | `NumpadEnter` 有词条无映射 ✅          | `KEY_LABELS` 补上映射，PTT 绑到小键盘回车显示「小键盘回车 / Numpad Enter」；`tests/test-frontend-utils.js` 断言它与主键盘回车区分                                                             |

---

## T. 测试基建

### T1. test-server 不还原预先存在的 `channels.json.bak` ✅

**现状**：套件会备份 / 还原 `channels.json` 与 `chat_history`，对 `.bak` / `.corrupt` / `.tmp` 侧车只做到「不被清理逻辑误删」；但测试实例每写一次注册表都会重写 `.bak`，套件结束时并不还原——每跑一轮，用户真实的 `.bak` 就变成测试夹具（9 个测试频道）。日后 `channels.json` 损坏、触发从 `.bak` 恢复时，恢复出来的是测试数据。与 AGENTS.md「侧车必须原样保留」的约定相悖。

**处理结果（✅）**：侧车原文先备份、结束时原样写回；套件自己新产出的才删。验证：跑完 `tests/test-server.js` 后注册表与 `.bak` 逐字节不变。

**遗留**：本机 `app/src/channels.json.bak` 现在的内容就是最新的测试夹具（本轮的测试运行又触发了一次；更早之前是否已被覆盖无从得知），主注册表 `channels.json` 完好。建议手工把它删掉，或用 `cp app/src/channels.json app/src/channels.json.bak` 覆盖——本轮没有替用户动这个文件。

---

## H. 功能缺口（代码能佐证缺失）

均为产品方向，不在本批处理范围：

- **草稿保存**：composer 没有任何草稿逻辑。
- **服务端历史搜索**：现在只过滤已加载的消息；主持人审核浏览端点、JSON 导出也都没有。
- **跨会话未读游标、离线 @ 提及通知**：都需要稳定的消息行 id 作地基（见 A4）。
- **快捷键面板、字号设置**。
- **非 Windows 的本机应用声音分享**：文档写明等 `windowAudio` 提案。

---

## X. 核对后撤回的结论

- **「巨行会持续 24 小时每条消息触发重写」**：不成立。下一条消息到达时巨行作为最旧行就被收缩淘汰；真正成立的是 A2 描述的「入档即抹掉历史」。
- **「首次加载 12MB 文件阻塞 1.1 秒」**：不成立。是 Windows 上新写入文件首次读取的环境开销（同一文件第二次读 14ms），存储模块实际加载约 24ms。
- **「历史图片在 DOM 中内存无上界」**：不成立。服务端每频道只保留 300 行 / 12MB，DOM 与内存有界。
- **「`.btn.danger` 连写两个 `border-color` 是重复声明」**（G4 的一半）：不成立。第一行是 `color-mix()` 的渐进回退，也是全站唯一一处 `color-mix`；保留。

---

## 实施记录（2026-12-04）

| 阶段          | 内容                                                                     | 验证                                                            |
| ------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------- |
| S1 存储       | A1、A2：`specs/chat-history.md` R1–R4 + `chatStore.js` / `chatEvents.js` | test-chatStore、test-chatstore-perf、test-chatevents            |
| S2 白名单     | B1、B6：`specs/ip-whitelist.md` + `ipAccess.js` + `io.use`               | test-ip-access、test-server 第 8 组                             |
| S3 节流与落盘 | A3、B3：`specs/signaling-flood-guards.md` + `makeRateGuard`              | test-chat-gateway、test-server 第 9 组                          |
| S4 审计       | B4、B5：`specs/audit-trail.md`                                           | test-audit、test-server 第 10 组                                |
| S5 运维       | C2、C3：`specs/server-ops.md` + `.part` 发布 + `/healthz` + HEALTHCHECK  | test-scheduled-backup、test-server 第 11 组；探测命令本机执行   |
| S6 重连补齐   | D1：`specs/chat-history.md` R5 + `after` 正向分页 + `catchUp`            | test-server 第 12 组、test-chat-dom                             |
| S7 无障碍     | E1：`specs/ui-design-system.md`「键盘与读屏」+ `overlay.js`              | test-overlay、test-pages；隔离实例上真实浏览器按键实测          |
| S8 小修       | A9、B7、F6、G4、G5、G9、T1                                               | test-channelStore、test-pages、test-frontend-utils、test-server |

- **结果**：`npx mocha tests/ --exit` 508 passing（起点 421）；`npm run lint`（ESLint + prettier + 行数预算）通过。所有改动都在 `main` 工作树里，未提交。
- **过程中发现并一并处理**：首页的第十个模态（E1）、注册表行 `hosts` 缺失 / 畸形（A9）、test-server 不还原 `.bak`（T1）。
- **没有验证的部分**：Dockerfile 的 HEALTHCHECK 与审计轮转回退没有在真实容器里跑过；coturn 模板没有对真实 coturn 验证；频道页的主持人登录 / 改名弹窗与图片灯箱没有在浏览器里实测；键盘聚焦环的可见性无法在自动化里观察；优雅关闭（C1）在 Windows 上无法验证，未做。
- **已知遗留**：`app/src/channels.json.bak` 是测试夹具（见 T1）；系统临时目录里还有 10 个更早的 `vc-server-test-*` 残留目录（10 月 25 日与 11 月 3 日，非本轮产生，未动）。

---

## 看过但认为没问题、不建议动的点

- **存储格式**：JSONL + 事件行重放让交互路径严格 O(1)，分页完全走内存行数组，索引文件没有收益。
- **事件行重放的失败模式**：撕裂尾行跳过、未知事件忽略、重复事件幂等、drop 标记按计数重放。
- **备份的 fd 钉住与 `end: size-1` 截断**、**恢复的两遍校验与先校验后写盘**。
- **join 流程的回滚与并发同 uuid 让路**；「容量/锁检查 → 状态写入」是同步连续段。
- **三引擎（recovery / quality / relay）的仲裁与 ghost 让路**，未发现白烧额度或重启风暴的新缺口。
- **资源回收链**（PC/DC/定时器/DOM）与**音频图的重挂接**。
- **SW 静态缓存按 build 分桶**与版本横幅：`tests/test-sw.js` 有 11 条机器断言。
- **CSP、embedHeaders 的 fail-closed 默认、登录限流的装配顺序**。
