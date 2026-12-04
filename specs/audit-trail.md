# 审计轨迹

审计是一份 JSONL（默认 `app/src/audit.jsonl`，`VC_AUDIT_FILE` 可重定向）：谁在什么时候对频道做了什么。当有人问「昨晚频道里都有谁」「是谁把房间锁上的」时看这个文件。本文是事件清单、轮转规则、接口与验收场景的单一来源；实现在 `app/src/audit.js`，事件由各域在动作成功处记录。管理后台的审计面板只做通用渲染（事件名 + 字段），新增事件不需要改前端。

## 问题

- **轮转与文档化的 Docker 部署不兼容。** compose 模板把 `audit.jsonl` 作为单文件 bind mount，而轮转是裸 `rename`——rename 挂载点会失败（`fsUtil.js` 为同一行为做过回退）。超过 5MB 后每条审计都做一次 stat + 失败的 rename + warn，宿主机上的文件无限增长。
- **主持人的管理动作缺位。** 踢人会入审计，但同级别的加锁/设密码/解锁/加入锁、改他人昵称、强制静音、驱逐都不记——出问题时查不到「谁改了谁能进房」。

## 规则

**R1 事件清单。**

| 事件                                     | 记录点                              | 字段                                              |
| ---------------------------------------- | ----------------------------------- | ------------------------------------------------- |
| `join`                                   | `joinFlow.js`                       | `channel` `name` `presenter` `resumed` `ip`       |
| `leave`                                  | `rooms.js`                          | `channel` `name` `reason`                         |
| `ghostExpire`                            | `rooms.js`                          | `channel` `name`                                  |
| `hostKick`                               | `signaling.js` 的 `kickOut`         | `channel` `by` `target` `reason`                  |
| `hostRecall`                             | `chatGateway.js`                    | `channel` `by` `target`                           |
| `hostRoomAction`                         | `signaling.js` 的 `roomAction`      | `channel` `by` `action`                           |
| `hostRename`                             | `signaling.js` 的 `peerRename`      | `channel` `by` `target` `to`                      |
| `hostPeerAction`                         | `signaling.js` 的 `peerAction`      | `channel` `by` `action` `target`                  |
| `adminKick` / `adminKickGhost`           | `adminApi.js`                       | `channel` `uuid` `name`                           |
| `channelCreate` / `Update` / `Delete`    | `adminApi.js`                       | `id`（`Delete` 另带 `evicted`）                   |
| `backup` / `restore` / `scheduledBackup` | `adminApi.js`、`scheduledBackup.js` | `files`；`channels` `histories`；`file` `entries` |

`hostRoomAction.action` ∈ `lock` `unlock` `joinLockOn` `joinLockOff`；`hostPeerAction.action` ∈ `muteAudio` `ejectAll`。

**R2 只记成功的动作。** 被主持人门禁拒绝的请求、未知的 action 不记。

**R3 密码绝不入审计。** `lock` 动作携带的房间密码只进内存状态。

**R4 轮转。** 文件字节数达到 5MB 时把 `<file>` 换名为 `<file>.1`（旧的 `.1` 被丢弃）。rename 因 `EBUSY` / `EXDEV` / `EPERM` 失败（单文件 bind mount——覆盖挂载文件的内容是允许的，换掉它的 inode 不行）时，回退为「复制出 `.1`，再把原文件截断为 0」。回退不是原子的：复制与截断之间崩溃最坏丢掉这几毫秒内的事件，远好于永不轮转。其它错误照旧只 warn。

**R5 形状不变。** 内存尾部保留 2000 行；每事件至多 24 个字段、标量至多 200 字符；写失败只 warn，绝不影响主流程。

## 状态所有者

| 状态         | 所有者                            |
| ------------ | --------------------------------- |
| 审计文件位置 | `VC_AUDIT_FILE`（进程启动时定）   |
| 内存尾部     | `Audit.lines`                     |
| 事件记录点   | 各域模块（`audit.record` 经注入） |

## 接口

- `audit.record(event, fields)`；`audit.tail(limit)`。
- `Audit.rotateIfNeeded()`：轮转判定与两种落地方式。

## 验收场景

1. `tests/test-audit.js`：rename 可用时 `.1` 被替换；rename 以 `EBUSY` 失败时回退为复制 + 截断，新事件从空文件开始、`.1` 保有全部旧内容；其它错误码只 warn、不动文件。
2. `tests/test-server.js`：主持人加锁/解锁/加入锁开关、改他人昵称、强制静音、踢人各产生一条审计事件，且审计文件里不含房间密码。
