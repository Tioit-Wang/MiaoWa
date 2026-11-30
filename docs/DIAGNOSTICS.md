# Agent 回复断流排查

主进程默认写入 Electron `userData/logs/runtime.jsonl`（Windows 默认 `%APPDATA%\MiaoWa\logs`）。每行一个 JSON 对象，时间为 UTC。文件到 2 MiB 时轮转为 `runtime.jsonl.1`，只保留上一份。日志不含 API Key、URL、代理地址、消息、思考文本、书稿、工具参数或结果。工具名称、时间和使用模式仍属于本地运行信息，分享前请检查。日志写入失败不会阻止写作。

## 如何定位一次失败

1. 记下发生时间，在当前及上一份日志找到对应的 `agent.send`，按 `runId` 筛选。`sessionId` 关联多轮对话，`request` 区分同轮内的模型调用（例如工具执行后会再次请求）。`elapsedMs` 从本轮发送开始计算。
2. `model.request` → `model.fetch.error`，阶段为 `before-headers`：主进程还没取得响应对象，并不意味着请求一定没到服务端。`model.headers` 有 401、403 或 429 则先检查凭据、权限或限流；状态 200 只表示收到了响应头。
3. `model.headers` → `model.end` 带错误、没有 `model.first_delta`：已取得响应，但 SDK 尚未产出文本、思考或工具增量；对照 HTTP 状态和 `sse` 检查网关响应。`model.first_delta` → `model.end` 带错误、阶段为 `streaming`：已经收到可解析内容，故障在后续读取或处理阶段。`OTHER` 表示 SDK 未提供可识别的底层码，不要据此推断 HTTP/2。先排除 `agent.abort.request`、会话释放或应用退出。
4. 查看同轮 `tool_execution_end` 确认是否已有写入；不要盲目重新发送整轮。`agent.idle` 表示本轮释放，并不表示成功。`core.reply` 是独立的书库侧车调用，记录命令、是否成功和耗时，不记录参数。

## 为什么探活成功，长回复仍可能中断？

应用通过 Electron `session.defaultSession.fetch` 将 SDK 流量交给 Chromium 网络栈；渲染层的 IPC 只是转发事件。`net::ERR_HTTP2_PROTOCOL_ERROR` 是 Chromium 报告的 HTTP/2 传输错误，不是 HTTP 状态码，也不等于模型拒答。HTTP/2 承载的是字节流，SSE 是上层事件格式；不能仅凭一条错误判断是哪一跳，或认定是 SSE 解码错误。代理探活只发 HEAD，模型探活在首个文本增量后主动结束，均未验证整段长流。

保持同一服务商、模型和无副作用的测试问题，比较短/长回复，以及允许情况下的系统代理、手动代理和直连；若使用网关，再与官方端点对照（只用各端点自己的凭据）。只在代理路径出现指向该路径；固定时长后发生则优先对照网关/CDN 的流超时、重置及上下游关闭记录。结合 UTC 时间、每次请求的耗时及上游 HTTP/2 错误码确认。对照实验是线索，不是责任归属；不默认禁用 HTTP/2、绕过代理或重放工具操作。
