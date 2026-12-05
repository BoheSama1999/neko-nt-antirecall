'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  MessageStore,
  isRevokeMessage,
  isSelfOperate,
  transformSendArgs,
} = require('../src/core.cjs');

function textMessage(msgId, text) {
  return {
    msgId: String(msgId),
    msgSeq: '10',
    chatType: 2,
    peerUid: 'u_peer',
    msgType: 2,
    subMsgType: 1,
    sendStatus: 2,
    elements: [
      { elementId: 'e1', elementType: 1, textElement: { content: text } },
    ],
  };
}

function revokeMessage(msgId, selfOperate = false) {
  return {
    msgId: String(msgId),
    msgSeq: '10',
    chatType: 2,
    peerUid: 'u_peer',
    msgType: 5,
    subMsgType: 4,
    elements: [
      {
        elementId: 'e1',
        elementType: 8,
        grayTipElement: {
          subElementType: 2,
          revokeElement: {
            isSelfOperate: selfOperate,
            operatorUid: 'u_peer',
            wording: '撤回了一条消息',
          },
        },
      },
    ],
  };
}

function updateWrapper(msgList, cmdName = 'nodeIKernelMsgListener/onMsgInfoListUpdate') {
  return [{ type: 'request', eventName: 'ns-ntApi' }, { cmdName, payload: { msgList } }];
}

test('识别撤回灰条与普通消息', () => {
  assert.equal(isRevokeMessage(revokeMessage('1')), true);
  assert.equal(isRevokeMessage(textMessage('2', 'hi')), false);
  assert.equal(isRevokeMessage(null), false);
});

test('识别自己撤回的消息', () => {
  assert.equal(isSelfOperate(revokeMessage('1', true)), true);
  assert.equal(isSelfOperate(revokeMessage('2', false)), false);
});

test('缓存命中时把撤回灰条还原成原消息', () => {
  const store = new MessageStore();
  store.remember(textMessage('100', '这条消息不该消失'));
  const revoke = revokeMessage('100');
  const args = updateWrapper([revoke]);

  const result = transformSendArgs(args, store, {});

  assert.equal(result.changed, true);
  assert.equal(result.restored, 1);
  assert.equal(result.removed, 0);
  assert.deepEqual(result.recalledIds, ['100']);
  const out = args[1].payload.msgList[0];
  assert.equal(out.msgId, '100');
  assert.equal(out.msgType, 2);
  assert.equal(out.elements[0].textElement.content, '这条消息不该消失');
});

test('未命中缓存时移除撤回灰条，空列表让更新失效', () => {
  const store = new MessageStore();
  const args = updateWrapper([revokeMessage('200')]);

  const result = transformSendArgs(args, store, {});

  assert.equal(result.changed, true);
  assert.equal(result.removed, 1);
  assert.equal(args[1].payload.msgList.length, 0);
  assert.equal(args[1].cmdName, 'none');
});

test('命中缓存的撤回共存于普通消息时只替换该条', () => {
  const store = new MessageStore();
  store.remember(textMessage('300', '原文'));
  const args = updateWrapper([
    textMessage('301', '下一条'),
    revokeMessage('300'),
  ]);

  transformSendArgs(args, store, {});

  const list = args[1].payload.msgList;
  assert.equal(list.length, 2);
  assert.equal(list[1].msgId, '300');
  assert.equal(list[1].elements[0].textElement.content, '原文');
  assert.equal(args[1].cmdName, 'nodeIKernelMsgListener/onMsgInfoListUpdate');
});

test('默认放行自己撤回的消息，开启后拦截', () => {
  const store = new MessageStore();
  store.remember(textMessage('400', '我自己发的'));

  const lenient = updateWrapper([revokeMessage('400', true)]);
  let result = transformSendArgs(lenient, store, {});
  assert.equal(result.changed, false);
  assert.equal(lenient[1].payload.msgList[0].msgType, 5);

  const strict = updateWrapper([revokeMessage('400', true)]);
  result = transformSendArgs(strict, store, { antiRecallSelf: true });
  assert.equal(result.changed, true);
  assert.equal(result.restored, 1);
  assert.equal(strict[1].payload.msgList[0].msgType, 2);
});

test('历史列表里的撤回槽位按缓存还原，保留原 msgSeq', () => {
  const store = new MessageStore();
  store.remember(textMessage('500', '历史消息'));
  const args = [
    { type: 'request', eventName: 'ns-ntApi' },
    { cmdName: 'nodeIKernelMsgService/getMsgsIncludeSelf', payload: { msgList: [revokeMessage('500')] } },
  ];

  transformSendArgs(args, store, {});

  const out = args[1].payload.msgList[0];
  assert.equal(out.elements[0].textElement.content, '历史消息');
  assert.equal(out.msgSeq, '10');
});

test('历史列表里的撤回没有缓存时保留灰条（顶层 msgList）', () => {
  const store = new MessageStore();
  const revoke = revokeMessage('550');
  const args = [
    { type: 'response', eventName: 'ns-ntApi', msgList: [revoke] },
  ];

  const result = transformSendArgs(args, store, {});

  assert.equal(result.changed, false);
  assert.equal(result.removed, 0);
  assert.equal(args[0].msgList.length, 1);
  assert.equal(args[0].msgList[0].msgType, 5);
});

test('普通消息进入缓存并可被后续撤回命中', () => {
  const store = new MessageStore();
  const args = updateWrapper([textMessage('600', '先到后撤')]);
  transformSendArgs(args, store, {});
  assert.equal(store.size, 1);

  const recall = updateWrapper([revokeMessage('600')]);
  const result = transformSendArgs(recall, store, {});
  assert.equal(result.restored, 1);
  assert.equal(recall[1].payload.msgList[0].elements[0].textElement.content, '先到后撤');
});

test('缓存超过上限时按最早丢弃', () => {
  const store = new MessageStore(3);
  for (const id of ['1', '2', '3', '4']) store.remember(textMessage(id, id));
  assert.equal(store.size, 3);
  assert.equal(store.get('1'), null);
  assert.equal(store.get('4').msgId, '4');
});

test('单条撤回且未命中缓存时让这次更新失效', () => {
  const store = new MessageStore();
  const args = [
    { type: 'request', eventName: 'ns-ntApi' },
    { cmdName: 'nodeIKernelMsgListener/onAddSendMsg', payload: { msgRecord: revokeMessage('700') } },
  ];

  const result = transformSendArgs(args, store, {});

  assert.equal(result.changed, true);
  assert.equal(args[1].cmdName, 'none');
});

test('撤回事件带回原记录与 peerUid', () => {
  const store = new MessageStore();
  const original = textMessage('800', '原文');
  original.peerUid = 'u_peer';
  store.remember(original);
  const revoke = revokeMessage('800');
  revoke.peerUid = 'u_peer';
  const args = updateWrapper([revoke]);

  const result = transformSendArgs(args, store, {});

  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].msgId, '800');
  assert.equal(result.events[0].peerUid, 'u_peer');
  assert.equal(result.events[0].restored, true);
  assert.equal(result.events[0].record.elements[0].textElement.content, '原文');
});

test('与消息无关的出站参数不受影响', () => {
  const store = new MessageStore();
  const args = [{ type: 'request', eventName: 'x' }, { cmdName: 'nodeIKernelFoo/bar', payload: { url: 'https://example.invalid' } }];

  const result = transformSendArgs(args, store, {});

  assert.equal(result.changed, false);
  assert.equal(args[1].cmdName, 'nodeIKernelFoo/bar');
});
