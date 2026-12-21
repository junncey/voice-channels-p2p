'use strict';

// npx mocha test-share-sound.js
// 「一起听」来源 1（浏览器标签页）的编排回归（specs/share-sound.md）：
// 传给 getDisplayMedia 的约束是产品规则的落点——被分享标签页的本地
// 播放不得被静音、本频道页不得进选择器；视频轨在挂图之前必须已停掉
// 并移出流，任何画面都不进发送流。

require('should');
const { importBrowserModule } = require('./helpers');

let createShareSound;
let originalNavigator;

before(async () => {
    createShareSound = (await importBrowserModule('public/js/pages/channel/share.js')).createShareSound;
    originalNavigator = globalThis.navigator;
});

afterEach(() => {
    Object.defineProperty(globalThis, 'navigator', {
        value: originalNavigator,
        configurable: true,
        writable: true,
    });
});

/**
 * 假的采集流：一条音频轨 + 一条视频轨（getDisplayMedia 强制带视频）。
 * @param {boolean} withAudio false 模拟「选了窗口 / 没勾音频复选框」
 */
function fakeCapture(withAudio = true) {
    const mkTrack = (kind) => ({
        kind,
        stopped: false,
        stop() {
            this.stopped = true;
        },
    });
    const audio = Object.assign(mkTrack('audio'), {
        listeners: {},
        addEventListener(type, fn) {
            this.listeners[type] = fn;
        },
    });
    const video = mkTrack('video');
    const tracks = withAudio ? [audio, video] : [video];
    return {
        audio,
        video,
        getTracks: () => [...tracks],
        getAudioTracks: () => (tracks.includes(audio) ? [audio] : []),
        getVideoTracks: () => (tracks.includes(video) ? [video] : []),
        removeTrack: (track) => {
            const i = tracks.indexOf(track);
            if (i >= 0) tracks.splice(i, 1);
        },
    };
}

/**
 * 装配 share 编排 + 记录型依赖。门禁全部放行，只看编排本身。
 * @param {function(): object|Promise} getDisplayMedia 替身：返回采集流或拒绝
 */
function harness(getDisplayMedia) {
    const rec = { constraints: null, attached: null, detached: 0, broadcasts: [], toasts: [] };
    // Node 把 `navigator` 暴露为只读 getter 全局，改用 defineProperty
    // 在单个测试期间临时重定义（与 test-micGrant 同法）
    Object.defineProperty(globalThis, 'navigator', {
        value: {
            mediaDevices: {
                getDisplayMedia: async (constraints) => {
                    rec.constraints = constraints;
                    return getDisplayMedia();
                },
            },
        },
        configurable: true,
        writable: true,
    });
    const hub = {
        ensureContext: async () => {},
        attachShare: (s) => {
            rec.attached = s;
            return true;
        },
        detachShare: () => rec.detached++,
    };
    const share = createShareSound({
        isJoined: () => true,
        ensureVoice: async () => true,
        getHub: () => hub,
        pipelineReady: () => true,
        applyGate() {},
        broadcast: (on) => rec.broadcasts.push(on),
        refreshBitrate() {},
        toast: (msg, kind) => rec.toasts.push({ msg, kind }),
    });
    return { share, rec };
}

describe('test-share-sound (channel/share.js — 标签页来源)', () => {
    it("requests tab audio without muting the tab's local playback, and keeps this tab out of the picker", async () => {
        const { share, rec } = harness(() => fakeCapture());
        await share.start();
        // 静音被分享标签页的本地播放是 Chrome 对 suppressLocalAudioPlayback:
        // true 的行为——分享者会听不到自己在分享什么
        rec.constraints.audio.suppressLocalAudioPlayback.should.be.false();
        // 采集本频道页会把正在播放的远端声音原样回灌给所有人
        rec.constraints.selfBrowserSurface.should.equal('exclude');
        share.active().should.be.true();
        rec.broadcasts.should.eql([true]);
    });

    it('opens the picker on tabs and drops the "entire screen" pane (as far as the platform allows)', async () => {
        const { share, rec } = harness(() => fakeCapture());
        await share.start();
        // displaySurface 只是提示（选默认面板）；monitorTypeSurfaces 才会
        // 真的去掉「整个屏幕」——整屏+系统声音这条路随之退役。
        // 「窗口」面板平台不允许隐藏，所以没有、也不可能约束它
        rec.constraints.video.displaySurface.should.equal('browser');
        rec.constraints.video.monitorTypeSurfaces.should.equal('exclude');
    });

    it('stops and drops the video track before anything reaches the audio graph', async () => {
        const capture = fakeCapture();
        const { share, rec } = harness(() => capture);
        await share.start();
        capture.video.stopped.should.be.true();
        capture.audio.stopped.should.be.false();
        rec.attached.getVideoTracks().length.should.equal(0);
        rec.attached.getAudioTracks()[0].should.equal(capture.audio);
    });

    it('rejects a capture without audio: stops every track, attaches nothing', async () => {
        const capture = fakeCapture(false);
        const { share, rec } = harness(() => capture);
        await share.start();
        share.active().should.be.false();
        (rec.attached === null).should.be.true();
        capture.video.stopped.should.be.true();
        rec.toasts.should.eql([{ msg: 'channel.shareNoAudio', kind: 'warn' }]);
        rec.broadcasts.should.be.empty();
    });

    it('ends the share when the browser\'s own "stop sharing" bar ends the track', async () => {
        const capture = fakeCapture();
        const { share, rec } = harness(() => capture);
        await share.start();
        capture.audio.listeners.ended.should.be.a.Function();
        capture.audio.listeners.ended();
        share.active().should.be.false();
        capture.audio.stopped.should.be.true();
        rec.detached.should.equal(1);
        rec.broadcasts.should.eql([true, false]);
        rec.toasts[rec.toasts.length - 1].msg.should.equal('channel.shareEnded');
    });

    it('stays silent and unchanged when the picker is dismissed', async () => {
        const { share, rec } = harness(() => Promise.reject(new Error('cancel')));
        await share.start();
        share.active().should.be.false();
        rec.toasts.should.be.empty();
        rec.broadcasts.should.be.empty();
    });

    it('reports an unsupported browser instead of throwing', async () => {
        Object.defineProperty(globalThis, 'navigator', {
            value: { mediaDevices: {} },
            configurable: true,
            writable: true,
        });
        const rec = { toasts: [] };
        const share = createShareSound({
            isJoined: () => true,
            ensureVoice: async () => true,
            getHub: () => null,
            pipelineReady: () => false,
            applyGate() {},
            broadcast() {},
            refreshBitrate() {},
            toast: (msg, kind) => rec.toasts.push({ msg, kind }),
        });
        await share.start();
        rec.toasts.should.eql([{ msg: 'channel.shareUnsupported', kind: 'warn' }]);
        share.active().should.be.false();
    });

    it('points the missing-helper toast at the GitHub release download link', async () => {
        const rec = { toasts: [] };
        const share = createShareSound({
            isJoined: () => true,
            ensureVoice: async () => true,
            getHub: () => null,
            pipelineReady: () => false,
            applyGate() {},
            broadcast() {},
            refreshBitrate() {},
            toast: (msg, kind, link) => rec.toasts.push({ msg, kind, link }),
        });
        const originalFetch = globalThis.fetch;
        globalThis.fetch = async () => {
            throw new Error('no helper');
        };
        try {
            await share.startHelper(1234, 'notepad');
        } finally {
            globalThis.fetch = originalFetch;
        }
        // 提示里的链接必须直达最新 Release 的 exe 附件（不是仓库内文档路径）
        share.helperDownloadUrl.should.equal(
            'https://github.com/junncey/voice-channels-p2p/releases/latest/download/app-audio-bridge.exe'
        );
        rec.toasts.should.eql([
            {
                msg: 'channel.shareHelperMissing',
                kind: 'warn',
                link: { href: share.helperDownloadUrl, text: 'channel.shareHelperDownload' },
            },
        ]);
    });
});
