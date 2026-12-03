'use strict';

const assert = require('node:assert/strict');
const { A, B, ONE, TWO, HISTORY, MORE, RESTORE, DIFF, p, chapter, book, seed, envelope, seedVersions, disk, snapshot, unchanged, verifyVersion, text, poll, invoke, opened, selectEditor, bodySave, diskRev, chapterState, openHistory, selectVersion, closeHistory, expectSource, restoreNative } = require('./data-helpers.cjs');

function currentFixture(h, options = {}) {
  const prior = chapter(ONE, { title: '旧标题独有标记', vol: '旧卷', synopsis: '旧概要', state: 'draft', content: p('唯一可恢复正文甲'), words: 8 });
  const live = chapter(ONE, { title: '当前标题独有标记', vol: '当前卷', synopsis: '新概要独有标记', state: 'draft', content: p('恢复前唯一正文乙'), words: 8, ...options });
  seed(h, book(A, { chapters: [live, chapter(TWO)] }), book(B));
  seedVersions(h, [envelope(1, prior), envelope(2, live)]);
  return { prior, live };
}
const versionNumbers = h => h.eval(s => Array.from(document.querySelectorAll(s + ' .chapter-version'), e => Number(e.dataset.version)), HISTORY);
function expectedRange(last, first) { return Array.from({ length: last - first + 1 }, (_, i) => last - i); }

async function layout(h) {
  const seedText = (marker, common) => p(marker + common);
  const common = ('共同段落山海云天' + '，'.repeat(8) + '同段之中换行文字。').repeat(210);
  const rows = expectedRange(18, 1).reverse().map(version => envelope(version, chapter(ONE, { content: seedText('剧情相同', common) })));
  rows[16].chapter = chapter(ONE, { content: seedText('撤去其旧', common) });
  rows[17].chapter = chapter(ONE, { vol: '变更后卷', state: 'final', synopsis: '变化概要', content: seedText('添加全新', common) });
  seed(h, book(A, { chapters: [rows.at(-1).chapter] }));
  seedVersions(h, rows);
  const before = snapshot(h);
  await h.launch();
  await opened(h);
  await openHistory(h, 18);
  const base = await h.eval((dialog, diff) => {
    const modal = document.querySelector(dialog), list = modal.querySelector('.chapter-history-versions'), right = modal.querySelector('.chapter-history-diff');
    const a = list.getBoundingClientRect(), b = right.getBoundingClientRect(), d = modal.getBoundingClientRect();
    const l = modal.querySelector('.chapter-history-list-scroll'), r = modal.querySelector('.chapter-version-preview');
    const point = e => { const q = e.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; };
    const collect = sel => Array.from(modal.querySelectorAll(sel), x => x.textContent).join('');
    return { modal: modal.matches(':modal'), a: a.toJSON(), b: b.toJSON(), d: d.toJSON(), w: innerWidth, h: innerHeight, listMax: l.scrollHeight - l.clientHeight, diffMax: r.scrollHeight - r.clientHeight,
      l: point(l), r: point(r), title: right.querySelector('h3').textContent, added: collect(diff + ' ins'), removed: collect(diff + ' del'), legend: collect('.chapter-history-legend'), meta: collect('.chapter-history-metadata') };
  }, HISTORY, DIFF);
  h.log('history-layout', base);
  assert(base.modal && base.a.width > 0 && base.b.width > 0 && base.a.right <= base.b.left + 1 && Math.abs(base.a.top - base.b.top) <= 1);
  assert(base.d.left >= -1 && base.d.top >= -1 && base.d.right <= base.w + 1 && base.d.bottom <= base.h + 1);
  assert(base.listMax > 0 && base.diffMax > 0, 'both history panes must scroll');
  assert.equal(base.title, 'v17 → v18');
  assert.equal(base.added, '添加全新');
  assert.equal(base.removed, '撤去其旧');
  assert.match(base.legend, /新增移除/);
  for (const label of ['分卷', '状态', '概要', '变更后卷', '变化概要']) assert(base.meta.includes(label));
  const offsets = () => h.eval(s => [...document.querySelectorAll(s + ' .chapter-history-list-scroll,' + s + ' .chapter-version-preview')].map(el => el.scrollTop), HISTORY);
  await h.wheel(base.l.x, base.l.y, 0, 280);
  const left = await h.until('left pane scrolls by wheel', async () => { const pos = await offsets(); return pos[0] > 0 && pos; });
  assert.equal(left[1], 0);
  await h.wheel(base.r.x, base.r.y, 0, 280);
  const right = await h.until('right pane scrolls independently', async () => { const pos = await offsets(); return pos[1] > 0 && pos; });
  assert.equal(right[0], left[0]);
  await selectVersion(h, 17, 16);
  assert.match(await text(h, DIFF + ' ins'), /撤去其旧/);
  await closeHistory(h);
  unchanged(h, before);
}

async function paginate(h) {
  const unique = n => '本版：' + String.fromCodePoint(0x4e00 + n) + '，历史标记';
  const rows = expectedRange(43, 1).reverse().map(version => envelope(version, chapter(ONE, { content: p(unique(version)) })));
  seed(h, book(A, { chapters: [rows.at(-1).chapter] }));
  seedVersions(h, rows);
  const before = snapshot(h);
  await h.launch();
  await opened(h);
  await openHistory(h, 43);
  assert.deepEqual(await versionNumbers(h), expectedRange(43, 24));
  // Select the final visible item first: v23 is not listed until auto-fetch.
  await selectVersion(h, 24, 23);
  assert.deepEqual(await versionNumbers(h), expectedRange(43, 4));
  const boundary = await h.eval(sel => {
    const root = document.querySelector(sel);
    return { newText: root.querySelector('ins')?.textContent, oldText: root.querySelector('del')?.textContent, all: root.textContent };
  }, DIFF);
  assert.equal(boundary.newText, String.fromCodePoint(0x4e00 + 24));
  assert.equal(boundary.oldText, String.fromCodePoint(0x4e00 + 23));
  assert(boundary.all.includes('历史标记'));
  await h.click(MORE);
  await poll(h, 'third page and terminal cursor', (dialog, more) => document.querySelectorAll(dialog + ' .chapter-version').length === 43 && document.querySelector(more).hidden, HISTORY, MORE);
  const all = await versionNumbers(h);
  assert.deepEqual(all, expectedRange(43, 1));
  assert.equal(new Set(all).size, 43);
  await selectVersion(h, 1, null);
  assert.match(await text(h, HISTORY + ' .chapter-history-summary'), /全部为新增内容/);
  assert((await text(h, DIFF + ' ins')).includes(unique(1)));
  assert.equal(await h.eval(s => !!document.querySelector(s + ' del'), DIFF), false);
  h.log('history-pages', { sizes: [20, 40, all.length], boundary, all });
  await closeHistory(h);
  unchanged(h, before);
}

async function restoreAndCheck(h, before, prior, version = 1) {
  await restoreNative(h, version, true);
  await poll(h, 'restore reports persisted success', (s, n) => document.querySelector(s + ' .book-dialog-status')?.textContent.includes('已恢复 v' + n), HISTORY, version);
  await diskRev(h, A, before.book.rev + 1);
  const after = disk(h), actual = after.chapters.find(ch => ch.id === ONE);
  const expected = { ...before.book.chapters.find(ch => ch.id === ONE), content: prior.content, words: Array.from(prior.content.replace(/<[^>]+>/g, '')).length };
  assert.deepEqual(actual, expected, 'restore only replaces body and its derived count');
  const latest = verifyVersion(h, before.histories[ONE], { source: 'restore', restoredFrom: version, content: prior.content });
  assert.deepEqual(latest.chapter, actual);
  assert.equal(await text(h, '#doc > p'), prior.content.slice(3, -4));
  assert.deepEqual(after.chapters.find(ch => ch.id === TWO), before.book.chapters.find(ch => ch.id === TWO));
  assert.deepEqual(snapshot(h).histories[TWO], before.histories[TWO]);
  await poll(h, 'restored entry is selected', (s, n) => !!document.querySelector(s + ' [data-version="' + n + '"][aria-pressed=true]'), HISTORY, latest.version);
  await expectSource(h, latest, '恢复自 v' + version);
  return latest;
}

async function restoreBody(h) {
  const { prior } = currentFixture(h, { state: 'final' });
  await h.launch();
  await opened(h);
  const before = snapshot(h), other = snapshot(h, B);
  await openHistory(h, 2);
  await selectVersion(h, 1, null);
  await restoreNative(h, 1, false);
  unchanged(h, before);
  await restoreAndCheck(h, before, prior);
  unchanged(h, other, B);
  await closeHistory(h);
}

async function publishLock(h) {
  const { live } = currentFixture(h);
  await h.launch();
  await opened(h);
  await chapterState(h, 'published');
  const baseline = snapshot(h), other = snapshot(h, B);
  assert.equal(baseline.book.chapters.find(ch => ch.id === ONE).state, 'published');
  for (const [sel, before] of [['#doc > h1', live.title], ['#doc > p', live.content.slice(3, -4)]]) {
    await selectEditor(h, sel);
    await h.text('不应写入的真实键入');
    assert.equal(await text(h, sel), before);
    assert.equal(await h.eval(s => document.querySelector(s).isContentEditable, sel), false);
  }
  await h.key('s', 2);
  await openHistory(h, 2);
  await selectVersion(h, 1, null);
  assert.equal(await h.eval(s => { const b = document.querySelector(s); return b.hidden && b.disabled; }, RESTORE), true);
  assert.match(await text(h, HISTORY + ' .book-dialog-status'), /发布.*不能恢复/);
  const expectedRev = baseline.book.rev;
  for (const [field, value] of Object.entries({ title: '有内容的有效标题', content: p('有内容的有效正文'), synopsis: '有效新概要', vol: '有效的新卷' })) {
    const target = structuredClone(baseline.book);
    target.chapters.find(ch => ch.id === ONE)[field] = value;
    await assert.rejects(invoke(h, 'write_book', { book: target, expectedRev, ...(field === 'content' ? { chapterId: ONE } : {}) }), /发布章节不可编辑/);
    unchanged(h, baseline);
  }
  await assert.rejects(invoke(h, 'restore_chapter_version', { id: A, chapterId: ONE, version: 1, expectedRev }), /发布章节不可恢复/);
  unchanged(h, baseline);
  unchanged(h, other, B);
  await closeHistory(h);
}

async function unlock(h) {
  const { prior } = currentFixture(h, { state: 'published' });
  await h.launch();
  await opened(h);
  assert.equal(await h.eval(() => document.querySelector('#doc').isContentEditable), false);
  await chapterState(h, 'draft');
  const human = await bodySave(h, A, ONE, '解锁后独有的手写正文');
  const before = snapshot(h);
  await openHistory(h, human.version);
  await expectSource(h, human, '手动保存');
  await selectVersion(h, 1, null);
  await restoreAndCheck(h, before, prior);
  assert.equal(disk(h).chapters[0].state, 'draft');
  await closeHistory(h);
}

module.exports = { layout, paginate, restoreBody, publishLock, unlock };
