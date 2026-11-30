import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createDiagnostics, createRunTrace } from '../src/main/diagnostics.js';
import { AiService } from '../src/main/ai/service.js';
import { DEFAULT_SETTINGS } from '../src/main/settings.js';

test('JSONL survives a restart, rotates and preserves record order', async t => {
  const dir = await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'mw-logs-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const records = async name => (await fs.readFile(path.join(dir, name), 'utf8')).trim().split('\n').map(JSON.parse);
  let log = createDiagnostics(dir, 180);
  log('one'); log('two'); await log.flush();
  log = createDiagnostics(dir, 180); log('three'); log('four'); await log.flush();
  const rows = [...await records('runtime.jsonl.1'), ...await records('runtime.jsonl')];
  assert.deepEqual(rows.map(r => r.event), ['one', 'two', 'three', 'four']);
  assert.ok(rows.every(r => Number.isFinite(Date.parse(r.time))));
});

test('pre-header fetch failure retains only the code and propagates the original exception', async () => {
  const rows = [], trace = createRunTrace((event, data) => rows.push({event, ...data}), 's1', 'openai-completions', 'none');
  const error = new Error('private-url', { cause: new Error('net::ERR_HTTP2_PROTOCOL_ERROR') });
  await assert.rejects(trace.fetch(async () => { throw error; }), e => e === error);
  assert.equal(rows.at(-1).code, 'ERR_HTTP2_PROTOCOL_ERROR');
  assert.equal(rows.at(-1).phase, 'before-headers');
  assert.doesNotMatch(JSON.stringify(rows), /private-url/);
});

test('real Agent and SDK distinguish partial stream failure from HTTP status and keep content private', async t => {
  const rows = [], events = [];
  const settings = structuredClone(DEFAULT_SETTINGS);
  Object.assign(settings.model, {providerId: 'custom', modelId: 'example', baseUrl: 'https://private-host.test/private-path', apiKey: 'private-key', apiStyle: 'openai-completions'});
  let controller;
  const ai = new AiService({ bridge: { invoke() { throw new Error('unexpected tool'); } }, log: (event, fields) => rows.push({event, ...fields}), onEvent: e => {
    events.push(e);
    if (e.type === 'assistant:delta') controller.error(new Error('net::ERR_HTTP2_PROTOCOL_ERROR private-detail'));
  } });
  t.after(() => ai.disposeAll());
  ai.setProxy(async () => new Response(new ReadableStream({ start(c) {
    controller = c;
    c.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({id:'test',object:'chat.completion.chunk',model:'example', choices:[{index:0,delta:{role:'assistant', content:'private-reply'},finish_reason:null}]}) + '\n\n'));
  } }), {headers: {'content-type': 'text/event-stream'}}));
  const {id} = await ai.createSession({settings});
  await ai.send({sessionId:id, text:'private-question'});
  const run = rows.filter(r => r.runId);
  assert.equal(new Set(run.map(r => r.runId)).size, 1);
  assert.ok(run.every(r => r.sessionId === id));
  assert.equal(run.find(r => r.event === 'model.headers').status, 200);
  assert.equal(run.filter(r => r.event === 'model.first_delta').length, 1);
  const end = run.find(r => r.event === 'model.end');
  assert.equal(end.phase, 'streaming'); assert.equal(end.code, 'ERR_HTTP2_PROTOCOL_ERROR');
  assert.equal(end.request, 1); assert.equal(run.at(-1).event, 'agent.idle');
  assert.match(events.find(e => e.type === 'assistant:error').error, /HTTP\/2/);
  assert.doesNotMatch(JSON.stringify(rows), /private-/);
});
