#!/usr/bin/env node
/* ============================================================
   测试用 stdio MCP 服务：真的起一个子进程，按行读写 JSON-RPC。
   用 node 跑（command = process.execPath），不依赖任何外部包。
   ============================================================ */
import { createMcpHandler } from './mcp-handler.mjs';

const handle = createMcpHandler();

let buffered = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffered += chunk;
  let index;
  while ((index = buffered.indexOf('\n')) >= 0) {
    const line = buffered.slice(0, index).trim();
    buffered = buffered.slice(index + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    const reply = handle(message, {});
    if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
  }
});
process.stdin.on('end', () => process.exit(0));
