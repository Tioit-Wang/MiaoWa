import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SettingsStore, DEFAULT_SETTINGS } from '../src/main/settings.js';
import { AiService } from '../src/main/ai/service.js';
import { discoverModels } from '../src/main/ai/discovery.js';
import { ProjectSkills } from '../src/main/ai/project-skills.js';
import { testConnection } from '../src/main/ai/provider.js';

async function endpoint(t, handler) {
  const server = http.createServer(handler);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); });
  return `http://127.0.0.1:${server.address().port}/v1`;
}

function config(baseUrl, modelId = 'first') {
  return { ...structuredClone(DEFAULT_SETTINGS), model: { ...DEFAULT_SETTINGS.model, providerId: 'custom', baseUrl, apiKey: 'fixture-key', modelId, temperature: 0.37, maxTokens: 317 } };
}

function completion(res, model, delta, finish = 'stop') {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const [d, reason] of [[{ role: 'assistant', ...delta }, null], [{}, finish]]) {
    res.write('data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta: d, finish_reason: reason }] }) + '\n\n');
  }
  res.end('data: [DONE]\n\n');
}

test('settings survive restart, redact keys, scope draft credentials and reject invalid extensions', async t => {
  const dir = await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'miaowa-settings-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new SettingsStore(dir);
  const first = config('https://example.test/v1');
  first.skills = [dir];
  first.mcpServers = { notes: { enabled: false, command: 'node', args: ['example.mjs'] } };
  const saved = store.update(first);
  assert.equal(saved.model.apiKey, '');
  assert.equal(saved.model.apiKeySet, true);
  assert.doesNotMatch(await fs.readFile(path.join(dir, 'settings.json'), 'utf8'), /fixture-key/);
  const restarted = new SettingsStore(dir);
  assert.deepEqual(restarted.get(), saved);
  assert.equal(restarted.runtime({ model: { apiKey: '' } }).model.apiKey, 'fixture-key');
  assert.equal(restarted.runtime({ model: { baseUrl: 'https://other.test/v1' } }).model.apiKey, '');
  assert.throws(() => restarted.update({ skills: ['relative-path'] }));
  assert.deepEqual(new SettingsStore(dir).get(), saved);
});

test('discovery uses the actual endpoint and keys the cache by full URL and credential', async t => {
  const seen = [];
  const url = await endpoint(t, (req, res) => {
    seen.push([req.url, req.headers.authorization]);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'second' }, { id: 'first', context_length: 32000 }, { id: 'first' }] }));
  });
  const settings = config(url);
  const list = await discoverModels(settings, 'first-account');
  assert.equal(list.ok, true);
  assert.deepEqual(list.models.map(r => r.modelId), ['first', 'second']);
  assert.equal(list.models[0].contextWindow, 32000);
  assert.equal((await discoverModels(settings, 'first-account')).cached, true);
  await discoverModels(settings, 'other-account');
  await discoverModels(settings, 'other-account', { force: true });
  await discoverModels(config(url + '/tenant'), 'other-account');
  assert.deepEqual(seen, [['/v1/models', 'Bearer first-account'], ['/v1/models', 'Bearer other-account'], ['/v1/models', 'Bearer other-account'], ['/v1/tenant/models', 'Bearer other-account']]);
});

test('the next turn uses the selected model in the same Agent, including real tool continuation', async t => {
  const requests = [];
  const url = await endpoint(t, async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    const data = JSON.parse(body);
    requests.push(data);
    if (data.tool_choice?.function?.name === 'novel_outline') completion(res, data.model, { tool_calls: [{ index: 0, id: 'read1', type: 'function', function: { name: 'novel_outline', arguments: '{}' } }] }, 'tool_calls');
    else completion(res, data.model, { content: data.model === 'first' ? 'first reply' : 'second reply' });
  });
  const events = [], reads = [];
  const bridge = { async invoke(cmd, args) { reads.push([cmd, args.id]); return { id: args.id, title: 'Fixture book', chapters: [], roles: [], lore: [] }; } };
  const ai = new AiService({ bridge, onEvent: e => events.push(e) });
  t.after(() => ai.disposeAll());
  const session = await ai.createSession({ bookId: 'book-one', settings: config(url) });
  const ref = {kind:'chapter', id:'chapter-17', bookId:'book-one', label:'用户指定章节'};
  const dirty = '隐式注入测试：不应出现在任何请求';
  await ai.send({ sessionId: session.id, text: 'first question', settings: config(url), context: {book:{id:'book-one',title:dirty},chapter:{id:'current',excerpt:dirty},roles:[{name:dirty}],lore:[{name:dirty}],refs:[ref]} });
  ai.setBook('book-two'); // existing tools must not follow the currently focused book
  await ai.send({ sessionId: session.id, text: 'second question', settings: config(url, 'second') });
  assert.deepEqual(requests.map(x => x.model), ['first', 'first', 'second']);
  assert.equal(requests[0].tool_choice.function.name, 'novel_outline');
  for (const later of requests.slice(1)) assert.notEqual(later.tool_choice?.function?.name, 'novel_outline');
  assert.equal(requests[2].temperature, 0.37);
  assert.equal(requests[2].max_tokens ?? requests[2].max_completion_tokens, 317);
  assert.match(JSON.stringify(requests[2].messages), /first reply/);
  assert.match(JSON.stringify(requests[1].messages.at(-1)), /Fixture book/);
  assert.ok(requests[0].tools.some(x => x.function.name === 'novel_outline'));
  const system = requests.map(x => x.messages.find(m => m.role === 'system' || m.role === 'developer').content);
  assert.deepEqual(system, [system[0],system[0],system[0]]);
  assert.match(system[0], /book-one/);
  assert.doesNotMatch(system[0], /Fixture book|用户指定章节|chapter-17/);
  assert.ok(!JSON.stringify(requests).includes(dirty));
  assert.match(JSON.stringify(requests[0].messages.at(-1)), /chapter-17/);
  assert.deepEqual(events.find(e => e.type === 'user').context.refs,[ref]);
  await assert.rejects(ai.send({sessionId:session.id, text:'x', context:{refs:[{...ref,bookId:'foreign'}]}}), /引用不属于/);
  assert.deepEqual(reads, [['read_book', 'book-one']]);
  assert.ok(events.some(e => e.type === 'tool:end' && !e.isError));
  assert.ok(Number.isFinite(events.find(e => e.type === 'tool:end').durationMs));
  assert.ok(events.some(e => e.type === 'assistant:delta' && e.text === 'second reply'));
  await assert.rejects(ai.send({ sessionId: session.id, context: { book: { id: 'book-two' } } }), /作品已切换/);
});

test('connection probe sends a real SDK request and reports provider errors', async t => {
  const url = await endpoint(t, (_req, res) => { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'invalid API key' } })); });
  const r = await testConnection(config(url), 'bad-key');
  assert.equal(r.ok, false);
  assert.match(r.error, /401/);
});

test('Responses and Anthropic wire styles use the selected route and stream adapter', async t => {
  const seen = [];
  const url = await endpoint(t, async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const { model } = JSON.parse(raw);
    seen.push([req.url.split('?')[0], model, req.headers['x-api-key'] || req.headers.authorization]);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const event = payload => res.write('event: ' + payload.type + '\ndata: ' + JSON.stringify(payload) + '\n\n');
    if (req.url.includes('responses')) {
      event({ type: 'response.created', response: { id: 'r1' } });
      event({ type: 'response.output_item.added', output_index: 0, item: { id: 'm1', type: 'message', role: 'assistant', content: [] } });
      event({ type: 'response.output_text.delta', output_index: 0, delta: 'pong' });
      event({ type: 'response.completed', response: { id: 'r1', status: 'completed', output: [] } });
    } else {
      event({ type: 'message_start', message: { id: 'm2', model, usage: { input_tokens: 1, output_tokens: 0 } } });
      event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'pong' } });
      event({ type: 'content_block_stop', index: 0 });
      event({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } });
      event({ type: 'message_stop' });
    }
    res.end();
  });
  for (const apiStyle of ['openai-responses', 'anthropic-messages']) {
    const settings = config(apiStyle === 'anthropic-messages' ? new URL(url).origin : url);
    settings.model.apiStyle = apiStyle;
    const result = await testConnection(settings, 'fixture-key');
    assert.equal(result.ok, true, result.error);
  }
  assert.deepEqual(seen, [['/v1/responses', 'first', 'Bearer fixture-key'], ['/v1/messages', 'first', 'fixture-key']]);
});

test('an Agent exposes configured skill and MCP tools and sends both results back to the model', async t => {
  const requests = [];
  const url = await endpoint(t, async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const body = JSON.parse(raw); requests.push(body);
    if (body.tool_choice?.function?.name === 'novel_outline') {
      completion(res,body.model,{tool_calls:[{index:0,id:'open-book',type:'function',function:{name:'novel_outline',arguments:'{}'}}]},'tool_calls');
    } else if (requests.length === 2) {
      const calls = [['skill_read', {name:'writing-style'}], ['mcp__notes__echo', {text:'continuity'}]];
      completion(res, body.model, { tool_calls: calls.map(([name, args], index) => ({ index, id: 'call' + index, type: 'function', function: { name, arguments: JSON.stringify(args) } })) }, 'tool_calls');
    } else completion(res, body.model, { content: 'done' });
  });
  const settings = config(url);
  settings.skills = [path.resolve('tests/fixtures/skills')];
  settings.mcpServers = { notes: { command: process.execPath, args: [path.resolve('tests/fixtures/mcp-stdio-server.mjs')] } };
  const dir=await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR||os.tmpdir(),'mw-project-skill-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const projectSkills=new ProjectSkills(dir); projectSkills.set('test-book',['writing-style'],settings.skills);
  const ai = new AiService({projectSkills,bridge:{async invoke(){return {id:'test-book',title:'Test',chapters:[],roles:[],lore:[]}}}});
  t.after(() => ai.disposeAll());
  const {id} = await ai.createSession({settings,bookId:'test-book'});
  await ai.send({sessionId:id, text:'apply the writing skill and check continuity'});
  assert.equal(requests.length, 3);
  assert.ok(requests[0].tools.some(t => t.function.name === 'mcp__notes__echo'));
  assert.match(JSON.stringify(requests[0].messages), /writing-style/);
  const outputs = JSON.stringify(requests[2].messages.filter(m => m.role === 'tool'));
  assert.match(outputs, /写作口吻规范/);
  assert.match(outputs, /echo:continuity/);
});

test('inline references preserve order without putting chapter contents into the prompt',async()=>{
  const {composePrompt}=await import('../src/main/ai/service.js');
  const ref={kind:'chapter',id:'ch-2',label:'同名章节'};
  const s=composePrompt('',{refs:[ref],segments:[{text:'before '},{ref},{text:' after'}]});
  assert.match(s,/before @同名章节〔ch-2〕 after/);
});

test('editor activity clock pauses after exactly thirty idle seconds and resumes without counting the gap',async()=>{
  const vm=await import('node:vm'); const values=new Map(); const meter={}; let now=1000;
  const ctx={window:{},document:{querySelector:()=>meter},Date:{now:()=>now},localStorage:{getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)}};
  vm.runInNewContext(await fs.readFile(new URL('../src/renderer/editor-tools.js',import.meta.url),'utf8'),ctx);
  const c=ctx.window.MW_EDITOR_TOOLS;c.clockBook('one');c.input(now);now+=10000;c.input(now);now+=50000;assert.equal(c.clockTick(now),false);assert.match(meter.title,/40 秒.*暂停/);
  c.input(now);now+=5000;assert.equal(c.clockTick(now),true);assert.match(meter.title,/45 秒/);c.clockBook('two');assert.match(meter.title,/0 秒/);c.clockBook('one');assert.match(meter.title,/45 秒/);
});
