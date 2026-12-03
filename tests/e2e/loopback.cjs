'use strict';
const assert = require('node:assert/strict');
const http = require('node:http');
const { randomUUID } = require('node:crypto');

async function startLoopback({ port = 0, key = 'miaowa-e2e-' + randomUUID() } = {}) {
  assert.match(key,/^miaowa-e2e-[a-f0-9-]+$/,'only allow fixture credentials');
  const model = 'e2e-loopback';
  const plans = new Map(), requests = [], unexpected = [], waiters = new Set();
  let serial = 0;
  function notify() { for (const check of [...waiters]) check(); }
  function wait(label, probe, timeout = 8000) {
    return new Promise((resolve, reject) => {
      const done = (fn, v) => { clearTimeout(timer); waiters.delete(check); fn(v); };
      const check = () => {
        try { const value = probe(); if (value) done(resolve, value); }
        catch (err) { done(reject, err); }
      };
      const timer = setTimeout(() => done(reject, Error('Loopback timeout: ' + label + '; ' + JSON.stringify(summary()))), timeout);
      waiters.add(check); check();
    });
  }
  function summary() {
    return { unexpected: [...unexpected], requests: requests.map(({ marker, step, id, terminal, frames, toolResults }) =>
      ({ marker, step, id, terminal, frames: [...frames], resultIds: toolResults.map(r => r.tool_call_id) })) };
  }
  const text = content => typeof content === 'string' ? content : (content || []).map(p => p.text || '').join('');
  function json(res, status, value) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); }
  function emitTool(stream, name, args, id) {
    stream.emit({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
    stream.finish('tool_calls');
  }
  function openStream(res, row) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.flushHeaders();
    const emit = (delta, finish_reason = null) => {
      assert.equal(row.terminal, null, 'response already closed');
      row.frames.push({ id: row.id, text: delta.content, tool: delta.tool_calls?.[0]?.function.name, finish_reason });
      res.write('data: ' + JSON.stringify({ id: row.id, object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
      notify();
    };
    return { row, emit, finish(reason = 'stop') {
      emit({}, reason);
      row.terminal = reason;
      res.end('data: [DONE]\n\n');
      notify();
    } };
  }
  const httpServer = http.createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, 'Bearer ' + key, 'synthetic authorization did not match');
      if (req.method === 'GET' && req.url === '/v1/models') return json(res, 200, { object: 'list', data: [{ id: model, object: 'model' }] });
      assert.equal(req.method + ' ' + req.url, 'POST /v1/chat/completions');
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 2_000_000) throw Error('request exceeded test limit');
      }
      const body = JSON.parse(raw);
      assert.equal(body.model, model);
      assert.equal(body.stream, true);
      const latest = body.messages.findLastIndex(m => m.role === 'user');
      const user = text(body.messages[latest]?.content);
      const candidates = [...plans.values()].filter(p => user.includes(p.marker));
      assert.equal(candidates.length, 1, 'expected exactly one scripted latest user marker');
      const p = candidates[0], calls = body.messages.slice(latest + 1).filter(m => m.role === 'tool');
      const mandatory = body.tool_choice?.function?.name === 'novel_outline';
      const tool = name => body.tools?.some(t => t.function?.name === name);
      const received = id => calls.find(t => t.tool_call_id === id);
      const row = { marker: p.marker, id: 'chatcmpl-e2e-' + (++serial), user, step: '', terminal: null, frames: [],
        toolResults: calls.map(t => ({ tool_call_id: t.tool_call_id, content: text(t.content) })), forced: body.tool_choice };
      requests.push(row);
      res.on('close', () => {
        if (row.terminal === null) row.terminal = 'disconnected';
        notify();
      });
      if (mandatory) {
        assert.ok(!p.outlineId && tool('novel_outline'), 'invalid or repeated mandatory outline');
        row.step = 'outline'; p.outlineId = p.id + '-outline';
        return emitTool(openStream(res, row), 'novel_outline', {}, p.outlineId);
      }
      if (p.outlineId) assert.ok(received(p.outlineId), 'mandatory outline result missing from continuation');
      if (p.operation && !p.readId) {
        assert.ok(tool('chapter_read'));
        row.step = 'read'; p.readId = p.id + '-read';
        return emitTool(openStream(res, row), 'chapter_read', { chapter: p.chapterId }, p.readId);
      }
      if (p.operation && !p.mutationId) {
        assert.ok(received(p.readId) && text(received(p.readId).content).includes(p.chapterId), 'real chapter read result missing');
        assert.ok(tool(p.operation), 'mutation tool is not registered');
        row.step = 'mutation'; p.mutationId = p.id + '-mutation';
        return emitTool(openStream(res, row), p.operation, { ...p.args, chapter: p.chapterId }, p.mutationId);
      }
      if (p.mutationId) assert.ok(received(p.mutationId), 'real mutation result missing');
      if (p.error) {
        row.step = 'error'; row.terminal = 'http-502'; notify();
        return json(res, 502, { error: { message: p.error } });
      }
      assert.ok(!p.stream, 'duplicate text response for one user turn');
      row.step = 'text'; p.stream = openStream(res, row);
      p.stream.emit({ role: 'assistant', content: p.parts[0] }); p.next = 1;
      if (!p.gated || p.parts.length === 1) p.stream.finish();
    } catch (err) {
      unexpected.push(err.code === 'ERR_ASSERTION' && err.message.includes('synthetic authorization') ? 'synthetic authorization mismatch' : err.message);
      notify();
      if (!res.headersSent) json(res, 400, { error: { message: 'unexpected E2E provider request' } });
      else res.destroy();
    }
  });
  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, '127.0.0.1', resolve);
  });
  function register(p) {
    assert.ok(typeof p.marker === 'string' && p.marker && !plans.has(p.marker));
    p.id = 'case-' + (plans.size + 1); plans.set(p.marker, p); return p;
  }
  return {
    baseUrl: 'http://127.0.0.1:' + httpServer.address().port + '/v1', key, model,
    scriptText({ marker, reply, parts }) {
      const chunks = parts ?? [reply];
      assert.ok(chunks.length && chunks.every(s => typeof s === 'string'));
      return register({ marker, parts: chunks, gated: Boolean(parts) });
    },
    scriptTool({ marker, operation, chapterId, args = {}, reply = '测试工具回合完成。' }) {
      assert.ok(['chapter_write', 'chapter_append', 'chapter_update'].includes(operation));
      assert.ok(typeof chapterId === 'string' && chapterId);
      return register({ marker, operation, chapterId, args, parts: [reply] });
    },
    scriptError({ marker, diagnostic }) { assert.ok(diagnostic); return register({ marker, error: diagnostic }); },
    waitRequest(marker, step, timeout) { return wait(marker + ':' + step, () => requests.find(r => r.marker === marker && r.step === step), timeout); },
    waitToolResult(marker, step = 'mutation', timeout) {
      return wait(marker + ':tool-result:' + step, () => {
        const id = plans.get(marker)?.[step + 'Id'];
        for (const row of requests) if (id && row.marker === marker) {
          const hit = row.toolResults.find(r => r.tool_call_id === id);
          if (hit) return { callId: id, text: hit.content, requestId: row.id };
        }
      }, timeout);
    },
    waitTerminal(row, timeout) { return wait(row.id + ':terminal', () => row.terminal, timeout); },
    release(marker) {
      const p = plans.get(marker);
      assert.ok(p?.stream && p.next < p.parts.length, 'no gated frame for ' + marker);
      p.stream.emit({ content: p.parts[p.next++] });
      if (p.next === p.parts.length) p.stream.finish();
      return p.stream.row;
    },
    rows(marker) { return requests.filter(row => !marker || row.marker === marker); },
    summary,
    assertClean() { assert.deepEqual(unexpected, []); },
    async close() { httpServer.closeAllConnections(); await new Promise(resolve => httpServer.close(resolve)); },
  };
}
module.exports = { startLoopback };
