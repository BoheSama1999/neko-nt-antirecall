(function () {
  'use strict';

  var g = (typeof globalThis !== 'undefined') ? globalThis : window;
  if (!g || !g.clovernt) return;

  var IPC = {
    GET_CONFIG: 'ntar:get-config',
    SAVE_CONFIG: 'ntar:save-config',
    GET_IDS: 'ntar:get-recalled-ids',
    GET_STATS: 'ntar:get-stats',
    CLEAR: 'ntar:clear-records',
  };
  var STYLE_ID = 'ntar-style';
  var DEFAULT_COLOR = '#ff6d6d';
  var PRESET_COLORS = ['#ff6d6d', '#ffa53d', '#ffd23f', '#5ad18c', '#5b8def', '#c084fc'];

  var log = null;
  try { log = g.clovernt.log('NtAntiRecall:ui'); } catch (e) { log = null; }
  function info(msg) { try { log && log.info(msg); } catch (e) { /* 忽略 */ } }

  var config = { enableShadow: true, enableTip: true, mainColor: DEFAULT_COLOR };
  var recalledIds = new Set();

  function invoke(channel, payload) {
    return (payload === undefined) ? g.clovernt.invoke(channel) : g.clovernt.invoke(channel, payload);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function pressFeedback(node, opts) {
    var o = opts || {};
    var pick = function (v) { return typeof v === 'function' ? v() : v; };
    function apply(state) {
      if (node.disabled) return;
      var bg = state === 'hover' ? o.hover : (state === 'active' ? o.active : o.base);
      if (bg !== undefined) node.style.background = pick(bg);
      node.style.transform = state === 'active' ? 'scale(0.97)' : '';
    }
    node.style.transition = 'background .12s, transform .08s';
    node.addEventListener('mouseenter', function () { apply('hover'); });
    node.addEventListener('mouseleave', function () { apply('base'); });
    node.addEventListener('mousedown', function () { apply('active'); });
    node.addEventListener('mouseup', function () { apply('hover'); });
  }

  function buildCss(cfg) {
    var color = cfg.mainColor || DEFAULT_COLOR;
    var marginBottom = cfg.enableShadow ? '25px' : '15px';
    var shadow = cfg.enableShadow ? 'box-shadow: 0 0 8px 5px ' + color + ' !important;' : '';
    return [
      '.message-content-recalled-parent {',
      '  border-radius: 10px;',
      '  position: relative;',
      '  overflow: visible !important;',
      '  margin: 3px 3px ' + marginBottom + ' 3px;',
      '  ' + shadow,
      '}',
      '.ml-item:has(.message-content-recalled-parent) .file-message--content,',
      '.message-content-recalled-parent .file-message--content { overflow: visible !important; }',
      '.forward-msg.message-content-recalled-parent,',
      '.multi-forward-msg.message-content-recalled-parent {',
      '  border-radius: 10px;',
      '  margin: ' + (cfg.enableShadow ? '4px 3px 25px' : '4px 0 15px') + ' !important;',
      '  ' + shadow,
      '}',
      '.message-content-recalled {',
      '  position: absolute;',
      '  top: calc(100% + 6px);',
      '  left: 0;',
      '  z-index: 10;',
      '  font-size: 12px;',
      '  line-height: 16px;',
      '  white-space: nowrap;',
      '  background-color: var(--background-color-05, rgba(30,30,34,.92));',
      '  backdrop-filter: blur(28px);',
      '  padding: 4px 8px;',
      '  border-radius: 6px;',
      '  box-shadow: var(--box-shadow);',
      '  transition: transform .3s, opacity .3s;',
      '  transform: translateX(-30%);',
      '  opacity: 0;',
      '  pointer-events: none;',
      '  color: ' + color + ';',
      '}',
      '.message-content-recalled.ntar-in { transform: translateX(0); opacity: 1; }',
    ].join('\n');
  }

  function applyStyle(cfg) {
    config = Object.assign({}, config, cfg || {});
    config.enableShadow = config.enableShadow !== false;
    config.enableTip = config.enableTip !== false;
    config.mainColor = config.mainColor || DEFAULT_COLOR;
    var style = document.getElementById(STYLE_ID);
    if (!style) {
      style = document.createElement('style');
      style.id = STYLE_ID;
      style.type = 'text/css';
      document.head.appendChild(style);
    }
    style.textContent = buildCss(config);
  }

  function markNode(container) {
    if (!container) return;
    var hasClass = container.classList.contains('message-content-recalled-parent');
    var existingTip = container.querySelector('.message-content-recalled');
    if (hasClass && (!config.enableTip || existingTip)) return;

    container.classList.add('message-content-recalled-parent');
    if (config.enableTip === true && !existingTip) {
      var tip = el('div', 'message-content-recalled', '已撤回');
      container.appendChild(tip);
      requestAnimationFrame(function () { tip.classList.add('ntar-in'); });
    }
  }

  function containerOf(item) {
    var forward = item.querySelector('.multi-forward-msg, .forward-msg');
    if (forward && !forward.classList.contains('gray-tip-message')) return forward;

    var byId = document.getElementById(item.id + '-msgContainerMsgContent');
    if (byId) return byId.classList.contains('gray-tip-message') ? null : byId;

    var content = document.getElementById(item.id + '-msgContent');
    if (content && content.parentElement) {
      return content.classList.contains('gray-tip-message') ? null : content.parentElement;
    }

    var nested = document.getElementById('ml-' + item.id);
    var nestedContent = nested && nested.querySelector('.msg-content-container');
    if (nestedContent && nestedContent.parentElement) {
      return nestedContent.classList.contains('gray-tip-message') ? null : nestedContent.parentElement;
    }

    var ark = document.getElementById('ark-msg-content-container_' + item.id);
    if (ark) {
      if (ark.classList.contains('gray-tip-message')) return null;
      ark.classList.add('recalledNoMargin');
      return ark.parentElement || ark;
    }

    var fallback = item.querySelector('.msg-content-container') || item.querySelector('.file-message--content');
    return fallback || null;
  }

  function markItem(item) {
    if (!item || !item.id || !recalledIds.has(String(item.id))) return;
    markNode(containerOf(item));
  }

  var markScheduled = false;
  function markVisible() {
    if (markScheduled) return;
    markScheduled = true;
    setTimeout(function () {
      markScheduled = false;
      var list = document.querySelector('.chat-msg-area__vlist') || document;
      var items = list.querySelectorAll('.ml-item[id]');
      for (var i = 0; i < items.length; i++) markItem(items[i]);
    }, 40);
  }

  function rememberIds(ids) {
    (ids || []).forEach(function (id) { recalledIds.add(String(id)); });
    markVisible();
  }

  function watchChat() {
    if (!document.querySelector('.ml-list') && !document.querySelector('.chat-msg-area__vlist')) {
      setTimeout(watchChat, 400);
      return;
    }
    var target = document.querySelector('.ml-list.list') || document.querySelector('.chat-msg-area__vlist') || document.body;
    var observer = new MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        if (mutations[i].type === 'childList' || mutations[i].type === 'attributes') {
          markVisible();
          return;
        }
      }
    });
    observer.observe(target, { childList: true, subtree: true, attributes: true, attributeFilter: ['id', 'class'] });
    markVisible();
  }

  function setupChat() {
    if (!document.querySelector('.chat-msg-area__vlist') && !document.querySelector('.ml-list')) {
      // 设置窗口里没有聊天区，等 QQ 页面出现再挂
      setTimeout(setupChat, 600);
      return;
    }
    try {
      g.clovernt.on('ntar:recalled', function (payload) { rememberIds(payload && payload.ids); });
    } catch (error) {
      info('订阅撤回提示失败: ' + String(error && error.message || error));
    }
    invoke(IPC.GET_IDS).then(function (res) {
      rememberIds(res && res.ids);
    }).catch(function () { /* 忽略 */ });
    watchChat();
  }

  function group(parent, title, note) {
    var box = el('div', 'clovernt-group');
    if (title) {
      var head = el('div', 'clovernt-group__head');
      head.style.cssText = 'padding:0;margin:0 0 8px 0;';
      var ttl = el('span', 'clovernt-group__title', title);
      ttl.style.cssText = 'padding:0;margin:0;';
      head.appendChild(ttl);
      box.appendChild(head);
    }
    var card = el('div', 'clovernt-card');
    box.appendChild(card);
    if (note) {
      var noteEl = el('div', 'clovernt-group__note', note);
      noteEl.style.cssText = 'padding:0 2px;margin-top:6px;';
      box.appendChild(noteEl);
    }
    box.__card = card;
    parent.appendChild(box);
    return box;
  }

  function row(parent, title, tip) {
    var r = el('div', 'clovernt-row');
    var main = el('div', 'clovernt-row__main');
    main.appendChild(el('div', 'clovernt-row__title', title));
    if (tip) main.appendChild(el('div', 'clovernt-row__tip', tip));
    r.appendChild(main);
    var tail = el('div', 'clovernt-row__tail');
    r.appendChild(tail);
    parent.appendChild(r);
    return tail;
  }

  function makeSwitch(on, onChange) {
    var track = el('div', '');
    track.style.cssText = 'width:38px;height:21px;border-radius:11px;position:relative;cursor:pointer;'
      + 'transition:background .16s,transform .1s;flex:none;'
      + (on ? 'background:#5b8def;' : 'background:rgba(255,255,255,.18);');
    var knob = el('span', '');
    knob.style.cssText = 'position:absolute;top:2px;width:17px;height:17px;border-radius:50%;'
      + 'background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.35);transition:left .16s;'
      + (on ? 'left:19px;' : 'left:2px;');
    track.appendChild(knob);
    var value = !!on;
    function render(next) {
      value = !!next;
      track.style.background = value ? '#5b8def' : 'rgba(255,255,255,.18)';
      knob.style.left = value ? '19px' : '2px';
    }
    track.addEventListener('mouseenter', function () {
      track.style.transform = 'scale(1.04)';
    });
    track.addEventListener('mouseleave', function () { track.style.transform = ''; });
    track.addEventListener('mousedown', function () { track.style.transform = 'scale(.92)'; });
    track.addEventListener('mouseup', function () { track.style.transform = 'scale(1.04)'; });
    track.addEventListener('click', function () {
      render(!value);
      onChange(value);
    });
    return { node: track, render: render };
  }

  function switchRow(parent, title, tip, value, onChange) {
    var tail = row(parent, title, tip);
    var sw = makeSwitch(value, onChange);
    tail.appendChild(sw.node);
    return sw;
  }

  function segmentedRow(parent, title, tip, options, value, onChange) {
    var tail = row(parent, title, tip);
    var wrap = el('div', '');
    wrap.style.cssText = 'display:flex;gap:2px;padding:2px;border-radius:9px;flex:none;'
      + 'background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.08);transition:opacity .12s;';
    var current = value;
    var disabled = false;
    var buttons = options.map(function (opt) {
      var btn = el('button', '', opt.label);
      btn.style.cssText = 'padding:3px 10px;border:0;border-radius:7px;font-size:12px;cursor:pointer;'
        + 'background:transparent;color:var(--text_secondary,#9a9a9a);transition:background .12s,color .12s;';
      btn.__value = opt.value;
      btn.addEventListener('mouseenter', function () {
        if (disabled || btn.__value === current) return;
        btn.style.background = 'rgba(255,255,255,.06)';
      });
      btn.addEventListener('mouseleave', function () {
        if (btn.__value === current) return;
        btn.style.background = 'transparent';
      });
      btn.addEventListener('mousedown', function () { if (!disabled) btn.style.transform = 'scale(.96)'; });
      btn.addEventListener('mouseup', function () { btn.style.transform = ''; });
      btn.addEventListener('click', function () {
        if (disabled || btn.__value === current) return;
        current = btn.__value;
        paint();
        onChange(current);
      });
      wrap.appendChild(btn);
      return btn;
    });
    function paint() {
      buttons.forEach(function (btn) {
        var active = btn.__value === current;
        btn.style.background = active ? 'rgba(255,255,255,.16)' : 'transparent';
        btn.style.color = active ? 'var(--text_primary,#f0f0f0)' : 'var(--text_secondary,#9a9a9a)';
        btn.style.fontWeight = active ? '500' : '400';
      });
    }
    paint();
    tail.appendChild(wrap);
    return {
      setDisabled: function (next) {
        disabled = !!next;
        wrap.style.opacity = disabled ? '.45' : '1';
        buttons.forEach(function (btn) { btn.style.cursor = disabled ? 'default' : 'pointer'; });
      },
    };
  }

  function buttonRow(parent, title, tip, label, onClick, tone) {
    var tail = row(parent, title, tip);
    var btn = el('button', 'clovernt-chip', label);
    var danger = tone === 'danger';
    btn.style.cssText = 'padding:5px 14px;border-radius:9px;font-size:12px;cursor:pointer;'
      + (danger
        ? 'border:1px solid rgba(224,82,82,.35);background:rgba(224,82,82,.14);color:#e05252;'
        : 'border:1px solid rgba(255,255,255,.10);background:rgba(127,127,127,.16);color:var(--text_secondary,#9a9a9a);');
    pressFeedback(btn, danger
      ? { base: 'rgba(224,82,82,.14)', hover: 'rgba(224,82,82,.24)', active: 'rgba(224,82,82,.32)' }
      : { base: 'rgba(127,127,127,.16)', hover: 'rgba(127,127,127,.26)', active: 'rgba(127,127,127,.34)' });
    btn.addEventListener('click', function () { onClick(btn); });
    tail.appendChild(btn);
    return btn;
  }

  function colorRow(parent, title, tip, value, onChange) {
    var tail = row(parent, title, tip);
    var wrap = el('div', '');
    wrap.style.cssText = 'display:flex;align-items:center;gap:7px;flex:none;';
    var chosen = value || DEFAULT_COLOR;
    var swatches = PRESET_COLORS.map(function (color) {
      var dot = el('span', '');
      dot.style.cssText = 'width:17px;height:17px;border-radius:50%;cursor:pointer;background:' + color + ';'
        + 'border:2px solid ' + (color.toLowerCase() === chosen.toLowerCase() ? '#fff' : 'transparent') + ';'
        + 'transition:transform .12s,border-color .12s;';
      dot.title = color;
      dot.addEventListener('mouseenter', function () { dot.style.transform = 'scale(1.18)'; });
      dot.addEventListener('mouseleave', function () { dot.style.transform = ''; });
      dot.addEventListener('click', function () {
        setChosen(color);
        onChange(color);
      });
      dot.__color = color;
      wrap.appendChild(dot);
      return dot;
    });

    var hexWrap = el('span', '');
    hexWrap.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;'
      + 'width:64px;height:22px;box-sizing:border-box;border-radius:6px;flex:none;'
      + 'border:1px solid rgba(255,255,255,.09);background:rgba(255,255,255,.045);'
      + 'cursor:text;transition:background .12s,border-color .12s;';
    var hexBox = el('span', '', chosen);
    hexBox.title = '点击直接改色值';
    hexBox.style.cssText = 'font-size:12px;line-height:1;letter-spacing:0;white-space:nowrap;'
      + 'color:var(--text_secondary,#9a9a9a);outline:none;transition:color .12s;';
    hexWrap.appendChild(hexBox);

    function hoverOn() {
      hexWrap.style.background = 'rgba(255,255,255,.09)';
      hexWrap.style.borderColor = 'rgba(255,255,255,.18)';
      hexBox.style.color = 'var(--text_primary,#f0f0f0)';
    }
    function hoverOff() {
      if (hexBox.__editing) return;
      hexWrap.style.background = 'rgba(255,255,255,.045)';
      hexWrap.style.borderColor = 'rgba(255,255,255,.09)';
      hexBox.style.color = 'var(--text_secondary,#9a9a9a)';
    }
    hexWrap.addEventListener('mouseenter', hoverOn);
    hexWrap.addEventListener('mouseleave', hoverOff);
    hexWrap.addEventListener('mousedown', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (!hexBox.__editing) startEdit();
    });

    hexBox.addEventListener('beforeinput', function (ev) {
      if (!hexBox.__editing) return;
      var type = ev.inputType || '';
      if (type === 'insertParagraph' || type === 'insertLineBreak') { ev.preventDefault(); return; }
      if (type.indexOf('insert') !== 0) return;
      if (type === 'insertText') {
        var data = String(ev.data || '');
        if (!/^[0-9a-fA-F#]+$/.test(data)) { ev.preventDefault(); return; }
      }
      var sel = window.getSelection();
      var replaced = sel && sel.rangeCount ? String(sel).length : 0;
      var incoming = type === 'insertText' ? String(ev.data || '').length : 0;
      if (hexBox.textContent.length - replaced + incoming > 7) ev.preventDefault();
    });

    function normalizeHex(raw) {
      var text = String(raw || '').trim().replace(/^#/, '');
      if (/^[0-9a-f]{3}$/i.test(text)) {
        text = text.split('').map(function (c) { return c + c; }).join('');
      }
      if (!/^[0-9a-f]{6}$/i.test(text)) return '';
      return ('#' + text).toLowerCase();
    }

    function startEdit() {
      hexBox.__editing = true;
      hexBox.textContent = chosen;
      hexBox.contentEditable = 'true';
      hexBox.spellcheck = false;
      hoverOn();
      hexBox.focus();
      var sel = window.getSelection();
      if (sel) {
        var range = document.createRange();
        range.selectNodeContents(hexBox);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      hexBox.addEventListener('keydown', onKey);
      hexBox.addEventListener('blur', onBlur);
    }

    function endEdit(commit) {
      if (!hexBox.__editing) return;
      hexBox.__editing = false;
      hexBox.contentEditable = 'false';
      hexBox.removeEventListener('keydown', onKey);
      hexBox.removeEventListener('blur', onBlur);
      var next = commit ? normalizeHex(hexBox.textContent) : '';
      hexBox.textContent = next || chosen;
      if (next && next !== chosen) {
        setChosen(next);
        onChange(next);
      }
      hoverOff();
    }

    function onKey(ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        endEdit(true);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        endEdit(false);
      }
    }

    function onBlur() {
      endEdit(true);
    }

    function setChosen(color) {
      chosen = color;
      if (!hexBox.__editing) hexBox.textContent = color;
      swatches.forEach(function (node) {
        node.style.borderColor = node.__color.toLowerCase() === color.toLowerCase() ? '#fff' : 'transparent';
      });
    }
    setChosen(chosen);
    wrap.appendChild(hexWrap);
    tail.appendChild(wrap);
    return { setChosen: setChosen };
  }

  function save(patch) {
    return invoke(IPC.SAVE_CONFIG, patch).then(function (next) {
      if (next) {
        config = Object.assign({}, config, next);
        applyStyle(next);
      }
      return next;
    }).catch(function (error) {
      info('保存失败: ' + String(error && error.message || error));
    });
  }

  function hideOwner(container) {
    var node = container;
    for (var d = 0; d < 8 && node; d++) {
      var found = node.querySelector && node.querySelector('.clovernt-pagehead__owner');
      if (found) {
        var head = (found.closest && found.closest('.clovernt-pagehead')) || found.parentElement;
        if (head) head.style.display = 'none';
        found.style.display = 'none';
        return found;
      }
      node = node.parentElement;
    }
    return null;
  }

  function renderSettings(host) {
    var disposed = false;
    var cleanup = null;
    invoke(IPC.GET_CONFIG).then(function (cfg) {
      if (disposed) return;
      if (cfg) applyStyle(cfg);
      cleanup = buildSettings(host);
    }).catch(function () {
      if (disposed) return;
      cleanup = buildSettings(host);
    });
    return function () {
      disposed = true;
      if (cleanup) cleanup();
    };
  }

  function buildSettings(host) {
    host.textContent = '';
    var ownerEl = hideOwner(host);

    var root = el('div', 'clovernt-page');
    root.setAttribute('data-clovernt-page-id', 'ntar-settings');
    root.style.paddingTop = '0';
    var body = el('div', '');
    body.style.cssText = 'display:flex;flex-direction:column;gap:16px;padding-bottom:24px;';
    root.appendChild(body);
    host.appendChild(root);

    var basic = group(body, '拦截');
    switchRow(
      basic.__card,
      '拦截自己撤回的消息',
      '关闭时，自己撤回的消息保持 QQ 原本行为。',
      config.antiRecallSelf === true,
      function (on) { save({ antiRecallSelf: on }); },
    );

    var storage = group(body, '存储');
    var storageCard = storage.__card;
    switchRow(
      storageCard,
      '持久化撤回记录',
      '开启后写入插件数据目录，重启 QQ 仍能还原历史撤回。',
      config.saveDb === true,
      function (on) {
        save({ saveDb: on }).then(refreshStorage);
      },
    );
    var modeSeg = segmentedRow(
      storageCard,
      '存储格式',
      'JSON 为明文便于查看；SQLite 为二进制，适合大量记录。',
      [{ value: 'json', label: 'JSON' }, { value: 'sqlite', label: 'SQLite' }],
      config.dbStorageType === 'sqlite' ? 'sqlite' : 'json',
      function (value) { save({ dbStorageType: value }).then(refreshStorage); },
    );
    var statsTail = row(storageCard, '当前记录', '已保存的撤回消息条数与内存缓存条数。');
    var statsValue = el('span', '', '-');
    statsValue.style.cssText = 'font-size:12px;color:var(--text_secondary,#9a9a9a);font-variant-numeric:tabular-nums;';
    statsTail.appendChild(statsValue);
    function refreshStorage() {
      invoke(IPC.GET_STATS).then(function (s) {
        if (!s) return;
        statsValue.textContent = (s.records || 0) + ' 条 / 缓存 ' + (s.cache || 0) + ' 条'
          + (s.saveDb ? '' : '（仅内存）');
        modeSeg.setDisabled(!s.saveDb);
      }).catch(function () { /* 忽略 */ });
    }
    refreshStorage();

    var looks = group(body, '样式');
    colorRow(
      looks.__card,
      '主题色',
      '用于撤回高亮、阴影与「已撤回」文字。',
      config.mainColor || DEFAULT_COLOR,
      function (color) { save({ mainColor: color }); },
    );
    switchRow(
      looks.__card,
      '气泡发光阴影',
      '撤回后的消息气泡外圈带主题色阴影。',
      config.enableShadow !== false,
      function (on) { save({ enableShadow: on }); },
    );
    switchRow(
      looks.__card,
      '显示「已撤回」提示',
      '在撤回消息气泡下方显示一行小字。',
      config.enableTip !== false,
      function (on) { save({ enableTip: on }); },
    );

    var maintain = group(body, '维护');
    buttonRow(
      maintain.__card,
      '清空已储存的撤回记录',
      '删除持久化记录；不影响 QQ 自身聊天记录。',
      '清空',
      function (btn) {
        if (btn.__armed) {
          btn.__armed = false;
          btn.textContent = '清空';
          btn.style.color = '';
          invoke(IPC.CLEAR).then(function () {
            recalledIds = new Set();
            refreshStorage();
            info('已清空撤回记录');
          }).catch(function () { /* 忽略 */ });
          return;
        }
        btn.__armed = true;
        btn.textContent = '再点一次确认';
        btn.style.color = '#ff7a7a';
        setTimeout(function () {
          if (!btn.__armed) return;
          btn.__armed = false;
          btn.textContent = '清空';
          btn.style.color = '';
        }, 3000);
      },
      'danger',
    );

    return function () {
      if (ownerEl) { try { ownerEl.style.display = ''; } catch (e) { /* 忽略 */ } }
    };
  }

  function setupSettings() {
    if (!g.clovernt.ui || typeof g.clovernt.ui.registerSettingsPage !== 'function') return;
    try {
      var dispose = g.clovernt.ui.registerSettingsPage({
        id: 'ntar-settings',
        plugin: 'NekoNTAntiRecall',
        title: 'NekoNTAntiRecall',
        order: 70,
        placement: 'panel',
        render: renderSettings,
      });
      info('设置页已注册 dispose=' + typeof dispose);
    } catch (error) {
      info('设置页注册失败: ' + String(error && error.message || error));
    }
  }

  invoke(IPC.GET_CONFIG).then(function (cfg) {
    if (cfg) applyStyle(cfg);
  }).catch(function () {
    applyStyle(config);
  });

  try {
    g.clovernt.on('ntar:config', function (cfg) { if (cfg) applyStyle(cfg); });
  } catch (error) {
    info('订阅样式配置失败: ' + String(error && error.message || error));
  }

  setupChat();
  setupSettings();
})();
