'use strict';

/**
 * NekoNTAntiRecall 主入口（CloverNT JS 插件，运行在 QQ 的 Electron 主进程）。
 *
 * 机制：QQ 内核把聊天数据经 webContents.send 推给渲染进程。插件在窗口/页面创建时
 * 包装这个函数，把出站参数里的撤回灰条还原成缓存的原消息（或直接移除），
 * 让渲染进程继续显示原来的气泡。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const { MessageStore, transformSendArgs } = require('./core.cjs');

const PLUGIN_TAG = 'NtAntiRecall';
const DEFAULT_CONFIG = {
  antiRecallSelf: false,
  maxCache: 5000,
  traceSends: false,
};

let ctx = null;
let store = null;
let config = { ...DEFAULT_CONFIG };
let dataDir = '';
let logFile = '';
let configFile = '';
let configMtime = 0;
let traceBudget = 0;
let traceWindowStart = 0;
let sendCount = 0;
let listSendCount = 0;
const patched = new Map();

function stamp() {
  return new Date().toISOString().replace('T', ' ').replace('Z', '');
}

function log(message) {
  const line = `[${stamp()}] ${message}`;
  try {
    if (ctx && ctx.logger && typeof ctx.logger.info === 'function') ctx.logger.info(`${PLUGIN_TAG} ${message}`);
  } catch { /* 忽略 */ }
  try {
    console.log(`${PLUGIN_TAG}: ${message}`);
  } catch { /* 忽略 */ }
  if (!logFile) return;
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 512 * 1024) {
      fs.renameSync(logFile, `${logFile}.old`);
    }
    fs.appendFileSync(logFile, `${line}\n`, 'utf8');
  } catch { /* 忽略 */ }
}

function resolveDataDir() {
  const candidates = [];
  try {
    if (ctx && typeof ctx.data === 'string' && ctx.data) candidates.push(ctx.data);
  } catch { /* 忽略 */ }
  try {
    if (ctx && typeof ctx.dataDir === 'string' && ctx.dataDir) candidates.push(ctx.dataDir);
  } catch { /* 忽略 */ }
  candidates.push(path.join(os.homedir(), '.local', 'share', 'nekont-antirecall'));
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      return dir;
    } catch { /* 试下一个 */ }
  }
  throw new Error('找不到可写的数据目录');
}

function loadConfig(writeDefaults) {
  let loaded = false;
  try {
    const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    config = {
      antiRecallSelf: parsed.antiRecallSelf === true,
      maxCache: Number(parsed.maxCache) > 0 ? Number(parsed.maxCache) : DEFAULT_CONFIG.maxCache,
      traceSends: parsed.traceSends === true,
    };
    loaded = true;
  } catch {
    config = { ...DEFAULT_CONFIG };
  }
  if (!loaded || writeDefaults) {
    try {
      fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
    } catch { /* 忽略 */ }
  }
  try {
    configMtime = fs.statSync(configFile).mtimeMs;
  } catch {
    configMtime = 0;
  }
  return config;
}

// 配置文件改完几秒内生效，不用重启 QQ
function refreshConfig() {
  try {
    const mtime = fs.statSync(configFile).mtimeMs;
    if (mtime === configMtime) return;
    const before = config.antiRecallSelf;
    loadConfig(false);
    if (before !== config.antiRecallSelf) {
      log(`配置热更新：antiRecallSelf=${config.antiRecallSelf}`);
    }
  } catch { /* 忽略 */ }
}

function trace(channel, args) {
  if (!config.traceSends) return;
  const now = Date.now();
  if (now - traceWindowStart > 1000) {
    traceWindowStart = now;
    traceBudget = 20;
  }
  if (traceBudget <= 0) return;
  traceBudget--;
  let cmd = '';
  for (const arg of args) {
    if (arg && typeof arg === 'object' && typeof arg.cmdName === 'string') {
      cmd = arg.cmdName;
      break;
    }
  }
  log(`send channel=${String(channel)} cmd=${cmd || '-'}`);
}

function carriesMessageList(args) {
  for (const arg of args) {
    if (!arg || typeof arg !== 'object') continue;
    if (Array.isArray(arg.msgList) || Array.isArray(arg.msgRecords)) return true;
    const payload = arg.payload;
    if (payload && typeof payload === 'object') {
      if (Array.isArray(payload.msgList) || Array.isArray(payload.msgRecords)) return true;
    }
  }
  return false;
}

function onOutgoing(channel, args) {
  sendCount++;
  refreshConfig();
  if (carriesMessageList(args)) listSendCount++;
  trace(channel, args);
  let outcome;
  try {
    outcome = transformSendArgs(args, store, { antiRecallSelf: config.antiRecallSelf });
  } catch (error) {
    log(`改写出站参数失败: ${error && error.message ? error.message : error}`);
    return;
  }
  if (!outcome.changed) return;
  const detail = [];
  if (outcome.restored) detail.push(`还原 ${outcome.restored} 条`);
  if (outcome.removed) detail.push(`移除 ${outcome.removed} 条`);
  log(`拦截撤回 msgId=${outcome.recalledIds.join(',') || '-'} ${detail.join(' ')}`);
}

function patchWebContents(contents) {
  if (!contents || typeof contents !== 'object') return;
  try {
    if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) return;
  } catch { /* 忽略 */ }
  if (patched.has(contents)) return;

  const original = contents.send;
  if (typeof original !== 'function') return;

  const wrapper = function patchedSend(channel, ...args) {
    onOutgoing(channel, args);
    return original.call(this, channel, ...args);
  };

  let installed = false;
  try {
    contents.send = wrapper;
    installed = contents.send === wrapper;
  } catch { /* 再试 defineProperty */ }
  if (!installed) {
    try {
      Object.defineProperty(contents, 'send', {
        value: wrapper,
        configurable: true,
        writable: true,
      });
      installed = contents.send === wrapper;
    } catch (error) {
      log(`包装 webContents.send 失败: ${error && error.message ? error.message : error}`);
      return;
    }
  }

  patched.set(contents, original);
  let id = '';
  try {
    id = String(contents.id);
  } catch { /* 忽略 */ }
  log(`已包装 webContents.send id=${id || '?'}`);
}

function patchWindow(win) {
  if (!win || typeof win !== 'object') return;
  try {
    patchWebContents(win.webContents);
  } catch (error) {
    log(`包装窗口失败: ${error && error.message ? error.message : error}`);
  }
}

function restoreAll() {
  for (const [contents, original] of patched.entries()) {
    try {
      contents.send = original;
    } catch { /* 忽略 */ }
  }
  patched.clear();
}

function setupRecallLog() {
  if (!ctx || !ctx.events || typeof ctx.events.on !== 'function') return;
  try {
    ctx.events.on('clovernt:message-recalled', (event) => {
      const payload = event || {};
      const msgId = payload.msgId ? String(payload.msgId) : '';
      const cached = msgId ? Boolean(store.get(msgId)) : false;
      log(
        `原生撤回事件 msgId=${msgId || '-'} operator=${String(payload.operatorUid || '-')} ` +
        `sender=${String(payload.senderUid || '-')} cached=${cached}`,
      );
    });
  } catch (error) {
    log(`订阅撤回事件失败: ${error && error.message ? error.message : error}`);
  }
}

function onLoad(pluginCtx) {
  ctx = pluginCtx;
  dataDir = resolveDataDir();
  logFile = path.join(dataDir, 'anti-recall.log');
  configFile = path.join(dataDir, 'config.json');
  loadConfig(true);
  store = new MessageStore(config.maxCache);

  log(`加载 v${ctx.version || '?'}，配置 ${configFile}，缓存上限 ${store.limit}`);
  setupRecallLog();

  const electron = ctx.electron;
  if (!electron || !electron.app) {
    log('没有 electron 入口（无头模式？），仅订阅事件');
    return;
  }

  const { app, BrowserWindow } = electron;
  ctx.app.on('web-contents-created', (_event, contents) => patchWebContents(contents));
  ctx.app.on('browser-window-created', (_event, win) => patchWindow(win));

  for (const win of BrowserWindow.getAllWindows()) patchWindow(win);
  log(`启动完成：现有窗口 ${BrowserWindow.getAllWindows().length} 个，已包装 ${patched.size} 个 webContents`);
  ctx.setTimeout(() => {
    log(`启动后 60 秒：出站 ${sendCount} 次，其中携带消息列表 ${listSendCount} 次`);
  }, 60_000);
}

function onUnload() {
  log('卸载：恢复 webContents.send');
  restoreAll();
}

module.exports = { onLoad, onUnload };
