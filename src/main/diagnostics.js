import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// Callers supply metadata only. Never serialize an SDK event, exception or request.
export function createDiagnostics(dir, maxBytes = 2 * 1024 * 1024) {
  const file = path.join(dir, 'runtime.jsonl');
  let tail = Promise.resolve(), size, pending = 0, warned = false;
  function log(event, fields = {}) {
    if (pending >= 2048) return; // Disk stalls must not stall generation or exhaust memory.
    const line = JSON.stringify({ time: new Date().toISOString(), pid: process.pid, event, ...fields }) + '\n';
    pending++;
    tail = tail.then(async () => {
      if (size === undefined) {
        await fs.mkdir(dir, { recursive: true });
        try { size = (await fs.stat(file)).size; }
        catch (e) { if (e.code !== 'ENOENT') throw e; size = 0; }
      }
      const bytes = Buffer.byteLength(line);
      if (size && size + bytes > maxBytes) {
        await fs.rename(file, file + '.1');
        size = 0;
      }
      await fs.appendFile(file, line, { mode: 0o600 });
      size += bytes;
    }).catch(() => {
      size = undefined;
      if (!warned) { warned = true; console.warn('[diagnostics] 无法写入运行日志'); }
    }).finally(() => pending--);
  }
  log.flush = () => tail;
  return log;
}

// SDKs may wrap a transport exception; only retain a known category/code.
export function errorCode(err) {
  for (let depth = 0; err && depth < 5; depth++, err = err.cause) {
    const text = typeof err === 'string' ? err : `${err.name} ${err.code} ${err.message}`;
    const match = text.match(/\b(ERR_HTTP2_PROTOCOL_ERROR|ERR_CONNECTION_RESET|ERR_TIMED_OUT|ERR_ABORTED|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|AbortError)\b/i);
    if (match) return match[1].toUpperCase();
  }
  return 'OTHER';
}

export function createRunTrace(log, sessionId, api, proxyMode) {
  const runId = randomUUID(), start = performance.now();
  let request = 0, deltas = 0, phase = 'before-request';
  function mark(event, fields = {}) {
    log(event, { sessionId, runId, request, phase, elapsedMs: Math.round(performance.now() - start), ...fields });
  }
  mark('agent.send', { api, proxyMode });
  return {
    mark,
    async fetch(impl, ...args) {
      request++; deltas = 0; phase = 'before-headers';
      mark('model.request');
      try {
        const response = await impl(...args);
        phase = 'after-headers';
        mark('model.headers', { status: response.status, sse: /^text\/event-stream\b/i.test(response.headers.get('content-type') || '') });
        return response;
      } catch (err) { mark('model.fetch.error', { code: errorCode(err) }); throw err; }
    },
    observe(e) {
      switch (e.type) {
        case 'message_update':
          if (['text_delta', 'thinking_delta', 'toolcall_delta'].includes(e.assistantMessageEvent?.type) && ++deltas === 1) {
            phase = 'streaming'; mark('model.first_delta', { kind: e.assistantMessageEvent.type });
          }
          break;
        case 'message_end':
          if (e.message?.role === 'assistant') mark('model.end', { deltas, stopReason: e.message.stopReason,
            ...(e.message.errorMessage ? { code: errorCode(e.message.errorMessage) } : {}) });
          break;
        case 'tool_execution_start': case 'tool_execution_end':
          mark(e.type, { tool: String(e.toolName).slice(0, 96), ...(e.type.endsWith('_end') ? { isError: !!e.isError, durationMs: e.durationMs } : {}) });
          break;
        case 'agent_start': case 'turn_start': case 'turn_end': case 'agent_end': case 'agent_settled':
          mark(e.type, { aborted: e.aborted, willRetry: e.willRetry });
          break;
      }
    },
  };
}
