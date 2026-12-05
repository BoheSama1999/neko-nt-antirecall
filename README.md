# NekoNTAntiRecall

> **用途**：CloverNT 平台的 QQ 防撤回插件，撤回通知到达时保留原消息气泡，不提供撤回消息查看器。
> **读者**：插件使用者与维护者。
> **状态**：v0.1.0，可用。
> **最后修改**：2026-12-06
> **上游依据**：[qwqnt-anti-recall](https://github.com/MoAccelerator/qwqnt-anti-recall)（accmo）、[LiteLoaderQQNT-Anti-Recall](https://github.com/xh321/LiteLoaderQQNT-Anti-Recall)（XiaoHe321）

## 功能

- 收到撤回通知时丢掉「已撤回」灰条更新，聊天窗口里原消息保持原样。
- 本地内存缓存最近的消息；会话内重新加载历史时，被撤回的条目按缓存内容还原；没有缓存的历史撤回保留 QQ 原始的「已撤回」提示。
- 默认不拦截自己撤回的消息（QQ 自身行为不变），可在配置里打开。

不包含：撤回消息查看器、持久化数据库、图片/视频预下载与恢复。

## 安装

本插件是 CloverNT 的 JS 插件，需要 CloverCore。

```bash
# 构建（把 src/ 复制到 dist/NekoNTAntiRecall/）
node scripts/build.cjs

# 安装：把 dist/NekoNTAntiRecall 整个目录放进 CloverNT 的插件目录
cp -a dist/NekoNTAntiRecall <CloverNT 插件目录>/
```

重启 QQ 生效。卸载时删除插件目录下的 `NekoNTAntiRecall` 即可。

## 配置

插件数据目录下的 `config.json`（目录路径见插件日志 `config 文件` 一行）：

```json
{
  "antiRecallSelf": false,
  "maxCache": 5000,
  "traceSends": false
}
```

| 字段 | 说明 |
| --- | --- |
| `antiRecallSelf` | 为 `true` 时，自己撤回的消息也保留。改完几秒内生效，无需重启。 |
| `maxCache` | 内存里最多缓存多少条消息（默认 5000），超出后按最早丢弃。改动需重启 QQ。 |
| `traceSends` | 为 `true` 时把经过拦截的主进程→渲染进程消息记录到日志，用于排查兼容性。 |

运行日志写在数据目录的 `anti-recall.log`。

## 实现

CloverCore 的 JS 插件运行在 QQ 的 Electron 主进程里。QQ 内核把聊天数据经 `webContents.send` 推给渲染进程；插件在窗口创建时包装这个函数，扫描出站参数里的消息列表：

1. 普通消息按 `msgId` 存入内存缓存。
2. 识别 `msgType=5 / subMsgType=4` 且带 `grayTipElement.revokeElement` 的撤回灰条。
3. 命中缓存时，将撤回灰条就地替换为缓存的原消息；未命中时按来源区分：实时更新直接移除该条，渲染进程因此保留原有的气泡；历史加载则保留灰条（至少还能看到「已撤回」）。实时更新被清空时把 `cmdName` 置为 `none`，避免渲染进程收到空更新。

## 与上游的关系

本插件是 [qwqnt-anti-recall](https://github.com/MoAccelerator/qwqnt-anti-recall) 在 CloverNT 上的重新实现，只移植其「拦截撤回更新」的核心思路，未包含其撤回查看器、LevelDB/JSON 持久化、媒体恢复与预下载、样式与设置页。qwqnt-anti-recall 迁移自 [LiteLoaderQQNT-Anti-Recall](https://github.com/xh321/LiteLoaderQQNT-Anti-Recall)。

## 致谢

- **XiaoHe321**：LiteLoaderQQNT-Anti-Recall 作者，防撤回思路的起点。
- **accmo**（MoAccelerator）：qwqnt-anti-recall 作者，本插件所参考的 QQNT 新版实现。

本项目沿用上述项目的 MIT 许可证。

## 开发

```bash
node --test test/          # 单元测试
node scripts/build.cjs     # 构建到 dist/NekoNTAntiRecall
```

源码布局：

- `src/clover.json`：插件清单。
- `src/core.cjs`：纯逻辑（撤回识别、缓存、出站参数改写），无 Electron 依赖，可直接单测。
- `src/main.cjs`：插件入口，挂接窗口与 `webContents.send`，负责配置与日志。
