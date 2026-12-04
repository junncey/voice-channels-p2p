# UI 设计系统 —— 「亮着灯的房间」

整体重做 `public/` 的视觉层（配色、排版、组件形态、首页与加入卡片的结构），**不改变任何功能**。本文是令牌、页面规则与 DOM 契约的单一来源；CSS 里只写实现，设计决定写在这里。

## 问题

旧样式是一组模板化默认值的叠加：GitHub 式蓝灰底 + 薄荷绿单强调色、径向光晕背景、统一 18px 圆角卡片 + 悬停上浮、处处 600–800 字重（没有层级）、ID 用等宽字体、大写字距标签；浅色主题另起一套 QQ 白蓝，品牌色在两套主题间从绿跳到蓝。频道页把语音（主角）挤在 300px 侧栏，「谁在说话」只有 40px 头像上一圈光晕。

## 原则

1. **只有活着的东西才有颜色。** 强调色只给：在线、正在说话、麦克风开着、主操作。主持人/锁定/中转/临时等徽章一律中性色，危险用红、提示用冷蓝。
2. **层级靠字重与字号，不靠装饰。** 400 正文 / 500 标签与按钮 / 600 标题与人名 / 700 品牌与大标题。禁止：全大写、字距眉题、发光、悬停上浮、无限脉冲动画、渐变装饰（电平表的分段遮罩是功能性例外）。
3. **语音仪器的词汇，扁平执行。** 分段电平表、随音量点亮的头像环，都复用已在计算的 `--lvl`；不新增采集。**亮起即时、熄灭拖尾**：瞬时 RMS 先过攻击/释放包络（上升 τ 30ms、下降 τ 180ms）再驱动 UI；说话判定在最后一次够响之后保持 350ms（采样 100ms 一拍，200–300ms 的词间停顿会落 2–3 拍，保持必须盖得住）——音节与词间的气口不得让环闪烁，句末熄灭是一条约 0.6s 的收缩淡出，而不是瞬间归零。阴影只给浮层。
4. **两套主题共用同一组语义令牌**，组件样式里不得出现 `html[data-theme='light']` 覆盖（差异全部收敛进令牌）。

## 令牌（`public/css/tokens.css`）

### 颜色

| 令牌                                                          | 语义                                   | 深色（默认）                  | 浅色                              |
| :------------------------------------------------------------ | :------------------------------------- | :---------------------------- | :-------------------------------- |
| `--bg-0`                                                      | 页面 / 聊天区底                        | `#131210` 暖墨                | `#eeedea` 中性浅灰                |
| `--bg-1`                                                      | 面板 / 弹窗                            | `#1a1917`                     | `#f7f6f4`                         |
| `--bg-2`                                                      | 凸起：输入框、他人气泡、悬停行         | `#23221e`                     | `#ffffff`                         |
| `--bg-3`                                                      | 悬停 / 滑轨 / 徽章底                   | `#2d2b26`                     | `#e8e6e1`                         |
| `--line` / `--line-soft`                                      | 发丝线（分隔为装饰性，不适用 3:1）     | `#444139` / `#2e2c28`         | `#c9c5bd` / `#ddd9d2`             |
| `--text-1/2/3`                                                | 正文 / 次要 / 辅助（均 ≥4.5:1）        | `#f2efe9` `#b3aea3` `#918b7f` | `#1d1c19` `#5b5851` `#6c6860`     |
| `--accent`                                                    | 灯色：填充（主按钮、开关）             | `#f5b544`                     | `#f0a52a`                         |
| `--accent-strong`                                             | 主按钮悬停                             | `#ffc86a`                     | `#e8971a`                         |
| `--accent-ring`                                               | 灯色：图形（在线圆点、说话环、电平条） | `#f5b544`                     | `#c97808`（浅底上仍 ≥3:1）        |
| `--accent-text`                                               | 灯色：文字（链接、在线人数、提及）     | `#f6b94a`                     | `#8a5107`                         |
| `--on-accent`                                                 | 灯色填充之上的文字                     | `#1a1200`                     | `#1a1200`                         |
| `--accent-dim`                                                | 灯色弱底（在线药丸、高亮徽章）         | `rgba(245,181,68,.13)`        | `rgba(240,165,42,.16)`            |
| `--danger` / `--danger-text` / `--on-danger` / `--danger-dim` | 危险（同上四分法）                     | `#ff6f61` `#ff9187` `#2a0805` | `#d23b2e` `#bd3327` `#ffffff`     |
| `--info` / `--info-dim`                                       | 提示（编辑标签、审计的备份事件）       | `#86baff`                     | `#2568cf`                         |
| `--bubble-self` / `--bubble-self-text`                        | 自己的气泡：中性凸起，不填强调色       | `#302f29` / text-1            | `#1d1c19` / `#f7f6f4`（墨底浅字） |
| `--mention-bg` / `--mention-self-bg`                          | 提及高亮底                             | `rgba(245,181,68,.17)`        | `rgba(240,165,42,.30)`            |
| `--overlay` / `--shadow-pop` / `--focus`                      | 遮罩 / 浮层阴影 / 焦点环               | —                             | —                                 |

对比度门槛（`npm run lint` 不检查，人工用脚本核对）：文字配对 ≥4.5:1；灯色图形（`--accent-ring`）对面板 ≥3:1；发丝分隔线为装饰性，只要求 ≥1.5:1，输入框的辨识由填充差 + 焦点环承担。

### 排版 / 几何 / 动效

- 字体：系统字体栈（CSP `font-src 'self'` + 零构建，不引入 webfont）；`--mono` **只用于频道 ID 与审计时间戳**。
- 字号：12 / 13 / 14（正文）/ 16 / 20 / 28 / `clamp(30px, 4.6vw, 44px)`（首页大标题）。正文行高 1.5，聊天文字 1.55。会变化的计数一律 `tabular-nums`。
- 圆角：`--r-s` 8px（小控件内部）、`--r-ctl` 10px（按钮 / 输入 / 成员行）、`--r-pop` 16px（弹窗 / 输入盒 / 气泡）；徽章与在线药丸为药丸形；**头像一律圆形**（与说话环同一母题）。
- 动效：只有颜色/边线的 0.15s 过渡、用户触发的弹窗淡入，以及由音频驱动的说话环；`prefers-reduced-motion` 下全部关闭。
- 说话环 / 电平条是唯一由数据连续驱动的动效，过渡各自有数：

| 过渡                                                               | 进入         | 退出  | 说明                                                                                                                                             |
| :----------------------------------------------------------------- | :----------- | :---- | :----------------------------------------------------------------------------------------------------------------------------------------------- |
| `--lvl`（`tokens.css` 以 `@property` 注册为 `<number>`，故可插值） | 0.12s linear | 同左  | JS 每 100ms 给新目标，浏览器在两拍之间线性插值；用 linear 是为了不让每一拍都出现加减速脉动。不支持 `@property` 的浏览器退回逐拍跳变，JS 包络仍在 |
| `.member-seat::before` opacity（环）                               | 0.15s        | 0.25s | 退出写在基类、进入写在 `.member.speaking` 下                                                                                                     |
| `.member::after` opacity（条）                                     | 0.25s        | 0.3s  | 同上                                                                                                                                             |
| `#micLevelBar` / `#settingsMicBar` width                           | 0.12s linear | 同左  | 略长于 tick，吸收定时器抖动                                                                                                                      |

## 页面规则

- **首页**：左对齐 hero（标题 + 一句说明 + 一行真实在线概况 `#liveSummary` + 临时房间 CTA）；频道为**单列行** `a.channel-card`：左侧名字与徽章、下行描述与 ID；右侧在线人数、收藏、进入。有人的行在线数字点亮。空态给出两条出路（临时房间 / 管理员建固定频道）。
- **频道页**：保留双栏。满铺应用壳：56px 头部、左栏 320px 面板（发丝线分隔）、右栏聊天。成员行 = 头像环 48px（头像 40px）+ 昵称 + 徽章行 + 右对齐麦克风图标；说话时头像外圈出现随 `--lvl` 的 conic 环、行底出现电平条（均不占布局；亮起即时、句末约 0.6s 收缩淡出，见「动效」）。悬停 / 点按展开音量托盘与主持人操作（行为不变）。语音控制区：分段电平表 + 麦克风主按钮（开 = 灯色填充，关 = 中性底红斜线）+ 图标钮 + 离开。
- **聊天区**：他人气泡 `--bg-2`、自己气泡 `--bubble-self`，16px 圆角无尾巴，圆形头像 32px；发送键旁是独立的「发送方式」图标钮（`#sendKeyBtn`），不再做拆分按钮。
- **加入卡片**：品牌标 + 频道名大字 + 徽章 + **在线概况 `#joinPresence`**（`/api/channels/:id` 的 `online`，虚拟预览无该字段时隐藏）+ 昵称/密码 + 进入。
- **管理后台 / 404**：表格满铺于圆角面板、吸顶表头；统计为发丝线分隔的定义网格（不做同款卡片）；404 为虚线品牌标 + 一句说明 + 返回。

## 键盘与读屏

原则 1「只有活着的东西才有颜色」管的是视觉层级；键盘与读屏用户必须能完成鼠标能完成的全部操作。

### 弹层

- 所有模态（首页的「清除本机数据」，频道页的设置 / 主持人登录 / 改名，后台的六个）经 `js/core/overlay.js` 的 `openOverlay` / `closeOverlay` 开关：打开时焦点移入弹层（调用方指定的元素，否则第一个可聚焦控件），Tab 与 Shift+Tab 在弹层内循环，Esc 触发调用方登记的关闭动作，关闭后焦点归还打开它的元素。关闭动作由调用方提供——它掌握自己的收尾逻辑。新增模态必须走这对助手——`tests/test-overlay.js` 逐页登记了全部模态。
- 破坏性确认（后台的删除、恢复备份）打开时焦点落在「取消」上，Esc 等同取消。已打开的弹层再次 `openOverlay`（审计面板内「刷新」）不重复移焦点。
- 遮罩下的 `.modal` 带 `role="dialog"` `aria-modal="true"`，并经 `aria-labelledby` 指向自己的 `<h2>`（标题元素因此带 id）。
- 只管理经 `openOverlay` 打开的弹层：加入卡片 `#joinOverlay` 不是模态，不参与焦点循环。
- 弹层内部的叶子弹层（下拉、表情面板）的 Esc 处理先于文档级处理器运行并阻止冒泡——Esc 只关最上面的一层。
- 图片灯箱同样是 `role="dialog"`：打开时焦点落在下载按钮上，Tab 留在灯箱内，Esc 关闭后归还。消息里的图片带 `tabindex` 与 `role="button"`（Enter / 空格打开灯箱）——只有带图片的消息才多出停靠点，与「每行都有操作组」不是一回事。

### 图标按钮的无障碍名

- `aria-label` 与 `title` 同样走词典：静态标记用 `data-i18n-aria`，由 `applyStaticTranslations` 写入 `aria-label`；脚本创建的按钮经参数接收已翻译的文案（`chat.js` 的 `actionLabels`、`members.js` 音量滑杆与 `composer.js` 的移除图片按钮直接取 `t()`）。按钮的无障碍名不得硬编码任何语言——`aria-label` 的优先级高于 `title`，写死英文的话中文用户的读屏会念出 "reply"、"deafen"。

### 悬停出现的操作组

- 「发送方式」菜单的单选框视觉隐藏但保持可聚焦（`display:none` 的表单控件不进 Tab 序、不进无障碍树），聚焦环画在自定义的选中圆点上。
- 消息行与成员行的悬停操作组**尚未**对键盘开放。长列表里给每一行增加焦点停靠点会拖垮 Tab 导航（三百行历史就是上千个停靠点），需要先定「列表键盘导航」的交互（方向键 + 虚拟光标），另案处理，见 `docs/optimization-audit.md` 的 E1。

### 播报

- toast 容器 `role="status"`：错误提示对读屏可闻。
- 说话状态不做播报——语音频道里这个信息本身可听。

## 接口

### 弹层助手

- `openOverlay(el, { focus?, trigger?, onClose })`、`closeOverlay(el)`：替换各处直接切换 `hidden` 类的开关。`trigger` 是关闭后焦点归还的元素，缺省取打开瞬间的活动元素；经文件选择器等没有焦点的路径打开时调用方必须显式给出。
- `bindOverlayKeys()`：每页装配一次（`index.js`、`channel.js` 与 `admin.js` 的启动处），挂文档级冒泡阶段的 Esc / Tab 处理器。

### JS ↔ DOM 不变量（重排 HTML 时必须守住）

| 不变量                                                                                                                                           | 谁依赖                                                                                 |
| :----------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------- |
| 所有元素 `id` 不变（`ui.js`/各子模块以 `$('#id')` 取节点）                                                                                       | 全部页面模块                                                                           |
| `#chatMessages` 的下一个兄弟是 `#chatComposer`                                                                                                   | `chat.js` 把「回到底部」胶囊挂到 `container.nextElementSibling`                        |
| `#memberList` 是 `li.member[data-id]` 的容器；行内选择器 `#memberList .member[data-id="…"] .member-mic/.member-deafen/.member-share/.path-badge` | `members.js`/`voice.js`/`socketEvents.js`/`quality.js` 原地更新                        |
| `.share-btn-wrap` / `.composer-wrap` / `.send-btn-wrap` 是对应弹层的定位祖先（弹层 `position:absolute`）                                         | `voice.js`/`composer.js` 只切换 `hidden`，不计算坐标                                   |
| `.msg.self` 靠 CSS `flex-direction: row-reverse` 翻转                                                                                            | `chat.js`（`tests/test-chat-dom.js` 断言 `.msg[data-ts]`/`.msg-text`）                 |
| 更新条 / 离线条走 body 文档流：`body.has-update-bar` + `--update-bar-h`（`version.js` 读 `offsetHeight`）                                        | `version.js`/`offline.js`                                                              |
| `#outageBanner[data-mode]`、`lang-opt[data-lang]`、`.segment[data-theme-pref                                                                     | data-lang]`、`a.channel-card[data-id]`、`.sound-event`、`.dropdown-*`、`.emoji-picker` | 对应模块 |

### 状态类名（JS 写入，CSS 只读）

`hidden`、`active`、`on`、`off`、`open`、`muted`、`adjusted`、`busy`、`speaking`、`lost`、`connecting`、`unstable`、`bad`、`self-member`、`msg.self`、`recalled`、`flash`、`searching`/`hit`/`miss`、`system`、`emoji-only`、`history-footer`、`recording`、`has-update-bar`。

### 本次新增 / 改动的 JS 面

| 位置                                          | 变更                                                                                                                                                                              |
| :-------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `members.js` `renderMembers`                  | 成员头像外套 `span.member-seat`（`img` 无法用伪元素画环）                                                                                                                         |
| `members.js` `setIconBtn`                     | 顺带写入 `title` 与 `aria-label`（图标钮的无障碍名）                                                                                                                              |
| `audio.js` `_tick`                            | 回调里的 `level` 改为攻击/释放包络值（另附瞬时值 `raw`）；说话判定加 350ms 保持。`stepLevelEnv` / `stepSpeaking` 是导出的纯函数                                                   |
| `channel.js` `localLevelCb` / 远端 watch 回调 | `--lvl` 始终写包络值——不再在 `speaking` 翻假时硬写 0，熄灭交给包络收缩 + opacity 淡出；电平表宽度保留一位小数（复用既有 `hub.watch('self')` 回调）                                |
| `channel.js` 加入流程                         | 写入 `#joinPresence`（`channelMeta.online`）；`#joinChannelName` 去掉 `# ` 前缀                                                                                                   |
| `index.js` `renderCard`/`render`              | 行结构（`.channel-card-main` / `.channel-card-side`）；汇总在线人数写入 `#liveSummary`                                                                                            |
| `lang/zh.json`、`lang/en.json`                | 新增 `index.liveNow`/`index.liveNone`、`channel.joinPresence`/`channel.joinPresenceEmpty`、`channel.aloneHint`；重写 `app.tagline`/`app.heroSub`、`index.empty`/`index.emptyHint` |

## 验收场景

1. `npm run lint` 通过：ESLint、prettier、每个 CSS 文件 ≤1000 原始行。
2. `npx mocha tests/ --exit` 全绿（`test-i18n` 校验词典键集与占位符对齐；`test-chat-dom` 只依赖 `chat.js` 的行结构；`test-level-env` 钉住包络的非对称与说话保持的时序）。
3. 对比度：两主题令牌配对全部达标（文字 ≥4.5、`--accent-ring` ≥3、发丝线 ≥1.5）。
4. 隔离实例（仓库外镜像 `app/`，junction 指向主工作树 `public/`，`PORT=3100`）逐页截图：首页（有频道 / 空态 / 搜索）、频道页（加入卡片 / 多成员说话 / 托盘 / 各弹层 / 设置 / 主持人 / 改名 / 中断横幅）、后台（登录 / 列表 / 编辑 / 统计 / 审计）、404；1440 / 1024 / 390 三档宽度 × 深/浅主题；Tab 键焦点环可见；`prefers-reduced-motion` 下无动效。
5. 主题三态（深 / 浅 / 跟随系统）切换无闪白；PWA `theme-color` 与图标随新配色。

## 取舍

- **不引入 webfont**：CSP 与零构建的约束下，CJK 字体体积不可接受；排版性格改由字号/字距/字重承担。
- **灯色在浅色主题下分深浅两档**（`--accent` 填充 / `--accent-ring` 图形 / `--accent-text` 文字）：琥珀在白底上天然对比不足，强行用同一值要么按钮发暗、要么文字不可读。
- **自己的气泡不填强调色**：与「只有活着的东西才有颜色」一致；代价是与 QQ/微信式的「自己 = 彩色」习惯不同，靠左右对齐与墨/纸反转区分。
- **发丝分隔线不追 3:1**：按 WCAG 1.4.11 分隔线属装饰性；把线加深到 3:1 会让界面噪点化，输入框的辨识交给填充差与焦点环。
- 手机频道页隐藏主持人「导出聊天 / 锁定频道」的入口是**静态稿的简化**，正式实现里这两个按钮在窄屏下变为纯图标（功能不丢）。
