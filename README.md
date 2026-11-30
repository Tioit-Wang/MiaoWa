# 妙蛙写作 MiaoWa

> 本地优先的小说工作台。稿子存在你自己的机器上，一个 JSON 一本书。

当前版本 **0.1.0**。Electron + Rust 核心 + pi-sdk 驱动 AI。

## 架构

```
渲染层（原生 HTML/CSS/JS）
  src/renderer/          settings.js · onboarding.js · ai-panel.js · i18n.js
        │  contextBridge（只暴露窄接口，contextIsolation 全开）
        ▼
Electron 主进程
  src/main/index.js      窗口 / IPC / 设置 / AI 会话编排
  src/main/settings.js   settings.json + secrets.json（Key 不进设置文件）
  src/main/net.js        代理：走 Electron session，带探活与超时
  src/main/ai/provider.js  provider 配置 → pi-ai 的 Models 集合
  src/main/ai/tools.js     17 个小说工具（章节 / 角色 / 设定 CRUD）
  src/main/ai/service.js   pi-agent-core 的 Agent，事件推给渲染层
        │  stdin/stdout 逐行 JSON
        ▼
Rust 核心  crates/miaowa-core
      原子写（tmp→rename）、字数、路径校验、快照、软删除
```

几个刻意的选择：

- **Rust 只负责数据事实**。渲染层碰不到文件系统，所有写入都过核心。
- **AI 在主进程跑**。Key 不出主进程，工具直接读写稿子。
- **一个会话一条流**。用户消息进来，Agent 决定调哪些工具，流式事件直接推给 UI。

## 开发

```powershell
pnpm install
pnpm run build:core     # 编译 Rust 核心
pnpm start              # 启动
pnpm run smoke          # 自检：读回真实状态后自动退出
```

打包：

```powershell
pnpm run dist           # → release/MiaoWa-Setup-*.exe 与 MiaoWa-*-x64.zip
```

`electron-builder.yml` 把 `miaowa-core.exe` 作为 `extraResources` 放进
`resources/bin/`，主进程的 `resolveCoreBin()` 在打包态就从那里找。

## 数据

完整字段、枚举与不变量见 **[docs/DATA-MODEL.md](docs/DATA-MODEL.md)**。
一句话概括：一个 JSON 文件 = 一本完整的书，正文是 HTML 片段。

```
%APPDATA%\MiaoWa\
  settings.json          主题 / 语言 / 模型配置（不含 Key）
  secrets.json           API Key，按服务商分开存
  workspace\
    books\<id>.json      整本书：chapters + roles + lore
    snapshots\<id>\*.json
    trash\
```

```json
{
  "id": "b-demo-1", "title": "长夜渡", "genre": "悬疑 · 志怪", "status": "连载中",
  "chapters": [{ "id": "c-1", "vol": "卷一 · 空山", "title": "第一章 雨夜来客",
                 "state": "final", "content": "<p>…</p>", "words": 183 }],
  "roles": [{ "id": "r-1", "name": "沈砚", "sub": "捕头", "main": true,
              "intro": "…", "personality": "…",
              "states": [{ "cat": "位置", "ch": "第一章 雨夜来客", "text": "抵达长夜渡镇口" }] }],
  "lore": [{ "id": "l-1", "name": "长夜渡", "cat": "地址", "desc": "…", "aliases": ["渡口"] }]
}
```

固定在 Rust 核心里的不变量（每次写入都执行，客户端传的参数不作数）：

- `words` 由 `content` 去掉标签与空白后重算
- `state` 只允许 `draft / revise / final`，非法归为 `draft`
- `vol` 为空则继承上一章，再空补 `卷一`
- `id` 缺了才补，有了**永不改写**
- 写入原子：`<name>.json.tmp` → rename

演示数据：

```powershell
node scripts/seed-demo.mjs --force    # 种一本《长夜渡》（5 章 / 3 角色 / 10 设定）
```

便携模式：`pnpm start -- --data-dir=D:\稿子\妙蛙`。

## AI

模型走 [pi-sdk](https://github.com/earendil-works/pi)（`@earendil-works/pi-ai`
+ `pi-agent-core`），接法与 PI-Desktop 一致：把一行 provider 配置组装成
`Models` 集合，再交给 Agent。

**工具清单**（主进程，直接读写当前书）：

| 类 | 工具 |
| --- | --- |
| 目录/章节 | `novel_outline` `chapter_read` `chapter_read_many` `chapter_write` `chapter_append` `chapter_create` `chapter_update` `chapter_delete` |
| 角色 | `role_list` `role_read` `role_create` `role_update` `role_state_add` `role_delete` |
| 设定 | `lore_list` `lore_create` `lore_update` `lore_delete` |

没做的（明确不做）：工具调用审批、权限弹层、子代理、多模型路由。

踩过的两个坑，写在 `provider.js` 注释里，免得下次再踩：

1. `ProviderAuth.apiKey` 不是裸字符串，要 `{ name, resolve() }`；
   而且 `resolve()` 的返回值会被直接当作 `resolution`，再取 `.auth`，
   所以必须返回 `{ auth: { apiKey } }`。
2. 传给 `stream*` 的 model 必须是从 registry `getModel()` 取回的实例，
   手搓的普通对象会在 provider 表里查不到。

## 设置与引导

- **外观**：明亮 / 米黄 / 暗色 / 跟随系统，强调色、字号、行距，改动即时预览、取消即回滚。
- **语言**：简体中文 / English，缺失的键回退中文。
- **模型**：服务商预设（DeepSeek / OpenAI / Anthropic / 自定义）、Base URL、
  模型 ID、发散度、单次上限、思考档位、**测试连接**（真发一条最短请求）。
- **网络**：跟随系统 / 直连 / 手动代理（http、socks5），**测试代理**真发请求。
- **关于**：版本、运行时、数据目录、仓库地址。

入口在标题栏 home 那一栏（齿轮，或 `Ctrl+,`）。

**首次启动**弹三步引导：主题 → 语言 → 模型。复用设置面板的同一套控件，
可以跳过；没配模型时写作与资料管理一切照常。

## 发版

两条通道，靠 tag 名区分（含 `-` 即开发版）：

```powershell
node scripts/release.mjs 0.2.0 --tag --push          # 正式版
node scripts/release.mjs 0.2.0-beta.1 --tag --push   # 开发版
```

脚本会改 `package.json`、同步 `crates/miaowa-core/Cargo.toml`、提交、打 tag、推送。
流水线随后构建 Windows x64 的 NSIS 安装包与免安装 ZIP。

- 正式版：普通 Release，标为 latest
- 开发版：prerelease，不抢 latest

手动跑流水线默认 `dry_run=true`，只构建不发布。
`pnpm run release` 是不带参数的同一脚本，会打印当前版本与下一步。

## 验证

```powershell
pnpm run smoke
```

会读回真实状态并打印一行 JSON：书架卡片数、打开的书与章节、正文字数、
角色/设定数、设置面板是否可开、主题即时预览与回滚、引导是否已跳过、
AI 在缺 Key 时的报错文本、工具数量。

CI（`.github/workflows/ci.yml`）在每次推 main 跑：Rust 核心的协议自检
（真的把 `{"cmd":"ping"}` 喂给 sidecar 并验 `ok:true`）、全部 JS 的
`node --check`、以及 `index.html` 是否引用了每一份资源。

## 还没做

- AI 只验证到「链路通、错误可读」，没有真实模型 Key 的端到端跑通记录
- 快照已有核心命令，界面还没入口
- 章节拖拽重排、卷增删、导出（md/docx/txt）、回收站 UI
- 自动更新（electron-updater）、macOS / Linux 打包（各自需要对应 sidecar）
- 角色/设定自定义分类、关系图

## License

MIT
