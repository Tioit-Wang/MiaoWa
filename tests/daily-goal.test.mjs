import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { execFile, execFileSync } from 'node:child_process';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import vm from 'node:vm';
import electron from 'electron';

// Exercise the production Worker message handler, without Electron startup cost
// per input. The separate frontend fixture uses the same code in a real Worker.
function worker() {
  let reply;
  const self = {postMessage: data => { reply = data; }};
  vm.runInNewContext(readFileSync(new URL('../src/renderer/daily-word-worker.js', import.meta.url), 'utf8'), {self});
  return data => { reply = null; self.onmessage({data}); assert.ok(reply && !reply.error, reply?.error); return reply.count; };
}
const pair = (before, after, chapterId = 'a') => ({chapterId, before, after});

test('Worker agrees with exhaustive independent subsequence enumeration (3,969 short pairs)', () => {
  const compare = worker(), strings = [[]];
  for (let n = 1; n <= 5; n++) {
    for (let bits = 0; bits < 1 << n; bits++) strings.push(Array.from({length: n}, (_, i) => bits & 1 << i ? '𠀀' : '甲'));
  }
  for (const a of strings) {
    const subsets = Array.from({length: 1 << a.length}, (_, bits) => a.filter((_, i) => bits & 1 << i));
    for (const b of strings) {
      let longest = 0;
      for (const sub of subsets) {
        let i = 0;
        for (const cp of b) if (cp === sub[i]) i++;
        if (i === sub.length) longest = Math.max(longest, sub.length);
      }
      assert.equal(compare([pair(a.join(''), b.join(''))]), b.length - longest, JSON.stringify([a, b]));
    }
  }
});

function oracle(a, b) {
  const dp = Array.from({length: a.length + 1}, () => new Uint32Array(b.length + 1));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i][j - 1], dp[i - 1][j]);
    }
  }
  return b.length - dp[a.length][b.length];
}

test('Worker agrees with independent scalar DP across bit boundaries and input orientations', () => {
  const compare = worker(), alphabet = ['甲', '乙', '丙', '𠀀', '🌊', 'é', '!', '云'];
  let state = 0x7ba2ff;
  const sample = n => Array.from({length: n}, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return alphabet[state >>> 29];
  });
  for (const len of [31, 32, 33, 63, 64, 65, 95, 96, 97, 257]) {
    for (let i = 0; i < 12; i++) {
      const a = sample(len), b = sample(len + 30 + i);
      assert.equal(compare([pair(a.join(''), b.join(''))]), oracle(a, b), 'forward ' + len + '/' + i);
      assert.equal(compare([pair(b.join(''), a.join(''))]), oracle(b, a), 'reverse ' + len + '/' + i);
    }
  }
});

test('Worker cache never counts a deleted pair or reuses stale chapter text', () => {
  const compare = worker();
  assert.equal(compare([pair('甲', '甲乙'), pair('', '旧作', 'b')]), 3);
  assert.equal(compare([pair('甲', '甲乙')]), 1);
  assert.equal(compare([pair('甲', '甲乙丙')]), 2);
  assert.equal(compare([]), 0);
});

for (const [name, before, after, expected] of [
  ['30k common edges, one replacement', '甲'.repeat(15000) + '旧' + '乙'.repeat(15000), '甲'.repeat(15000) + '新' + '乙'.repeat(15000), 1],
  ['16k entire replacement', '甲'.repeat(16000), '乙'.repeat(16000), 16000],
  ['24k shared interior with unrelated ends, display-diff counterexample', '甲'.repeat(70) + '中'.repeat(24000) + '乙'.repeat(70), '丙'.repeat(70) + '中'.repeat(24000) + '丁'.repeat(70), 140],
  ['40k separated edits, small exact distance', '甲' + '旧'.repeat(40000) + '乙', '丙' + '旧'.repeat(40000) + '丁', 2],
  ['12k repeat-heavy reordered blocks', '甲'.repeat(6000) + '乙'.repeat(6000), '乙'.repeat(6000) + '甲'.repeat(6000), 6000],
  ['12k pure deletion around a common interior', '甲' + '乙'.repeat(12000) + '丙', '乙'.repeat(12000), 0],
  ['long edit with sparse supplementary code-point masks', Array.from({length: 6000}, (_, i) => String.fromCodePoint(0x20000 + i)).join(''), Array.from({length:6000}, (_, i) => String.fromCodePoint(0x20000 + (i + 60) % 6000)).join(''), 60],
]) test('Worker long: ' + name, t => {
  const compare = worker(), start = performance.now();
  assert.equal(compare([pair(before, after)]), expected);
  t.diagnostic(`${(performance.now() - start).toFixed(1)} ms (measurement, not a timing assertion)`);
});

async function runElectron(t, extra = {}) {
  const profile = await mkdtemp(path.join(process.env.PI_SCRATCH_DIR || tmpdir(), 'mw-daily-electron-'));
  t.after(() => rm(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}));
  const env = {...process.env, MW_DAILY_TEST_PROFILE: profile, ...extra};
  delete env.ELECTRON_RUN_AS_NODE;
  const runner = fileURLToPath(new URL('./fixtures/daily-goal-runner.cjs', import.meta.url));
  const args = [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), runner];
  const {stdout} = await promisify(execFile)(electron, args, {env, timeout: 55_000, windowsHide: true});
  const result = stdout.split(/\r?\n/).find(line => line.startsWith('MW_DAILY_TEST '));
  assert.ok(result, stdout);
  return JSON.parse(result.slice('MW_DAILY_TEST '.length));
}

test('Electron frontend fixture: real DOM and Worker, fake persistence', {timeout: 60_000}, async t => {
  const rows = await runElectron(t);
  assert.ok(rows.length >= 25, 'expected the frontend fixture to exercise at least 25 cases');
  for (const {name, error} of rows) await t.test(name, () => assert.equal(error, undefined));
});

const coreExe = process.platform === 'win32' ? 'miaowa-core.exe' : 'miaowa-core';
const bin = ['release', 'debug'].map(dir => fileURLToPath(new URL('../crates/miaowa-core/target/' + dir + '/' + coreExe, import.meta.url)))
  .filter(existsSync).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];

test('real Rust save/restart and daily-pairs contract feed the Electron renderer', {skip: !bin && 'Build miaowa-core first', timeout: 30_000}, async t => {
  const db = await mkdtemp(path.join(process.env.PI_SCRATCH_DIR || tmpdir(), 'mw-daily-core-'));
  t.after(() => rm(db, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}));
  const book = {id: 'restart', title: '重启测试', rev: 0, dailyWordGoal: 4,
    chapters: [{id: 'one', title: '正文', state: 'draft', content: ''}]};
  const writes = ['<p>旧正文</p>', '<p>旧正文中途写了很多字</p>', '<p>旧正文新&#x20000;🌊</p>'];
  // Avoid a test setup straddling UTC midnight when intentionally using real save times.
  const untilMidnight = 86_400_000 - Date.now() % 86_400_000;
  if (untilMidnight < 3000) await new Promise(resolve => setTimeout(resolve, untilMidnight + 100));
  let now;
  for (const content of writes) {
    book.chapters[0].content = content;
    const payload = {id: 1, cmd: 'write_book', args: {book, expectedRev: book.rev}};
    const output = execFileSync(bin, ['--data-dir=' + db], {input: JSON.stringify(payload) + '\n', encoding: 'utf8', timeout: 5000, windowsHide: true});
    const reply = output.trim().split(/\r?\n/).map(line => JSON.parse(line)).find(row => row.id === 1);
    assert.equal(reply?.ok, true, reply?.error || output);
    book.rev = reply.data.rev;
    now = reply.data.updatedAt;
  }
  const from = now.slice(0, 10) + 'T00:00:00Z';
  const to = new Date(Date.parse(from) + 86_400_000).toISOString().replace('.000Z', 'Z');
  const result = await runElectron(t, {MW_DAILY_TEST_CORE: bin, MW_DAILY_TEST_DB: db, MW_DAILY_TEST_NOW: now});
  assert.deepEqual(result, {goal: 4, request: ['read_daily_chapter_pairs', {id: 'restart', from, to}], view: ['3/4', '75%']});
});
