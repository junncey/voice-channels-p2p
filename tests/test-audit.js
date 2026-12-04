'use strict';

// npx mocha test-audit.js

require('should');
const fs = require('fs');
const os = require('os');
const path = require('path');

const Audit = require('../app/src/audit');

function tempFile(name) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-audit-'));
    return path.join(dir, `${name}.jsonl`);
}

describe('test-audit', () => {
    let file;
    beforeEach(() => {
        file = tempFile('audit');
    });
    afterEach(() => {
        fs.rmSync(path.dirname(file), { recursive: true, force: true });
    });

    it('should record events and tail them newest-first', () => {
        const audit = new Audit(file);
        audit.record('join', { channel: 'c1', name: 'alice' });
        audit.record('leave', { channel: 'c1', name: 'alice', reason: 'client namespace disconnect' });
        const tail = audit.tail(10);
        tail.should.have.length(2);
        tail[0].event.should.equal('leave');
        tail[1].event.should.equal('join');
        tail[1].channel.should.equal('c1');
        String(tail[1].t).should.match(/^\d{4}-\d{2}-\d{2}T/);
    });

    it('should persist across instances and cap field/value sizes', () => {
        const first = new Audit(file);
        first.record('backup', { files: 3 });
        first.record('weird', { big: 'x'.repeat(5000), n: undefined, ok: true });
        const second = new Audit(file);
        const tail = second.tail(10);
        tail.should.have.length(2);
        const weird = tail.find((e) => e.event === 'weird');
        (weird.big.length <= 800).should.be.true();
        should.equal(weird.n, undefined);
        weird.ok.should.equal('true'); // 标量统一转成字符串，方便 grep 文件
    });

    it('should survive a torn trailing line', () => {
        fs.writeFileSync(file, '{"event":"a"}\n{"event":"tor', 'utf8');
        const audit = new Audit(file);
        audit.tail(10).should.have.length(1);
        audit.record('b', {});
        const reopened = new Audit(file);
        reopened
            .tail(10)
            .map((e) => e.event)
            .should.eql(['b', 'a']); // 加载时撕裂尾行被跳过
    });

    describe('rotation (specs/audit-trail.md)', () => {
        const FILLER = JSON.stringify({ t: '2026-01-01T00:00:00.000Z', event: 'filler', pad: 'x'.repeat(119) }) + '\n';
        const LINES = 40000; // ≈ 7MB，越过 5MB 的轮转阈值

        /** 预置一个超过轮转阈值的审计文件，返回其字节数。 */
        function seedOversized(auditFile) {
            fs.writeFileSync(auditFile, FILLER.repeat(LINES));
            return fs.statSync(auditFile).size;
        }

        /** 让针对审计文件的 rename 以给定的错误码失败（模拟单文件 bind mount）。 */
        function failRenameFor(auditFile, code, fn) {
            const orig = fs.renameSync;
            fs.renameSync = function (from, to) {
                if (String(from) === auditFile) {
                    const err = new Error(`mock ${code}`);
                    err.code = code;
                    throw err;
                }
                return orig.call(fs, from, to);
            };
            try {
                fn();
            } finally {
                fs.renameSync = orig;
            }
        }

        const eventsIn = (auditFile) =>
            fs
                .readFileSync(auditFile, 'utf8')
                .split('\n')
                .filter(Boolean)
                .map((line) => JSON.parse(line).event);

        it('should replace the previous .1 when rename works', () => {
            const before = seedOversized(file);
            fs.writeFileSync(file + '.1', 'stale');
            new Audit(file).record('after', { n: 1 });
            fs.statSync(`${file}.1`).size.should.equal(before);
            eventsIn(file).should.eql(['after']);
        });

        it('should fall back to copy + truncate when rename fails on a bind-mounted file', () => {
            // compose 模板把 audit.jsonl 作为单文件挂载：rename 挂载点返回
            // EBUSY。修复前轮转每次都失败，宿主机上的文件无限增长
            const before = seedOversized(file);
            fs.writeFileSync(file + '.1', 'stale');
            const audit = new Audit(file);
            failRenameFor(file, 'EBUSY', () => audit.record('after', { n: 1 }));
            audit.record('later', { n: 2 }); // 截断后的文件照常追加

            fs.statSync(`${file}.1`).size.should.equal(before); // .1 保有全部旧内容
            eventsIn(file).should.eql(['after', 'later']);
            audit
                .tail(2)
                .map((e) => e.event)
                .should.eql(['later', 'after']);
        });

        it('should leave the file alone on other rename errors', () => {
            seedOversized(file);
            const audit = new Audit(file);
            failRenameFor(file, 'EACCES', () => audit.record('after', { n: 1 }));
            // 轮转失败只 warn：事件照常追加，文件与 .1 都保持原样
            fs.existsSync(file + '.1').should.be.false();
            eventsIn(file).should.have.length(LINES + 1);
        });
    });
});
