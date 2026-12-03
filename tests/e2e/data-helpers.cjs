'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const A = 'e2e-a', B = 'e2e-b', ONE = 'one', TWO = 'two';
const HISTORY = '.chapter-history[open]';
const MORE = HISTORY + ' .chapter-history-versions > header button';
const RESTORE = HISTORY + ' .chapter-history-diff-head .chapter-history-pane-head button';
const DIFF = HISTORY + ' .chapter-history-prose';
const SETTINGS_GOAL = '[data-book-daily-goal]';
const p = text => '<p>' + text + '</p>';
const iso = date => date.toISOString().replace('.000Z', 'Z');
const chapter = (id = ONE, overrides = {}) => ({ id, title: '合成章名-' + id, vol: '合成卷', synopsis: '当前概要', state: 'draft', content: p('旧正文'), words: 3, ...overrides });
const book = (id = A, overrides = {}) => ({ id, title: '隔离测试-' + id, genre: '测试', status: '构思中', color: '#304050', summary: '合成摘要', rev: 10, dailyWordGoal: 8, roles: [], lore: [], chapters: [chapter()], ...overrides });
const bookFile = (h, id) => path.join(h.paths.dataDir, 'books', id + '.json');
const versionsDir = (h, id, chapterId) => path.join(h.paths.dataDir, 'book-versions', id, chapterId);
const versionFile = (h, id, chapterId, version) => path.join(versionsDir(h, id, chapterId), String(version).padStart(8, '0') + '.json');
const readJSON = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function seedJSON(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data), { flag: 'wx' });
}
function seed(h, ...books) {
  assert(!h.win, 'seed before launch only');
  for (const row of books) seedJSON(bookFile(h, row.id), row);
}
function seedVersions(h, rows, { id = A, chapterId = ONE } = {}) {
  assert(!h.win, 'seed versions before launch only');
  for (const row of rows) seedJSON(versionFile(h, id, chapterId, row.version), row);
}
function envelope(version, snap, overrides = {}) {
  return { version, savedAt: '2025-01-01T00:05:00Z', bodySaved: true, source: 'human', chapter: snap, ...overrides };
}
const disk = (h, id = A) => readJSON(bookFile(h, id));
function versions(h, id = A, chapterId = ONE) {
  const dir = versionsDir(h, id, chapterId);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(name => /^\d+\.json$/.test(name)).map(name => {
    const file = path.join(dir, name), row = readJSON(file);
    assert.equal(row.version, Number(name.slice(0, -5)), 'envelope version equals filename');
    return { ...row, sha256: digest(file) };
  }).sort((x, y) => x.version - y.version);
}
function snapshot(h, id = A) {
  const stored = disk(h, id);
  const histories = Object.fromEntries(stored.chapters.map(ch => [ch.id, versions(h, id, ch.id)]));
  return { book: stored, bookHash: digest(bookFile(h, id)), histories };
}
function unchanged(h, before, id = A) {
  const after = snapshot(h, id);
  h.log('protected-state', { id, rev: [before.book.rev, after.book.rev], hash: [before.bookHash, after.bookHash], histories: Object.fromEntries(Object.entries(after.histories).map(([ch, rows]) => [ch, rows.map(({ version, sha256 }) => ({ version, sha256 }))])) });
  assert.deepEqual(after, before, 'book and version files unchanged');
}
function verifyVersion(h, before, { id = A, chapterId = ONE, source = 'human', bodySaved = true, content, restoredFrom, day, allowBaseline = false } = {}) {
  const after = versions(h, id, chapterId);
  const extra = after.slice(before.length);
  assert.deepEqual(after.slice(0, before.length), before, 'prior history files are unchanged');
  const old = before.at(-1)?.version || 0;
  assert(extra.length === 1 || allowBaseline && !old && extra.length === 2, 'expected one new version (plus a permitted legacy baseline)');
  if (extra.length === 2) {
    assert.equal(extra[0].version, 1);
    assert.equal(extra[0].source, 'baseline', 'legacy baseline has its own disk provenance');
    assert.equal(extra[0].bodySaved, false);
  }
  const row = extra.at(-1);
  assert.equal(row.version, old + extra.length);
  assert.equal(row.source, source);
  assert.equal(row.bodySaved, bodySaved);
  assert.equal(row.restoredFrom, restoredFrom);
  if (content !== undefined) assert.equal(row.chapter.content, content);
  if (day) assert(day.from <= row.savedAt && row.savedAt < day.to, 'real version timestamp lies in renderer local day');
  h.log('persisted-version', { id, chapterId, version: row.version, source, restoredFrom, bodySaved, savedAt: row.savedAt, sha256: row.sha256, content: row.chapter.content });
  return row;
}

const text = (h, selector) => h.eval(s => document.querySelector(s)?.textContent, selector);
const poll = (h, label, fn, ...args) => h.until(label, () => h.eval(fn, ...args));
const invoke = (h, cmd, args) => h.eval((name, parameters) => window.miaowa.invoke(name, parameters), cmd, args);
async function opened(h, id = A) {
  const sel = '#shelf.is-active #grid .book[data-id="' + id + '"]';
  await poll(h, 'shelf book ' + id, selector => !!document.querySelector(selector), sel);
  await h.click(sel);
  await poll(h, 'open book ' + id, target => window.MW_CURRENT_BOOK_ID === target && !document.querySelector('#chapter-state').disabled && !!document.querySelector('#doc > h1'), id);
}
async function shelf(h) {
  await h.click('#btn-home');
  await poll(h, 'shelf and hidden daily footer', () => !!document.querySelector('#shelf.is-active') && document.querySelector('#daily-goal').hidden);
}
async function selectChapter(h, id) {
  const sel = '#nav [data-chapter-id="' + id + '"]';
  await h.click(sel);
  await poll(h, 'chapter ' + id, s => document.querySelector(s)?.classList.contains('is-active'), sel);
}
async function selectEditor(h, selector) {
  await h.eval(s => {
    const node = document.querySelector(s);
    if (!node) throw Error('No editor node: ' + s);
    document.querySelector('#doc').focus();
    getSelection().selectAllChildren(node);
  }, selector);
}
async function save(h, id, chapterId, edit, { content, day, allowBaseline = false } = {}) {
  const before = snapshot(h, id);
  // Keep the input and shortcut adjacent so the production debounce does not save twice.
  await edit();
  await h.key('s', 2);
  await diskRev(h, id, before.book.rev + 1);
  const after = disk(h, id), ch = after.chapters.find(row => row.id === chapterId);
  if (content !== undefined) assert.equal(ch.content, content);
  const row = verifyVersion(h, before.histories[chapterId], { id, chapterId, content: ch.content, day, allowBaseline });
  assert.deepEqual(row.chapter, ch, 'version stores the actual saved chapter');
  for (const other of after.chapters.filter(item => item.id !== chapterId)) {
    assert.deepEqual(other, before.book.chapters.find(item => item.id === other.id));
    assert.deepEqual(versions(h, id, other.id), before.histories[other.id]);
  }
  return row;
}
async function bodySave(h, id, chapterId, value, options = {}) {
  assert.equal(await h.eval(() => document.querySelector('#doc').isContentEditable), true);
  await selectEditor(h, '#doc > p');
  const row = await save(h, id, chapterId, () => h.text(value), { content: p(value), ...options });
  assert.equal(await text(h, '#doc > p'), value);
  return row;
}
async function diskRev(h, id, expected) {
  await h.until('disk revision ' + id + '/' + expected, () => disk(h, id).rev >= expected);
  assert.equal(disk(h, id).rev, expected, 'exact book revision');
  await poll(h, 'renderer finished saving', () => !document.querySelector('#save-dot').classList.contains('saving') && !document.querySelector('#chapter-state').disabled);
}
async function chapterState(h, wanted, id = A, chapterId = ONE) {
  const before = snapshot(h, id);
  const index = { draft: 0, final: 1, published: 2 }[wanted];
  assert(Number.isInteger(index));
  await h.eval(() => document.querySelector('#chapter-state').focus());
  // A focused native select changes through real Chromium keyboard events, not a dispatched change event.
  await h.key(['Home', 'f', 'End'][index]);
  await poll(h, 'chapter state ' + wanted, target => {
    const el = document.querySelector('#chapter-state');
    return !el.disabled && el.value === target;
  }, wanted);
  await diskRev(h, id, before.book.rev + 1);
  const after = snapshot(h, id);
  const { rev, updatedAt, ...expected } = structuredClone(before.book);
  expected.chapters.find(ch => ch.id === chapterId).state = wanted;
  const { rev: actualRev, updatedAt: actualTime, ...actual } = after.book;
  assert.deepEqual(actual, expected, 'state mutation affects only target state and book stamp');
  assert.deepEqual(after.histories, before.histories, 'state mutation does not append body history');
  assert.equal(await h.eval(() => document.querySelector('#doc').isContentEditable), wanted !== 'published');
}
async function openHistory(h, selected) {
  await h.click('#btn-chapter-history');
  await poll(h, 'actual history diff', (dialog, diff, version) => !!document.querySelector(diff) && !!document.querySelector(dialog + ' .chapter-version[aria-pressed=true]' + (version == null ? '' : '[data-version="' + version + '"]')), HISTORY, DIFF, selected);
}
async function selectVersion(h, version, predecessor) {
  await h.click(HISTORY + ' .chapter-version[data-version="' + version + '"]');
  await poll(h, 'history selected and compared v' + version, (dialog, diff, n, prev) => {
    const selected = document.querySelector(dialog + ' [data-version="' + n + '"][aria-pressed=true]');
    const heading = document.querySelector(dialog + ' .chapter-history-diff h3');
    return selected && !!document.querySelector(diff) && heading?.textContent === (prev == null ? 'v' + n + ' · 初始版本' : 'v' + prev + ' → v' + n);
  }, HISTORY, DIFF, version, predecessor);
}
async function closeHistory(h) {
  await h.click(HISTORY + ' .book-dialog-head button');
  await poll(h, 'history closes', () => !document.querySelector('.chapter-history[open]'));
}
async function expectSource(h, row, label) {
  assert.equal(await text(h, HISTORY + ' [data-version="' + row.version + '"] .chapter-history-source'), label);
}
async function restoreNative(h, version, accept) {
  await poll(h, 'restore actionable for v' + version, s => !!document.querySelector(s + ':not([hidden]):not(:disabled)'), RESTORE);
  const results = await Promise.allSettled([h.confirmRestore(version, accept), h.click(RESTORE)]);
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  if (!accept) await poll(h, 'native cancel returns to usable restore', s => !!document.querySelector(s + ':not(:disabled):not([hidden])'), RESTORE);
}
async function setGoal(h, id, goal) {
  const before = snapshot(h, id);
  await h.click('#btn-settings');
  await poll(h, 'settings gear opens', () => !!document.querySelector('.st-dialog'));
  await h.click('.st-dialog [data-sec=book]');
  const input = SETTINGS_GOAL + ' input';
  await poll(h, 'book goal field', (s, old) => document.querySelector(s)?.value === String(old), input, before.book.dailyWordGoal);
  await h.click(input);
  await h.key('a', 2);
  await h.text(String(goal));
  await h.click(SETTINGS_GOAL + ' button');
  await poll(h, 'book goal successful save copy', s => /已保存目标|Goal saved/i.test(document.querySelector(s + ' [role=status]')?.textContent || ''), SETTINGS_GOAL);
  await diskRev(h, id, before.book.rev + 1);
  const after = snapshot(h, id);
  assert.equal(after.book.dailyWordGoal, goal);
  assert.deepEqual(after.histories, before.histories);
  await h.click('.st-dialog [data-act=cancel]');
  await poll(h, 'settings closes', () => !document.querySelector('.st-dialog'));
}

function dayInfo(h) {
  return h.eval(() => {
    const now = new Date(), y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
    const start = new Date(y, m, d), end = new Date(y, m, d + 1);
    return { from: start.toISOString().replace('.000Z', 'Z'), to: end.toISOString().replace('.000Z', 'Z'), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, remaining: end - now };
  });
}
async function liveDay(h, minimumMs = 120_000) {
  const day = await dayInfo(h);
  if (day.remaining < minimumMs) return h.block('真实当天用例距本地午夜不足 ' + minimumMs + ' ms，需在下一本地日重跑，未改系统钟');
  h.log('real-local-day', day);
  return day;
}
const pairs = (h, id, { from, to }) => invoke(h, 'read_daily_chapter_pairs', { id, from, to });
async function expectPairs(h, id, day, expected) {
  const result = await pairs(h, id, day);
  const ordered = arr => [...arr].sort((x, y) => x.chapterId.localeCompare(y.chapterId));
  assert.equal(result.rev, disk(h, id).rev);
  assert.deepEqual(ordered(result.pairs), ordered(expected));
  h.log('daily-pairs', { id, from: day.from, to: day.to, ...result });
}
function pair(chapterId, before, after) { return { chapterId, before: p(before), after: p(after) }; }
const footer = h => h.eval(() => {
  const holder = document.querySelector('#daily-goal'), bar = document.querySelector('#goal-bar'), target = document.querySelector('#foot-goal-target');
  return { hidden: holder.hidden, busy: holder.getAttribute('aria-busy'), count: document.querySelector('#foot-goal').textContent, target: target.textContent, targetHidden: target.hidden, trackHidden: bar.parentElement.hidden, pct: parseFloat(bar.style.width), value: bar.parentElement.getAttribute('aria-valuenow'), max: bar.parentElement.getAttribute('aria-valuemax') };
});
async function expectFooter(h, count, goal) {
  const expectedTarget = goal ? '/' + goal : '';
  const result = await h.until('daily footer ' + count + expectedTarget, async () => {
    const view = await footer(h);
    return !view.hidden && view.busy === 'false' && view.count === String(count) && view.target === expectedTarget && view;
  });
  assert.equal(result.targetHidden, !goal);
  assert.equal(result.trackHidden, !goal);
  if (goal) {
    assert(Math.abs(result.pct - Math.min(100, 100 * count / goal)) < 0.01);
    assert.equal(result.value, String(Math.min(count, goal)));
    assert.equal(result.max, String(goal));
  }
  h.log('daily-footer', result);
  return result;
}
async function cspProbe(h) {
  await h.eval(() => {
    window.__e2eDataCsp = [];
    addEventListener('securitypolicyviolation', e => window.__e2eDataCsp.push({ directive: e.violatedDirective, uri: e.blockedURI }));
  });
  await h.cdp('Target.setDiscoverTargets', { discover: true });
}
async function workerProof(h) {
  const result = await h.cdp('Target.getTargets', {});
  assert(result.targetInfos.some(target => target.type === 'worker'), 'nonzero product calculation created a dedicated Worker');
  const observation = await h.eval(() => ({ csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content, errors: window.__e2eDataCsp }));
  assert.match(observation.csp || '', /default-src 'self'/);
  assert.deepEqual(observation.errors.filter(item => item.directive.includes('worker') || item.uri.includes('daily-word')), []);
  h.log('product-worker', { ...observation, workers: result.targetInfos.filter(target => target.type === 'worker').map(target => ({ url: target.url, type: target.type })) });
}

module.exports = { A, B, ONE, TWO, HISTORY, MORE, RESTORE, DIFF, SETTINGS_GOAL, p, iso, chapter, book, seed, envelope, seedVersions, disk, versions, snapshot, unchanged, verifyVersion, text, poll, invoke, opened, shelf, selectChapter, selectEditor, save, bodySave, diskRev, chapterState, openHistory, selectVersion, closeHistory, expectSource, restoreNative, setGoal, dayInfo, liveDay, expectPairs, pair, footer, expectFooter, cspProbe, workerProof };
