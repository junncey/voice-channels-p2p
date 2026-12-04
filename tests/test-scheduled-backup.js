'use strict';

// npx mocha test-scheduled-backup.js
//
// 定时备份的发布规则（specs/server-ops.md 的 R1）：归档先写 .part、
// 整份落盘后才以正式文件名出现；prune 只清点正式名并清扫残留的 .part。
// 备份目录与保留份数经参数注入——不碰 env、不碰仓库里的 backups/。

require('should');

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const { createScheduledBackup } = require('../app/src/scheduledBackup');
const { readTar } = require('../app/src/backup');

function tempDir(name) {
    const dir = path.join(os.tmpdir(), `mirotalk-sched-backup-${process.pid}-${name}`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

const quietLog = { debug() {}, info() {}, warn() {}, error() {} };

/** 记录审计事件的替身。 */
function memoryAudit() {
    const events = [];
    return {
        events,
        record(event, fields) {
            events.push({ event, ...fields });
        },
    };
}

/** 载荷只有一份注册表：registry 必须是磁盘上的真实文件。 */
function makeBackup(dir, { keep = 2 } = {}) {
    const registry = path.join(dir, 'channels.json');
    fs.writeFileSync(registry, '{"channels":[]}');
    const backupDir = path.join(dir, 'backups');
    const audit = memoryAudit();
    const backup = createScheduledBackup({
        channelStore: { filePath: registry },
        chatStore: { listFiles: () => [], existingFileFor: () => '' },
        audit,
        log: quietLog,
        dir: backupDir,
        keep,
    });
    return { backup, backupDir, audit };
}

const listBackups = (backupDir) => fs.readdirSync(backupDir).sort();

/** 解包一份归档：name → 文本内容。 */
async function extract(file) {
    const out = new Map();
    await readTar(zlib.gunzipSync(fs.readFileSync(file)), {
        onFile: (name, data) => out.set(name, data.toString('utf8')),
    });
    return out;
}

describe('test-scheduled-backup (archive publication)', () => {
    let dir;
    afterEach(() => {
        if (dir) fs.rmSync(dir, { recursive: true, force: true });
        dir = null;
    });

    it('should publish the archive only after it is fully written', async () => {
        dir = tempDir('ok');
        const { backup, backupDir, audit } = makeBackup(dir);
        const file = await backup.write();

        listBackups(backupDir).should.eql([path.basename(file)]); // 没有 .part 留下
        path.basename(file).should.match(/^voice-channels-backup-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.tar\.gz$/);
        (await extract(file)).get('channels.json').should.equal('{"channels":[]}'); // 归档完整可读
        audit.events.should.eql([{ event: 'scheduledBackup', file: path.basename(file), entries: 1 }]);
    });

    it('should leave no archive behind when the stream fails midway', async () => {
        dir = tempDir('fail');
        const registry = path.join(dir, 'channels.json');
        fs.writeFileSync(registry, '{"channels":[]}');
        const victim = path.join(dir, 'gone.jsonl');
        fs.writeFileSync(victim, 'x'.repeat(5000));
        const backupDir = path.join(dir, 'backups');
        const audit = memoryAudit();
        const backup = createScheduledBackup({
            channelStore: { filePath: registry },
            chatStore: { listFiles: () => ['gone'], existingFileFor: () => victim },
            audit,
            log: quietLog,
            dir: backupDir,
            keep: 2,
        });

        const pending = backup.write(); // collectEntries 同步完成：此刻文件还在
        fs.unlinkSync(victim); // 迭代开始前文件消失（sweep 的过期擦除）
        await pending.should.be.rejectedWith(/ENOENT/);
        await new Promise((resolve) => setTimeout(resolve, 100)); // .part 的清理是异步回调

        // 修复前：直写最终文件名，这里会留下一个带最新时间戳的截断归档
        listBackups(backupDir).should.be.empty();
        audit.events.should.be.empty();
    });

    it('should keep the newest archives and sweep leftover .part files', () => {
        dir = tempDir('prune');
        const { backup, backupDir } = makeBackup(dir, { keep: 2 });
        fs.mkdirSync(backupDir, { recursive: true }); // 生产路径上 write() 已先建好目录
        const name = (day) => `voice-channels-backup-2026-01-${day}-00-00-00.tar.gz`;
        for (const day of ['01', '02', '03', '04']) fs.writeFileSync(path.join(backupDir, name(day)), 'x');
        fs.writeFileSync(path.join(backupDir, name('05') + '.part'), 'half'); // 上次写入中途崩溃
        fs.writeFileSync(path.join(backupDir, 'unrelated.txt'), 'keep me');

        backup.prune();

        // 只留最新的两份；半成品被清扫；目录里的其它文件不动
        listBackups(backupDir).should.eql(['unrelated.txt', name('03'), name('04')].sort());
    });
});
