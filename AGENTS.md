# AGENTS.md

本文件是 MiaoWa 仓库级开发代理指南。它规定协作、架构边界和验证的最低要求；产品行为以当前代码、测试和对应领域文档为准。没有必要时不要新增或复制其他入口指南；本项目不维护 `CLAUDE.md`。

## 项目结构

MiaoWa 是本地优先的 Electron + 原生前端 + Rust 书库核心应用，AI 会话使用 pi SDK。

- `src/main/`：Electron 主进程、IPC 注册、设置、AI 服务。
- `src/preload/`：渲染层可调用的受限 API。
- `src/renderer/`：HTML、CSS、前端交互。
- `crates/miaowa-core/`：Rust 书库核心及其 JSON 行进程协议。
- `tests/`：Node.js 测试及测试 fixture。
- `docs/`：数据模型与专题说明。实现行为先核对代码和测试；文档不一致时指出并酌情修正文档。

数据与执行边界：`Renderer → Preload IPC → Electron Main → Rust core / Agent SDK`。尊重每层职责；不要让 renderer 直接访问 Node、文件系统或书库存储，不要绕过 preload 增加 renderer 权限，也不要在无必要的情况下改变 IPC、持久化格式或 Rust JSON 行协议。

## 必须遵守

1. **先检查，再编辑。** 查看 `git status --short --branch`、当前 branch 和 worktree；确认任务分支及相关目录规则。阅读目标实现、调用方、测试和相关文档。保留已有的已暂存、未暂存和未跟踪改动。
2. **每项开发任务使用自己的 worktree。** 不在共享主 checkout 或 `main` 上开发；从最新 `origin/main` 为当前任务创建独立短期分支和 worktree。不要借用、修改或删除别的任务的分支或 worktree。即使文档任务也使用 worktree。
3. **保持任务范围小。** 先验证问题和预期行为，只改完成任务需要的内容；避免顺手重构、改变默认值、破坏旧数据、放宽权限或改变公开 IPC 契约。架构或持久化语义需变更时，先向用户说明影响，按请求补充迁移或决策文档。
4. **安全处理数据与日志。** 不要在源代码、提交、测试输出或日志中暴露密钥、认证头、完整用户提示、作品正文、工具参数或其他凭据。写入错误路径前做校验；不要把有副作用的 agent 操作自动重放当作通用重试策略。
5. **验证并如实报告。** 按改动影响选择测试；不得隐藏或弱化失败。说明实际执行的命令、通过/失败/跳过的结果及原因；未执行的检查不能说成通过。除非用户明确授权，不要提交、合并或推送。

## worktree 与依赖/构建资源复用

目标是让新 worktree 不必重复下载依赖或无条件运行 `pnpm install`，同时避免依赖树被其他任务意外改写。

### pnpm / Node.js

- 本仓库提交了 `pnpm-lock.yaml`，但当前 `package.json` 未声明 `packageManager`；先用 `node --version`、`pnpm --version` 和 `pnpm store path` 检查环境及缓存，不要把其他 checkout 的 pnpm 版本误当成仓库要求。Node.js 最低版本见 `package.json` 的 `engines`。
- pnpm 的内容寻址 store 可由本机所有 worktree 共享。先查看 `pnpm store path`；缓存已命中时用离线安装，不要为了每个 worktree 重复联网下载。
- 创建 worktree 后先比较它与所选依赖源的 `package.json`、`pnpm-lock.yaml`（以及 Node/pnpm 版本）。如果清单及 lockfile 完全一致，并确认该安装使用相同操作系统、架构、Node ABI 和 pnpm linker，可将现有 `node_modules` 目录联接到新 worktree，而不是重新安装。例如 PowerShell：

  ```powershell
  if ((git diff --quiet <依赖源分支> HEAD -- package.json pnpm-lock.yaml) -and
      (Test-Path <依赖源 worktree>\node_modules) -and
      -not (Test-Path node_modules)) {
    New-Item -ItemType Junction -Path node_modules `
      -Target (Resolve-Path <依赖源 worktree>\node_modules).Path
  }
  ```

  这只在依赖树可复用时成立；pnpm 的虚拟 store 可能记录原 worktree 的绝对路径，因此联接前须确认模块能解析。不要假定不同平台或不同 pnpm 配置可互换。
- **联接的 `node_modules` 是同一份可变目录。** 当它与另一 worktree 共用时，禁止在任一方运行会更改依赖树的 `pnpm install`、`pnpm add/remove/update` 或删除 `node_modules`。若任务改了 manifest/lockfile，或验证发现依赖解析不正确，移除的只能是本 worktree 自己的 junction，再在新 worktree 建立独立 `node_modules`：

  ```powershell
  pnpm install --offline --frozen-lockfile
  ```

  `--offline` 应复用本机 pnpm store，仍缺包时如实报告缺项；不得去掉 `--frozen-lockfile` 来静默改锁文件。确有授权的依赖变更时，先在隔离 worktree 修改 manifest/lockfile，再对该 worktree 单独离线安装和验证。
- 不确定两个 worktree 能否共用安装目录时，采用独立 `node_modules` + 共享 pnpm store；不要使用硬拷贝或把不同锁文件的依赖目录强行联接。

### Rust / Electron / 其他缓存

- Cargo 的 registry、git 下载缓存可以跨 worktree 复用。优先在目标 worktree 运行 `cargo ... --offline`；同样遵守锁文件。
- Cargo `target` 是**可变构建产物**，默认保留在各 worktree 自己的 `crates/miaowa-core/target/`。只有确认 Cargo/rustc 版本、target、features 与 profile 兼容，且不会并发访问时，才显式复用共享 `CARGO_TARGET_DIR`；不能因“都是本仓库”就让并行构建互相覆盖。
- Electron 二进制等包管理器下载内容优先由共享 pnpm store 复用。不要在隔离任务中清空全局缓存。
- 删除 worktree 时只删除任务自己创建的 worktree 和其独立生成物。确认 junction 指向后再清理：删除 worktree 的 junction 不等于拥有被联接的依赖目录，绝不能清理依赖源 worktree 的 `node_modules`。

## 测试与检查

检查命令以当前 `package.json`、Cargo 配置和测试代码为准。该仓库当前可用的基础验证包括：

```powershell
node --test tests/*.test.mjs
node --check <修改过的 .js 文件>
cargo build --locked --offline --manifest-path crates/miaowa-core/Cargo.toml
```

- 主要是文档的改动：检查 Markdown、`git diff --check`，无需为文档变更伪称运行程序测试。
- JS 主进程、AI runtime 或 renderer 改动：至少运行相关测试；风险合适时运行全部 Node 测试。
- Rust 核心或 Rust 协议改动：运行格式和相关 Rust 测试，并在测试需要真实核心二进制时先构建。先查看测试是否会自动跳过缺失的二进制。
- Electron GUI/smoke 测试需要可用的 Electron 二进制与桌面环境；环境缺失时记为未运行并解释，不要为通过而擅自联网或改动依赖。
- 有针对性地运行检查即可；报告命令、测试数、跳过项和环境限制。

## 完成交付

工作结束时简要说明改动、验证结果和剩余风险。检查自己的 diff 与 `git status`，确认没有把其他任务文件纳入改动。只有收到明确要求时才 commit、合并或 push；在完成任何此类操作前再次检查目标分支和远端状态。