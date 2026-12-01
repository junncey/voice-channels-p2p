'use strict';

// npx mocha tests/test-level-env.js
// audio.js 拆出的电平包络 / 说话判定纯函数（stepLevelEnv / stepSpeaking）
// 的单测，外加 AudioHub._tick 的接线——回调必须拿到包络值而不是瞬时 RMS。
// 钉住的是观感：亮起即时、音节气口不闪、句末约 0.6s 收缩淡出。

require('should');

const TICK = 0.1; // s，audio.js 的采样周期
const THRESHOLD = 0.06; // AudioHub 默认 threshold

let stepLevelEnv;
let stepSpeaking;
let AudioHub;

before(async () => {
    const mod = await require('./helpers').importBrowserModule('public/js/core/audio.js');
    stepLevelEnv = mod.stepLevelEnv;
    stepSpeaking = mod.stepSpeaking;
    AudioHub = mod.AudioHub;
});

/** 以固定拍距跑一串瞬时 RMS，返回每拍的 { env, speaking } */
function run(levels, { dt = TICK, threshold = THRESHOLD, start = 1000 } = {}) {
    let env = 0;
    let st = { speaking: false, lastLoud: -Infinity };
    let now = start;
    return levels.map((raw) => {
        env = stepLevelEnv(env, raw, dt);
        st = stepSpeaking(raw, st, now, threshold);
        now += dt * 1000;
        return { env, speaking: st.speaking };
    });
}

describe('test-level-env (stepLevelEnv)', () => {
    it('rises within a tick (attack) but falls slowly (release)', () => {
        stepLevelEnv(0, 0.3, TICK).should.be.within(0.3 * 0.95, 0.3);
        stepLevelEnv(0.3, 0, TICK).should.be.within(0.3 * 0.55, 0.3 * 0.6);
    });

    it('never overshoots; a huge dt lands on the target, a zero dt holds', () => {
        stepLevelEnv(0.2, 0.5, TICK).should.be.within(0.2, 0.5);
        stepLevelEnv(0.5, 0.2, TICK).should.be.within(0.2, 0.5);
        stepLevelEnv(0.2, 0.5, 60).should.be.approximately(0.5, 1e-9); // 后台标签回来：一步到位
        stepLevelEnv(0.2, 0.5, 0).should.be.approximately(0.2, 1e-12);
    });

    it('holds through syllable gaps and trails off at the end of a sentence', () => {
        // 两处单拍气口（瞬时 RMS 跌到 0），之后句末静音
        const out = run([0.5, 0, 0.5, 0.5, 0, 0.5, 0, 0, 0, 0, 0, 0]);
        out[1].env.should.be.above(0.5 * 0.5); // 气口那一拍仍留着峰值的一半——环不闪
        out[4].env.should.be.above(0.5 * 0.5);
        [6, 7, 8].forEach((i) => out[i].speaking.should.be.true()); // +100/+200/+300ms：保持窗口内
        out[9].speaking.should.be.false(); // +400ms：熄灭
        out[11].env.should.be.below(0.5 * 0.05); // +600ms：基本归零
    });
});

describe('test-level-env (stepSpeaking)', () => {
    const off = { speaking: false, lastLoud: -Infinity };

    it('does not light up on its own, lights above the threshold', () => {
        stepSpeaking(0, off, 1000, THRESHOLD).speaking.should.be.false();
        stepSpeaking(0.1, off, 1000, THRESHOLD).should.eql({ speaking: true, lastLoud: 1000 });
    });

    it('keeps the hysteresis band: renews only when already speaking', () => {
        // 迟滞区间 [0.033, 0.06)：已说话则续期，未说话不开口
        stepSpeaking(0.04, off, 1000, THRESHOLD).speaking.should.be.false();
        stepSpeaking(0.04, { speaking: true, lastLoud: 1000 }, 1100, THRESHOLD).should.eql({
            speaking: true,
            lastLoud: 1100,
        });
    });

    it('holds for SPEAK_HOLD_MS after the last loud sample, then drops', () => {
        const on = { speaking: true, lastLoud: 1000 };
        stepSpeaking(0, on, 1300, THRESHOLD).speaking.should.be.true(); // +300ms
        stepSpeaking(0, on, 1350, THRESHOLD).speaking.should.be.false(); // +350ms 边界：< hold
    });

    it('holdMs is injectable (0 = the old drop-on-dip hysteresis)', () => {
        stepSpeaking(0, { speaking: true, lastLoud: 1000 }, 1100, THRESHOLD, 0).speaking.should.be.false();
    });

    it('never blinks across gaps of up to three samples, gives up at the fourth', () => {
        const gaps = run([0.2, 0, 0.3, 0, 0, 0, 0.4, 0, 0, 0, 0, 0.4]);
        gaps.slice(0, 6)
            .every((s) => s.speaking)
            .should.be.true(); // 3 拍气口（i3–i5）全程亮
        gaps[9].speaking.should.be.true(); // 4 拍气口（i7–i10）：前 3 拍仍亮
        gaps[10].speaking.should.be.false(); // 第 4 拍（+400ms）灭
        gaps[11].speaking.should.be.true(); // 再次出声重新点亮
    });
});

describe('test-level-env (AudioHub._tick wiring)', () => {
    const feed = { v: 0 };
    const seen = [];
    let hub;
    let clock;
    let realNow;

    before(() => {
        // _tick 用 performance.now() 算拍距与保持窗口——换成手拨的钟
        realNow = globalThis.performance.now;
        clock = 1000;
        globalThis.performance.now = () => clock;
        hub = new AudioHub();
        hub.watchers.set('self', {
            // 全部样本填同一个值 → RMS 恰为该值
            analyser: { getFloatTimeDomainData: (arr) => arr.fill(feed.v) },
            data: new Float32Array(512),
            speaking: false,
            env: 0,
            lastLoud: -Infinity,
            cb: (o) => seen.push(o),
        });
    });

    after(() => {
        globalThis.performance.now = realNow;
    });

    beforeEach(() => {
        Object.assign(hub.watchers.get('self'), { speaking: false, env: 0, lastLoud: -Infinity });
        seen.length = 0;
        clock = 1000;
        hub.lastTick = clock;
    });

    function tick(v) {
        clock += 100;
        feed.v = v;
        hub._tick();
        return seen.at(-1);
    }

    it('hands the callback the envelope as level and the instant RMS as raw', () => {
        const loud = tick(0.3);
        loud.raw.should.be.approximately(0.3, 1e-6); // analyser 缓冲是 float32
        loud.level.should.be.within(0.3 * 0.95, 0.3); // 一拍内到位
        loud.speaking.should.be.true();
        const gap = tick(0); // 气口：瞬时值归零，包络只掉四成多
        gap.raw.should.equal(0);
        gap.level.should.be.within(loud.level * 0.55, loud.level * 0.6);
        gap.speaking.should.be.true();
    });

    it('stops speaking once the hold window has passed', () => {
        tick(0.3);
        for (let i = 0; i < 3; i++) tick(0).speaking.should.be.true(); // +100/+200/+300ms
        tick(0).speaking.should.be.false(); // +400ms
    });
});
