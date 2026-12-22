/*
管理后台登录的图形验证码（规则见 specs/admin-login.md R9-R11）。

挑战状态在本进程内存里：`issue()` 签发 { id, imageDark, imageLight }（同一
几何的双主题 SVG data URL，服务端不存图、无文件系统交互），`verify(id, answer)` 单次
消费——无论成败都删除该挑战；`peek(id)` 不消费读答案，仅供测试
（test-server.js 不做 OCR）取答案，绝不经 HTTP 暴露。

SVG 用手描的 stroke 字形（纯 <path>，无 <text>——答案只以描边路径存在，
不吃机器可读明文）加每字随机旋转/平移与干扰线/噪点。零外部依赖。

生产单例在模块加载时创建，server.js require 后注入 registerAdminApi；
单元测试用 createCaptchaStore 自建（时间与随机可注入）。本模块不读
env、不 require config.js——测试可在任何装载顺序下安全 require。
*/

'use strict';

const crypto = require('crypto');

// 无歧义字符集：去掉 0/O（同形）、1/I/L（同形）、5/S 与 2/Z（stroke 字形
// 下几乎同笔）、Q（形似 O）、B（粗描边下与 8 同形）、G（与 6 同形）。
// 答案统一大写，比对大小写不敏感。
const ALPHABET = '23456789ACDEFHJKMNPTUVWXY';

const CHALLENGE_LENGTH = 4;
const DEFAULT_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING = 512; // 未消费挑战的容量上限（防签发洪水撑爆内存）

/*
 字形库：每个字符一组折线（stroke 字形），坐标在 10x14 网格内
 （x: 1..9，y: 1..13）。渲染时整体缩放并加每字随机扰动。
*/
const GLYPHS = {
    2: [
        [
            [1, 3],
            [2, 1],
            [7, 1],
            [8, 3],
            [8, 5],
            [5, 8],
            [1, 12],
            [8, 12],
        ],
    ],
    3: [
        [
            [1, 1],
            [7, 1],
            [8, 2],
            [8, 12],
            [7, 13],
            [2, 13],
        ],
        [
            [4, 7],
            [8, 7],
        ],
    ],
    4: [
        [
            [7, 1],
            [1, 9],
            [9, 9],
        ],
        [
            [7, 4],
            [7, 13],
        ],
    ],
    5: [
        [
            [8, 1],
            [1, 1],
            [1, 6],
            [8, 6],
            [8, 12],
            [1, 12],
        ],
    ],
    6: [
        [
            [7, 1],
            [2, 1],
            [1, 3],
            [1, 12],
            [3, 13],
            [7, 13],
            [8, 11],
            [8, 9],
            [6, 7],
            [2, 7],
            [1, 8],
        ],
    ],
    7: [
        [
            [1, 1],
            [9, 1],
            [3, 13],
        ],
    ],
    8: [
        [
            [1, 1],
            [8, 1],
            [8, 13],
            [1, 13],
            [1, 1],
        ],
        [
            [1, 7],
            [8, 7],
        ],
    ],
    9: [
        [
            [7, 1],
            [1, 1],
            [1, 6],
            [3, 7],
            [8, 7],
            [8, 2],
            [7, 1],
        ],
        [
            [8, 4],
            [8, 13],
        ],
    ],
    A: [
        [
            [1, 13],
            [5, 1],
            [9, 13],
        ],
        [
            [3, 9],
            [7, 9],
        ],
    ],
    B: [
        [
            [1, 1],
            [1, 13],
        ],
        [
            [1, 1],
            [6, 1],
            [8, 2],
            [8, 5],
            [7, 6],
            [1, 6],
        ],
        [
            [7, 6],
            [8, 7],
            [8, 12],
            [7, 13],
            [1, 13],
        ],
    ],
    C: [
        [
            [8, 3],
            [6, 1],
            [3, 1],
            [1, 3],
            [1, 11],
            [3, 13],
            [6, 13],
            [8, 11],
        ],
    ],
    D: [
        [
            [1, 1],
            [1, 13],
        ],
        [
            [1, 1],
            [5, 1],
            [8, 4],
            [8, 10],
            [5, 13],
            [1, 13],
        ],
    ],
    E: [
        [
            [8, 1],
            [1, 1],
            [1, 13],
            [8, 13],
        ],
        [
            [1, 7],
            [6, 7],
        ],
    ],
    F: [
        [
            [8, 1],
            [1, 1],
            [1, 13],
        ],
        [
            [1, 7],
            [6, 7],
        ],
    ],
    G: [
        [
            [8, 3],
            [6, 1],
            [3, 1],
            [1, 3],
            [1, 11],
            [3, 13],
            [6, 13],
            [8, 11],
            [8, 8],
            [5, 8],
        ],
    ],
    H: [
        [
            [1, 1],
            [1, 13],
        ],
        [
            [8, 1],
            [8, 13],
        ],
        [
            [1, 7],
            [8, 7],
        ],
    ],
    J: [
        [
            [8, 1],
            [8, 10],
            [7, 13],
            [3, 13],
            [1, 10],
        ],
    ],
    K: [
        [
            [1, 1],
            [1, 13],
        ],
        [
            [8, 1],
            [1, 8],
            [8, 13],
        ],
    ],
    M: [
        [
            [1, 13],
            [1, 1],
            [5, 8],
            [9, 1],
            [9, 13],
        ],
    ],
    N: [
        [
            [1, 13],
            [1, 1],
            [8, 13],
            [8, 1],
        ],
    ],
    P: [
        [
            [1, 13],
            [1, 1],
            [6, 1],
            [8, 2],
            [8, 6],
            [6, 7],
            [1, 7],
        ],
    ],
    R: [
        [
            [1, 13],
            [1, 1],
            [6, 1],
            [8, 2],
            [8, 6],
            [6, 7],
            [1, 7],
        ],
        [
            [4, 7],
            [8, 13],
        ],
    ],
    T: [
        [
            [1, 1],
            [8, 1],
        ],
        [
            [5, 1],
            [5, 13],
        ],
    ],
    U: [
        [
            [1, 1],
            [1, 10],
            [3, 13],
            [6, 13],
            [8, 10],
            [8, 1],
        ],
    ],
    V: [
        [
            [1, 1],
            [5, 13],
            [9, 1],
        ],
    ],
    W: [
        [
            [1, 1],
            [3, 13],
            [5, 7],
            [7, 13],
            [9, 1],
        ],
    ],
    X: [
        [
            [1, 1],
            [8, 13],
        ],
        [
            [8, 1],
            [1, 13],
        ],
    ],
    Y: [
        [
            [1, 1],
            [5, 8],
            [9, 1],
        ],
        [
            [5, 8],
            [5, 13],
        ],
    ],
};

// 双主题配色：<img> 里取不到页面的 CSS 变量，且应用主题是手动开关
// （tokens.css 的 data-theme），img 内嵌的 prefers-color-scheme 媒体
// 查询只能跟随系统、跟不上应用切换——服务端对同一挑战一次性给出
// 深浅两套配色的 SVG（几何完全一致，仅换色），前端按主题选用。
const PALETTES = {
    dark: { bg: '#26241f', ink: '#e8e4dc', dim: '#8f8a7f' },
    light: { bg: '#ffffff', ink: '#1a1917', dim: '#9b978f' },
};

/** 闭区间 [min, max] 的整数随机（randomInt 的 max 是开区间，故 +1）。 */
const rand = (randomInt, min, max) => randomInt(min, max + 1);

function polyToPath(polyline) {
    return 'M' + polyline.map(([x, y]) => `${x},${y}`).join('L');
}

/** 一条横穿的波浪干扰线（cubic bezier 链）。 */
function wavyPath(randomInt) {
    const y = rand(randomInt, 8, 36);
    const a = rand(randomInt, -7, 7);
    const b = rand(randomInt, -7, 7);
    return `M0 ${y} C 18 ${y + a}, 30 ${y + b}, 46 ${y + a} S 78 ${y + b}, 96 ${y + a} S 120 ${y + b}, 132 ${y}`;
}

/** 先把字形/干扰线/噪点的几何随机一次定型（换主题时不重摇）。 */
function buildOps(text, randomInt) {
    const W = 132;
    const H = 44;
    const slot = W / text.length;
    const chars = [];

    for (let i = 0; i < text.length; i++) {
        const glyph = GLYPHS[text[i]];
        if (!glyph) throw new Error(`captcha: no glyph for ${text[i]}`);
        const cx = slot * i + slot / 2 + rand(randomInt, -2, 2);
        const cy = H / 2 + rand(randomInt, -2, 2);
        const deg = rand(randomInt, -22, 22);
        const width = 2 + rand(randomInt, 0, 1) * 0.5; // 2 或 2.5——更粗会把 8/D 的内芯挤没
        const d = glyph.map(polyToPath).join('');
        chars.push({ cx, cy, deg, width, d });
    }

    const waves = [wavyPath(randomInt), wavyPath(randomInt)];
    const dots = [];
    for (let i = 0; i < 20; i++) {
        dots.push({
            cx: rand(randomInt, 2, W - 2),
            cy: rand(randomInt, 2, H - 2),
            r: rand(randomInt, 7, 13) / 10,
        });
    }

    return { W, H, chars, waves, dots };
}

/** 按调色板把定型的几何序列化为 SVG（换色不换形）。 */
function svgFromOps(ops, palette) {
    const { W, H } = ops;
    const chars = ops.chars.map(
        ({ cx, cy, deg, width, d }) =>
            // 变换自右向左：先以字形中心为原点，再缩放、旋转、平移落位
            `<g transform="translate(${cx} ${cy}) rotate(${deg}) scale(1.8) translate(-5 -7)">` +
            `<path d="${d}" stroke-width="${width}"/></g>`
    );
    const waves = ops.waves.map((d) => `<path d="${d}" stroke-width="1" opacity="0.45"/>`);
    const dots = ops.dots.map(({ cx, cy, r }) => `<circle cx="${cx}" cy="${cy}" r="${r}" opacity="0.35"/>`);

    return (
        `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
        `<rect width="${W}" height="${H}" fill="${palette.bg}"/>` +
        `<g fill="none" stroke="${palette.ink}" stroke-linecap="round" stroke-linejoin="round">` +
        chars.join('') +
        `<g stroke="${palette.dim}">${waves.join('')}</g>` +
        `<g fill="${palette.dim}" stroke="none">${dots.join('')}</g>` +
        '</g></svg>'
    );
}

function toDataUrl(svg) {
    return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

/** 与 channelStore.constantTimeEquals 同形的常数时间比较（本地实现，不为此引入大模块）。 */
function constantTimeEquals(a, b) {
    const bufA = Buffer.from(String(a));
    const bufB = Buffer.from(String(b));
    if (bufA.length !== bufB.length) {
        crypto.timingSafeEqual(bufA, bufA); // 哑比较让时间曲线保持平坦
        return false;
    }
    return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * 创建一个挑战存储。测试可注入 now（时钟）与 randomInt（随机源）。
 * @returns {{ issue: () => {id: string, imageDark: string, imageLight: string}, verify: (id: string, answer: string) => boolean, peek: (id: string) => string|null }}
 */
function createCaptchaStore({
    ttlMs = DEFAULT_TTL_MS,
    maxPending = MAX_PENDING,
    length = CHALLENGE_LENGTH,
    now = () => Date.now(),
    randomInt = (min, max) => crypto.randomInt(min, max),
} = {}) {
    const pending = new Map(); // id -> { text, expiresAt }（插入序即签发序）

    function sweepExpired(t) {
        for (const [id, entry] of pending) {
            if (entry.expiresAt <= t) pending.delete(id);
        }
    }

    function makeText() {
        let out = '';
        for (let i = 0; i < length; i++) out += ALPHABET[randomInt(0, ALPHABET.length)];
        return out;
    }

    /** 签发一个新挑战：{ id, imageDark, imageLight }，同一几何的双主题 SVG data URL。 */
    function issue() {
        const t = now();
        if (pending.size >= maxPending) sweepExpired(t);
        if (pending.size >= maxPending) {
            // 仍满：丢最老的一个（Map 保插入序）
            const oldest = pending.keys().next().value;
            if (oldest !== undefined) pending.delete(oldest);
        }
        const text = makeText();
        const id = crypto.randomUUID();
        pending.set(id, { text, expiresAt: t + ttlMs });
        const ops = buildOps(text, randomInt);
        return {
            id,
            imageDark: toDataUrl(svgFromOps(ops, PALETTES.dark)),
            imageLight: toDataUrl(svgFromOps(ops, PALETTES.light)),
        };
    }

    /** 验证并单次消费：无论成败都删除该挑战。 */
    function verify(id, answer) {
        const entry = pending.get(id);
        pending.delete(id);
        if (!entry || entry.expiresAt <= now()) return false;
        const given = String(answer).trim().toUpperCase();
        if (!given) return false;
        return constantTimeEquals(given, entry.text);
    }

    /** 不消费读答案（服务端内部 API：仅供测试取答案，不经 HTTP 暴露）。 */
    function peek(id) {
        const entry = pending.get(id);
        return entry ? entry.text : null;
    }

    return { issue, verify, peek };
}

// 生产单例：server.js require 本模块并把导出的方法注入 registerAdminApi。
// 测试若 require 本模块，拿到的是与 server.js 相同的实例（模块缓存共享）。
const singleton = createCaptchaStore();

module.exports = {
    createCaptchaStore,
    issue: singleton.issue,
    verify: singleton.verify,
    peek: singleton.peek,
};
