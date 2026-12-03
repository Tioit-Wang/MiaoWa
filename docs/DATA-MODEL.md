# 数据模型

妙蛙写作的数据模型只有一件事要保证：**一个 JSON 文件就是一本完整的书**，
读它不需要别的文件、不需要数据库、不需要联网。

- 位置：`<数据目录>/books/<bookId>.json`
- 格式：UTF-8 JSON，2 空格缩进（便于 git diff 与人工查看）
- 编码：所有字符串都是纯文本；**正文是 HTML 片段**，不是 Markdown

数据目录默认 `%APPDATA%\MiaoWa\workspace`，可用 `--data-dir` 覆盖。

---

## 顶层结构

```jsonc
{
  "id": "b-demo-1",            // 必填，稳定不变，同时是文件名
  "title": "长夜渡",            // 必填
  "genre": "悬疑 · 志怪",       // 可选，书架封面副标题
  "status": "连载中",           // 可选，见「书名状态」
  "place": "卷一 · 空山",       // 可选，书架「继续写」提示
  "color": "#2F4356",          // 可选，封面底色，HEX
  "summary": "……",             // 可选，一句话简介（AI 与书架可用）
  "createdAt": "2025-11-01T08:00:00Z",   // ISO8601 UTC
  "updatedAt": "2025-11-30T07:00:00Z",   // ISO8601 UTC，每次写入刷新
  "dailyWordGoal": 0,                    // 整数 0–1000000，0 表示不启用
  "chapters": [ /* 章节，见下 */ ],
  "roles":    [ /* 角色，见下 */ ],
  "lore":     [ /* 设定，见下 */ ]
}
```

### 书名状态 `status`

固定三个值，渲染层按此切换书架筛选：

| 值 | 含义 |
| --- | --- |
| `构思中` | 还没正式开写 |
| `连载中` | 正在写 |
| `已完成` | 全书完结 |

未知值不报错，按 `构思中` 处理。

---

## 章节 `chapters[]`

章节是**有序数组**，数组顺序即目录顺序。没有独立的「卷」对象。

```jsonc
{
  "id": "c-1",                       // 必填，书内唯一
  "vol": "卷一 · 空山",               // 必填，卷名；相同 vol 连续出现即归为一卷
  "title": "第一章 雨夜来客",          // 必填
  "state": "draft",                  // draft | final | published
  "content": "<p>……</p>",            // HTML 片段，可为空串
  "words": 169,                      // 由核心按 content 重新计算，不信任客户端
  "synopsis": "一句话概要",            // 可选，目录与 AI 摘要用
  "createdAt": "…",                  // 可选
  "updatedAt": "…"                   // 可选
}
```

### 章节状态 `state`

| 值 | 显示 | 含义 |
| --- | --- | --- |
| `draft` | 草稿 | 默认值 |
| `final` | 定稿 | 仍可编辑 |
| `published` | 发布 | 锁定正文、标题、概要与所属卷；同卷排序不受影响 |

旧 `revise` 和未知值按 `draft` 处理，旧 `final` 仍为定稿，不会变成发布。作者用 `set_chapter_state` 单独切换状态；普通保存和 Agent 工具不能变更既有章节状态。新章节从草稿开始（首写导入/种子可保留定稿），普通写入不能直接创建发布章。发布期间不能编辑、覆盖、追加或恢复正文。

### 为什么「卷」不是独立对象

渲染层（`renderNav` / `renderChapBubble`）用「相邻 `vol` 相同的章节归为一卷」来分组，
`tools.js` 的 `chapter_create` 也是继承上一章的卷名。把卷做成独立对象需要重写这三处、
并在删光某卷章节时处理空卷，收益只是「卷可以没有章节」——本轮不做。

**约定**：同一卷的章节在数组中必须相邻。核心不强制排序，但会把 `vol` 规整为非空字符串。

### `content` 的约定

- 是 HTML 片段，允许 `p / br / strong / em / code / ul / li / h3`
- 以 `<p>` 分段；空正文存空串，不存 `<p><br></p>`
- `words` 由核心用 `content` 去掉标签与空白后重新计数，前端传什么都覆盖

---

## 角色 `roles[]`

```jsonc
{
  "id": "r-1",                  // 必填，书内唯一
  "name": "沈砚",                // 必填
  "sub": "捕头",                 // 可选，身份 / 称谓
  "main": true,                 // 可选，是否主角；缺省 false
  "intro": "……",                // 可选，简介（非必填，按产品约定）
  "personality": "……",          // 可选，性格 / 说话方式（非必填）
  "states": [ /* 近况，见下 */ ]
}
```

### 角色近况 `states[]`

按时间累积的**追加式**列表，不覆盖旧值——这是本产品的核心设定，
「角色在每一章里变成了什么样」要能回看。

```jsonc
{
  "cat": "位置",               // 必填，见下表
  "ch": "第一章 雨夜来客",      // 可选，关联章节标题（不是 id，便于人读）
  "text": "蹲在井沿",           // 必填，一句话
  "at": "2025-11-02T09:00:00Z" // 可选，写入时间
}
```

### 近况分类 `cat`

只允许这五个值（`ROLE_STATE_CATS`），刻意收窄：

| 值 | 说明 |
| --- | --- |
| `年龄` | 年龄变化、时间跨度 |
| `位置` | 身处何地 |
| `装备` | 携带 / 持有之物 |
| `秘密` | 别人不知道的事 |
| `关系` | 与其他人的关系变化 |

**「在精不在多」**：一条只写一个事实，一句话，不要整段重写角色小传。
未知分类不报错，保留原值但渲染时不带分类色标。

---

## 设定 `lore[]`

```jsonc
{
  "id": "l-1",                 // 必填，书内唯一
  "name": "井底的水",           // 必填
  "cat": "地址",               // 可选，见下表
  "desc": "……",               // 必填，描述
  "aliases": ["井下", "咸水"]   // 可选，别名，便于 AI 匹配
}
```

### 设定分类 `cat`

预置五类（`LORE_CATS`），也接受自定义字符串：

| 值 | 说明 |
| --- | --- |
| `地址` | 地点、建筑、地理 |
| `物品` | 器物、信物、道具 |
| `规则` | 世界的运行规则、禁忌、习俗 |
| `组织` | 门派、官府、家族 |
| `事件` | 已发生或将要发生的事 |

---

## 不变量（核心负责保证）

核心在**每次写入**时执行 `norm_book`，所以磁盘上永远是规整的：

1. `chapters / roles / lore` 一定是数组，缺省补 `[]`
2. 每个章节的 `words` 由 `content` 重新计算，客户端传的值被覆盖
3. `vol` 为空时补上一章的 `vol`，再空就补 `卷一`
4. `state` 非法时归为 `draft`
5. `id` 只在缺失时补，已存在则**永不改写**（外部引用靠它）
6. 写入是原子的：先写 `<name>.json.tmp`，再 rename 覆盖
7. `dailyWordGoal` 必须为 0–1000000 的整数；缺失、不合法或越界时按 0 处理

## 迁移策略

- 新增字段一律**可选 + 有默认值**，老文件不用动就能读
- 删除字段前，先让读写两侧都停止依赖它一个版本
- 顶层若出现 `"schemaVersion": N`，表示做过破坏性改动；当前所有书都是隐式 v1，不带该字段

---

## 核心命令

| 命令 | 参数 | 返回 |
| --- | --- | --- |
| `ping` | — | `{version, dataDir}` |
| `list_books` | — | 元信息数组（含 `chapters/words/roles/lore` 计数），按 `updatedAt` 倒序 |
| `read_book` | `{id}` | 整本书 |
| `create_book` | `{title, genre?, status?, color?}` | 新书 |
| `write_book` | `{book, expectedRev?, chapterId?}` | 保存后返回含新 rev 的元信息；变更章节保存完整版本，指定可编辑的 chapterId 也可为未变章节留版 |
| `set_chapter_state` | `{id, chapterId, state, expectedRev}` | 仅切换状态，不写正文版本；返回含新 rev、updatedAt 的元信息 |
| `restore_chapter_version` | `{id, chapterId, version, expectedRev}` | 取历史正文并重算字数，保留当下属性；即使正文相同也追加恢复版；返回含新 rev、updatedAt 的元信息 |
| `read_daily_chapter_pairs` | `{id, from, to}` | `{rev, pairs: [{chapterId,before,after}]}`，正文为 HTML 字符串 |
| `delete_book` | `{id, expectedRev?}` | 版本校验通过后移入 trash/ |
| `list_chapter_versions` | `{id, chapterId, page?, pageSize?}` | 倒序的一页版本摘要与总数，含 `source` 和 `restoredFrom`，不含正文 |
| `read_chapter_version` | `{id, chapterId, version}` | 该版本完整章节对象 |
| `snapshot` | `{id, label?}` | 快照文件路径 |
| `list_snapshots` | `{id}` | 快照列表 |
| `read_snapshot` | `{id, file}` | 快照内容 |
| `backup_check_clean` | — | 可导入时 `{clean:true}`；已有书本数据、目录不可读或异常则报错。不能用 `list_books().length` 替代。 |

请求/响应都是一行 JSON：`{"id":1,"cmd":"read_book","args":{"id":"b-demo-1"}}`
→ `{"id":1,"ok":true,"data":{…}}`。

### 版本与每日进度

- 版本文件在 `book-versions/<id>/<chapterId>/<version>.json`，包含完整 `chapter`、UTC 秒级 `savedAt` 和 `version`。
- `source` 为 `human`（人工）、`agent`（Agent）、`restore`（恢复）或 `baseline`（首次修改旧章时补录原稿）。恢复版带 `restoredFrom`；旧版本没有来源时列表为 `null`，不推测作者。
- 书与历史按同一写入事务提交：rev 冲突不会产生版本，落书失败时回滚本次新增版本。同一数据目录的多个侧车共享写入锁。
- 每日日期边界由调用方按本地日计算，再传 UTC 秒级 ISO8601（例如 `2026-07-10T16:00:00Z`）；区间为 `[from, to)`。核心按当前已保存书的活跃章节及版本号取日内第一、最后一次真实正文保存；不是累加所有修订。少于两次或首尾 HTML 相同则不返回。
- 新版本用 `bodySaved` 区分正文写入与只改属性、建空章或补录。显式正文保存（包括恢复）也会计作一次，即使内容未变。无可信来源或缺少该标记的旧历史仍可查看或恢复，但不计进度，不用时间戳猜测是否为补录。

## 本地技能库

`<数据目录>/skills/` 是唯一的技能来源。把技能放在 `skills/<技能名>/SKILL.md`；文件使用 YAML `name`、`description` 和 Markdown 正文。扫描和读取不跟随目录或文件链接，不执行技能中的脚本。旧版 `settings.skills` 不再生效；应用不迁移、不删除其中指向的文件。

首次使用时，应用在此目录预装 `create-skill`，不覆盖已有文件。全局清单只表示「已安装」，不代表任何书启用了它。`skills/.enabled.json` 是 `{ "作品 ID": ["技能名", …] }`；只有本书明确启用且当前仍可发现的技能才可读取，无作品时不加载技能。预装和新建都不会自动添加到清单。

前端调用 `window.miaowa.projectSkills.list(null)` 无需打开作品，返回 `{directory, skills: [{name, description, disableModelInvocation?}], warnings}`；传入作品 ID 时每项另含 `enabled`。`set(bookId, names)` 仅保存该书的名单。`openDirectory()` 无参数，只能打开主进程确定的固定目录，打开失败时 Promise 拒绝。

YAML 的 `disable-model-invocation: true` 表示**仅用户可主动调用**，不是未安装或按书禁用。全局和按书列表对此类技能返回 `disableModelInvocation: true`，普通技能省略此字段。即使本书启用了它，模型的系统提示和 `skill_read` 也不包含它。若 `create-skill` 设有此标志，显式调用也只读取说明，不额外授予 `skill_create` 写入权限。

作者可以在消息开头输入 `/skill:<技能名> [需求]`，或在输入框选择技能引用。主进程按当前会话绑定的作品重新授权并读取正文，以用户消息资料注入；单项最多 64 KiB，不运行脚本。同名命令和引用只注入一次，需求及其他引用保留。正文中的命令示例不触发。未知、未启用、无作品或越界的技能会在发送给模型前被拒绝。

## 书库 ZIP（格式 v1）

导出的是当前 `--data-dir` 下的**整个书库**，不是安装包或 userData 的目录镜像。ZIP 没有加密，**也包含已删作品和已删章节的历史稿**，请勿随意分享。

| 包内文件 | 导入行为 |
| --- | --- |
| `manifest.json` | 必需；`product:"miaowa-library"`、整数 `formatVersion:1`、来源应用 `appVersion`、布尔 `includeSettings`、在架作品数 `bookCount`、`files`（每个有效载荷路径 → 原始字节 SHA-256 十六进制）。清单本身不列入 `files`。 |
| `books/<id>.json` | 保留 ID、rev、元数据、完整章节、角色近况与设定，作为新文件加入，不走 `write_book`，不生成新版本。 |
| `trash/<id>-<毫秒>.json` | 保持删除状态，不复活为在架作品。 |
| `snapshots/<id>/<毫秒>.json` | 保留 `{at,label,book}` 信封。 |
| `book-versions/<id>/<chapterId>/<version>.json` | 保留版本号（至少 8 位补零）、`savedAt`、来源/正文保存元信息及完整历史章节；当前正文无需仍含该章。 |
| `skills/.enabled.json` | 按书 ID 的启用名单。只迁移名字，目标机上已安装的同名技能可能生效；不迁移任何技能文件。 |
| `settings.json` | **仅在含配置模式存在**。覆盖外观、语言、引导状态、模型参数、服务商/模型列表与当前模型，而非向目标列表追加。其他设置保留本机值。 |

`settings.json` 是字段白名单投影，不是原文件副本。不读取/写入 `secrets.json`，不转移 API Key、环境变量、MCP 定义（含命令、headers 和 env）、代理、技能文件、缓存与聊天会话。自定义接口地址、服务商显示名、模型名仍可能敏感。含配置包只应在可信任的设备间传输。

**兼容性与目标库：** 只接受本应用格式 v1；来源应用的 SemVer（含预发布顺序）不得高于目标版本。`books`、`trash`、`snapshots`、`book-versions` 都必须为空或不存在，`skills/.enabled.json` 不得存在；损坏文件、残留目录也算非空。已有用户设置和本机技能库本身不妨碍导入。不要删除旧库来腾空：退出应用后改用新的 `--data-dir=<空目录>`，旧库保持不动。备份时不要让其他应用实例或同步程序同时写同一目录。

**安全与失败：** ZIP 路径/条目类型按白名单，拒绝路径穿越、设备名、链接、重复条目、大小写冲突；校验 CRC32、完整清单与 SHA-256、JSON、ID 引用以及书稿/快照/章节历史的 HTML。摘要用于检测损坏，**不是来源签名**。ZIP 上限 144 MiB、单文件 16 MiB、展开总量 128 MiB、最多 10,000 条。格式错误或超限整包拒绝，不静默略过某本书。导出临时文件完成才替换目标 ZIP；导入先在私有暂存目录验证，确认后再次检查空库，只排他新增数据，最后同目录 rename 发布可移植配置。提交报错时撤销本次新增项，不删除或合并原书库。多个文件的发布不是断电事务；操作时请勿强制终止应用。

### 设置页调用契约

```js
const r = await window.miaowa.backup.exportZip({includeSettings: false}); // 默认仅书本
// 或 const r = await window.miaowa.backup.importZip();
// 成功：{ok:true, bookCount, includeSettings, appVersion, formatVersion:1}
// 取消：{ok:false, canceled:true}；错误：{ok:false, error:string}
```

- 操作进行中禁用重复点击。路径、导入包模式和覆盖确认由主进程控制，前端不传路径；取消不算失败。`bookCount` 不含回收站。
- 导出前核心会等待编辑器保存；仅导出已保存配置，不会提交设置页草稿。提示未加密、含历史与回收站。
- 导入只支持空库；如有未保存的设置草稿，先提示用户保存或放弃。完整校验之后主进程显示来源版本、数量和配置覆盖提示。**成功后丢弃旧草稿、刷新书架和设置**（可直接 reload）；不要用旧草稿调用 `settings.set()`。
