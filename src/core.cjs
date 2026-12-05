'use strict';

/**
 * 防撤回核心逻辑：纯函数 + 内存缓存，不依赖 Electron，便于单元测试。
 *
 * 术语：
 * - 撤回灰条：QQ 内核在消息被撤回后推出的 msgType=5 / subMsgType=4 记录，
 *   内容位于 elements[].grayTipElement.revokeElement。
 * - 出站参数：主进程调用 webContents.send 时传给渲染进程的参数列表。
 */

const DEFAULT_MAX_CACHE = 5000;

// 恢复原消息时保留撤回灰条自身的游标类字段，避免破坏渲染列表的排序
const PRESERVE_FIELDS = new Set([
  'msgSeq',
  'cntSeq',
  'clientSeq',
  'sendStatus',
  'emojiLikesList',
]);

// 这些字段是渲染层在用的可变对象，合并而不是整体替换
const MERGE_FIELDS = new Set(['msgAttrs', 'msgMeta', 'generalFlags']);

function cloneValue(value) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) return Buffer.from(value);
  if (value instanceof Map) {
    const map = new Map();
    for (const [key, item] of value.entries()) map.set(key, cloneValue(item));
    return map;
  }
  if (value instanceof Set) {
    const set = new Set();
    for (const item of value.values()) set.add(cloneValue(item));
    return set;
  }
  if (Array.isArray(value)) return value.map(cloneValue);

  const out = {};
  for (const key of Object.keys(value)) out[key] = cloneValue(value[key]);
  return out;
}

/** 取出消息里的撤回灰条元素，不是撤回消息时返回 null */
function revokeElementOf(msg) {
  if (!msg || typeof msg !== 'object' || !Array.isArray(msg.elements)) return null;
  for (const element of msg.elements) {
    const revoke = element && element.grayTipElement && element.grayTipElement.revokeElement;
    if (revoke && typeof revoke === 'object') return revoke;
  }
  return null;
}

function isRevokeMessage(msg) {
  return revokeElementOf(msg) !== null;
}

function isSelfOperate(msg) {
  const revoke = revokeElementOf(msg);
  return Boolean(revoke && revoke.isSelfOperate === true);
}

/** 按 msgId 缓存出站消息，供撤回时还原 */
class MessageStore {
  constructor(limit = DEFAULT_MAX_CACHE) {
    this.limit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : DEFAULT_MAX_CACHE;
    this.map = new Map();
  }

  remember(msg) {
    if (!msg || typeof msg !== 'object' || !msg.msgId) return false;
    if (isRevokeMessage(msg)) return false;
    const id = String(msg.msgId);
    if (this.map.has(id)) this.map.delete(id);
    this.map.set(id, msg);
    while (this.map.size > this.limit) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
    return true;
  }

  get(msgId) {
    const found = this.map.get(String(msgId));
    return found ? cloneValue(found) : null;
  }

  get size() {
    return this.map.size;
  }
}

/** 把撤回灰条槽位还原成原消息：保留游标字段，其余字段覆盖。 */
function applyOriginal(slot, original) {
  if (!slot || !original) return false;
  for (const key of Object.keys(original)) {
    if (PRESERVE_FIELDS.has(key)) continue;
    const incoming = original[key];
    const current = slot[key];
    if (
      MERGE_FIELDS.has(key) &&
      incoming && typeof incoming === 'object' &&
      current && typeof current === 'object'
    ) {
      for (const stale of Object.keys(current)) delete current[stale];
      Object.assign(current, cloneValue(incoming));
      continue;
    }
    slot[key] = cloneValue(incoming);
  }
  return true;
}

function emptyResult() {
  return { changed: false, restored: 0, removed: 0, recalledIds: new Set(), events: [] };
}

function pushEvent(result, msg, restored, record) {
  const msgId = msg && msg.msgId ? String(msg.msgId) : '';
  if (!msgId) return;
  const existing = result.events.find((e) => e.msgId === msgId);
  if (existing) {
    if (!existing.record && record) existing.record = record;
    if (record) existing.restored = true;
    return;
  }
  result.events.push({
    msgId,
    peerUid: String((msg && msg.peerUid) || ''),
    restored: Boolean(restored),
    record: record || null,
  });
}

/**
 * 处理一个消息列表：
 * - 普通消息写入缓存；
 * - 需要拦截的撤回消息，有缓存则就地还原；
 * - 无缓存时：实时更新移除该条（渲染层保留原气泡），历史列表保留灰条（至少还能看到「已撤回」）；
 * - 自己撤回的消息在未开启 antiRecallSelf 时原样放行。
 *
 * @param {boolean} keepUnknown 无缓存时是否保留撤回灰条（历史列表为 true）
 */
function processMessageList(list, owner, store, options, result, keepUnknown) {
  if (!Array.isArray(list)) return;
  let removedAny = false;

  for (let index = list.length - 1; index >= 0; index--) {
    const msg = list[index];
    if (!msg || typeof msg !== 'object') continue;

    if (!isRevokeMessage(msg)) {
      store.remember(msg);
      continue;
    }

    if (!options.antiRecallSelf && isSelfOperate(msg)) continue;

    const msgId = msg.msgId ? String(msg.msgId) : '';
    if (msgId) result.recalledIds.add(msgId);

    const original = msgId ? store.get(msgId) : null;
    if (original && original.msgId) {
      applyOriginal(msg, original);
      result.restored++;
      result.changed = true;
      pushEvent(result, msg, true, original);
      continue;
    }

    if (keepUnknown) continue;

    list.splice(index, 1);
    result.removed++;
    result.changed = true;
    removedAny = true;
    pushEvent(result, msg, false);
  }

  // 整条实时更新只剩撤回灰条时，把它吞掉，避免渲染层收到空列表
  if (removedAny && list.length === 0 && owner && typeof owner.cmdName === 'string') {
    owner.cmdName = 'none';
  }
}

function processMessageRecord(msg, owner, store, options, result) {
  if (!msg || typeof msg !== 'object') return;
  if (!isRevokeMessage(msg)) {
    store.remember(msg);
    return;
  }
  if (!options.antiRecallSelf && isSelfOperate(msg)) return;

  const msgId = msg.msgId ? String(msg.msgId) : '';
  if (msgId) result.recalledIds.add(msgId);
  const original = msgId ? store.get(msgId) : null;
  if (original && original.msgId) {
    applyOriginal(msg, original);
    result.restored++;
    result.changed = true;
    pushEvent(result, msg, true, original);
    return;
  }
  pushEvent(result, msg, false);
  // 单条撤回无法从参数里「移除」，改用 cmdName=none 让渲染层忽略这次更新
  if (owner && typeof owner.cmdName === 'string') {
    owner.cmdName = 'none';
    result.changed = true;
  }
}

/** 处理一个可能携带消息的容器；owner 是持有 cmdName 的那一层对象 */
function processContainer(container, owner, store, options, result, keepUnknown) {
  if (!container || typeof container !== 'object') return;
  const holder = owner && typeof owner === 'object' ? owner : container;
  processMessageList(container.msgList, holder, store, options, result, keepUnknown);
  processMessageList(container.msgRecords, holder, store, options, result, keepUnknown);
  processMessageRecord(container.msgRecord, holder, store, options, result);
}

/**
 * 扫描一次 webContents.send 的参数列表并就地改写。
 * @returns {{changed:boolean, restored:number, removed:number, recalledIds:string[]}}
 */
function transformSendArgs(args, store, options = {}) {
  const result = emptyResult();
  const opts = { antiRecallSelf: Boolean(options.antiRecallSelf) };

  if (Array.isArray(args)) {
    for (const arg of args) {
      if (!arg || typeof arg !== 'object') continue;
      // 顶层 msgList 是历史加载：无缓存时保留撤回灰条，不要吞掉整行
      processContainer(arg, arg, store, opts, result, true);
      // payload 内是实时更新：无缓存时移除该条，渲染层继续显示原气泡
      if (arg.payload && typeof arg.payload === 'object' && arg.payload !== arg) {
        processContainer(arg.payload, arg, store, opts, result, false);
      }
    }
  }

  return {
    changed: result.changed,
    restored: result.restored,
    removed: result.removed,
    recalledIds: Array.from(result.recalledIds),
    events: result.events,
  };
}

module.exports = {
  DEFAULT_MAX_CACHE,
  MessageStore,
  applyOriginal,
  cloneValue,
  isRevokeMessage,
  isSelfOperate,
  revokeElementOf,
  transformSendArgs,
};
