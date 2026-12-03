'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { pathToFileURL } = require('node:url');
const { startLoopback } = require('./loopback.cjs');
const { A, B, ONE, TWO, p, chapter, book, seed, envelope, seedVersions, disk, snapshot, unchanged, verifyVersion, poll, text, opened, diskRev, bodySave, chapterState, expectSource, openHistory, closeHistory, dayInfo, liveDay, expectPairs, expectFooter, invoke } = require('./data-helpers.cjs');

async function provision(h, mock) {
  assert(!h.win, 'settings seeded before formal main');
  assert.equal(new URL(mock.baseUrl).hostname, '127.0.0.1');
  const product = pathToFileURL(path.join(__dirname, '../../src/main/settings.js')).href;
  const { SettingsStore } = await import(product);
  const id = 'e2e-data-loopback';
  const store = new SettingsStore(h.paths.profile);
  store.update({ onboardingDone: true, locale: 'zh-CN', mcpServers: {}, network: { mode: 'none' }, model: { thinkingLevel: 'off' },
    providers: [{ id, providerId: 'custom', name: '合成 DATA 模型', baseUrl: mock.baseUrl, apiStyle: 'openai-completions', models: [{ id: mock.model }], enabled: true, apiKey: mock.key }],
    activeModel: { providerId: id, modelId: mock.model } });
}
async function launchWithModel(h, mock) {
  await provision(h, mock);
  await h.launch();
  const settings = await h.eval(async () => {
    const s = await window.miaowa.settings.get();
    return { provider: s.providers.find(x => x.id === s.activeModel?.providerId), active: s.activeModel, network: s.network.mode };
  });
  assert.equal(settings.provider?.baseUrl, mock.baseUrl);
  assert.equal(settings.provider?.apiStyle, 'openai-completions');
  assert.equal(settings.provider?.apiKeySet, true);
  assert.equal(settings.active?.modelId, mock.model);
  assert.equal(settings.network, 'none');
  await h.eval(() => {
    const events = window.__e2eDataAgentEvents = [];
    window.miaowa.ai.onEvent(e => events.push({ type: e.type, bookId: e.bookId, sessionId: e.sessionId, turnId: e.turnId, eventSeq: e.eventSeq,
      name: e.name, toolCallId: e.toolCallId, isError: e.isError, error: e.error, text: e.text }));
  });
  await opened(h);
}
async function withModel(h, action) {
  const mock = await startLoopback();
  try { await action(mock); mock.assertClean(); }
  finally { h.log('loopback-ledger', mock.summary()); await mock.close(); }
}
async function send(h, marker) {
  if (await h.eval(() => document.body.classList.contains('ai-off'))) await h.click('#btn-ai-toggle');
  await h.click('#ask');
  await h.text(marker);
  await poll(h, 'send button ready', () => !document.querySelector('#btn-send').disabled);
  await h.click('#btn-send');
  return poll(h, 'real user event ' + marker, token => window.__e2eDataAgentEvents.find(e => e.type === 'user' && e.bookId === 'e2e-a' && e.text === token), marker);
}
async function runTool(h, mock, { operation, marker, args, first, readMarker, error, chapterId = ONE }) {
  const reply = marker + '-completed';
  mock.scriptTool({ marker, operation, chapterId, args, reply });
  const user = await send(h, marker);
  assert(user.sessionId && user.turnId && Number.isSafeInteger(user.eventSeq));
  const timeout = 12000;
  let watching = true;
  const unexpected = (async () => {
    while (watching) {
      const failure = await h.eval((id, seq) => window.__e2eDataAgentEvents.find(e => e.type === 'assistant:error' && e.sessionId === id && e.eventSeq > seq), user.sessionId, user.eventSeq);
      if (failure) throw Error('Agent failed before tool script completed: ' + failure.error);
      if (watching) await delay(50);
    }
  })();
  const outcome = await Promise.race([
    (async () => {
      const outline = first ? await mock.waitToolResult(marker, 'outline', timeout) : null;
      if (outline) {
        assert.match(outline.text, /隔离测试-e2e-a/);
        assert(outline.text.includes(chapterId));
      }
      const read = await mock.waitToolResult(marker, 'read', timeout);
      assert(read.text.includes('(' + chapterId + ','));
      assert(read.text.includes(readMarker));
      const mutation = await mock.waitToolResult(marker, 'mutation', timeout);
      assert.notEqual(mutation.callId, read.callId);
      const stream = await mock.waitRequest(marker, 'text', timeout);
      assert.equal(stream.id, mutation.requestId);
      assert.equal(await mock.waitTerminal(stream, timeout), 'stop');
      return { outline, read, mutation };
    })(),
    unexpected,
  ]).finally(() => { watching = false; });
  const { outline, read, mutation } = outcome;
  const idle = await poll(h, 'Agent idle after ' + marker, (id, seq) => window.__e2eDataAgentEvents.find(e => e.type === 'idle' && e.sessionId === id && e.eventSeq > seq), user.sessionId, user.eventSeq);
  const actual = await h.eval((id, start, end) => window.__e2eDataAgentEvents.filter(e => e.sessionId === id && e.eventSeq >= start && e.eventSeq <= end), user.sessionId, user.eventSeq, idle.eventSeq);
  assert(actual.every(e => e.bookId === A));
  assert.deepEqual(actual.filter(e => e.type === 'user').map(e => e.turnId), [user.turnId]);
  if (outline) {
    const firstTool = actual.find(e => e.type === 'tool:end' && e.toolCallId === outline.callId && e.name === 'novel_outline');
    assert(firstTool && !firstTool.isError, 'required production outline tool succeeded');
  }
  const readEvent = actual.find(e => e.type === 'tool:end' && e.toolCallId === read.callId && e.name === 'chapter_read');
  assert(readEvent && !readEvent.isError, 'real target read succeeded');
  const end = actual.find(e => e.type === 'tool:end' && e.toolCallId === mutation.callId && e.name === operation);
  assert(end && end.isError === Boolean(error), 'real tool event agrees with the matched HTTP tool result');
  assert(readEvent.eventSeq < end.eventSeq);
  if (error) {
    assert.match(end.error, error);
    assert.match(mutation.text, error);
    assert.doesNotMatch(mutation.text, /请先读取最新详情|找不到章节|conflict/i);
  } else {
    assert.match(mutation.text, /已写入|已更新/);
  }
  await poll(h, 'Agent text visibly returned', (id, token) => document.querySelector('.ai-pane[data-session="' + id + '"]')?.textContent.includes(token), user.sessionId, reply);
  assert.deepEqual(mock.rows(marker).map(row => row.step), [...(first ? ['outline'] : []), 'read', 'mutation', 'text']);
  mock.assertClean();
  h.log('matched-tool', { operation, readCallId: read.callId, toolCallId: mutation.callId, result: mutation.text, eventError: end.error, requestId: mutation.requestId, sessionId: user.sessionId, turnId: user.turnId });
  return { user, read, mutation };
}

async function origins(h) {
  const original = chapter(ONE, { title: '刻意重名的章节' });
  seed(h, book(A, { chapters: [original, chapter(TWO, { title: original.title })] }), book(B, { chapters: [original] }));
  seedVersions(h, [envelope(1, original)]);
  await withModel(h, async mock => {
    await launchWithModel(h, mock);
    const other = snapshot(h, B);
    const manual = 'DATA03独有的人工正文', written = 'DATA03独有的工具正文';
    const human = await bodySave(h, A, ONE, manual);
    const before = snapshot(h);
    await runTool(h, mock, { marker: 'DATA03-agent-overwrite', operation: 'chapter_write', args: { content: written }, readMarker: manual, first: true });
    await diskRev(h, A, before.book.rev + 1);
    await poll(h, 'actual workbench reload contains the written paragraph', rendered => document.querySelector('#doc > p')?.textContent === rendered, written);
    const latest = verifyVersion(h, before.histories[ONE], { source: 'agent', content: p(written) });
    assert.deepEqual(latest.chapter, { ...before.book.chapters[0], content: p(written), words: Array.from(written).length });
    assert.deepEqual(latest.chapter, disk(h).chapters[0]);
    assert.deepEqual(disk(h).chapters[1], before.book.chapters[1]);
    assert.deepEqual(snapshot(h).histories[TWO], before.histories[TWO]);
    unchanged(h, other, B);
    await openHistory(h, latest.version);
    await expectSource(h, latest, 'Agent 修改');
    await expectSource(h, human, '手动保存');
    await closeHistory(h);
  });
}

async function publishedAgent(h) {
  const original = chapter(ONE, { content: p('不可被工具改掉的正文'), words: 10 });
  seed(h, book(A, { chapters: [original, chapter(TWO)] }), book(B));
  seedVersions(h, [envelope(1, original)]);
  await withModel(h, async mock => {
    await launchWithModel(h, mock);
    await chapterState(h, 'published');
    const protectedBook = snapshot(h), other = snapshot(h, B);
    for (const [i, [operation, args, error]] of [
      ['chapter_write', { content: 'DATA06独有覆盖替换' }, /发布章节不可覆盖/],
      ['chapter_append', { content: 'DATA06独有追加段落' }, /发布章节不可追加/],
      ['chapter_update', { title: 'DATA06独有新标题', vol: 'DATA06独有新卷' }, /发布章节不可编辑/],
    ].entries()) {
      const real = await invoke(h, 'read_book', { id: A });
      assert.equal(real.rev, protectedBook.book.rev);
      assert.equal(real.chapters[0].state, 'published');
      await runTool(h, mock, { marker: 'DATA06-' + operation, operation, args, readMarker: '不可被工具改掉的正文', first: i === 0, error });
      unchanged(h, protectedBook);
      assert.equal(await text(h, '#doc > h1'), original.title);
      assert.equal(await text(h, '#doc > p'), '不可被工具改掉的正文');
    }
    unchanged(h, other, B);
  });
}

async function legacyAndAttributes(h) {
  const old = chapter(ONE, { content: p('当日旧稿基线'), words: 6 });
  const noHistory = chapter(TWO, { content: p('非作品首章初稿'), words: 7 });
  const beforeLaunch = new Date(), stamp = beforeLaunch.toISOString().slice(0, 19) + 'Z';
  seed(h, book(A, { chapters: [old, noHistory] }));
  seedVersions(h, [
    { version: 1, savedAt: stamp, chapter: chapter(ONE, { content: p('旧信封无来源'), words: 6 }) },
    { version: 2, savedAt: stamp, source: 'human', chapter: old },
  ]);
  await withModel(h, async mock => {
    await launchWithModel(h, mock);
    const day = await liveDay(h);
    assert(day.from <= stamp && stamp < day.to, 'legacy seed timestamps deliberately in tested local day');
    await openHistory(h, 2);
    await expectSource(h, { version: 1 }, '来源未知');
    assert((await invoke(h, 'read_chapter_version', { id: A, chapterId: ONE, version: 1 })).content.includes('旧信封无来源'));
    await closeHistory(h);
    const before = snapshot(h);
    const attr = 'DATA15独有属性标题';
    await runTool(h, mock, { marker: 'DATA15-attributes-one', operation: 'chapter_update', args: { title: attr }, first: true, readMarker: '当日旧稿基线' });
    await diskRev(h, A, before.book.rev + 1);
    const property = verifyVersion(h, before.histories[ONE], { source: 'agent', bodySaved: false, content: old.content, day });
    assert.equal(property.chapter.title, attr);
    const before2 = snapshot(h);
    await runTool(h, mock, { marker: 'DATA15-attributes-two', operation: 'chapter_update', chapterId: TWO, args: { title: 'DATA15另一章属性标题' }, first: false, readMarker: '非作品首章初稿' });
    await diskRev(h, A, before2.book.rev + 1);
    verifyVersion(h, before2.histories[TWO], { source: 'agent', chapterId: TWO, bodySaved: false, content: noHistory.content, day, allowBaseline: true });
    const withBaseline = snapshot(h);
    const [baseline] = withBaseline.histories[TWO];
    assert.equal(baseline.source, 'baseline');
    assert.equal(baseline.bodySaved, false);
    assert(day.from <= baseline.savedAt && baseline.savedAt < day.to);
    assert.deepEqual(baseline.chapter, noHistory);
    await poll(h, 'workbench reflects updated first chapter title', target => document.querySelector('#doc > h1')?.textContent === target, attr);
    const human = await bodySave(h, A, ONE, 'DATA15第一份有效正文保存', { day });
    assert.equal(human.version, property.version + 1);
    await expectPairs(h, A, day, []);
    await expectFooter(h, 0, 8);
  });
}

module.exports = { origins, publishedAgent, legacyAndAttributes };
