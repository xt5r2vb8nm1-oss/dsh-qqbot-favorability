> **本包是 [`@tencent-connect/dsh-qqbot`](https://github.com/tencent-connect/dsh-qqbot) v0.5.5 的修改版 fork**，
> 在原版基础上新增「好感度」系统、**服务暂停（调试时拦截消息）**、**`/重置对话` 与 `/重置好感度`** 指令。
> 许可证 MIT（保留原版权），修改部分 © 本包作者。
> 本仓库**根目录就是 DSH 插件包本体**（`package.json` + `cordis.patch.yml` 都在根上），
> 可直接用「安装」一节里的 GitHub 地址或本地仓库路径安装。

---

## 本版新增（v0.7.0）

- **服务暂停（调试时拦截消息）**：设置面板「QQ 机器人」里一键全局暂停 / 放行名单 / 单会话暂停，聊天内无法解除（见下方「服务暂停（面板）」）。
- **`/重置对话`（别名 `/重置`）**：清空会话历史、好感度归零，**不删除会话文件**。
- **`/重置好感度`（别名 `/好感度重置`）**：只把分数与轮数归零，不动会话历史。

---

# 本 fork 新增：好感度（favorability）系统

按**会话**记分，不同好感度注入不同提示词，并由 AI 周期性评定升降。

## 功能一览

| 能力 | 说明 |
|---|---|
| 基础提示词 | `basePrompt`：无论多少好感度，每次组装系统提示词都会追加 |
| 档位追加提示词 | `rules`：`好感度 > min` 才命中；**同时命中多档只用最高档，低档自动作废** |
| AI 评定升降 | 每 `everyXRounds` 轮调用一次内部 LLM，给出 `-maxDelta ~ +maxDelta` 的调整（**可升可降**），结果只写记录、**不发给用户** |
| 聊天指令 | 查询 / 调试，全部由程序直接处理，**不经过模型** |

## 配置示例（profile 的 `cordis.patch.yml`）

```yaml
- id: im-qqbot
  config:
    favorability:
      enabled: true
      basePrompt: ""            # 基础提示词，留空则不注入
      rules:                    # 追加提示词档位（score > min 才命中，取最高档）
        - min: 40
          prompt: "（初见）说话短、怕生，别太主动……"
        - min: 120
          prompt: "（熟了）话变多，会抬杠……"
      everyXRounds: 5           # 每 X 轮让 AI 决定一次升降，0 = 关闭
      maxDelta: 3               # 单次升降幅度上限（好感度下限 0）
      debugPassword: "换成你自己的口令"   # ⚠️ 必改，见安全提示
```

## 聊天指令

| 指令 | 效果 |
|---|---|
| `#好感度` | 程序直接回复当前分数（不调模型、不建会话） |
| `#root@口令` | 进入 / 退出好感度调试模式 |
| `+5h` / `-3h` | 调试模式内直接加减（h = 好感度单位），下限 0 |

> 群聊需同时 @机器人（`requireMention` 默认开启），私聊直接发。

## 运行时文件（不随本包分发）

| 路径 | 内容 |
|---|---|
| `~/.dsh-qqbot/favorability.json` | 分数与轮数；key = `qqbot:${appId}:${scope}:${peerId}`，**带 appId → 多 bot 实例天然隔离** |
| `~/.dsh-qqbot/favorability-log.jsonl` | AI 决定流水：时间、前后分、delta、简短理由、模型，一行一条 |

## ⚠️ 安全提示（发布前必读）

调试口令默认为 **`root`**：源码 `lib/features/favorability.js` 的 `DEBUG_PASSWORD`，可被设置面板「调试口令」字段覆盖。**公网部署或对外发布前务必改掉**，否则任何聊天对象都能发 `#root@root` 直接改分。

## 安装

> ⚠️ 本包与原版 `@tencent-connect/dsh-qqbot` **使用同一个插件行 `im-qqbot`**，两者只能装一个。
> 已装原版的，先移除原版 bundle 再装本包。

### 桌面版

「插件」→「添加插件」，输入 GitHub 地址：

```
github:xt5r2vb8nm1-oss/dsh-qqbot-favorability
```

### 命令行

```bash
# 装 GitHub 上的最新提交
npx @deepseek-ai/dsh plugin --profile <你的profile> add github:xt5r2vb8nm1-oss/dsh-qqbot-favorability

# 或装本地克隆：路径指向仓库根目录（含 package.json 的那一层）
git clone https://github.com/xt5r2vb8nm1-oss/dsh-qqbot-favorability.git
npx @deepseek-ai/dsh plugin --profile <你的profile> add ./dsh-qqbot-favorability

# 移除原版（先装后装都行，但要保证只剩一个 im-qqbot 提供者）
npx @deepseek-ai/dsh plugin --profile <你的profile> remove @tencent-connect/dsh-qqbot
```

凭据用环境变量 `QQBOT_APPID` / `QQBOT_SECRET`，或首次启动扫码绑定（写入该 profile 的 `cordis.patch.yml`）。

## 兼容性与依赖

- 基于 `@tencent-connect/dsh-qqbot@0.5.5`（MIT，Copyright (c) 2026 Tencent Connect）
- 使用了 DeepSeek Harness 宿主的若干**内部接口**：`system-prompt/assemble` 瀑布、`tools.register`、`webServer.register`、客户端 `slots`、`llm.stream` —— 宿主大版本升级后需回归验证
- 好感度配置同时受**白名单 + 服务端 Schema** 校验，设置面板「好感度」分组可视化编辑

## 隐私

决定日志只保存**分数与简短理由**，不保存对话正文；对话内容仅在评定瞬间用于内部 LLM 调用，不外发。

---

<div align="center">

<img width="120" src="https://img.shields.io/badge/🤖-QQ_Bot-blue?style=for-the-badge" alt="QQ Bot" />

**基于 [deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) (dsh) 的 QQ Bot 插件，将 DeepSeek AI 助手接入 QQ 私聊与群聊。**

[![npm version](https://img.shields.io/npm/v/@tencent-connect/dsh-qqbot)](https://www.npmjs.com/package/@tencent-connect/dsh-qqbot)
[![License](https://img.shields.io/badge/license-MIT-green)](./LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/tencent-connect/dsh-qqbot)](https://github.com/tencent-connect/dsh-qqbot)
[![QQ Bot](https://img.shields.io/badge/QQ_Bot-API_v2-red)](https://bot.q.qq.com/wiki/)

<br/>

**[English](./README_EN.md) | 简体中文**

扫码加入 QQ 群 / 频道

<table>
<tr>
<td align="center" width="50%"><img src="./assets/docs/qqgroup.jpg" height="360" alt="QQ 群二维码" /><br /><b>QQ 开发者交流群</b><br /><sub>1群: 1032635674 · 2群: 1056948758</sub></td>
<td align="center" width="50%"><img src="./assets/docs/qqchannel.jpg" height="360" alt="QQ 频道二维码" /><br /><b>QQ 开发者社区频道</b><br /><sub>频道号: 20dnumts4z</sub></td>
</tr>
</table>

</div>

## 架构

```
QQ 用户 → QQ WebSocket → dsh-qqbot → ctx.agents → dsh agent loop → LLM
                                 ↑                           │
                                 └── session/event ──────────┘
                                       (assistant reply → QQ sendMarkdown)
```

## 安装

### 方式一：桌面版安装（推荐）

无需命令行，全程在应用内完成：

1. **安装**：左侧栏点击「插件」→「添加插件」→ 输入 `github:xt5r2vb8nm1-oss/dsh-qqbot-favorability` → 安装并立即启动

<img src="./assets/docs/install.png" alt="端内添加插件" width="560" />

2. **连接**：左下角头像 → 设置 →「QQ 机器人」→ 手机 QQ 扫码连接

<img src="./assets/docs/setting.png" alt="设置页扫码连接" width="560" />

扫码成功后凭据自动保存，后续启动无需再次扫码。

### 方式二：手动执行

```bash
# 安装到 profile
npx @deepseek-ai/dsh plugin --profile qqbot add github:xt5r2vb8nm1-oss/dsh-qqbot-favorability

# 启动
npx @deepseek-ai/dsh --profile qqbot
```

首次启动时，插件检测到凭据未配置会自动进入扫码引导：终端输出二维码 → 手机 QQ 扫码绑定 → 凭据自动保存到 profile，后续启动无需再次扫码。

无端内绑定页的环境（如纯 CLI）可设置 `QQBOT_BIND_OPEN_BROWSER=1`，额外拉起系统浏览器扫码页作为降级通道。

<img src="./assets/docs/qrcode.png" alt="二维码扫码示意图" width="280" />

> **提示**：建议升级至 `0.4.0` 以上版本扫码，支持点击链接在浏览器打开，避免部分终端二维码渲染错位的问题。

### 方式三：本地路径安装

```bash
# 构建
cd /path/to/dsh-qqbot-favorability
pnpm install && pnpm build

# 安装到 profile（本地路径）
npx @deepseek-ai/dsh plugin --profile qqbot add /path/to/dsh-qqbot-favorability

# 启动
export QQBOT_APPID="你的AppID" QQBOT_SECRET="你的AppSecret"
npx @deepseek-ai/dsh --profile qqbot
```

### 方式四：--patch 开发模式

```bash
export QQBOT_APPID="你的AppID" QQBOT_SECRET="你的AppSecret"
npx @deepseek-ai/dsh web --patch /path/to/dsh-qqbot-favorability/cordis.dev.yml
```

## 配置项

| 配置 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `appId` | string | **必填** | QQ Bot AppID（或通过 `QQBOT_APPID` 环境变量） |
| `appSecret` | string | **必填** | QQ Bot AppSecret（或通过 `QQBOT_SECRET` 环境变量） |
| `provider` | string | `deepseek-official` | LLM 提供商名称 |
| `model` | string | `deepseek-chat` | 模型名称 |
| `preset` | string | - | Agent preset id |
| `cwd` | string | `process.cwd()` | Agent 工作目录 |
| `requireMention` | boolean | `true` | 群聊是否需要 @bot 才触发 |
| `groupPrompt` | string | - | 群聊额外 system prompt |
| `directPrompt` | string | - | 私聊额外 system prompt |
| `textChunkLimit` | number | `4500` | 单条消息最大字符数 |
| `streaming` | boolean | `true` | 是否启用流式输出（群聊始终不启用） |
| `sessionIdleTimeout` | number | `1800000` | 会话闲置超时(ms)，默认 30 分钟 |
| `processingTimeoutMs` | number | `1800000` | 处理超时(ms)，超时中断当前 LLM 调用 |
| `maxQueue` | number | `20` | 并发队列最大长度 |
| `historyLimit` | number | `10` | 群历史缓冲条数 |
| `askTimeoutMs` | number | `300000` | 待答问题超时(ms)，默认 5 分钟（ask_user_question） |
| `showToolResults` | boolean | `false` | 是否展示工具调用成功结果（错误始终展示） |
| `debug` | boolean | `false` | 调试模式 |

### 访问控制（access）

| 配置 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `access.c2cMode` | `open`/`allowlist`/`disabled` | `open` | 私聊访问模式 |
| `access.c2cAllow` | string[] | `[]` | 私聊白名单（user openid） |
| `access.groupMode` | `open`/`allowlist`/`disabled` | `open` | 群聊访问模式 |
| `access.groupAllow` | string[] | `[]` | 群聊白名单（group openid） |

### 富媒体理解（media）

| 配置 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `media.enabled` | boolean | `true` | 是否启用富媒体理解（图片/视频下载 + 工具分析） |
| `media.maxMB` | number | `200` | 富媒体下载大小上限(MB) |
| `media.ttlHours` | number | `24` | 富媒体存活时长(小时)，0=永不过期 |

### 视觉理解（vision）

| 配置 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `vision.enabled` | boolean | `false` | 是否启用视觉理解（qqbot_describe_image 工具） |
| `vision.provider` | string | - | 视觉模型 provider（如 pi-ai） |
| `vision.model` | string | - | 视觉模型 id（如 qwen-vl-max） |
| `vision.maxBytes` | number | `10MB` | 图片字节上限 |
| `vision.maxTokens` | number | `1024` | 输出 token 上限 |
| `vision.timeoutMs` | number | `120000` | 视觉调用超时(ms) |

### 附件发送（sendFile）

| 配置 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `sendFile.restrictPaths` | boolean | `true` | 是否启用路径白名单（仅 media + cwd + extraRoots） |
| `sendFile.extraRoots` | string[] | `[]` | 额外允许访问的根目录 |

## 内置命令

| 命令 | 说明 |
|------|------|
| `/new`（别名 `/reset` `/clear`） | 开始新会话（清空上下文） |
| `/重置对话`（别名 `/重置`） | 重置对话：清空历史记录、**好感度一并归零**，**不删除会话**（规避删会话触发的异常） |
| `/重置好感度`（别名 `/好感度重置`） | 重置好感度：分数与轮数归零，**不影响会话历史**（同 `/preset` 走白名单） |
| `/compact` | 压缩会话历史（摘要替换旧记录，保留上下文） |
| `/model` | 查看或切换模型 |
| `/preset` | 查看或切换 agent preset（新会话生效） |
| `/stop` | 中止当前生成 |
| `/bot-ping` | 网络延迟检测（返回传输与处理耗时） |
| `/bot-version` | 查看版本信息 |
| `/bot-status` | 查看当前会话状态 |
| `/bot-help` | 查看所有指令 |

## 服务暂停（面板）

管理员在**设置面板「QQ 机器人」栏目**里随时关停消息接收，典型场景是自己调试时不让别人占用机器人。**聊天里没有任何指令能改它**，普通用户无法自行解除。

| 能力 | 说明 |
|------|------|
| 全局暂停 | 开启后所有人发消息收到 `⏸️ 服务暂停，请稍后再试`，不建会话、不进历史 |
| 放行名单 | 每行一个 openid；暂停期间仍可正常对话（留给自己和测试号） |
| 单个会话暂停 | 只停某一个会话/群，其余照常 |

优先级：**放行名单 > 全局暂停 > 单会话暂停**——名单里的人在任何暂停状态下都能用，所以「边调试边自己测」不受影响。

- 状态存 `~/.dsh-qqbot/service-pause.json`，改它**不触发 HMR 重载**、不打断进行中的会话（与改配置不同）。
- 拦截点在 `accessPolicy` 之后、`historyBuffer` 之前：命中即短路，消息不进群历史缓冲、不进并发队列、不占限流额度，也完全不会打开/锁定任何会话文件。
- 面板读写走 `/qqbot/im-qqbot/pause`（GET 回显 / POST 局部更新），只允许操作 `qqbot:${appId}:` 前缀的会话，防止误改其他 bot 实例。

## 核心模块

```
src/
├── index.ts                    # Cordis 插件入口（async apply）
├── config.ts                   # 配置 Schema
├── types.ts                    # 全局类型定义
├── setup/                      # 凭据绑定（扫码）
│   ├── index.ts                # 绑定编排（ensureCredentials）
│   ├── binding-service.ts      # 扫码状态机（宿主内唯一事实源）
│   ├── bind-routes.ts          # 端内绑定页路由（/qqbot/im-qqbot/bind）
│   ├── presenters.ts           # 呈现策略（终端/浏览器降级）
│   ├── qr-svg.ts               # 二维码 SVG 渲染（宿主侧）
│   └── persist.ts              # 凭据写入 cordis.patch.yml
├── client/                     # 浏览器半边（dsh.client Web Bundle）
│   ├── index.ts                # 侧栏 Tab 注册 + 待绑定自动引导
│   └── bind-page.ts             # 端内绑定页（二维码 + 状态轮询）
├── gateway/                    # 网关装配
│   ├── bootstrap.ts            # 启动装配（监听 session/event 等）
│   └── middleware-setup.ts     # 中间件链配置
├── transport/                  # 传输层
│   ├── inbound.ts              # QQ 入站消息 → agent.followup()
│   ├── outbound.ts             # session/event → QQ sendMarkdown
│   ├── outbound-buffer.ts      # 流式缓冲
│   ├── streaming-writer.ts     # 流式写入
│   ├── reply-target.ts         # 回复目标解析
│   ├── msgid-cache.ts          # 被动回复 msgid 缓存
│   ├── reply-limiter.ts        # 被动回复限流
│   ├── tool-presenter.ts       # 工具调用展示
│   └── chunker.ts              # Markdown 文本切分
├── session/                    # 会话管理层
│   ├── session-manager.ts      # QQ peer → Agent 映射
│   └── idle-evictor.ts         # 闲置回收
├── model/                      # 模型路由层
│   ├── model-resolver.ts       # 路由解析
│   ├── prefs-store.ts          # per-peer 偏好持久化
│   └── settings-reader.ts      # settings.yaml 只读
├── features/                   # 交互特性
│   ├── question-channel.ts     # ask_user_question 问答通道
│   ├── approval-channel.ts     # approval 审批确认通道
│   └── answer-parser.ts        # 答案解析
├── media/                      # 多媒体
│   ├── vision-tool.ts          # 图片视觉理解
│   ├── send-file-tool.ts       # 发送本地文件
│   └── media-cleaner.ts        # 媒体 TTL 清理
├── middleware/                 # 中间件
│   ├── question-answer.ts      # 问答答案处理
│   └── attachment.ts           # 附件处理
├── shared/                     # 共享工具
│   ├── utils.ts                # 通用函数
│   ├── scope.ts                # scope/peer 提取
│   └── send-helper.ts          # 分块发送
└── commands/                   # 斜杠命令
```

## 会话路由

sessionKey: `qqbot:${appId}:${scope}:${peerId}`，新会话铸造 UUID 会话 id 并持久化到 `model-prefs.json`，重启后按持久化 id 恢复；0.5.x 老会话按原派生 id 沿用。

解析策略：进程内复用 → 持久化恢复 → 全新创建。

## 设计原则

- **纯 Cordis 插件** — 遵循 dsh "Plugins, not loop changes" 原则
- **声明式依赖** — `inject = ['agents']`，不直接耦合其他插件
- **会话隔离** — 每个 QQ 私聊用户/群聊各一个独立 Agent
- **Preset 支持** — 可通过 `agent-presets` 服务挂载预设（工具集、prompt 等）
- **闲置回收** — 超时自动 dispose Agent，防止内存泄漏
- **Markdown 输出** — 回复以 Markdown 格式发送，支持代码块/表格感知切分
- **图片理解** — 支持 `qqbot_describe_image` 视觉理解，可分析用户发送的图片
- **附件发送** — 支持 `qqbot_send_file` 将本地文件发送给用户（默认启用路径白名单）
- **问答互动** — 支持 `ask_user_question`，单选生成内联按钮（点一个其余变灰）、多选回复编号，逐题推进 + 问题级超时
- **操作确认** — 支持 `approval/request`，关键操作通过「允许/拒绝」按钮请求用户确认

## 本地开发

```bash
# 安装依赖
pnpm install

# 构建
pnpm build

# 开发模式（watch）
pnpm dev

# 用 --patch 方式调试
export QQBOT_APPID="xxx" QQBOT_SECRET="xxx"
npx @deepseek-ai/dsh web --patch /path/to/dsh-qqbot-favorability/cordis.dev.yml
```

## License

[MIT](./LICENSE)
