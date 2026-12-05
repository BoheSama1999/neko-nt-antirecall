# NekoNTAntiRecall

> **用途**：CloverNT 平台的 QQ 防撤回插件，撤回通知到达时保留原消息气泡，并提供持久化与样式提示。
> **读者**：插件使用者与维护者。
> **状态**：v0.2.0，可用。
> **最后修改**：2026-12-05
> **上游依据**：[qwqnt-anti-recall](https://github.com/MoAccelerator/qwqnt-anti-recall)（accmo）、[LiteLoaderQQNT-Anti-Recall](https://github.com/xh321/LiteLoaderQQNT-Anti-Recall)（XiaoHe321）

撤回消息不再原地消失：气泡留在原位，套上主题色光晕，下面补一行「已撤回」。撤回记录可落盘，重启 QQ 后历史里的撤回条目仍按原内容还原。

<img src="docs/images/recalled.png" width="420" alt="被撤回的图片消息保留在原位，带主题色光晕与「已撤回」提示">

## 功能

- **消息防撤回**：撤回通知到达时丢掉「已撤回」灰条更新，原消息（文本、图片、视频、文件、合并转发、卡片、引用回复等）留在原位；可选是否对自己撤回的消息生效。
- **双模式持久化**：可把撤回记录写入 JSON（明文）或 SQLite（二进制），重启 QQ 后历史里的撤回条目仍按原内容还原；切换格式时已有记录会一并迁移。
- **撤回样式**：主题色高亮、气泡发光阴影、「已撤回」提示条；解除被撤回文件卡片与合并转发气泡的阴影裁剪，不影响聊天列表滚动。
- **设置页**：在 CloverNT 设置面板里调整上述开关、主题色与存储，支持一键清空记录。

不包含：图片/视频下载与备份。

## 截图

设置页（CloverNT → NekoNTAntiRecall）：

<img src="docs/images/settings.png" width="720" alt="设置页：拦截、存储、样式、维护四个分组">

插件列表中的条目：

<img src="docs/images/plugin.png" width="720" alt="CloverNT 插件列表里的 NekoNTAntiRecall 条目">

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

设置页之外的改动可以直接编辑插件数据目录下的 `config.json`（日志里会打印路径），几秒内热生效：

```json
{
  "antiRecallSelf": false,
  "saveDb": false,
  "dbStorageType": "json",
  "enableShadow": true,
  "enableTip": true,
  "mainColor": "#ff6d6d",
  "maxCache": 5000,
  "traceSends": false
}
```

| 字段 | 说明 |
| --- | --- |
| `antiRecallSelf` | 为 `true` 时，自己撤回的消息也保留。 |
| `saveDb` | 是否把撤回记录写盘（重启后可还原）。 |
| `dbStorageType` | `json` 明文或 `sqlite` 二进制。 |
| `enableShadow` | 撤回气泡的主题色阴影。 |
| `enableTip` | 气泡下方的「已撤回」提示。 |
| `mainColor` | 主题色，`#rrggbb`。 |
| `maxCache` | 内存缓存的普通消息条数（默认 5000），改动需重启 QQ。 |
| `traceSends` | 记录经过拦截的出站 IPC，排查兼容性用。 |

运行日志写在数据目录的 `anti-recall.log`。

### 已知限制

- 图片、视频封面在保留的消息里走 QQ 自己的本地缓存，正常聊天中可见；但没点开过的视频被撤回后只有封面、不能播放，QQ 清理缓存后图片会缺原图。本插件不主动下载或备份媒体。
- 只保留「当前会话加载过的消息」：插件启动前就已收回的消息无法凭空还原。

## 实现

CloverCore 的 JS 插件运行在 QQ 的 Electron 主进程里。QQ 内核把聊天数据经 `webContents.send` 推给渲染进程；插件在窗口/页面创建时包装这个函数，扫描出站参数里的消息列表：

1. 普通消息按 `msgId` 存入内存缓存。
2. 识别 `msgType=5 / subMsgType=4` 且带 `grayTipElement.revokeElement` 的撤回灰条。
3. 命中缓存时，将撤回灰条就地替换为缓存的原消息；未命中时按来源区分：实时更新直接移除该条，渲染进程因此保留原有的气泡；历史加载则保留灰条（至少还能看到「已撤回」）。实时更新被清空时把 `cmdName` 置为 `none`，避免渲染进程收到空更新。
4. 命中的原消息按配置写入 JSON / SQLite，并通过 `ntar:recalled` 通知渲染层打上高亮与「已撤回」标记；启动时把已保存的记录回灌内存，历史加载即可还原。

二进制存储用 Node 内置的 `node:sqlite`，而不是参考实现的 LevelDB：`level` 是原生模块，要按 Electron ABI 重编译，而 CloverNT 插件目录不带 `node_modules`；SQLite 免编译，同样适合大量记录。

## 与上游的关系

本插件是 [qwqnt-anti-recall](https://github.com/MoAccelerator/qwqnt-anti-recall) 在 CloverNT 上的重新实现，移植了「拦截撤回更新 + 持久化 + 撤回样式」的思路，未包含其图片/视频恢复与预下载。qwqnt-anti-recall 迁移自 [LiteLoaderQQNT-Anti-Recall](https://github.com/xh321/LiteLoaderQQNT-Anti-Recall)。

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

| 文件 | 职责 |
| --- | --- |
| `src/clover.json` | 插件清单。 |
| `src/core.cjs` | 纯逻辑（撤回识别、缓存、出站参数改写），无 Electron 依赖，可直接单测。 |
| `src/store.cjs` | JSON / SQLite 持久化。 |
| `src/main.cjs` | 插件入口，挂接窗口与 `webContents.send`，负责配置、存储与 IPC。 |
| `src/renderer.js` | 撤回样式、聊天区标记与设置页。 |

## 许可证

[MIT](LICENSE) © 2023 XiaoHe321, 2026 accmo, 2026 nekotype
