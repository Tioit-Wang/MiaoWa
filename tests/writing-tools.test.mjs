import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { createTextRunner } from '../src/main/ai/text-runner.js';
import { DEFAULT_SETTINGS, SettingsStore, normalizeSettings, normalizeWritingRules } from '../src/main/settings.js';
import { sanitizeRound, sanitizeBookId } from '../src/main/writing/rounds.js';

test('用语标记是全局设置：默认两条规则、默认开启高亮', () => {
  assert.equal(DEFAULT_SETTINGS.writingRules.show, true);
  assert.equal(DEFAULT_SETTINGS.writingRules.rules.length, 2);
  const s = normalizeSettings({});
  assert.deepEqual(s.writingRules, DEFAULT_SETTINGS.writingRules);
});

test('用语标记：脏规则被丢弃，句子模板必须左右都有', () => {
  const out = normalizeWritingRules({
    show: false,
    rules: [
      { name: '雨', kind: 'word', pattern: '雨', on: true },
      { name: '缺右', kind: 'pair', pattern: '不是…' },
      { name: '', kind: 'word', pattern: '空白名' },
      { name: '太长', kind: 'word', pattern: 'x'.repeat(500) },
    ],
  });
  assert.equal(out.show, false);
  assert.deepEqual(out.rules.map(r => r.name), ['雨', '太长']);
  assert.equal(out.rules[1].pattern.length, 120);
  assert.ok(out.rules.every(r => r.id));
});

test('用语标记：ID 重复时重新生成，规则数有上限', () => {
  const rules = Array.from({ length: 60 }, (_, i) => ({ id: 'same', name: 'r' + i, kind: 'word', pattern: 'w' + i }));
  const out = normalizeWritingRules({ rules });
  assert.equal(out.rules.length, 40);
  assert.equal(new Set(out.rules.map(r => r.id)).size, 40);
});

test('用语标记：非法输入回落到默认规则', () => {
  assert.equal(normalizeWritingRules(undefined).rules.length, 2);
  assert.equal(normalizeWritingRules({ rules: 'nope' }).rules.length, 2);
});

test('灵感轮次：只保留可展示字段，超长截断', () => {
  const round = sanitizeRound({
    id: 'rd1', time: '3/1 10:00', question: '  怎么写开场？ ',
    answers: [{ model: 'm1', label: '模型一', text: '想法 '.repeat(20000), complete: true, star: true, extra: 'drop' }],
    chats: { m1: [{ question: '追问', answer: '回答' }], ghost: [{ question: 'x', answer: 'y' }] },
  });
  assert.equal(round.id, 'rd1');
  assert.equal(round.question, '怎么写开场？');
  assert.equal(round.answers[0].text.length, 20000);
  assert.equal(round.answers[0].extra, undefined);
  assert.deepEqual(Object.keys(round.chats), ['m1']);
});

test('灵感轮次：坏数据整体拒绝，作品 ID 不接受路径', () => {
  assert.equal(sanitizeRound(null), null);
  assert.equal(sanitizeRound({ id: 'a b', question: 'x' }), null);
  assert.equal(sanitizeRound({ id: 'ok', question: '   ' }), null);
  assert.throws(() => sanitizeBookId('../etc'), /无效/);
  assert.equal(sanitizeBookId('book-1'), 'book-1');
});

test('preload 隔离并行流，支持启动前的早到事件和取消', async () => {
  let api;
  const calls = [], starts = new Map();
  const ipc = new EventEmitter();
  ipc.invoke = (channel, payload) => {
    calls.push([channel, payload]);
    if (channel !== 'ai:stream') return Promise.resolve({ ok: true });
    const start = Promise.withResolvers();
    starts.set(payload.id, start);
    return start.promise;
  };
  vm.runInNewContext(readFileSync(new URL('../src/preload/index.cjs', import.meta.url), 'utf8'), {
    require: () => ({ contextBridge: { exposeInMainWorld: (_, value) => { api = value; } }, ipcRenderer: ipc }),
  });
  const a = api.ai.stream({ model: 'same', profileId: 'one' });
  const b = api.ai.stream({ model: 'same', profileId: 'two' });
  const [x, y] = starts.keys(), first = [], second = [];
  assert.notEqual(x, y);
  assert.equal(calls[1][1].profileId, 'two');
  a.on(e => first.push(e.text || e.type));
  b.on(e => second.push(e.text || e.type));
  ipc.emit('ai:text', null, { id: y, type: 'delta', text: '仅第二路' });
  ipc.emit('ai:text', null, { id: x, type: 'done' });
  a.abort();
  b.abort();
  ipc.emit('ai:text', null, { id: y, type: 'done' });
  starts.get(x).resolve({ ok: true });
  starts.get(y).resolve({ ok: true });
  await Promise.resolve();
  assert.deepEqual(first, ['done']);
  assert.deepEqual(second, ['仅第二路', 'aborted']);
  assert.deepEqual(calls.filter(([ch]) => ch === 'ai:stream:abort').map(([, p]) => p.id), [y]);
  assert.equal(ipc.listenerCount('ai:text'), 1);
  await api.writing.listRounds('book');
  await api.writing.saveRound('book', { id: 'round' });
  assert.deepEqual(calls.slice(-2).map(([ch, p]) => [ch, p.id, p.round?.id]), [
    ['writing:rounds:list', 'book', undefined], ['writing:rounds:save', 'book', 'round'],
  ]);
});

test('纯文本流向同名模型的各自服务商发送请求，不复用默认凭据', { timeout: 5000 }, async (t) => {
  const dir = mkdtempSync(join(process.env.PI_SCRATCH_DIR || tmpdir(), 'mw-writing-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new SettingsStore(dir);
  store.update({
    providers: ['one', 'two'].map(id => ({ id, name: id, providerId: 'custom', apiStyle: 'openai-completions', baseUrl: 'https://' + id + '.example.test/v1', apiKey: 'key-' + id, models: [{ id: 'same' }] })),
    activeModel: { providerId: 'one', modelId: 'same' },
  });
  const requests = [];
  const run = createTextRunner({
    settingsFor: model => store.runtime(model ? { model } : undefined),
    fetchFor: () => async (input, init) => {
      const host = new URL(typeof input === 'string' ? input : input.url || input).hostname;
      const key = new Headers(init?.headers || input.headers).get('authorization');
      requests.push([host, key]);
      const chunk = (delta, finish_reason) => 'data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: 'same', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
      return new Response(chunk({ role: 'assistant', content: host }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  const answer = profileId => new Promise((resolve, reject) => {
    run({ profileId, model: 'same', kind: 'brainstorm', prompt: '构思开场' }).on(ev => {
      if (ev.type === 'done') resolve(ev.text);
      if (ev.type === 'error') reject(new Error(ev.error));
    });
  });
  assert.deepEqual(await Promise.all([answer('one'), answer('two')]), ['one.example.test', 'two.example.test']);
  assert.deepEqual(requests.sort(), [['one.example.test', 'Bearer key-one'], ['two.example.test', 'Bearer key-two']]);
});
