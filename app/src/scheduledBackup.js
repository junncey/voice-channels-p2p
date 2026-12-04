/*
定时滚动备份（与管理端下载相同的归档格式）。

未设置 CHANNEL_BACKUP_INTERVAL_HOURS 即关闭：向 CHANNEL_BACKUP_DIR
写入 tar.gz，只保留最新的 CHANNEL_BACKUP_KEEP 份归档。
env 直读，让既有的 config.js（创建于这些选项出现之前）
无需改动即可继续工作。这里的一切是从 adminApi.js 原样迁出的。
*/

'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { pipeline, Readable } = require('stream');

const { createTarIterator } = require('./backup');

const BACKUP_INTERVAL_HOURS = Number(process.env.CHANNEL_BACKUP_INTERVAL_HOURS) || 0;
const BACKUP_KEEP = Math.max(1, Number(process.env.CHANNEL_BACKUP_KEEP) || 7);
const BACKUP_DIR = process.env.CHANNEL_BACKUP_DIR || path.join(__dirname, 'backups');
const ARCHIVE_PREFIX = 'voice-channels-backup-';
const ARCHIVE_SUFFIX = '.tar.gz';
const PART_SUFFIX = '.part';

/**
 * 创建定时备份器。`collectEntries` 也供管理端下载端点
 * （/api/admin/backup）复用。`dir` / `keep` 默认取 env
 * （测试经参数注入换成临时目录）。规则见 specs/server-ops.md。
 */
function createScheduledBackup({ channelStore, chatStore, audit, log, dir = BACKUP_DIR, keep = BACKUP_KEEP }) {
    /**
     * 备份载荷：channels.json + 每个持久化的聊天历史文件作为归档条目，
     * 预检可读性，让失败以干净的错误呈现，
     * 而不是在下载头已发出之后中途掐断流。
     */
    function collectEntries() {
        const entries = [];
        if (fs.existsSync(channelStore.filePath)) {
            entries.push({ name: path.basename(channelStore.filePath), path: channelStore.filePath });
        }
        for (const id of chatStore.listFiles()) {
            const file = chatStore.existingFileFor(id);
            if (fs.existsSync(file)) entries.push({ name: `chat_history/${id}${path.extname(file)}`, path: file });
        }
        for (const entry of entries) fs.accessSync(entry.path, fs.constants.R_OK);
        return entries;
    }

    /** 按间隔执行（立即先备一份——全新部署也有一份）。 */
    function start() {
        const intervalMs = BACKUP_INTERVAL_HOURS * 60 * 60 * 1000;
        const run = () => {
            write()
                .then((file) => log.info('Scheduled backup written', { file }))
                .catch((err) => log.error('Scheduled backup failed', { error: err.message }));
        };
        run();
        const timer = setInterval(run, intervalMs);
        timer.unref?.();
    }

    /** 把备份归档写进备份目录；以文件路径 resolve。 */
    function write() {
        return new Promise((resolve, reject) => {
            let entries;
            try {
                entries = collectEntries();
                fs.mkdirSync(dir, { recursive: true });
            } catch (err) {
                return reject(err);
            }
            const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
            const outFile = path.join(dir, `${ARCHIVE_PREFIX}${stamp}${ARCHIVE_SUFFIX}`);
            // 先写 .part，整份归档落盘后才 rename 成正式文件名：写入
            // 中途被停（SIGTERM 目前是直接退出）不会留下一份带最新
            // 时间戳的残缺归档——prune 按时间保留最新的 N 份，
            // 残缺归档会挤掉一份好备份
            const partFile = outFile + PART_SUFFIX;
            const out = fs.createWriteStream(partFile);
            pipeline(Readable.from(createTarIterator(entries)), zlib.createGzip(), out, (err) => {
                if (err) {
                    fs.unlink(partFile, () => {});
                    return reject(err);
                }
                fs.rename(partFile, outFile, (renameErr) => {
                    if (renameErr) {
                        fs.unlink(partFile, () => {});
                        return reject(renameErr);
                    }
                    prune();
                    audit.record('scheduledBackup', { file: path.basename(outFile), entries: entries.length });
                    resolve(outFile);
                });
            });
        });
    }

    /** 只保留备份目录里最新的 keep 份归档；顺带清扫残留的 .part。 */
    function prune() {
        try {
            const names = fs.readdirSync(dir).filter((name) => name.startsWith(ARCHIVE_PREFIX));
            for (const name of names) {
                // 上次写入中途崩溃留下的半成品：正式名从未可见，直接清掉
                if (name.endsWith(PART_SUFFIX)) fs.unlinkSync(path.join(dir, name));
            }
            const files = names.filter((name) => name.endsWith(ARCHIVE_SUFFIX)).sort(); // 时间戳按字典序排序 = 按时间序排序
            for (const name of files.slice(0, Math.max(0, files.length - keep))) {
                fs.unlinkSync(path.join(dir, name));
            }
        } catch (err) {
            log.warn('Scheduled backup prune failed', { error: err.message });
        }
    }

    return { collectEntries, start, write, prune };
}

module.exports = { createScheduledBackup, BACKUP_INTERVAL_HOURS, BACKUP_KEEP };
