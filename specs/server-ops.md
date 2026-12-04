# 服务端运维：备份发布与健康检查

两条运维规则，共同点是「只让完整的东西对外可见」：定时备份的归档在整份落盘之前没有正式文件名，实例在能应答之前不算健康。本文是规则、状态所有者、接口与验收场景的单一来源；实现在 `app/src/scheduledBackup.js`、`app/src/server.js` 与 `Dockerfile`。

## 问题

- **定时备份直写最终文件名。** 进程在写入中途被停（SIGTERM 目前是直接退出），残缺的 tar.gz 带着最新时间戳留在备份目录；`prune()` 按时间保留最新的 N 份，这份坏归档占掉一个坑，最老的一份好备份反而被删。
- **没有健康检查。** Dockerfile 没有 `HEALTHCHECK`，也没有专用端点。`restart: unless-stopped` 只对进程退出有效；事件循环卡死、信令僵死而进程还活着的假死没有任何机制能发现。

## 规则

**R1 备份原子发布。** 定时备份先写 `<归档名>.part`，整份归档落盘成功后才 rename 成正式文件名。正式文件名出现即代表归档完整。

- 写入或 rename 失败：删除 `.part`、整次备份报错，不产生正式文件。
- `prune()` 只清点正式文件名；目录里残留的 `.part`（上次写入中途崩溃留下的）在每次成功备份后一并清扫。
- 管理端的手动下载端点直接流式响应，不经过备份目录，不受本规则影响。

**R2 健康端点。** `GET /healthz` 应答 `200 { status: 'ok', uptime }`（`uptime` 为进程运行秒数），`Cache-Control: no-store`。

- 不经过 IP 白名单，也不占 `/api` 的限流额度：容器内的探针来自回环地址，通常不在业务白名单里。
- 能应答即健康——它探的是事件循环与 HTTP 栈的存活，不做更深的依赖检查。

**R3 镜像健康检查。** Dockerfile 的 `HEALTHCHECK` 用与应用相同的端口解析规则（`dotenv` 读 `.env`，`PORT` 缺省为 3000）请求 `/healthz`。compose 模板不重复声明，沿用镜像自带的这一条。

## 状态所有者

| 状态               | 所有者                                                       |
| ------------------ | ------------------------------------------------------------ |
| 备份目录、保留份数 | `CHANNEL_BACKUP_DIR` / `CHANNEL_BACKUP_KEEP`（进程启动时读） |
| 归档的正式名       | 备份目录里的文件系统（rename 之后才存在）                    |
| 进程运行时长       | `process.uptime()`                                           |

## 接口

- `createScheduledBackup({ channelStore, chatStore, audit, log, dir, keep })` → `{ collectEntries, start, write, prune }`；`dir` 与 `keep` 默认取 env，测试经参数注入。
- `GET /healthz`。

## 验收场景

1. `tests/test-scheduled-backup.js`：成功时目录里只有正式文件名、没有 `.part`，归档可被 `readTar` 完整解析；迭代中途失败时不产生正式文件、`.part` 被清掉；残留的 `.part` 被 `prune()` 清扫；只保留最新 `keep` 份。
2. `tests/test-server.js`：`/healthz` 应答 200 且 `no-store`；来源地址不在白名单内时同样应答（探针不受白名单约束）。
3. `HEALTHCHECK` 的探测命令在本机以 `PORT=3100` 对测试实例验证；镜像本身未在本机构建。
