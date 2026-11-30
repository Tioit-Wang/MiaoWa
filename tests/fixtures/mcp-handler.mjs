/* ============================================================
   测试用 MCP 服务端逻辑（stdio 与 HTTP fixture 共用）
   只实现握手 + 列工具 + 调工具，够真实客户端跑通即可。
   ============================================================ */

const PROTOCOL_FALLBACK = '2025-11-25';

const TOOLS = [
  {
    name: 'echo',
    description: 'Echo the given text back',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: 'text to echo' } },
      required: ['text'],
    },
  },
  {
    name: 'env_probe',
    description: 'Report whether environment variables are set',
    inputSchema: {
      type: 'object',
      properties: { names: { type: 'array', items: { type: 'string' } } },
      required: ['names'],
    },
  },
  {
    name: 'whoami',
    description: 'Report the authorization header the server received',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'big_output',
    description: 'Return text larger than the model-facing output limit',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'boom',
    description: 'Always fails',
    inputSchema: { type: 'object', properties: {} },
  },
];

function ok(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function fail(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function callTool(params, ctx) {
  const name = params?.name;
  const args = params?.arguments ?? {};
  if (name === 'echo') return { content: [{ type: 'text', text: `echo:${args.text ?? ''}` }] };
  if (name === 'env_probe') {
    const names = Array.isArray(args.names) ? args.names : [];
    const seen = {};
    for (const key of names) seen[key] = process.env[key] === undefined ? null : process.env[key];
    return { content: [{ type: 'text', text: JSON.stringify(seen) }] };
  }
  if (name === 'whoami') return { content: [{ type: 'text', text: `auth:${ctx?.authorization ?? 'none'}` }] };
  if (name === 'big_output') {
    const body = 'x'.repeat(30 * 1024);
    return { content: [{ type: 'text', text: body }] };
  }
  if (name === 'boom') return { content: [{ type: 'text', text: 'boom' }], isError: true };
  return { content: [{ type: 'text', text: `unknown tool ${name}` }], isError: true };
}

/**
 * 一条 JSON-RPC 消息 → 应答（通知返回 undefined）。
 * @param {Record<string, unknown>} message
 * @param {{authorization?: string}} [ctx]
 */
export function createMcpHandler() {
  return function handle(message, ctx) {
    const { id, method, params } = message || {};
    // 通知不回包
    if (id === undefined) return undefined;
    if (method === 'initialize') {
      return ok(id, {
        protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_FALLBACK,
        capabilities: { tools: {} },
        serverInfo: { name: 'miaowa-mcp-fixture', version: '0.0.1' },
        instructions: 'Fixture MCP server used by miaowa tests.',
      });
    }
    if (method === 'ping') return ok(id, {});
    if (method === 'tools/list') return ok(id, { tools: TOOLS });
    if (method === 'tools/call') return ok(id, callTool(params, ctx));
    if (method === 'resources/list') return ok(id, { resources: [] });
    if (method === 'resources/templates/list') return ok(id, { resourceTemplates: [] });
    return fail(id, -32601, `Method not found: ${method}`);
  };
}

export const FIXTURE_TOOL_NAMES = TOOLS.map((tool) => tool.name);
