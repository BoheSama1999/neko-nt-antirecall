'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { RecordStore, reviveRecord, serializeRecord } = require('../src/store.cjs');

function sampleRecord(id) {
  return {
    id: String(id),
    peer: 'u_peer',
    ts: Date.now(),
    msg: {
      msgId: String(id),
      peerUid: 'u_peer',
      elements: [
        { elementId: 'e1', picElement: { thumbPath: new Map([[0, '/tmp/a.jpg'], [720, '/tmp/a720.jpg']]) } },
      ],
    },
  };
}

let sqliteAvailable = true;
try {
  require('node:sqlite');
} catch {
  sqliteAvailable = false;
}

test('serialize/revive 往返保住 thumbPath 的 Map', () => {
  const record = serializeRecord(sampleRecord('1'));
  assert.deepEqual(record.msg.elements[0].picElement.thumbPath, { 0: '/tmp/a.jpg', 720: '/tmp/a720.jpg' });

  const revived = reviveRecord(record.msg);
  assert.equal(revived.elements[0].picElement.thumbPath instanceof Map, true);
  assert.equal(revived.elements[0].picElement.thumbPath.get(720), '/tmp/a720.jpg');
});

test('JSON 模式写入后能在新实例里读回', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntar-json-'));
  try {
    const first = new RecordStore({ dir });
    await first.configure(true, 'json');
    first.put(serializeRecord(sampleRecord('10')));
    first.flush();
    first.dispose();

    const loaded = [];
    const second = new RecordStore({ dir, onPersisted: (r) => loaded.push(r) });
    await second.configure(true, 'json');
    assert.equal(second.size(), 1);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].id, '10');
    assert.equal(second.has('10'), true);
    second.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SQLite 模式写入后能在新实例里读回', { skip: !sqliteAvailable }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntar-sqlite-'));
  try {
    const first = new RecordStore({ dir });
    await first.configure(true, 'sqlite');
    assert.equal(first.mode, 'sqlite');
    first.put(serializeRecord(sampleRecord('20')));
    first.flush();
    first.dispose();

    const loaded = [];
    const second = new RecordStore({ dir, onPersisted: (r) => loaded.push(r) });
    await second.configure(true, 'sqlite');
    assert.equal(second.size(), 1);
    assert.equal(loaded[0].id, '20');
    second.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('切换存储格式后已有记录跟着迁移', { skip: !sqliteAvailable }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntar-move-'));
  try {
    const store = new RecordStore({ dir });
    await store.configure(true, 'json');
    store.put(serializeRecord(sampleRecord('40')));
    store.flush();
    await store.configure(true, 'sqlite');
    store.dispose();

    const loaded = [];
    const check = new RecordStore({ dir, onPersisted: (r) => loaded.push(r) });
    await check.configure(true, 'sqlite');
    assert.equal(check.has('40'), true);
    assert.equal(loaded.length, 1);
    check.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('关闭持久化后只保留内存，不写文件', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntar-off-'));
  try {
    const store = new RecordStore({ dir });
    await store.configure(false, 'json');
    store.put(serializeRecord(sampleRecord('30')));
    store.flush();
    assert.equal(store.size(), 1);
    assert.equal(fs.existsSync(path.join(dir, 'records.json')), false);
    store.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
