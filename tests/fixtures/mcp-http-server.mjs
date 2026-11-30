/* ============================================================
   测试用 Streamable HTTP MCP 服务：真的开一个本地 HTTP 服务，
   处理 POST 上的 JSON-RPC，用 application/json 直接回包。
   ============================================================ */
import http from 'node:http';
import { createMcpHandler } from './mcp-handler.mjs';

/**
 * @param {{token?: string}} [options] token 存在时校验 Authorization: Bearer <token>
 * @returns {Promise<{url: string, close: () => Promise<void>, seen: {authorizations: string[]}}>}
 */
export function startHttpMcpServer(options = {}) {
  const handle = createMcpHandler();
  const seen = { authorizations: [] };

  const server = http.createServer((req, res) => {
    const authorization = req.headers.authorization ?? '';
    seen.authorizations.push(authorization);

    // 服务端到客户端的 GET 流：明确不支持，客户端会安静跳过
    if (req.method === 'GET') {
      res.writeHead(405, { allow: 'POST, DELETE' }).end();
      return;
    }
    if (req.method === 'DELETE') {
      res.writeHead(200).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST, DELETE' }).end();
      return;
    }
    if (options.token && authorization !== `Bearer ${options.token}`) {
      res.writeHead(401, { 'www-authenticate': 'Bearer' }).end('unauthorized');
      return;
    }

    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      let message;
      try {
        message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        res.writeHead(400).end('bad json');
        return;
      }
      const reply = handle(message, { authorization });
      if (!reply) {
        // 通知按 Streamable HTTP 约定回 202，无正文
        res.writeHead(202).end();
        return;
      }
      const body = JSON.stringify(reply);
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }).end(body);
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}/mcp`,
        seen,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}
