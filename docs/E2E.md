# 真实桌面 E2E（Windows）

## 准备与运行

在可启动可见窗口的 **Windows 交互式会话**，使用 Node.js **v24**、已安装的仓库 Electron 和标准 **release** Rust 侧车：

```powershell
pnpm install
pnpm run build:core
pnpm test:e2e
```

- `pnpm test` 仍只跑原有快线；桌面 E2E 独立执行，不替代已有回归，也不自动加入 CI。
- 默认串行枚举 **32 项**（Studio 8、Data 15、AI 9；P0 24、P1 8）。逐项输出 ID、优先级和 `PASS` / `FAIL` / `BLOCK_ENV`。所有选中项目必须通过才退出 0；失败、未交付、缺少环境或中断均不算通过。定向运行不代表默认门禁通过。
- 仅使用项目安装的 Electron 与 `crates/miaowa-core/target/release/miaowa-core.exe`。如果正式开发入口会优先挑较新的 debug，先刷新标准 release，不用替身或 debug 凑通过。

```powershell
pnpm test:e2e --list
pnpm test:e2e --suite data
pnpm test:e2e --case E2E-DATA-04 --keep
pnpm test:e2e --case 'E2E-ST-01,E2E-AI-04'
pnpm test:e2e --priority P0
```

`--suite` / `--case` / `--priority` 接受重复参数或逗号分隔，多个维度取交集；也可用 `--case=E2E-DATA-04`。`--list` 仅枚举，不启动应用或声明运行成功。

## 隔离、证据和退出

- 每次运行用 `PI_SCRATCH_DIR`（未设置时用系统临时目录）创建全新的 `miaowa-e2e-*`；每个 case 有独立 library/profile/HOME/SDK/temp，合成配置不继承模型密钥、代理、调试注入。多阶段用例只共享本 case 的临时数据，每段以新 Electron/Rust 进程启动。不会挂接或关闭正在运行的用户窗口。
- 用例先写合成数据，再通过 `h.launch()` 导入正式 Electron main；窗口、preload、CSP、IPC、Rust 侧车均为产品实现。日志包含正式 renderer URL、preload 路径、`miaowa.info()`、Rust ping、Electron/Rust PID 与隔离目录；runner 记录 release SHA-256。CDP 走本窗口的 `webContents.debugger`，不开放调试端口。
- 测试只使用合成 Agent 服务 `127.0.0.1` 临时端口。驱动阻止 Chromium 会话与 Node Fetch 的非 loopback HTTP(S) 请求并禁用代理/后台请求；这是测试网络隔离，不是针对任意测试代码的操作系统沙箱。不要把用户密钥、真实 MCP、外部链接/命令或日常配置写进夹具。
- 每阶段需完成正式窗口/侧车核验并正常退出，冷启动预算 180 秒、核验后 UI 阶段预算 90 秒，各步另有限时。超时/中断时只尝试清理能证明归属的本次 PID 子树，不以进程名扫机器。不会重试覆盖首轮结果。
- 每次写出 `run.json`（包括各行与阶段结果）。失败会保留对应 case 的私有书库及 `artifacts/phase-N/`：`stdout.log` / `stderr.log`、`process.json`、阶段结果/监督信息；可采集时附正式窗口截图、简化 UI 文本、renderer 和网络诊断。启动前或原生对话框阻塞时截图可能不可得。通过的 case 默认删除临时目录，`--keep` 可保留全部证据。不要把失败产物当成用户库或发布产物；完成分析后可手动删除本次临时根。
- 原生恢复在交互桌面限时查找**测试 Electron PID、标题、目标版本、唯一按钮**匹配的真实对话框，调用 UI Automation（必要时只向已验证的 HWND 按钮发定向 Win32 消息）。不使用假 IPC、全局 SendKeys 或坐标点击其他窗口。非 Windows、缺少 release、无法核验 Windows 进程等记 `BLOCK_ENV`；原生用例可能需要有交互桌面的独立 Windows runner。不要假定 headless CI 或并发使用同一桌面可覆盖原生手势；当前说明不宣称验证 macOS/Linux、安装包或像素级视觉。

## 套件接口

`tests/e2e/{studio,data,ai}.cjs` 导出 `module.exports.cases = { 'E2E-XX-01': { priority: 'P0', phases: [async h => { /* ... */ }] } }`。模块顶层可由普通 Node 加载，不启动 Electron、写夹具、打开监听或访问用户资源；准备操作放在阶段函数内。跨重启只共享本用例临时根，不依赖其他用例。每阶段：

- `h.paths` 提供 `root`、`dataDir`、`profile`、`artifactDir`；`h.phase` 从 1 开始。仅向隔离书库/版本/profile 写启动前合成夹具，运行中观察真实磁盘；可把断言证据写到 artifacts。
- `await h.launch()` 一次，返回正式 `BrowserWindow`，亦可用 `h.win`；`h.pid` / `h.corePid` 提供进程身份。默认由驱动正常退出，也可 `await h.close()` 触发正式的关闭和保存。
- `h.eval(fn, ...args)` 序列化函数和参数，用于 DOM/几何观察、正式只读 IPC、明确的拒绝探针，或受控时钟/编辑选区设置。不能替换产品对象、改 DOM 模拟编辑结果、伪造 IPC 成功。用 `h.click(selector, index = 0)`、`h.key(key, modifiers = 0)`（Ctrl=2、Shift=8）、`h.text(text)`、`h.wheel(x,y,dx,dy)`、`h.cdp(method, params)` 驱动真实交互。
- `h.until(label, probe, timeoutMs = 8000)` 等待真值并返回结果；probe 抛错直接失败。`h.log(label,value)` 记录合成证据，`h.block(reason)` 只用于明确环境缺失。固定延时 `h.delay(ms)` 仅辅助，不应取代状态/落盘断言。
- 恢复确认：`await Promise.all([h.confirmRestore(version, true), h.click(selector)])`；取消传 `false`。同时验证弹框后的 UI 和真实磁盘状态，确认返回仅证明尝试调用原生按钮。
