/**
 * 管理后台 —— 频道增删改查 + 主持人管理。
 */

import { api, getAdminToken, setAdminToken } from '/js/core/api.js';
import { initI18n, t } from '/js/core/i18n.js';
import { initVersionCheck } from '/js/core/version.js';
import { openOverlay, closeOverlay, bindOverlayKeys } from '/js/core/overlay.js';
import { $, el, formatDate, toast } from '/js/core/utils.js';

const POLL_MS = 10000;

let channels = [];
let temps = [];
let rendered = false; // 表格是否已有内容——首次拿到数据前不能跳过渲染
let editingId = null; // null = 新建
let pendingDelete = null;
let pendingRestoreFile = null; // 已选、等待确认的 tar.gz（确认框打开期间）
let settingsSaving = false; // 保存进行中时，避免轮询回填覆盖表单开关
let captchaChallenge = null; // 当前验证码挑战 { id, imageDark, imageLight }（一次性，失败后换新）
const expandedRooms = new Set(); // 成员列表子行处于展开状态的频道 ID

boot();

async function boot() {
    await initI18n();
    initVersionCheck();
    // 模态的 Esc 关闭 / Tab 循环（六个弹窗共用）
    bindOverlayKeys();
    bindUi();

    if (getAdminToken()) {
        showConsole();
    } else {
        showLogin();
    }
}

function bindUi() {
    $('#loginForm').addEventListener('submit', async (event) => {
        event.preventDefault();
        $('#loginError').textContent = '';
        try {
            const { token } = await api.adminLogin(
                $('#adminUser').value.trim(),
                $('#adminPass').value,
                captchaChallenge?.id,
                $('#adminCaptcha').value
            );
            setAdminToken(token);
            showConsole();
        } catch (err) {
            // 验证码类失败（400）有专属文案；401/429 仍是统一的登录失败文案
            $('#loginError').textContent = t(err.status === 400 ? 'admin.captchaFailed' : 'admin.loginFailed');
            loadCaptcha(); // 挑战一次性：任何失败后这个 id 都已作废，换新
        }
    });

    $('#captchaImg').addEventListener('click', loadCaptcha);

    $('#logoutBtn').addEventListener('click', () => {
        setAdminToken(null);
        location.reload();
    });

    $('#newChannelBtn').addEventListener('click', () => openEditor(null));
    $('#editorCancel').addEventListener('click', closeEditor);
    $('#editorForm').addEventListener('submit', onEditorSubmit);
    $('#addHostBtn').addEventListener('click', () => addHostRow('', ''));

    $('#tempSettingsBtn').addEventListener('click', openSettings);
    $('#settingsCancel').addEventListener('click', closeSettings);
    $('#settingsForm').addEventListener('submit', onSettingsSubmit);

    $('#backupBtn').addEventListener('click', async () => {
        try {
            await api.adminBackup();
            toast(t('admin.backupDone'), 'ok');
        } catch {
            toast(t('common.error'), 'error');
        }
    });

    $('#statsBtn').addEventListener('click', openStats);
    $('#statsCloseBtn').addEventListener('click', closeStats);
    $('#auditBtn').addEventListener('click', openAudit);
    $('#auditRefreshBtn').addEventListener('click', () => openAudit());
    $('#auditCloseBtn').addEventListener('click', closeAudit);

    // 恢复：选择 tar.gz → 确认 → 上传（全量状态替换）
    $('#restoreBtn').addEventListener('click', () => $('#restoreFileInput').click());
    $('#restoreFileInput').addEventListener('change', (event) => {
        const file = event.target.files?.[0];
        event.target.value = ''; // 允许再次选择同一个文件
        if (!file) return;
        pendingRestoreFile = file;
        // 经文件选择器打开时没有活动元素可记——显式把焦点归还给入口按钮
        openOverlay($('#restoreModal'), {
            focus: $('#restoreCancel'),
            trigger: $('#restoreBtn'),
            onClose: cancelRestore,
        });
    });
    $('#restoreCancel').addEventListener('click', cancelRestore);
    $('#restoreOk').addEventListener('click', async () => {
        const file = pendingRestoreFile;
        pendingRestoreFile = null;
        closeOverlay($('#restoreModal'));
        if (!file) return;
        toast(t('admin.restoring'));
        try {
            const res = await api.adminRestore(file);
            toast(t('admin.restored', { channels: res.channels ?? 0, histories: res.histories ?? 0 }), 'ok');
            load();
        } catch (err) {
            toast(err.message || t('common.error'), 'error');
        }
    });

    $('#confirmCancel').addEventListener('click', cancelDelete);
    $('#confirmOk').addEventListener('click', onDeleteConfirm);
}

/** 取消恢复：丢弃已选文件并关闭确认框（Esc 同此）。 */
function cancelRestore() {
    pendingRestoreFile = null;
    closeOverlay($('#restoreModal'));
}

/** 取消删除（Esc 同此）。 */
function cancelDelete() {
    pendingDelete = null;
    closeOverlay($('#confirmModal'));
}

function closeSettings() {
    closeOverlay($('#settingsModal'));
}

function closeStats() {
    closeOverlay($('#statsModal'));
}

function closeAudit() {
    closeOverlay($('#auditModal'));
}

// ---------------------------------------------------------------------------
// 视图
// ---------------------------------------------------------------------------

function showLogin() {
    $('#loginView').classList.remove('hidden');
    $('#consoleView').classList.add('hidden');
    $('#adminUser').focus();
    loadCaptcha();
}

/** 拉取并渲染登录验证码（挑战语义见 specs/admin-login.md R10）。 */
async function loadCaptcha() {
    try {
        captchaChallenge = await api.getCaptcha();
        applyCaptchaImage();
        $('#adminCaptcha').value = '';
    } catch {
        captchaChallenge = null;
        $('#captchaImg').removeAttribute('src');
        $('#loginError').textContent = t('common.error');
    }
}

/** 按当前主题选用同一挑战的深/浅配色（服务端两份几何一致）。 */
function applyCaptchaImage() {
    if (!captchaChallenge) return;
    const img = $('#captchaImg');
    img.src =
        document.documentElement.dataset.theme === 'light' ? captchaChallenge.imageLight : captchaChallenge.imageDark;
    img.alt = t('admin.captchaAlt');
}

// 主题切换即时换色：换的仍是同一挑战，不重新签发、不清输入
new MutationObserver(applyCaptchaImage).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
});

function showConsole() {
    $('#loginView').classList.add('hidden');
    $('#consoleView').classList.remove('hidden');
    load();
    clearInterval(showConsole._timer);
    showConsole._timer = setInterval(load, POLL_MS);
}

// ---------------------------------------------------------------------------
// 频道表格
// ---------------------------------------------------------------------------

async function load() {
    try {
        const data = await api.adminChannels();
        $('#loadError').textContent = '';
        syncSettingsFields(data.settings);
        const next = [data.channels || [], data.temps || []];
        // 数据没变就不重绘表格：replaceChildren 会周期性地摧毁落在行内
        // 按钮上的键盘焦点。增删改之后的数据必然不同，照常重绘
        if (rendered && JSON.stringify(next) === JSON.stringify([channels, temps])) return;
        [channels, temps] = next;
        rendered = true;
        renderTable();
    } catch (err) {
        if (err.status === 401) {
            setAdminToken(null);
            showLogin();
            return;
        }
        $('#loadError').textContent = t('admin.loadError');
    }
}

/** 将服务器设置回填到表单 —— 保存进行中时跳过。 */
function syncSettingsFields(settings) {
    if (settingsSaving || !settings) return;
    $('#sTempRooms').checked = settings.tempRooms !== false;
    $('#sTempMaxRooms').value = settings.tempMaxRooms ?? 1000;
    $('#sTempMaxPerIp').value = settings.tempMaxPerIp ?? 3;
    $('#sTempCreateMax').value = settings.tempCreateMax ?? 5;
    $('#sTempCreateWindowMin').value = settings.tempCreateWindowMin ?? 10;
    $('#sSocketMaxChannels').value = settings.socketMaxChannels ?? 2;
    $('#sChatRetentionHours').value = settings.chatRetentionHours ?? 24;
}

function openSettings() {
    $('#settingsError').textContent = '';
    openOverlay($('#settingsModal'), { onClose: closeSettings });
}

async function onSettingsSubmit(event) {
    event.preventDefault();
    $('#settingsError').textContent = '';
    settingsSaving = true;
    try {
        const { settings } = await api.adminUpdateSettings({
            tempRooms: $('#sTempRooms').checked,
            tempMaxRooms: Number($('#sTempMaxRooms').value),
            tempMaxPerIp: Number($('#sTempMaxPerIp').value),
            tempCreateMax: Number($('#sTempCreateMax').value),
            tempCreateWindowMin: Number($('#sTempCreateWindowMin').value),
            socketMaxChannels: Number($('#sSocketMaxChannels').value),
            chatRetentionHours: Number($('#sChatRetentionHours').value),
        });
        syncSettingsFields(settings);
        closeSettings();
        toast(t('admin.settingsSaved'), 'ok');
        load();
    } catch (err) {
        $('#settingsError').textContent = err.message || t('admin.settingsError');
    } finally {
        settingsSaving = false;
    }
}

function renderTable() {
    const rows = $('#channelRows');
    $('#adminEmpty').classList.toggle('hidden', channels.length + temps.length > 0);

    const out = [];
    const pushWithMembers = (channel, isTemp) => {
        out.push(channelRow(channel, isTemp));
        if (expandedRooms.has(channel.id)) out.push(membersRow(channel));
    };
    // 先渲染注册频道，再渲染活跃临时房间（仅可删除）
    channels.forEach((channel) => pushWithMembers(channel, false));
    temps.forEach((channel) => pushWithMembers(channel, true));
    rows.replaceChildren(...out);
}

function channelRow(channel, isTemp) {
    return el(
        'tr',
        {},
        el(
            'td',
            { class: 'name-cell' },
            channel.name || channel.id,
            channel.hasPassword ? el('span', { class: 'pw-flag', title: t('admin.hasPassword'), text: '🔒' }) : null
        ),
        el('td', { class: 'id-cell', text: channel.id }),
        el(
            'td',
            {},
            isTemp
                ? el('span', { class: 'badge temp', text: t('admin.temporary') })
                : el('span', {
                      class: 'badge' + (channel.public ? ' on' : ''),
                      text: channel.public ? t('admin.publicYes') : t('admin.publicNo'),
                  })
        ),
        el(
            'td',
            { class: 'count-cell' },
            el(
                'button',
                {
                    class: 'count-toggle' + ((channel.online ?? 0) > 0 ? ' has-members' : ''),
                    title: t('admin.members'),
                    onclick: () => {
                        if (expandedRooms.has(channel.id)) expandedRooms.delete(channel.id);
                        else expandedRooms.add(channel.id);
                        renderTable();
                    },
                },
                String(channel.online ?? 0)
            )
        ),
        el(
            'td',
            { class: 'hosts-cell', title: isTemp ? '—' : (channel.hosts || []).join(', ') || '—' },
            isTemp ? '—' : (channel.hosts || []).join(', ') || '—'
        ),
        el('td', { class: 'updated-cell', text: formatDate(isTemp ? channel.createdAt : channel.updatedAt) }),
        el(
            'td',
            { class: 'actions-cell' },
            // 临时房间没有可编辑配置 —— 只能销毁
            ...(isTemp
                ? []
                : [
                      el('button', {
                          class: 'btn ghost sm',
                          text: t('admin.edit'),
                          onclick: () => openEditor(channel),
                      }),
                  ]),
            el('button', {
                class: 'btn danger sm',
                text: t('admin.delete'),
                onclick: () => confirmDelete(channel),
            })
        )
    );
}

/** 可展开子行：实时成员名单，支持逐个踢出。 */
function membersRow(channel) {
    const members = channel.members || [];
    const cell = el('td', { colspan: '7', class: 'members-cell' });
    const content = [];
    if (!members.length) {
        content.push(el('span', { class: 'members-empty', text: t('admin.membersEmpty') }));
    } else {
        content.push(
            ...members.map((member) =>
                el(
                    'div',
                    { class: 'member-pill' + (member.ghost ? ' ghost' : '') },
                    el('span', { class: 'member-pill-name', text: member.name || '?' }),
                    member.presenter ? el('span', { class: 'badge host', text: t('channel.hostBadge') }) : null,
                    member.ghost ? el('span', { class: 'badge ghost-badge', text: t('admin.memberGhost') }) : null,
                    el('button', {
                        class: 'btn danger sm',
                        text: t('admin.kick'),
                        onclick: () => kickMember(channel.id, member),
                    })
                )
            )
        );
    }
    // flex 放在外层包装上，绝不放 td 上（否则会破坏 colspan）
    cell.append(el('div', { class: 'members-wrap' }, ...content));
    return el('tr', { class: 'members-row' }, cell);
}

async function kickMember(channelId, member) {
    try {
        await api.adminKick(channelId, member.uuid);
        toast(t('admin.kicked', { name: member.name || '?' }), 'ok');
        load();
    } catch (err) {
        toast(err.message || t('common.error'), 'error');
    }
}

// ---------------------------------------------------------------------------
// 统计 + 审计面板
// ---------------------------------------------------------------------------

function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) return '—';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatUptime(sec) {
    if (!Number.isFinite(sec)) return '—';
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    return h ? `${h}h ${m}m` : `${m}m`;
}

async function openStats() {
    const body = $('#statsBody');
    body.textContent = '…';
    openOverlay($('#statsModal'), { onClose: closeStats });
    let stats;
    try {
        stats = await api.adminStats();
    } catch (err) {
        body.textContent = err.message || t('common.error');
        return;
    }
    const cards = [
        [t('admin.stats.channels'), String(stats.registeredChannels)],
        [t('admin.stats.temps'), String(stats.tempRooms)],
        [t('admin.stats.online'), String(stats.onlineTotal)],
        [t('admin.stats.historyFiles'), String(stats.historyFiles)],
        [t('admin.stats.historySize'), formatBytes(stats.historyBytes)],
        [t('admin.stats.retention'), `${stats.retentionHours}h`],
        [t('admin.stats.uptime'), formatUptime(stats.uptimeSec)],
        [t('admin.stats.version'), `${stats.appVersion} / node ${stats.nodeVersion}`],
    ];
    body.replaceChildren(
        el(
            'div',
            { class: 'stats-cards' },
            ...cards.map(([label, value]) =>
                el(
                    'div',
                    { class: 'stat-card' },
                    el('span', { class: 'stat-label', text: label }),
                    el('span', { class: 'stat-value', text: value })
                )
            )
        ),
        stats.activeChannels?.length
            ? el(
                  'table',
                  { class: 'admin-table stats-table' },
                  el(
                      'thead',
                      {},
                      el(
                          'tr',
                          {},
                          el('th', { text: t('admin.table.name') }),
                          el('th', { text: t('admin.table.online') }),
                          el('th', { text: t('admin.table.id') })
                      )
                  ),
                  el(
                      'tbody',
                      {},
                      ...stats.activeChannels.map((row) =>
                          el(
                              'tr',
                              {},
                              el('td', { text: `${row.name || row.id}${row.temporary ? ' *' : ''}` }),
                              el('td', { text: String(row.online) }),
                              el('td', { class: 'id-cell', text: row.id })
                          )
                      )
                  )
              )
            : el('p', { class: 'members-empty', text: t('admin.stats.noActive') })
    );
}

async function openAudit() {
    const body = $('#auditBody');
    body.textContent = '…';
    openOverlay($('#auditModal'), { onClose: closeAudit });
    let events;
    try {
        ({ events } = await api.adminAudit(200));
    } catch (err) {
        body.textContent = err.message || t('common.error');
        return;
    }
    if (!events.length) {
        body.replaceChildren(el('p', { class: 'members-empty', text: t('admin.auditEmpty') }));
        return;
    }
    body.replaceChildren(
        ...events.map((event) =>
            el(
                'div',
                { class: 'audit-row' },
                el('span', {
                    class: 'audit-time',
                    text: String(event.t || '')
                        .replace('T', ' ')
                        .slice(0, 19),
                }),
                el('span', { class: `audit-event ${String(event.event || '').slice(0, 20)}`, text: event.event }),
                el(
                    'span',
                    { class: 'audit-fields' },
                    ...Object.entries(event)
                        .filter(([key]) => !['t', 'event'].includes(key))
                        .map(([key, value]) => `${key}=${value}`)
                        .join(' ')
                )
            )
        )
    );
}

// ---------------------------------------------------------------------------
// 编辑器
// ---------------------------------------------------------------------------

function openEditor(channel) {
    editingId = channel ? channel.id : null;
    $('#editorTitle').textContent = channel
        ? `${t('admin.edit')} · ${channel.name || channel.id}`
        : t('admin.newChannel');
    $('#editorSubmit').textContent = channel ? t('admin.save') : t('admin.create');
    $('#editorError').textContent = '';

    $('#idField').classList.toggle('hidden', !!channel);
    $('#fId').value = channel ? channel.id : '';
    $('#fId').disabled = !!channel;
    $('#fName').value = channel ? channel.name : '';
    $('#fDesc').value = channel ? channel.description || '' : '';
    $('#fMax').value = channel ? channel.maxParticipants || 8 : 8;
    // 按频道保留期覆盖：'' = 继承全局设置
    $('#fRetention').value = channel?.chatRetentionHours != null ? String(channel.chatRetentionHours) : '';
    $('#fPublic').checked = channel ? channel.public !== false : true;

    // 频道密码：绝不回显 —— 留空保持已存密码，显式勾选
    // 复选框则清除（仅在已设置密码时提供该选项）
    $('#fPassword').value = '';
    const hasPassword = !!channel?.hasPassword;
    $('#pwHint').textContent =
        editingId && hasPassword ? t('admin.field.passwordEditHint') : t('admin.field.passwordCreateHint');
    $('#fClearPwRow').classList.toggle('hidden', !(editingId && hasPassword));
    $('#fClearPw').checked = false;

    const hostRows = $('#hostRows');
    hostRows.replaceChildren();
    if (channel && channel.hosts?.length) {
        channel.hosts.forEach((username) => addHostRow(username, ''));
    } else {
        addHostRow('', '');
    }

    // 编辑时 ID 字段不可改——新建才把焦点放到 ID 上
    openOverlay($('#editorModal'), {
        focus: channel ? $('#fName') : $('#fId'),
        onClose: closeEditor,
    });
}

function addHostRow(username = '', password = '') {
    const row = el('div', { class: 'host-row' });
    const user = el('input', {
        class: 'input',
        maxlength: 32,
        value: username,
        autocomplete: 'off',
    });
    const pass = el('input', {
        class: 'input',
        type: 'password',
        maxlength: 64,
        value: password,
        autocomplete: 'new-password',
    });
    user.setAttribute('placeholder', t('admin.field.hostUsername'));
    pass.setAttribute('placeholder', editingId ? t('admin.field.hostPasswordKeep') : t('admin.field.hostPassword'));
    row.append(
        user,
        pass,
        el('button', { class: 'btn danger sm', type: 'button', text: '✕', onclick: () => row.remove() })
    );
    $('#hostRows').append(row);
}

function collectHosts() {
    return [...$('#hostRows').querySelectorAll('.host-row')]
        .map((row) => {
            const [user, pass] = row.querySelectorAll('input');
            return { username: user.value.trim(), password: pass.value };
        })
        .filter((h) => h.username || h.password);
}

function closeEditor() {
    editingId = null;
    closeOverlay($('#editorModal'));
}

async function onEditorSubmit(event) {
    event.preventDefault();
    $('#editorError').textContent = '';

    const body = {
        name: $('#fName').value.trim(),
        description: $('#fDesc').value.trim(),
        public: $('#fPublic').checked,
        maxParticipants: Number($('#fMax').value) || 8,
        hosts: collectHosts(),
    };
    if (!editingId) body.id = $('#fId').value.trim();

    // 保留期覆盖：'' = 继承（null），否则为小时数
    const retention = $('#fRetention').value.trim();
    if (retention !== '') body.chatRetentionHours = Number(retention);
    else if (editingId) body.chatRetentionHours = null; // 编辑时：留空即清除覆盖

    // 频道密码三态：有值 = 设置/替换，'' = 清除（需勾选复选框），
    // 未提供 = 保持不变
    const password = $('#fPassword').value;
    if (password) body.password = password;
    else if (editingId && $('#fClearPw').checked) body.password = '';

    try {
        if (editingId) {
            await api.adminUpdateChannel(editingId, body);
            toast(t('admin.saved'), 'ok');
        } else {
            const { channel } = await api.adminCreateChannel(body);
            // 展示 ID —— 它可能是自动生成的
            toast(t('admin.created', { id: channel.id }), 'ok');
        }
        closeEditor();
        load();
    } catch (err) {
        $('#editorError').textContent = err.message || t('common.error');
    }
}

// ---------------------------------------------------------------------------
// 删除
// ---------------------------------------------------------------------------

function confirmDelete(channel) {
    pendingDelete = channel;
    $('#confirmText').textContent = channel.temporary
        ? t('admin.deleteTempConfirm', { name: channel.name || channel.id, n: channel.online ?? 0 })
        : t('admin.deleteConfirm', { name: channel.name || channel.id, n: channel.online ?? 0 });
    // 焦点落在「取消」上——破坏性确认的稳妥缺省
    openOverlay($('#confirmModal'), { focus: $('#confirmCancel'), onClose: cancelDelete });
}

async function onDeleteConfirm() {
    if (!pendingDelete) return;
    const id = pendingDelete.id;
    pendingDelete = null;
    closeOverlay($('#confirmModal'));
    try {
        await api.adminDeleteChannel(id);
        toast(t('admin.deleted'), 'ok');
        load();
    } catch (err) {
        toast(err.message || t('common.error'), 'error');
    }
}
