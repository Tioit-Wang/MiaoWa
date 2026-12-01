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
  src/main/ai/tools.js     作品 / 章节 / 角色 / 设定工具（绑定当前会话的书）
  src/main/ai/extensions.js  本地 skills 与用户启用的 MCP 服务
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
pnpm test               # 使用本机测试端点验证 Agent、工具和持久化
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
保留文件而非迁移 SQLite：目前读写、备份、快照和回收都是以整本书为单位；没有跨书联表查询需求。MCP 与 skills 是低频编辑的用户配置，和书稿分开，换书或切换便携书库不会丢失。

```
%APPDATA%\MiaoWa\
  settings.json          外观、模型、skills 目录和 MCP 服务定义
  secrets.json           模型 API Key（按服务商和来源隔离，本地文件，不是加密保险库）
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

每次发送对应一轮：用户消息保留已发送的章节、角色与设定标签；工具及其后的回答都在同一轮展示。成功工具只显示名称、耗时和状态，失败项可展开错误。系统提示词不包含正文、书名或编辑器快照；绑定作品的新会话在第一次请求中指定 `novel_outline` 读取详情，之后按引用 ID 获取需要的内容。

**工具清单**（主进程，直接读写当前书）：

| 类 | 工具 |
| --- | --- |
| 书架/作品 | `library_list` `library_create` `library_update` `library_delete` |
| 目录/章节 | `novel_outline` `chapter_read` `chapter_read_many` `chapter_write` `chapter_append` `chapter_create` `chapter_update` `chapter_delete` |
| 角色 | `role_list` `role_read` `role_create` `role_update` `role_state_add` `role_delete` |
| 设定 | `lore_list` `lore_read` `lore_create` `lore_update` `lore_delete` |

书、章节、角色和设定的删除需要用户在桌面确认。没有内置通用文件、终端或子代理工具。

### MCP 与 skills

**设置 → 技能**只读展示当前数据目录 `skills/` 里的技能，可打开目录但不能改路径或全局启用。旧版额外目录不再扫描，不会删除其中的文件；要继续使用的技能请放入固定目录。打开一本书，在 **设置 → 本书设置** 中启用所需技能并保存。

内置 `create-skill` 遵循标准 SKILL.md（YAML name / description、使用场景、步骤和验收示例）；启用后提供受限的 `skill_create`，只能在本地技能目录新建 Markdown，不覆盖、不执行脚本。创建的新技能仍需作者为当前作品勾选。

**调用技能**：系统提示只列出本书已启用且允许模型自行选用的技能名称和描述，任务匹配时模型可用 `skill_read` 按名称读取正文。输入框键入 `/` 选择技能，或在消息开头输入 `/skill:技能名 任务`，会显式加载已授权的说明。标记 `disable-model-invocation: true` 的技能仅可手动调用。标准技能以带 `name`、`description` 前置元数据的 `SKILL.md` 为入口，可附资源；妙蛙不提供任意文件读取或技能脚本执行。参见 [Anthropic skill-creator](https://github.com/anthropics/skills/tree/main/skills/skill-creator) 和 [Pi Skills](https://pidocs.seepine.com/skills.html)。

**设置 → MCP 服务**提供服务列表，可新增、编辑、启停或删除。选择「本地进程」后填写命令、工作目录、逐项参数及环境变量；选择「HTTP 服务」后填写地址和请求头。表单可先应用到列表，点设置底部的「保存」才落盘，并在新会话中使用。

stdio 命令以当前用户身份运行，只启用自己信任的服务。HTTP 使用 Streamable HTTP；敏感参数请引用环境变量。更改本书技能清单后，新会话使用新权限。

### 自动保存与章节历史

正文停顿后自动保存；Agent 写入前会等待当前编辑器确认保存成功。右上角的历史图标打开只读版本对比：与上一份快照相比，新增带下划线，移除带删除线。首次保存显示初始版本。自动保存只对新增或改动的章节留版；Ctrl+S 显式保存当前章也会留版。角色和设定没有章节版本。悬停底部编辑速度可看本书累计编辑时长；停止输入 30 秒后暂停，再次输入恢复。

踩过的两个坑，写在 `provider.js` 注释里，免得下次再踩：

1. `ProviderAuth.apiKey` 不是裸字符串，要 `{ name, resolve() }`；
   而且 `resolve()` 的返回值会被直接当作 `resolution`，再取 `.auth`，
   所以必须返回 `{ auth: { apiKey } }`。
2. 传给 `stream*` 的 model 必须是从 registry `getModel()` 取回的实例，
   手搓的普通对象会在 provider 表里查不到。

## 设置与引导

- **外观**：明亮 / 米黄 / 暗色 / 跟随系统和强调色作用于整个界面；正文字号与行距只影响编辑区。这四项在设置中即时生效并自动保存，不随取消回滚。
- **语言**：简体中文 / English，缺失的键回退中文。
- **模型**：填写接口根地址、API Key 和协议（OpenAI Chat Completions、OpenAI Responses 或 Anthropic Messages）。自动获取服务商模型列表，也可手动刷新或直接填模型 ID；“测试连接”会发一条实际请求。
- **多模型**：服务商的连接配置和已选模型清单分开保存。可以添加多个同类服务，在同一服务下添加多款模型并设置别名。输入框仅列出启用服务的已选模型；按服务商和模型 ID 切换，下一轮生效、保留历史。
- **自动模型参数**：按字段优先采用网关报告的上下文/最大输出；缺失时依次使用 models.dev 精确模型记录、内置 pi-sdk 目录、标明来源的默认值。目录参考不保证中转网关开放同等额度。模型目录请求不带凭据，本地 `model-metadata.json` 缓存不含 API Key。单次输出预算独立设置，不等于模型最大输出。
- **AIMOM 示例**：自定义 → `https://platform.aimom.net/v1` → Chat Completions → `gpt-6.1-terra`；思考档“关”对应此模型的 `reasoning_effort: none`。
- **网络**：跟随系统 / 直连 / 手动代理（http、socks5），**测试代理**真发请求。
- **数据迁移**：从书架或设置打开，可将书库导出为 ZIP，或勾选同时导出可移植配置。只能导入同版本或更低版本导出的受支持备份，目标必须是干净书库。书本新增，包内配置覆盖对应项目。ZIP 未加密、包含历史和回收站；不迁移密钥、代理、MCP 或本机技能路径。详见 [数据模型](docs/DATA-MODEL.md#书库-zip格式-v1)。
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
角色/设定数、设置面板是否可开、主题即时保存及关闭后的状态、引导是否已跳过、
AI 在缺 Key 时的报错文本、工具数量。

CI（`.github/workflows/ci.yml`）在每次推 main 跑：Rust 核心的协议自检
（真的把 `{"cmd":"ping"}` 喂给 sidecar 并验 `ok:true`）、全部 JS 的
`node --check`、以及 `index.html` 是否引用了每一份资源。

## 还没做

- 远端模型能否访问，取决于本机网络、所选协议、服务商账户和模型权限；本地回归测试不依赖远端服务。
- 快照已有核心命令，界面还没入口
- 章节拖拽重排、卷增删、导出（md/docx/txt）、回收站 UI
- 自动更新（electron-updater）、macOS / Linux 打包（各自需要对应 sidecar）
- 角色/设定自定义分类、关系图

## License

MIT
