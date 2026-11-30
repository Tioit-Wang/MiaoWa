# 妙蛙写作 MiaoWa

本地优先的小说工作台。**Rust 数据核心 + Electron 外壳 + v9 界面**，不连任何服务器，所有稿子落在本机文件夹里。

参考 [PI-Desktop](https://github.com/vastsa/PI-Desktop) 的「Electron 主进程 + Rust 二进制 sidecar + 行协议」结构，但把体量压到一个 v1.0 该有的样子。

## 架构

```
┌──────────────────────────── Electron 主进程 (src/main/index.js) ────────────────────────────┐
│  BrowserWindow（无边框，自绘标题栏）                                                          │
│  CoreBridge：spawn miaowa-core --data-dir=<..>，stdin/stdout 逐行 JSON，id 对账              │
└───────────────▲──────────────────────────────────────────────────────────┬──────────────────┘
                │ contextBridge (src/preload/index.cjs)                     │
                │ window.miaowa.invoke(cmd, args)                          │ JSON 行
┌───────────────┴───────────────┐                            ┌──────────────▼──────────────────┐
│ 渲染层 src/renderer/           │                            │ Rust 核心 crates/miaowa-core    │
│ index.html + styles.css        │                            │ 文件存储 / 快照 / 字数统计       │
│ app.js（v9 交互全量）           │                            └──────────────┬──────────────────┘
└────────────────────────────────┘                                           │
                                                              %APPDATA%\MiaoWa\workspace\
                                                                books/<id>.json     整本书
                                                                snapshots/<id>/*.json
                                                                trash/
```

为什么这样分：**渲染层只做界面，磁盘事实由 Rust 决定**。原子写（tmp → rename）、字数统计、路径校验、快照都在 Rust 里，渲染层拿不到也改不了文件系统，`contextIsolation` 全开。

## 目录

```
MiaoWa/
  package.json
  crates/miaowa-core/         Rust 核心（serde_json only，无 C 依赖）
    src/main.rs               命令：ping / list_books / read_book / create_book
                                    / write_book / delete_book / snapshot
                                    / list_snapshots / read_snapshot / stats
  src/main/index.js           窗口、IPC、core 进程管理
  src/preload/index.cjs       window.miaowa 桥
  src/renderer/               index.html（v9 结构）+ styles.css（v9 样式）+ app.js
```

## 开发

```bash
pnpm install          # 首次
pnpm run build:core   # 编译 Rust 核心 → crates/miaowa-core/target/release/miaowa-core.exe
pnpm start            # 启动应用
```

便携模式（数据目录跟着走）：

```bash
pnpm start -- --data-dir=D:\稿子\妙蛙
```

默认数据目录：`%APPDATA%\MiaoWa\workspace`（macOS/Linux 对应 userData 路径）。

## v1.0 已实现

- **书架**：真实书目（读 `books/*.json` 元信息）、新建作品、搜索过滤
- **写作台**：三栏（目录 / 编辑器 / AI 面板），目录可收缩、章节气泡、专注模式
- **编辑**：章节增删、正文 contenteditable、标题即章名、自动保存（防抖 650ms）、字数与编辑速度、`Ctrl+S` 立即落盘
- **角色**：两张 tab（角色信息 / 角色近况），近况按章节累积的时间线，五类分类色标
- **设定**：类别胶囊（地址/物品/规则/组织/事件）+ 名称 + 描述
- **引用**：章节行 / 角色行 / 设定行 / 页面大标题都可拖到 AI 输入框生成 chip；`@` 引用、`/` 命令
- **AI 面板**：多会话 tabs（新建 / 关闭 / 溢出「更多」）、上下文圆环、模型与权限弹层——**结构就绪，模型未接入**
- **窗口**：无边框、原生最小化/最大化/关闭

## 数据格式

```jsonc
// books/<bookId>.json
{
  "id": "b1796...", "title": "长夜渡", "genre": "悬疑 · 志怪",
  "color": "#2F4356", "status": "连载中", "place": "卷一 · 空山",
  "createdAt": "...", "updatedAt": "...",
  "chapters": [{ "id": "c1", "vol": "卷一", "title": "第一章", "state": "draft",
                 "content": "<p>正文 HTML</p>", "words": 12 }],
  "roles": [{ "id": "r1", "name": "沈砚", "sub": "主角", "intro": "", "personality": "",
              "states": [{ "cat": "年龄", "ch": "第一章", "text": "十七岁" }] }],
  "lore":  [{ "id": "l1", "name": "井底的水", "cat": "地址", "desc": "" }]
}
```

纯 JSON + 标准 HTML，任何编辑器都能打开，不怕锁死。

## 没做的（明确的下一步）

1. **AI 接线**：目前 `sendAi()` 只回本地占位文案。要接模型需要在主进程加 provider 配置 + 流式 SSE，并把「当前章 + 引用 chip + 设定卡」拼成上下文。
2. **快照 UI**：核心已支持 `snapshot` / `list_snapshots` / `read_snapshot`，界面还没有入口。
3. **章节排序 / 拖拽重排、卷管理、导出（md / docx / txt）**。
4. **打包**：还没写 electron-builder 配置，`pnpm start` 是开发态。
5. 角色与设定目前不支持自定义分类、关系图。
