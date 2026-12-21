# 「一起听」：把一路声音混进对外语音

频道页的「一起听」把**一路**外部声音（一个浏览器标签页，或一个本机应用）混入发送者的对外语音流，让频道里所有人都能与麦克风一起听到。全程不涉及重协商：共享音频搭麦克风管线的 `MediaStreamAudioDestinationNode`，走同一条 audio m-line。

本文是产品规则、状态所有者、接口与验收场景的单一来源；实现在 `public/js/pages/channel/share.js`（编排）与 `public/js/core/audio.js`（`attachShare`/`detachShare` 图节点）。本机应用路径的背景与设置步骤见 `docs/share-app-audio.md`。

## 产品规则

### 来源与互斥

| 来源                  | 入口                       | 采集方式                                                     | 本地播放                 |
| :-------------------- | :------------------------- | :----------------------------------------------------------- | :----------------------- |
| 1 浏览器标签页        | 菜单「分享标签页的声音」   | `getDisplayMedia`，只留音频轨                                | **照常出声**（见下）     |
| 2 本机应用（Windows） | 菜单「分享本机应用的声音」 | 直连 helper/app-audio-bridge 拉 float32 流，经 WebAudio 入图 | 零重音（不经本地扬声器） |

- 同一时刻只允许一种共享：已有共享进行中时 `start`/`startHelper` 直接返回。
- 两条来源共用门禁：已加入频道、麦克风已授权（纯文字成员会先弹权限）、麦克风管线就绪（上下文运行中且处理后的流已存在）。
- 仅 Chrome/Edge 可用；`getDisplayMedia` 不存在时提示 `channel.shareUnsupported`。

### 来源 1：标签页采集约束

| 约束                               | 取值                                                            | 规则                                                                                                               |
| :--------------------------------- | :-------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------- |
| `video`                            | `{ displaySurface: 'browser', monitorTypeSurfaces: 'exclude' }` | 平台不存在纯音频的屏幕采集；视频轨到手即 `stop` 并移出流——**任何画面都不会离开浏览器**。两个键只管选择器面板，见下 |
| `audio.suppressLocalAudioPlayback` | `false`                                                         | 共享期间被分享标签页在分享者本机**照常出声**，采集同时进行                                                         |
| `selfBrowserSurface`               | `exclude`                                                       | 本频道页不出现在选择器里：采集它会把正在播放的远端声音原样回灌给所有人（回声）                                     |
| `surfaceSwitching`                 | `include`                                                       | 允许浏览器自带的「改选分享内容」                                                                                   |

- 结果没有音频轨（选了窗口、或没勾音频复选框）：停掉全部轨道、不挂图，提示 `channel.shareNoAudio`。浏览器不支持窗口出声，所以选「窗口」必然走到这里。
- 在选择器里取消或被硬性拒绝：静默返回，状态不变。
- 浏览器自带的「停止共享」条会不经我们知情地结束音频轨：监听 `ended`，与用户主动停止走同一条收场路径。

**为什么本地照常出声**：`suppressLocalAudioPlayback: true` 是 Chrome 提供的「采集期间静音被分享标签页本地播放」开关，效果是分享者自己听不到正在分享的内容。它曾为防外放重音而开；现判定为故障——分享者必须听得到自己分享的声音。代价与边界：

- 外放时麦克风会回采同一路声音，对端收到的是「直采 + 回采」，交给麦克风管线的回声消除压制；耳机下不存在。开始提示 `channel.shareStarted` 已建议佩戴耳机。
- helper 内嵌页（127.0.0.1:8790）当标签页分享的备用路径：该页同样照常出声，与源应用本地重音（与「试听确认」一致）。直连路径不受影响。

**选择器面板**：目标是「只留标签页」，平台只能做到一部分。`displaySurface: 'browser'` 是提示——不增删选择器里的来源，只让选择器默认落在「标签页」面板；`monitorTypeSurfaces: 'exclude'`（Chrome/Edge 专用，其他浏览器忽略）去掉「整个屏幕」面板；「窗口」面板没有任何约束可以隐藏。取舍：整屏 + 系统声音这条路径随之退役（选择器不再提供），本机应用的声音只剩 helper 直连一条路（仅 Windows）——非 Windows 平台暂无分享桌面应用声音的办法，等 `windowAudio` 提案落地。

### 来源 2：本机应用

- 探测 helper：依次请求 127.0.0.1:8790~8794 的 `/api/status`（`rate` 字段存在即命中，基地址缓存到页面结束）。未命中提示 `channel.shareHelperMissing`，并附 GitHub 下载链接（`HELPER_DOWNLOAD_URL` → `releases/latest/download/app-audio-bridge.exe`，文案 `channel.shareHelperDownload`；菜单空态渲染为 `<a>`，toast 经 `toast(msg, kind, link)` 附带同一链接）。
- `POST /api/start`（客户端超时 8s，须长于服务端激活等待 6s，否则提前放弃会留下无主采集）被拒提示 `channel.shareHelperFail`。
- 拉流播放循环（8 字节帧重组 + 丢帧追赶）与小工具内嵌页 `helper/app-audio-bridge/src/page.html` 是双份手抄，改动须两处同步。
- 断流 / 小工具退出：pump 捕获后与用户主动停止同路收场。

### 共享期间的管线

- 对外混音必须保持活跃（音乐在它身上）：麦克风静音改道到**原始采集轨**，处理后（混音）轨始终保持启用（`voice.js applyTrackGate`）。所以共享中静音麦克风只关人声、音乐不断。
- 共享音频经 unity 增益节点接入与麦克风**同一个**限制器，而不是直接进 destination：两个接近满量程的声源相加会在编码器之前硬削波（`audio.js attachShare`）。麦克风管线重建时 share 节点随之重新挂接到新限制器。
- Opus 发送上限抬到 ≥192kbps 并声明立体声（`channel.js opusFmtp`）；麦克风的降噪/回声消除开关刻意不动——外放场景下正是 AEC 在防止共享音频经麦克风漏回。
- 开始/结束都要：重新推送麦克风门控、向房间广播 `peerStatus.share`、重新应用码率。

### 结束

`stop()`：断开图节点 → 停掉输出流的全部轨道（音频轨停止也会熄灭浏览器的共享指示）→ helper 路径再 `abort` 拉流并 `POST /api/stop` → 广播 `share:false`。离开频道时以 `silent` 调用，不弹「已停止」提示。

## 状态所有者

| 状态                                                      | 所有者                                                                  |
| :-------------------------------------------------------- | :---------------------------------------------------------------------- |
| 输出流 `stream`、helper 清理器 `helperCtl`、helper 基地址 | `share.js` 模块闭包（控制器只经 `x.shareSound` 访问）                   |
| share 图节点 `{ raw, src, gain }`                         | `AudioHub`（`attachShare`/`detachShare`；流的生命周期归调用方管）       |
| 自己的 `peer_share`、按钮/菜单/成员卡音符标记             | `voice.js`（`broadcastShare`）                                          |
| 房间内其他人的分享标记                                    | 各端 `members` 映射，由服务器转发的 `peerStatus` 驱动                   |
| Opus 上限与立体声声明                                     | `channel.js opusFmtp`（每轮 SDP 读取；码率经 `setParameters` 即时生效） |

## 接口

`createShareSound(deps) → { start, startHelper(pid, name), findHelper, stop({ silent }), active() }`

| deps               | 职责                                             |
| :----------------- | :----------------------------------------------- |
| `isJoined()`       | 门禁：是否已加入频道                             |
| `ensureVoice()`    | 取麦克风并回报成败（可弹权限请求）               |
| `getHub()`         | 实时 AudioHub（每次 join 重建）                  |
| `pipelineReady()`  | 麦克风已处理且上下文运行中                       |
| `applyGate()`      | 重新推送麦克风 on-air 状态（轨门控改道）         |
| `broadcast(on)`    | 告知房间 `peerStatus share` 并更新自己的成员标记 |
| `refreshBitrate()` | 重新应用 Opus 发送上限                           |
| `toast(msg, kind)` | 消息出口                                         |

## 验收场景

1. 选「标签页」并勾选「分享标签页声音」：对端听到该标签页的声音，分享者本机同时照常出声；自己的成员卡出现音符标记；后加入的成员也能看到标记。
2. 在选择器里取消：没有任何提示，共享状态不变，不发起任何广播。
3. 选「窗口」或未勾音频复选框：全部轨道被停掉、不挂图，提示「没有捕获到声音」并指向「标签页 + 勾选分享标签页声音」。
4. 任何路径下视频轨在挂图之前已停止并移出流：送给 `attachShare` 的流只含音频轨。
5. 点击浏览器自带的「停止共享」条：共享自动收场，轨道停止，房间收到 `share:false`。
6. 共享进行中点麦克风静音：对端音乐不断、人声消失；取消静音后恢复。
7. 离开频道：共享被静默收场，不弹「已停止分享声音」。
8. 选择器里不出现本频道页，不出现「整个屏幕」面板，默认落在「标签页」面板。
9. `getDisplayMedia` 收到的约束里 `video.displaySurface` 为 `browser`、`video.monitorTypeSurfaces` 为 `exclude`、`suppressLocalAudioPlayback` 为 `false`、`selfBrowserSurface` 为 `exclude`（机器断言：`tests/test-share-sound.js`）。
