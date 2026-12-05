'use strict';

/**
 * 撤回记录持久化：内存 + JSON 明文 / SQLite 二进制。
 *
 * 说明：参考实现用 LevelDB（level 库，原生模块需按 Electron ABI 重编译）。
 * CloverNT 插件目录不带 node_modules，这里改用 Node 内置的 node:sqlite 作为
 * 二进制模式，免编译、可直接随 QQ 升级；JSON 模式保留明文便于查看备份。
 */

const fs = require('fs');
const path = require('path');

const MAX_RECORDS = 5000;
const JSON_FLUSH_MS = 500;
const SQLITE_FLUSH_MS = 300;

class RecordStore {
  constructor(opts) {
    this.dir = opts.dir;
    this.log = opts.log || (() => {});
    this.onPersisted = opts.onPersisted || (() => {});
    this.records = new Map();
    this.enabled = false;
    this.mode = 'json';
    this.jsonPath = path.join(this.dir, 'records.json');
    this.dbPath = path.join(this.dir, 'records.db');
    this.jsonMap = {};
    this.db = null;
    this.pending = new Map();
    this.timer = null;
    this.ready = false;
    this.initPromise = null;
    this.error = '';
  }

  async configure(enabled, mode) {
    const nextMode = mode === 'sqlite' ? 'sqlite' : 'json';
    const previousMode = this.mode;
    const wasEnabled = this.enabled;
    const changed = enabled !== this.enabled || nextMode !== this.mode || !this.ready;
    // 先按旧配置刷盘再改状态，否则一次空 flush 会把磁盘上的记录覆盖掉
    if (changed) this.closeBackend();
    this.enabled = Boolean(enabled);
    this.mode = nextMode;

    if (!this.enabled) {
      this.closeBackend();
      this.ready = true;
      return;
    }
    if (!changed) return;

    try {
      fs.mkdirSync(this.dir, { recursive: true });
    } catch (error) {
      this.log(`创建数据目录失败：${error && error.message ? error.message : error}`);
      this.enabled = false;
      return;
    }

    this.error = '';
    if (this.mode === 'sqlite') {
      await this.openSqlite();
    } else {
      await this.openJson();
    }
    this.ready = true;
    if ((previousMode !== this.mode || !wasEnabled) && this.records.size) {
      for (const record of this.records.values()) this.pending.set(String(record.id), record);
      this.flush();
    }
  }

  async openJson() {
    try {
      this.jsonMap = JSON.parse(fs.readFileSync(this.jsonPath, 'utf8')) || {};
    } catch {
      this.jsonMap = {};
    }
    this.seedMemory(this.jsonMap);
  }

  async openSqlite() {
    try {
      const { DatabaseSync } = require('node:sqlite');
      this.db = new DatabaseSync(this.dbPath);
      this.db.exec('PRAGMA journal_mode = WAL');
      this.db.exec('PRAGMA synchronous = NORMAL');
      this.db.exec(
        'CREATE TABLE IF NOT EXISTS recalled (' +
        'msg_id TEXT PRIMARY KEY, peer TEXT, ts INTEGER, json TEXT NOT NULL)',
      );
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_recalled_ts ON recalled(ts DESC)');
      const rows = this.db.prepare(
        'SELECT json FROM recalled ORDER BY ts DESC LIMIT ?',
      ).all(MAX_RECORDS);
      const map = {};
      for (const row of rows) {
        try {
          const record = JSON.parse(row.json);
          if (record && record.id) map[record.id] = record;
        } catch { /* 跳过坏行 */ }
      }
      this.seedMemory(map);
    } catch (error) {
      this.error = String(error && error.message ? error.message : error);
      this.log(`SQLite 不可用，回退 JSON：${this.error}`);
      this.db = null;
      this.mode = 'json';
      await this.openJson();
    }
  }

  /** 启动时把已保存的撤回记录喂回内存，历史加载才能还原 */
  seedMemory(map) {
    const entries = Object.values(map)
      .filter((r) => r && r.id && r.msg)
      .sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0))
      .slice(0, MAX_RECORDS);
    for (const record of entries) {
      this.records.set(String(record.id), record);
      try {
        this.onPersisted(record);
      } catch (error) {
        this.log(`回灌记录失败：${error && error.message ? error.message : error}`);
      }
    }
    if (entries.length) this.log(`已载入 ${entries.length} 条历史撤回记录`);
  }

  closeBackend() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.flush();
    if (this.db) {
      try { this.db.close(); } catch { /* 忽略 */ }
      this.db = null;
    }
  }

  put(record) {
    if (!record || !record.id) return;
    const id = String(record.id);
    this.records.set(id, record);
    while (this.records.size > MAX_RECORDS) {
      const first = this.records.keys().next().value;
      this.records.delete(first);
    }
    if (!this.enabled) return;
    this.pending.set(id, record);
    this.schedule();
  }

  remove(id) {
    this.records.delete(String(id));
    this.pending.delete(String(id));
    if (!this.enabled) return;
    if (this.db) {
      try {
        this.db.prepare('DELETE FROM recalled WHERE msg_id = ?').run(String(id));
      } catch { /* 忽略 */ }
      return;
    }
    if (this.jsonMap[String(id)]) {
      delete this.jsonMap[String(id)];
      this.schedule();
    }
  }

  has(id) {
    return this.records.has(String(id));
  }

  ids() {
    return Array.from(this.records.keys());
  }

  size() {
    return this.records.size;
  }

  schedule() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, this.mode === 'sqlite' ? SQLITE_FLUSH_MS : JSON_FLUSH_MS);
  }

  flush() {
    if (!this.enabled) return;
    if (this.pending.size) {
      if (this.mode === 'sqlite' && this.db) {
        const rows = Array.from(this.pending.values());
        this.pending.clear();
        try {
          const stmt = this.db.prepare('INSERT OR REPLACE INTO recalled (msg_id, peer, ts, json) VALUES (?, ?, ?, ?)');
          this.db.exec('BEGIN');
          for (const record of rows) {
            stmt.run(String(record.id), String(record.peer || ''), Number(record.ts || 0), JSON.stringify(record));
          }
          this.db.exec('COMMIT');
        } catch (error) {
          try { this.db.exec('ROLLBACK'); } catch { /* 忽略 */ }
          this.log(`写 SQLite 失败：${error && error.message ? error.message : error}`);
        }
        return;
      }
      for (const [id, record] of this.pending.entries()) this.jsonMap[id] = record;
      this.pending.clear();
    }
    if (this.mode !== 'json') return;
    try {
      const keys = Object.keys(this.jsonMap);
      if (keys.length > MAX_RECORDS) {
        const sorted = keys
          .map((k) => this.jsonMap[k])
          .sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0))
          .slice(0, MAX_RECORDS);
        this.jsonMap = {};
        for (const record of sorted) this.jsonMap[record.id] = record;
      }
      const tmp = `${this.jsonPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.jsonMap), 'utf8');
      fs.renameSync(tmp, this.jsonPath);
    } catch (error) {
      this.log(`写 JSON 失败：${error && error.message ? error.message : error}`);
    }
  }

  clear() {
    this.records.clear();
    this.pending.clear();
    this.jsonMap = {};
    if (this.db) {
      try { this.db.prepare('DELETE FROM recalled').run(); } catch { /* 忽略 */ }
    }
    try {
      if (fs.existsSync(this.jsonPath)) fs.unlinkSync(this.jsonPath);
    } catch { /* 忽略 */ }
  }

  dispose() {
    this.flush();
    this.closeBackend();
  }
}

/** 持久化前把 thumbPath 的 Map 换成普通对象，避免 JSON 序列化后封面丢失 */
function serializeRecord(record) {
  if (!record || !record.msg || !Array.isArray(record.msg.elements)) return record;
  const elements = record.msg.elements.map((el) => {
    if (!el) return el;
    const next = { ...el };
    for (const key of ['picElement', 'videoElement']) {
      const part = el[key];
      if (part && part.thumbPath instanceof Map) {
        next[key] = {
          ...part,
          thumbPath: Object.fromEntries(
            Array.from(part.thumbPath.entries()).map(([k, v]) => [String(k), v]),
          ),
        };
      }
    }
    return next;
  });
  return { ...record, msg: { ...record.msg, elements } };
}

/** 从磁盘读回后把 thumbPath 还原成 Map<number, string> */
function reviveRecord(record) {
  if (!record || !Array.isArray(record.elements)) return record;
  const elements = record.elements.map((el) => {
    if (!el) return el;
    const next = { ...el };
    for (const key of ['picElement', 'videoElement']) {
      const part = el[key];
      if (part && part.thumbPath && !(part.thumbPath instanceof Map) && typeof part.thumbPath === 'object') {
        const map = new Map();
        for (const [k, v] of Object.entries(part.thumbPath)) {
          const nk = Number(k);
          if (Number.isFinite(nk) && typeof v === 'string' && v) map.set(nk, v);
        }
        next[key] = { ...part, thumbPath: map };
      }
    }
    return next;
  });
  return { ...record, elements };
}

module.exports = {
  MAX_RECORDS,
  RecordStore,
  reviveRecord,
  serializeRecord,
};
