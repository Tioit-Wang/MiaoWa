'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { A, B, ONE, TWO, SETTINGS_GOAL, p, chapter, book, seed, envelope, seedVersions, disk, snapshot, unchanged, invoke, opened, shelf, selectChapter, selectEditor, save, bodySave, setGoal, poll, dayInfo, liveDay, expectPairs, pair, expectFooter, cspProbe, workerProof } = require('./data-helpers.cjs');

async function singleGoal(h) {
  seed(h, book(A, { dailyWordGoal: 0 }), book(B, { dailyWordGoal: 19 }));
  await h.launch();
  const other = snapshot(h, B);
  await opened(h);
  await expectFooter(h, 0, 0);
  await setGoal(h, A, 8);
  await expectFooter(h, 0, 8);
  const settingsPath = path.join(h.paths.profile, 'settings.json');
  if (fs.existsSync(settingsPath)) assert(!Object.hasOwn(JSON.parse(fs.readFileSync(settingsPath, 'utf8')), 'dailyWordGoal'));
  assert.equal(await h.eval(async () => Object.hasOwn(await window.miaowa.settings.get(), 'dailyWordGoal')), false);
  const after = snapshot(h);
  await shelf(h);
  await opened(h, B);
  await expectFooter(h, 0, 19);
  await h.click('#btn-settings');
  await poll(h, 'settings available for B', () => !!document.querySelector('.st-dialog'));
  await h.click('.st-dialog [data-sec=book]');
  await poll(h, 'B settings maintain own goal', s => document.querySelector(s + ' input')?.value === '19', SETTINGS_GOAL);
  await h.click('.st-dialog [data-act=cancel]');
  await poll(h, 'settings closes', () => !document.querySelector('.st-dialog'));
  await shelf(h);
  await opened(h);
  await expectFooter(h, 0, 8);
  unchanged(h, after);
  unchanged(h, other, B);
}

async function realFirstLast(h) {
  seed(h, book());
  await h.launch();
  await cspProbe(h);
  await opened(h);
  const day = await liveDay(h);
  await bodySave(h, A, ONE, '山海', { day, allowBaseline: true });
  await expectPairs(h, A, day, []);
  await expectFooter(h, 0, 8);
  await bodySave(h, A, ONE, '云天', { day });
  await expectPairs(h, A, day, [pair(ONE, '山海', '云天')]);
  await expectFooter(h, 2, 8);
  await workerProof(h);
  await h.eval(() => {
    const holder = document.querySelector('#daily-goal');
    window.__dataFooterBusy = [];
    new MutationObserver(changes => {
      for (const change of changes) window.__dataFooterBusy.push(change.oldValue);
    }).observe(holder, { attributes: true, attributeFilter: ['aria-busy'], attributeOldValue: true });
  });
  await bodySave(h, A, ONE, '山河大海', { day });
  await expectPairs(h, A, day, [pair(ONE, '山海', '山河大海')]);
  await poll(h, 'third saved revision caused a fresh daily calculation', () => window.__dataFooterBusy.includes('true'));
  await expectFooter(h, 2, 8);
  await workerProof(h);
  h.log('first-latest-not-adjacent-or-cumulative', { writes: ['山海', '云天', '山河大海'], stages: [0, 2, 2], wouldBeAdjacent: 4, wouldBeCumulative: 6 });
}

async function formatting(h) {
  seed(h, book());
  await h.launch();
  await opened(h);
  const day = await liveDay(h);
  const before = await bodySave(h, A, ONE, '山海', { day, allowBaseline: true });
  await expectFooter(h, 0, 8);
  await selectEditor(h, '#doc > p');
  const formatted = await save(h, A, ONE, async () => {
    const actual = await h.eval(() => {
      const doc = document.querySelector('#doc');
      let edit = null;
      doc.addEventListener('input', event => { edit = { inputType: event.inputType, trusted: event.isTrusted }; }, { once: true });
      const command = document.execCommand('bold');
      return { command, edit, content: doc.querySelector(':scope > p')?.outerHTML };
    });
    assert(actual.command && actual.edit?.trusted, 'browser format command must produce actual trusted input');
    assert.match(actual.content || '', /<(?:b|strong)>/);
    h.log('real-format-input', actual);
  }, { day });
  assert.notEqual(formatted.chapter.content, before.chapter.content);
  const normalized = await h.eval(values => values.map(html => {
    const template = document.createElement('template');
    template.innerHTML = html;
    return template.content.textContent.replace(/\s+/g, '');
  }), [formatted.chapter.content, before.chapter.content]);
  assert.deepEqual(normalized, ['山海', '山海']);
  await expectPairs(h, A, day, [{ chapterId: ONE, before: before.chapter.content, after: formatted.chapter.content }]);
  await expectFooter(h, 0, 8);
}

async function replaceUndo(h) {
  seed(h, book());
  await h.launch();
  await opened(h);
  const day = await liveDay(h);
  await bodySave(h, A, ONE, '山海', { day, allowBaseline: true });
  await expectFooter(h, 0, 8);
  await bodySave(h, A, ONE, '山河', { day });
  await expectPairs(h, A, day, [pair(ONE, '山海', '山河')]);
  await expectFooter(h, 1, 8);
  await save(h, A, ONE, async () => {
    await h.key('z', 2);
    const afterUndo = await h.eval(() => ({ text: document.querySelector('#doc > p').textContent, undoLeft: document.queryCommandEnabled('undo') }));
    if (afterUndo.text !== '山海') {
      h.log('undo-unproven-using-author-reversal', afterUndo);
      await selectEditor(h, '#doc > p');
      await h.text('山海');
    } else h.log('trusted-keyboard-undo', afterUndo);
  }, { content: p('山海'), day });
  await expectPairs(h, A, day, []);
  await expectFooter(h, 0, 8);
}

async function multiChapter(h) {
  seed(h, book(A, { chapters: [chapter(), chapter(TWO)] }), book(B, { dailyWordGoal: 19 }));
  await h.launch();
  await opened(h);
  const day = await liveDay(h);
  const other = snapshot(h, B);
  await bodySave(h, A, ONE, '山海', { day, allowBaseline: true });
  await bodySave(h, A, ONE, '山河大海', { day });
  await expectFooter(h, 2, 8);
  await selectChapter(h, TWO);
  await bodySave(h, A, TWO, '甲', { day, allowBaseline: true });
  await bodySave(h, A, TWO, '甲乙', { day });
  const aPairs = [pair(ONE, '山海', '山河大海'), pair(TWO, '甲', '甲乙')];
  await expectPairs(h, A, day, aPairs);
  await expectFooter(h, 3, 8);
  const a = snapshot(h);
  assert.equal(a.book.rev, 14);
  unchanged(h, other, B);
  await shelf(h);
  await opened(h, B);
  await expectFooter(h, 0, 19);
  await bodySave(h, B, ONE, '日月', { day, allowBaseline: true });
  await bodySave(h, B, ONE, '日星月', { day });
  await expectPairs(h, B, day, [pair(ONE, '日月', '日星月')]);
  await expectFooter(h, 1, 19);
  const b = snapshot(h, B);
  assert.equal(b.book.rev, 12);
  await shelf(h);
  await opened(h);
  await expectPairs(h, A, day, aPairs);
  await expectFooter(h, 3, 8);
  unchanged(h, a);
  unchanged(h, b, B);
}

const restartRecord = h => path.join(h.paths.root, 'data-restart-ledger.json');
async function beforeRestart(h) {
  seed(h, book(A, { dailyWordGoal: 0 }), book(B, { dailyWordGoal: 19 }));
  await h.launch();
  await opened(h);
  const day = await liveDay(h, 240_000);
  await setGoal(h, A, 8);
  await bodySave(h, A, ONE, '山海', { day, allowBaseline: true });
  await bodySave(h, A, ONE, '山河大海', { day });
  await expectFooter(h, 2, 8);
  fs.writeFileSync(restartRecord(h), JSON.stringify({ a: snapshot(h), b: snapshot(h, B), proof: h.proof, day }), { flag: 'wx' });
}
async function afterRestart(h) {
  const ledger = JSON.parse(fs.readFileSync(restartRecord(h), 'utf8'));
  await h.launch();
  assert.notEqual(h.proof.pid, ledger.proof.pid, 'new Electron main process');
  // Runner additionally checks distinct process identities and sidecar exit between phases.
  assert.notEqual(h.proof.corePid, ledger.proof.corePid, 'new Rust sidecar process');
  await cspProbe(h);
  const day = await dayInfo(h);
  if (day.from !== ledger.day.from || day.to !== ledger.day.to) h.block('重启期间跨过真实本地午夜；无权调整系统钟，请在同一本地日内重跑');
  unchanged(h, ledger.a);
  unchanged(h, ledger.b, B);
  await opened(h);
  await expectPairs(h, A, day, [pair(ONE, '山海', '山河大海')]);
  await expectFooter(h, 2, 8);
  await workerProof(h);
  await shelf(h);
  await opened(h, B);
  await expectPairs(h, B, day, []);
  await expectFooter(h, 0, 19);
  await shelf(h);
  await opened(h);
  await expectFooter(h, 2, 8);
  unchanged(h, ledger.a);
  unchanged(h, ledger.b, B);
  h.log('restart-with-same-root', { before: ledger.proof, after: h.proof });
}

async function controlledMidnight(h) {
  const date = '2026-01-01T';
  const values = ['甲', '甲乙', '丙丁', '丙丁戊己'];
  const times = ['15:59:00Z', '15:59:59Z', '16:00:00Z', '16:00:01Z'];
  const rows = values.map((value, i) => envelope(i + 1, chapter(ONE, { content: p(value), words: value.length }), { savedAt: date + times[i] }));
  seed(h, book(A, { chapters: [rows.at(-1).chapter] }));
  seedVersions(h, rows);
  const baseline = snapshot(h);
  await h.launch();
  await h.cdp('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Shanghai' });
  await h.eval(instant => {
    const RealDate = Date;
    let now = RealDate.parse(instant);
    window.__dataSetWallTime = next => { now = RealDate.parse(next); };
    window.Date = new Proxy(RealDate, {
      apply() { return new RealDate(now).toString(); },
      construct(target, args, newTarget) { return Reflect.construct(target, args.length ? args : [now], newTarget); },
      get(target, key, receiver) { return key === 'now' ? () => now : Reflect.get(target, key, receiver); },
    });
  }, date + times[1]);
  await opened(h);
  const previous = await dayInfo(h);
  assert.equal(previous.timezone, 'Asia/Shanghai');
  assert.deepEqual([previous.from, previous.to], ['2025-12-31T16:00:00Z', '2026-01-01T16:00:00Z']);
  await expectPairs(h, A, previous, [pair(ONE, values[0], values[1])]);
  await expectFooter(h, 1, 8);
  const sameApp = h.proof;
  // Before opening the book the frozen test wall clock was exactly 1 s from midnight.
  // Advance only Date; the existing product timer must wake, without a click, focus event,
  // fake timeout, direct call to MW_DAILY_GOAL, navigation, or another write.
  await h.eval(instant => window.__dataSetWallTime(instant), date + times[3]);
  const next = await dayInfo(h);
  assert.equal(next.from, date + times[2]);
  assert.equal(next.to, '2026-01-02T16:00:00Z');
  await expectPairs(h, A, next, [pair(ONE, values[2], values[3])]);
  await expectFooter(h, 2, 8);
  assert.deepEqual(h.proof, sameApp);
  unchanged(h, baseline);
  h.log('controlled-date-timer-not-real-cross-day-write', { previous, next, seedTime: times, expectedIfCrossDayMixed: 4 });
}

module.exports = { singleGoal, realFirstLast, formatting, replaceUndo, multiChapter, beforeRestart, afterRestart, controlledMidnight };
