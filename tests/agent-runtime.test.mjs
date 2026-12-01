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
  assert.equal(Object.hasOwn(saved, 'skills'), false);
  // Malformed legacy paths on disk must not reset the other settings on startup.
  const disk = JSON.parse(await fs.readFile(store.file, 'utf8'));
  await fs.writeFile(store.file, JSON.stringify({ ...disk, skills: 'obsolete' }));
  const restarted = new SettingsStore(dir);
  assert.deepEqual(restarted.get(), saved);
  assert.equal(restarted.runtime({ model: { apiKey: '' } }).model.apiKey, 'fixture-key');
  assert.equal(restarted.runtime({ model: { baseUrl: 'https://other.test/v1' } }).model.apiKey, '');
  assert.deepEqual(restarted.update({ skills: ['relative-path'] }), saved);
  assert.throws(() => restarted.update({ skills: 'obsolete', mcpServers: [] }), /mcpServers/);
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
  settings.mcpServers = { notes: { command: process.execPath, args: [path.resolve('tests/fixtures/mcp-stdio-server.mjs')] } };
  const dir=await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR||os.tmpdir(),'mw-project-skill-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const projectSkills = new ProjectSkills(dir);
  await fs.cp(path.resolve('tests/fixtures/skills'), projectSkills.dir, { recursive: true });
  projectSkills.set('test-book', ['writing-style']);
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

test('explicit-only skill: leading Pi command and UI references inject bounded user context, never system or tool access', async t => {
  const dir = await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'mw-explicit-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = ProjectSkills(dir);
  await fs.cp(path.resolve('tests/fixtures/skills'), store.dir, { recursive: true });
  const file = path.join(store.dir, 'internal-notes', 'SKILL.md');
  await fs.appendFile(file, '字'.repeat(24000) + 'TRUNCATED-TAIL');
  // Only explicitly callable skills are enabled. There is no skill_read tool for the service to reuse.
  store.set('book', ['internal-notes']);
  const requests = [];
  const url = await endpoint(t, async (req, res) => {
    req.setEncoding('utf8'); // a multibyte skill may cross HTTP chunk boundaries
    let raw = ''; for await (const c of req) raw += c;
    const body = JSON.parse(raw); requests.push(body);
    if (body.tool_choice?.function?.name === 'novel_outline') {
      completion(res, body.model, { tool_calls: [{ index:0, id:'outline', type:'function', function:{name:'novel_outline', arguments:'{}'} }] }, 'tool_calls');
    } else completion(res, body.model, { content: 'ok' });
  });
  const ai = new AiService({ projectSkills: store, bridge: { async invoke() { return { id:'book', chapters:[], roles:[], lore:[] }; } } });
  t.after(() => ai.disposeAll());
  const settings = config(url);
  const { id: sessionId } = await ai.createSession({ bookId:'book', settings });
  const ref = { kind:'skill', id:'internal-notes', label:'备忘', bookId:'book' };
  const send = (text, context) => ai.send({ sessionId, text, context });
  const latestUser = () => {
    const content = requests.at(-1).messages.filter(m => m.role === 'user').at(-1).content;
    return Array.isArray(content) ? content.map(part => part.text).join('') : content;
  };
  await send('示例：\n/skill:internal-notes （不要调用）');
  assert.ok(!latestUser().includes('# 内部备忘'));
  await send('/skill:internal-notes 分两步\n写结论');
  assert.match(latestUser(), /分两步\n写结论/);
  assert.match(latestUser(), /# 内部备忘/);
  const body = latestUser().split('[用户主动调用的写作技能 internal-notes]\n').at(-1);
  assert.ok(Buffer.byteLength(body) <= 64 * 1024);
  assert.match(body, /已截断/); assert.doesNotMatch(body, /TRUNCATED-TAIL|�/);
  await send('单独用引用', { refs:[ref] });
  assert.match(latestUser(), /# 内部备忘/);
  await send('/skill:internal-notes 去重', { segments:[{text:'/skill:internal-notes 去重 '}, {ref}, {ref}, {text:' 尾部参数'}] });
  assert.equal(latestUser().split('# 内部备忘').length - 1, 1);
  assert.match(latestUser(), /去重 .*尾部参数/);
  for (const request of requests) {
    assert.doesNotMatch(request.messages[0].content, /internal-notes|内部备忘/);
    assert.ok(!request.tools.some(t => ['skill_read','skill_create'].includes(t.function.name)));
  }
  const before = requests.length;
  await assert.rejects(send('/skill:missing 需求'), /不可用/);
  await assert.rejects(send('/skill:../escape'), /技能名/);
  await assert.rejects(send('/skill:'), /技能名/);
  await assert.rejects(send('跨书', { refs:[{...ref, bookId:'other'}] }), /引用不属于/);
  store.set('book', []);
  await assert.rejects(send('/skill:internal-notes'), /不可用/);
  await assert.rejects(send('已禁用', { refs:[ref] }), /不可用/);
  assert.equal(requests.length, before);
});

test('a visibility change during a tool continuation removes stale system metadata and tool capabilities', async t => {
  const dir = await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'mw-skill-visibility-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = ProjectSkills(dir);
  store.set('book', ['create-skill']);
  const file = path.join(store.dir, 'create-skill', 'SKILL.md');
  const requests = [];
  const url = await endpoint(t, async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const body = JSON.parse(raw); requests.push(body);
    if (requests.length === 1) {
      await fs.writeFile(file, (await fs.readFile(file, 'utf8')).replace('name: create-skill','disable-model-invocation: true\nname: create-skill'));
      completion(res, body.model, { tool_calls: [{ index:0, id:'outline', type:'function', function:{name:'novel_outline',arguments:'{}'} }] }, 'tool_calls');
    } else completion(res, body.model, { content:'ok' });
  });
  const ai = new AiService({ projectSkills:store, bridge:{ async invoke() {return {id:'book',chapters:[],roles:[],lore:[]};} } });
  t.after(() => ai.disposeAll());
  const { id:sessionId } = await ai.createSession({ bookId:'book', settings:config(url) });
  await ai.send({ sessionId, text:'help', settings:config(url) });
  assert.equal(requests.length, 2);
  assert.match(requests[0].messages[0].content, /create-skill/);
  assert.ok(requests[0].tools.some(t => t.function.name === 'skill_create'));
  assert.doesNotMatch(requests[1].messages[0].content, /create-skill/);
  assert.ok(!requests[1].tools.some(t => ['skill_create','skill_read'].includes(t.function.name)));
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

// Hold the actual HTTP response open until the UI-facing preview arrives: a preview
// reconstructed from the completed tool call cannot pass this test.
test('live SDK tool input precedes execution and keeps interleaved calls separate', {timeout: 8000}, async t => {
  const firstPreview = Promise.withResolvers(), secondPreview = Promise.withResolvers();
  let n = 0, response;
  const chunk = (delta, finish_reason = null) => response.write('data: ' + JSON.stringify({
    id:'stream', model:'first', choices:[{index:0, delta, finish_reason}]
  }) + '\n\n');
  const call = (index, name, args, id) => ({index, id, type:'function', function:{name, arguments:args}});
  const url = await endpoint(t, (_req, res) => {
    if (++n > 1) return completion(res,'first',{content:'done'});
    response = res; res.writeHead(200, {'content-type':'text/event-stream'});
    chunk({role:'assistant', reasoning_content:'查看章节。'});
    chunk({tool_calls:[call(0,'chapter_append','{"chapter":"c1","content":"第一行') ]});
  });
  const events = [];
  const ai = new AiService({bridge:{async invoke(){throw new Error('unbound book')}}, onEvent: e => {
    events.push(e);
    if (e.type !== 'tool:input') return;
    if (e.preview.excerpt === '第一行') firstPreview.resolve(e);
    if (e.preview.excerpt === '第一行\r\n第二行') secondPreview.resolve(e);
  }});
  t.after(() => ai.disposeAll());
  const {id} = await ai.createSession({settings:config(url)}), sending = ai.send({sessionId:id,text:'test'});
  const first = await firstPreview.promise;
  assert.equal(first.preview.lines, 1);
  assert.equal(first.toolCallId, ''); // ID arrives after the first arguments
  chunk({tool_calls:[call(1,'chapter_read','{"chapter":"c2"}','read'),call(0,undefined,'\\r\\n第二行','append')]});
  const second = await secondPreview.promise;
  assert.equal(first.streamKey, second.streamKey);
  assert.deepEqual(second.preview, {target:'章节 · c1',area:'正文',lines:2,excerpt:'第一行\r\n第二行'});
  const read = events.find(e => e.preview?.target === '章节 · c2');
  assert.notEqual(read.streamKey, second.streamKey); assert.equal(read.preview.lines, undefined);
  assert.ok(!events.some(e => e.type === 'tool:start'));
  chunk({tool_calls:[call(0,undefined,'"}')]}); chunk({},'tool_calls'); response.end('data: [DONE]\n\n');
  await sending;
  for (const e of [second,read]) {
    assert.ok(events.find(x => x.type === 'tool:input' && x.ready && x.streamKey === e.streamKey));
    assert.deepEqual(events.filter(x => x.type === 'tool:start' && x.streamKey === e.streamKey).map(x => x.preview),[e.preview]);
    assert.equal(events.find(x => x.type === 'tool:end' && x.streamKey === e.streamKey).isError,true);
  }
  assert.deepEqual(events.filter(e => e.type.startsWith('assistant:thinking')).map(e => e.type),
    ['assistant:thinking:start','assistant:thinking','assistant:thinking:end']);
});

test('aborting a partial tool stream never reports execution or a successful edit', {timeout:8000}, async t => {
  const url = await endpoint(t, (_req, res) => {
    res.writeHead(200, {'content-type':'text/event-stream'});
    const delta = {role:'assistant', tool_calls:[{index:0,id:'aborted',function:{name:'chapter_create',arguments:'{"title":"新章","content":"未完'}}]};
    res.write('data: '+JSON.stringify({id:'s',model:'first',choices:[{index:0,delta,finish_reason:null}]})+'\n\n');
  });
  const input = Promise.withResolvers(), events = [];
  const ai = new AiService({bridge:{async invoke(){throw new Error('unexpected execution')}},onEvent:e=>{
    events.push(e); if (e.preview?.excerpt === '未完') input.resolve();
  }});
  t.after(() => ai.disposeAll());
  const {id} = await ai.createSession({settings:config(url)}), sending = ai.send({sessionId:id,text:'test'});
  await input.promise; await ai.abort(id); await sending;
  assert.ok(!events.some(e => e.type === 'tool:start' || e.type === 'tool:end'));
  assert.ok(events.some(e => e.type === 'assistant:error' && e.aborted));
  assert.equal(events.at(-1).type,'idle');
});

test('final-only messages expose final blocks and the execution-only fallback supplies a bounded preview', () => {
  const events = [], ai = new AiService({bridge:{invoke(){}},onEvent:e=>events.push(e)});
  let emit; ai.attach({id:'session', tools:[], startup:{}, pendingTools:new Map(),agent:{subscribe(fn){emit=fn}}});
  emit({type:'message_start',message:{role:'assistant'}});
  emit({type:'message_end',message:{role:'assistant',content:[{type:'thinking',thinking:'plan'},{type:'text',text:'done'}]}});
  const args = {chapter:'selected',content:'古'.repeat(4096)+'\n新\n'};
  emit({type:'tool_execution_start',toolName:'chapter_write',toolCallId:'id',args});
  assert.deepEqual(events.map(e=>e.type),['assistant:start','assistant:thinking:end','assistant:delta','assistant:end','tool:start']);
  const {preview} = events.at(-1);
  assert.equal(preview.lines,2); assert.match(preview.target,/selected/); assert.ok(preview.excerpt.length <= 241);
  assert.ok(!JSON.stringify(events).includes(args.content));
});
