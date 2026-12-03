const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

const A = 'studio-a';
const B = 'studio-b';
const order = ['a1', 'a2', 'a3', 'b1', 'b2'];
const oldTitle = ' 第一章·渡口 ';
const chapter = (id, vol, title, paragraphs, synopsis) => ({
  id, vol, title, synopsis, state: 'draft', content: paragraphs.map(p => '<p>' + p + '</p>').join(''),
  words: [...paragraphs.join('').replace(/\s/g, '')].length,
});
const seedChapters = [
  chapter('a1', '上卷', '潮声', ['海岸潮声甲'], '甲章概要不可当正文'),
  chapter('a2', '上卷', oldTitle, ['古渡正文乙', ...Array.from({ length: 30 }, (_, i) => '渡口长段' + (i + 1) + '青山与灯')], '乙章概要不可当正文'),
  chapter('a3', '上卷', '云来' + '这是一段用于检查省略宽度的长标题'.repeat(4), ['长标题章正文丙'], '丙章概要不可当正文'),
  chapter('b1', '下卷', '月明', ['下卷月明正文丁'], '丁章异于摘要'),
  chapter('b2', '下卷', '回舟', ['回舟末章正文戊'], '戊章异于摘要'),
];
const extended = Array.from({ length: 5 }, (_, i) => chapter('b' + (i + 3), '下卷', '短题' + (i + 6), ['扩展正文己庚' + (i + 6)], '扩展异文' + (i + 6)));
const bookPath = (h, id = A) => path.join(h.paths.dataDir, 'books', id + '.json');
const settingsPath = h => path.join(h.paths.profile, 'settings.json');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function file(filePath) {
  const bytes = await fs.readFile(filePath);
  return { hash: hash(bytes), json: JSON.parse(bytes) };
}
const disk = (h, id) => file(bookPath(h, id));
const settings = h => file(settingsPath(h));
const row = id => '#nav .chap[data-chapter-id="' + id + '"]';
const chapterIds = book => book.chapters.map(ch => ch.id);
const byId = book => Object.fromEntries(book.chapters.map(ch => [ch.id, ch]));

async function seed(h, { numbering = true, ids = order, ten = false } = {}) {
  const root = path.resolve(h.paths.root);
  const scratch = path.resolve(process.env.PI_SCRATCH_DIR || root);
  const inside = (base, p) => {
    const rel = path.relative(base, path.resolve(p));
    return rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
  };
  // The shared runner passes its per-case scratch root in PI_SCRATCH_DIR.
  assert.ok(process.env.PI_SCRATCH_DIR && (scratch === root || inside(scratch, root)), 'seed root must be isolated scratch');
  for (const dir of [h.paths.dataDir, h.paths.profile]) {
    assert.ok(inside(root, dir), 'seed directory must be inside this case root');
    const actual = await fs.realpath(dir);
    assert.equal(path.resolve(actual).toLowerCase(), path.resolve(dir).toLowerCase(), 'seed directory must not redirect');
  }
  const chapters = ten ? [...seedChapters, ...extended] : ids.map(id => seedChapters.find(ch => ch.id === id));
  const book = (id, title, rev, chapters) => ({ id, title, rev, color: '#304050', genre: '测试', status: '构思中',
    dailyWordGoal: 0, roles: [], lore: [], chapters, createdAt: '2025-01-01T00:00:00Z', updatedAt: '2025-01-01T00:00:00Z' });
  await fs.mkdir(path.dirname(bookPath(h)), { recursive: true });
  await fs.mkdir(h.paths.profile, { recursive: true });
  for (const name of [path.dirname(bookPath(h)), settingsPath(h)]) {
    const info = await fs.lstat(name).catch(error => { if (error.code !== 'ENOENT') throw error; });
    assert.ok(!info?.isSymbolicLink(), 'seed path must not redirect');
  }
  await fs.writeFile(bookPath(h), JSON.stringify(book(A, 'E2E 写作台甲', 7, chapters)), { flag: 'wx' });
  await fs.writeFile(bookPath(h, B), JSON.stringify(book(B, 'E2E 写作台乙', 17, [chapter('a1', '旁卷', '潮声', ['另一本对照正文'], '对照概要')])), { flag: 'wx' });
  const initial = await settings(h).then(result => result.json, error => {
    if (error.code === 'ENOENT') return {};
    throw error;
  });
  const prefs = { ...initial, onboardingDone: true, theme: 'light', locale: 'zh-CN', network: { mode: 'none' } };
  if (numbering == null) delete prefs.showChapterNumbers;
  else prefs.showChapterNumbers = numbering;
  await fs.writeFile(settingsPath(h), JSON.stringify(prefs));
}

async function open(h, id = A) {
  const card = '#shelf.is-active .book[data-id="' + id + '"]';
  await h.until('书架就绪：' + id, () => h.eval(selector => !!document.querySelector(selector) && !!document.querySelector('#btn-settings'), card));
  await h.click(card);
  await h.until('写作台就绪：' + id, () => h.eval(bookId => window.MW_CURRENT_BOOK_ID === bookId && !!document.querySelector('#studio.is-active #doc > h1') && !document.querySelector('#chapter-state').disabled, id));
}
async function back(h) {
  await h.click('#btn-home');
  await h.until('返回书架', () => h.eval(() => !!document.querySelector('#shelf.is-active') && window.MW_CURRENT_BOOK_ID === null));
}
async function mode(h, name) {
  const s = '.nav-tools [data-mode="' + name + '"]';
  await h.click(s);
  await h.until('目录模式 ' + name, () => h.eval((selector, mode) => document.querySelector(selector)?.getAttribute('aria-pressed') === 'true' && !!document.querySelector('#nav .chap.outline') === (mode === 'outline'), s, name));
}
async function active(h, id, expected, num) {
  const value = await h.eval(() => {
    const doc = document.querySelector('#doc'), title = doc.querySelector('h1');
    return { id: window.MW_AI_CONTEXT().chapter.id,
      current: [...document.querySelectorAll('#nav .chap[aria-current="true"]')].map(el => el.dataset.chapterId),
      marked: [...document.querySelectorAll('#nav .chap.is-active')].map(el => el.dataset.chapterId),
      title: title.textContent, prefix: getComputedStyle(title, '::before').content,
      body: [...doc.querySelectorAll('p')].map(p => p.textContent), words: document.querySelector('#foot-chars').textContent };
  });
  assert.equal(value.id, id);
  assert.deepEqual(value.current, [id]);
  assert.deepEqual(value.marked, [id]);
  assert.equal(value.title, expected.title);
  const body = [...expected.content.matchAll(/<p>(.*?)<\/p>/g)].map(m => m[1]);
  assert.deepEqual(value.body, body);
  assert.equal(Number(value.words.replace(/\D/g, '')), expected.words);
  assert.equal(value.prefix, num == null ? 'none' : JSON.stringify('第' + num + '章'));
  return value;
}
async function checkRows(h, ids, numberOn = true) {
  const rows = await h.eval(() => [...document.querySelectorAll('#nav .chap[data-chapter-id]')].map(el => {
    const number = el.querySelector('.chapter-number');
    return { id: el.dataset.chapterId, number: number.textContent, visible: number.getClientRects().length > 0 };
  }));
  assert.deepEqual(rows.map(r => r.id), ids);
  for (const [i, r] of rows.entries()) {
    assert.equal(r.visible, numberOn, r.id + ' number visibility');
    if (numberOn) assert.equal(r.number, '第' + (i + 1) + '章', r.id);
  }
}
async function layout(h, id, expectedExcerpt, numbering = true, long = false) {
  const layout = await h.eval(selector => {
    const el = document.querySelector(selector);
    const box = s => {
      const n = s ? el.querySelector(s) : el;
      const r = n.getBoundingClientRect();
      return { x: r.x, right: r.right, y: r.y, bottom: r.bottom, midY: r.y + r.height / 2,
        width: r.width, scroll: n.scrollWidth, text: n.textContent };
    };
    return { row: box(), number: box('.chapter-number'), title: box('.nm'), excerpt: box('.nav-excerpt'), icon: box('.nav-glyph') };
  }, row(id));
  const { row: r, number: n, title: t, excerpt: e, icon } = layout;
  h.log('outline-geometry-' + id, layout);
  assert.equal(e.text, expectedExcerpt, '摘要来自该章正文，不应挪到别章或使用概要');
  assert.ok(e.y >= t.bottom && Math.abs(e.x - t.x) <= 1, '摘要位于标题下方并对齐');
  assert.ok(t.width >= r.width / 2 && t.right <= r.right + 1, '标题轨道足够宽且不越界');
  if (numbering) {
    assert.ok(n.width > 0 && n.x >= icon.right && t.x >= n.right, '图标、编号、标题从左到右');
    assert.ok(Math.abs(t.midY - n.midY) <= 1, '编号与标题垂直中心对齐');
  } else {
    assert.equal(n.width, 0);
    assert.ok(t.x >= icon.right && Math.abs(t.midY - icon.midY) <= 1, '编号关闭保留两列');
  }
  if (long) assert.ok(t.scroll > t.width, '长标题确实触发截断');
}

// Observes production events and DOM identity without changing selection, nodes or handlers.
async function watch(h) {
  await h.eval(() => {
    window.__studioE2E?.stop();
    const q = s => document.querySelector(s);
    const nav = q('#nav'), doc = q('#doc');
    const rows = Array.from(nav.children), h1 = doc.querySelector('h1'), p = doc.querySelector('p');
    const records = [], events = [];
    const observer = new MutationObserver(batch => records.push(batch.map(m => [m.addedNodes.length, m.removedNodes.length])));
    observer.observe(nav, { childList: true });
    const listener = e => {
      const target = e.target instanceof Element ? e.target : null;
      const dt = e.dataTransfer;
      // Bubble-phase dragstart sees the DataTransfer authored by the real nav listener.
      events.push({ type: e.type, trusted: e.isTrusted, id: target?.closest('[data-chapter-id]')?.dataset.chapterId ?? null,
        ask: !!target?.closest('#composer-shell'), types: dt ? [...dt.types] : [], allowed: dt?.effectAllowed, effect: dt?.dropEffect,
        editor: !!target?.closest('#doc'),
        x: e.clientX, y: e.clientY,
        custom: e.type === 'dragstart' ? dt?.getData('application/x-miaowa-reference') : undefined,
        key: e.type === 'keydown' ? e.key : undefined,
      });
      if (events.length > 250) events.shift();
    };
    const types = ['dragstart', 'dragenter', 'dragover', 'drop', 'dragend', 'keydown'];
    for (const type of types) document.addEventListener(type, listener);
    const detachedDragEnd = e => { if (!e.target.isConnected) listener(e); };
    for (const r of rows) r.addEventListener('dragend', detachedDragEnd);
    window.__studioE2E = {
      read() { return { records, events, rowIdentity: rows.length === nav.children.length && rows.every((r, i) => nav.children[i] === r),
        editorIdentity: h1 === doc.querySelector('h1') && p === doc.querySelector('p'), head: doc.querySelector('h1').textContent,
        markup: doc.innerHTML, edScroll: q('#ed-scroll').scrollTop, navScroll: nav.scrollTop,
        id: window.MW_AI_CONTEXT()?.chapter.id, active: q('#nav .chap[aria-current="true"]')?.dataset.chapterId,
        order: [...nav.querySelectorAll('.chap')].map(el => el.dataset.chapterId),
        hint: [...nav.querySelectorAll('.drop-before, .drop-after')].map(el => [el.dataset.chapterId, el.classList.contains('drop-after') ? 'after' : 'before']),
        dragging: nav.querySelectorAll('.is-dragging').length, studio: !!q('#studio.is-active') }; },
      stop() {
        observer.disconnect();
        for (const type of types) document.removeEventListener(type, listener);
        for (const r of rows) r.removeEventListener('dragend', detachedDragEnd);
      },
    };
  });
  return observe(h);
}
const observe = h => h.eval(() => window.__studioE2E.read());
async function point(h, selector, vertical = 0.5) {
  return h.eval((s, fraction) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const x = Math.floor(r.left + r.width / 2), y = Math.floor(r.top + r.height * fraction);
    return el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  }, selector, vertical);
}
async function wheelTo(h, selector, pane) {
  for (let i = 0; i < 8; i++) {
    if (await point(h, selector)) return;
    const pos = await point(h, pane);
    assert.ok(pos, '滚动容器须可命中：' + pane);
    const before = await h.eval(s => document.querySelector(s).scrollTop, pane);
    await h.wheel(pos.x, pos.y, 0, 132);
    await h.until('滚轮使目标容器实际滚动：' + pane, () => h.eval((s, old) => document.querySelector(s).scrollTop > old, pane, before));
  }
  assert.ok(await point(h, selector), '滚动后未命中：' + selector);
}

async function noWrite(h, before, id = A) {
  // Negative persistence observation, not a performance threshold. Span the 650 ms
  // production autosave debounce and sample; a final read detects writes even if a
  // timer did not run during the animation/mouse-release frame.
  const deadline = Date.now() + 850;
  do {
    assert.equal((await disk(h, id)).hash, before.hash, '禁止零工作写入或改变书稿');
    await delay(55);
  } while (Date.now() < deadline);
  const after = await disk(h, id);
  assert.equal(after.json.rev, before.json.rev);
  assert.equal(after.hash, before.hash);
}
async function reordered(h, before, ids) {
  await h.until('拖放自动写入真实 Rust', async () => (await disk(h)).json.rev > before.json.rev);
  const after = await disk(h);
  assert.equal(after.json.rev, before.json.rev + 1, '有效落点只写一次');
  assert.deepEqual(chapterIds(after.json), ids);
  assert.deepEqual(byId(after.json), byId(before.json), '只改顺序，不改章节属性或原稿');
  const persisted = await h.eval(id => window.miaowa.invoke('read_book', { id }), A);
  assert.equal(persisted.rev, after.json.rev);
  assert.deepEqual(chapterIds(persisted), ids);
  await noWrite(h, after);
  return after;
}

module.exports = { A, B, order, oldTitle, seed, disk, settings, row, byId, chapterIds, open, back, mode,
  active, checkRows, layout, watch, observe, point, wheelTo, noWrite, reordered };
