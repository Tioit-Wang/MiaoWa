/* ============================================================
   妙蛙写作 · 章节完整版本（Rust 核心端到端）
   直接跑真实的 miaowa-core 侧车，用它的 JSON 行协议验证：
     · create_book / write_book 成功后才落版本；
     · 只改角色 / 设定不落章节版本；
     · args.chapterId 点名的章节即使没变也落一份；
     · 乐观锁冲突失败不留幽灵版本；
     · 老库第一次改动保留原稿（原稿 = 第一版）；
     · 路径安全、分页方向、版本唯一。

   跑：node --test tests/chapter-versions.test.mjs
   需要先构建核心：pnpm run build:core（没有二进制时自动 skip）
   ============================================================ */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, statSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exe = process.platform === 'win32' ? 'miaowa-core.exe' : 'miaowa-core';
const BIN = [
  path.join(root, 'crates/miaowa-core/target/release', exe),
  path.join(root, 'crates/miaowa-core/target/debug', exe),
].filter(existsSync).sort((a,b)=>statSync(b).mtimeMs-statSync(a).mtimeMs)[0];

const needsCore = (name, fn) =>
  test(name, async (t) => {
    if (!BIN) {
      t.skip('没有构建 miaowa-core：先跑 pnpm run build:core');
      return;
    }
    await fn(t);
  });

/* ---------------- 侧车会话 ---------------- */

function session(sharedDir) {
  const dir = sharedDir ?? mkdtempSync(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'miaowa-cv-'));
  const proc = spawn(BIN, [`--data-dir=${dir}`], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  const errs = [];
  let seq = 0;

  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (b) => errs.push(b));
  createInterface({ input: proc.stdout }).on('line', (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const slot = pending.get(msg.id);
    if (slot) {
      pending.delete(msg.id);
      slot(msg);
    }
  });

  /** 发一条请求，拿到完整响应（ok 或 error 都返回） */
  const raw = (cmd, args = {}) => {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`核心无响应：${cmd}\nstderr: ${errs.join('')}`));
      }, 15000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      proc.stdin.write(`${JSON.stringify({ id, cmd, args })}\n`);
    });
  };

  /** 发一条请求，失败就抛（错误信息带上 stderr 方便看日志） */
  const call = async (cmd, args = {}) => {
    const msg = await raw(cmd, args);
    if (!msg.ok) throw new Error(msg.error);
    return msg.data;
  };

  const close = () => {
    proc.kill();
    if (!sharedDir) rmSync(dir, { recursive: true, force: true });
  };

  return { dir, raw, call, close, errors: () => errs.join('') };
}

/** 某个章节在盘上的版本文件名（排序后） */
const versionFiles = (dir, bookId, chapterId) => {
  const p = path.join(dir, 'book-versions', bookId, chapterId);
  if (!existsSync(p)) return [];
  return readdirSync(p).filter((n) => n.endsWith('.json')).sort();
};

/** 直接把一本书写进 books/ 目录，模拟老版本客户端留下的文件 */
function seedBookFile(dir, book) {
  const books = path.join(dir, 'books');
  mkdirSync(books, { recursive: true });
  writeFileSync(path.join(books, `${book.id}.json`), JSON.stringify(book, null, 2));
}

const seedBook = (over = {}) => ({
  id: 'bold',
  title: '长夜渡',
  genre: '悬疑',
  color: '#2F4356',
  status: '连载中',
  place: '卷一',
  createdAt: '2025-01-01T00:00:00Z',
  updatedAt: '2025-01-01T00:00:00Z',
  rev: 7,
  chapters: [
    { id: 'c-1', vol: '卷一', title: '第一章 雨夜来客', state: 'draft', content: '<p>雨下了一夜</p>', words: 6 },
    { id: 'c-2', vol: '卷一', title: '第二章 井', state: 'draft', content: '<p>井里有水</p>', words: 5 },
  ],
  roles: [{ id: 'r-1', name: '沈砚', sub: '捕头', main: true, intro: '', personality: '', states: [] }],
  lore: [{ id: 'l-1', name: '井底的水', cat: '地址', desc: '咸的', aliases: [] }],
  ...over,
});

/* ---------------- 建书就落版本 ---------------- */

needsCore('create_book：新建的章节立刻有一份完整版本', async () => {
  const c = session();
  try {
    const book = await c.call('create_book', { title: '新书', genre: '志怪' });
    const chId = book.chapters[0].id;

    const listed = await c.call('list_chapter_versions', { id: book.id, chapterId: chId });
    assert.equal(listed.total, 1);
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0].version, 1);
    assert.equal(listed.items[0].title, '第一章');
    assert.equal(listed.items[0].words, 0);
    assert.equal(typeof listed.items[0].savedAt, 'string');
    assert.ok(listed.items[0].savedAt.length > 0);

    const full = await c.call('read_chapter_version', { id: book.id, chapterId: chId, version: 1 });
    assert.equal(full.id, chId, '读出来是完整的一章');
    assert.equal(full.title, '第一章');
    assert.equal(full.content, '');
    assert.equal(full.vol, '卷一');
    assert.equal(full.state, 'draft');

    assert.deepEqual(versionFiles(c.dir, book.id, chId), ['00000001.json']);
  } finally {
    c.close();
  }
});

/* ---------------- 只有章节变化才落版本 ---------------- */

needsCore('只改角色 / 设定：不产生章节版本', async () => {
  const c = session();
  try {
    seedBookFile(c.dir, seedBook());
    // 老书没有版本历史，先不动章节保存一次
    const first = await c.call('read_book', { id: 'bold' });
    const meta = await c.call('write_book', { book: first, expectedRev: first.rev });
    assert.equal(meta.rev, 8);

    const after = await c.call('read_book', { id: 'bold' });
    after.roles.push({ id: 'r-2', name: '阿七', sub: '', main: false, intro: '', personality: '', states: [] });
    after.lore.push({ id: 'l-2', name: '供品', cat: '事件', desc: '每年一次', aliases: [] });
    after.title = '长夜渡 · 修订';
    await c.call('write_book', { book: after, expectedRev: after.rev });

    assert.deepEqual(versionFiles(c.dir, 'bold', 'c-1'), [], '章节没动就不该有版本');
    assert.deepEqual(versionFiles(c.dir, 'bold', 'c-2'), []);
    const listed = await c.call('list_chapter_versions', { id: 'bold', chapterId: 'c-1' });
    assert.equal(listed.total, 0);
    assert.deepEqual(listed.items, []);
  } finally {
    c.close();
  }
});

needsCore('写章节：落新版本，最新在前，可读回完整正文', async () => {
  const c = session();
  try {
    seedBookFile(c.dir, seedBook());
    let book = await c.call('read_book', { id: 'bold' });
    book.chapters[0].content = '<p>雨下了一夜</p><p>天亮时才停</p>';
    book.chapters[0].words = 10;
    book = { ...book, rev: (await c.call('write_book', { book, expectedRev: book.rev })).rev };

    const listed = await c.call('list_chapter_versions', { id: 'bold', chapterId: 'c-1' });
    assert.equal(listed.total, 2, '原稿 + 新稿');
    assert.equal(listed.items[0].version, 2, '最新在前');
    assert.equal(listed.items[1].version, 1);
    assert.equal(listed.items[0].words, 10, '字数由核心重算：去掉标签后的字符数');
    assert.equal(listed.items[0].title, '第一章 雨夜来客');

    const v1 = await c.call('read_chapter_version', { id: 'bold', chapterId: 'c-1', version: 1 });
    assert.equal(v1.content, '<p>雨下了一夜</p>', '老稿原文还在');
    const v2 = await c.call('read_chapter_version', { id: 'bold', chapterId: 'c-1', version: 2 });
    assert.equal(v2.content, '<p>雨下了一夜</p><p>天亮时才停</p>');

    // 没动过的章节（c-2）一条都没有
    assert.equal((await c.call('list_chapter_versions', { id: 'bold', chapterId: 'c-2' })).total, 0);
  } finally {
    c.close();
  }
});

needsCore('args.chapterId：章节没变也存一份（编辑器自动保存走这条路）', async () => {
  const c = session();
  try {
    const book = await c.call('create_book', { title: '新书' });
    const chId = book.chapters[0].id;

    const same = await c.call('read_book', { id: book.id });
    await c.call('write_book', { book: same, expectedRev: same.rev, chapterId: chId });

    const listed = await c.call('list_chapter_versions', { id: book.id, chapterId: chId });
    assert.equal(listed.total, 2, '点名保存也留一份');
    assert.equal(listed.items[0].version, 2);
    assert.equal(listed.items[1].version, 1);

    // 不存在的 chapterId：不落版本也不报错
    await c.call('write_book', { book: (await c.call('read_book', { id: book.id })), expectedRev: 2, chapterId: 'c-nope' });
    assert.equal((await c.call('list_chapter_versions', { id: book.id, chapterId: chId })).total, 2);
  } finally {
    c.close();
  }
});

/* ---------------- 冲突不留幽灵版本 ---------------- */

needsCore('乐观锁冲突：写入被拒，一个版本都不落', async () => {
  const c = session();
  try {
    seedBookFile(c.dir, seedBook());
    const book = await c.call('read_book', { id: 'bold' });
    book.chapters[0].content = '<p>不该被保存的正文</p>';
    book.chapters[0].words = 8;

    const rejected = await c.raw('write_book', { book, expectedRev: book.rev - 1, chapterId: 'c-1' });
    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /conflict/);

    assert.deepEqual(versionFiles(c.dir, 'bold', 'c-1'), [], '没有幽灵版本');
    const listed = await c.call('list_chapter_versions', { id: 'bold', chapterId: 'c-1' });
    assert.equal(listed.total, 0);

    // 书本身也没被改
    const disk = await c.call('read_book', { id: 'bold' });
    assert.equal(disk.chapters[0].content, '<p>雨下了一夜</p>');
    assert.equal(disk.rev, 7);
  } finally {
    c.close();
  }
});

/* ---------------- 老库原稿 ---------------- */

needsCore('老库第一次改章节：原稿自动成为第一版', async () => {
  const c = session();
  try {
    seedBookFile(c.dir, seedBook());
    const book = await c.call('read_book', { id: 'bold' });
    book.chapters[1].content = '<p>井早就干了</p>';
    book.chapters[1].words = 6;
    await c.call('write_book', { book, expectedRev: book.rev });

    assert.deepEqual(versionFiles(c.dir, 'bold', 'c-2'), ['00000001.json', '00000002.json']);
    const first = await c.call('read_chapter_version', { id: 'bold', chapterId: 'c-2', version: 1 });
    assert.equal(first.content, '<p>井里有水</p>', '原稿留住了');
    const second = await c.call('read_chapter_version', { id: 'bold', chapterId: 'c-2', version: 2 });
    assert.equal(second.content, '<p>井早就干了</p>');

    // 再改一次只多一版，不会重复存原稿
    const again = await c.call('read_book', { id: 'bold' });
    again.chapters[1].content = '<p>井早就干了</p><p>连泥都没有</p>';
    again.chapters[1].words = 13;
    await c.call('write_book', { book: again, expectedRev: again.rev });
    assert.deepEqual(versionFiles(c.dir, 'bold', 'c-2'), [
      '00000001.json',
      '00000002.json',
      '00000003.json',
    ]);
  } finally {
    c.close();
  }
});

/* ---------------- 唯一性 / 分页 ---------------- */

needsCore('连续点名保存：版本号唯一递增，绝不互相覆盖', async () => {
  const c = session();
  try {
    const book = await c.call('create_book', { title: '新书' });
    const chId = book.chapters[0].id;
    let rev = book.rev;
    for (let i = 0; i < 4; i += 1) {
      const cur = await c.call('read_book', { id: book.id });
      rev = (await c.call('write_book', { book: cur, expectedRev: rev, chapterId: chId })).rev;
    }
    const files = versionFiles(c.dir, book.id, chId);
    assert.deepEqual(files, [
      '00000001.json',
      '00000002.json',
      '00000003.json',
      '00000004.json',
      '00000005.json',
    ]);
    const listed = await c.call('list_chapter_versions', { id: book.id, chapterId: chId });
    assert.deepEqual(
      listed.items.map((x) => x.version),
      [5, 4, 3, 2, 1]
    );
  } finally {
    c.close();
  }
});

needsCore('list_chapter_versions 分页：最新在前、越界为空、pageSize 有上限', async () => {
  const c = session();
  try {
    const book = await c.call('create_book', { title: '新书' });
    const chId = book.chapters[0].id;
    let rev = book.rev;
    for (let i = 0; i < 4; i += 1) {
      const cur = await c.call('read_book', { id: book.id });
      rev = (await c.call('write_book', { book: cur, expectedRev: rev, chapterId: chId })).rev;
    }

    const p1 = await c.call('list_chapter_versions', { id: book.id, chapterId: chId, page: 1, pageSize: 2 });
    assert.equal(p1.total, 5);
    assert.deepEqual(p1.items.map((x) => x.version), [5, 4]);

    const p2 = await c.call('list_chapter_versions', { id: book.id, chapterId: chId, page: 2, pageSize: 2 });
    assert.deepEqual(p2.items.map((x) => x.version), [3, 2]);

    const p4 = await c.call('list_chapter_versions', { id: book.id, chapterId: chId, page: 9, pageSize: 2 });
    assert.equal(p4.total, 5);
    assert.deepEqual(p4.items, []);

    const huge = await c.call('list_chapter_versions', { id: book.id, chapterId: chId, pageSize: 100000 });
    assert.equal(huge.items.length, 5);
  } finally {
    c.close();
  }
});

/* ---------------- 路径安全 ---------------- */

needsCore('非法 id 一律拒绝：不越出 book-versions 目录', async () => {
  const c = session();
  try {
    const book = await c.call('create_book', { title: '新书' });
    for (const bad of ['../escape', 'a/b', '..', '', 'a\\b']) {
      const listed = await c.raw('list_chapter_versions', { id: book.id, chapterId: bad });
      assert.equal(listed.ok, false, `chapterId=${JSON.stringify(bad)} 必须被拒`);
      const read = await c.raw('read_chapter_version', { id: book.id, chapterId: bad, version: 1 });
      assert.equal(read.ok, false, `read chapterId=${JSON.stringify(bad)} 必须被拒`);
    }
    const badBook = await c.raw('list_chapter_versions', { id: '../x', chapterId: book.chapters[0].id });
    assert.equal(badBook.ok, false);
    assert.equal(existsSync(path.join(c.dir, '..', 'escape')), false);

    // 章节 id 里带穿越串时，写书本身成功，但不会在版本目录外落文件
    const evil = await c.call('read_book', { id: book.id });
    evil.chapters.push({ id: '../escape', vol: '卷一', title: '坏章', state: 'draft', content: '<p>x</p>', words: 1 });
    await c.call('write_book', { book: evil, expectedRev: evil.rev });
    assert.equal(existsSync(path.join(c.dir, '..', 'escape')), false);
    assert.equal(existsSync(path.join(c.dir, 'escape')), false);
    assert.ok(!existsSync(path.join(c.dir, 'book-versions', '..', 'escape')));
  } finally {
    c.close();
  }
});

needsCore('读不存在的版本 / 章节：明确报错而不是空结果', async () => {
  const c = session();
  try {
    const book = await c.call('create_book', { title: '新书' });
    const chId = book.chapters[0].id;
    const missingVersion = await c.raw('read_chapter_version', { id: book.id, chapterId: chId, version: 9 });
    assert.equal(missingVersion.ok, false);
    const missingChapter = await c.raw('read_chapter_version', { id: book.id, chapterId: 'c-none', version: 1 });
    assert.equal(missingChapter.ok, false);
    const noVersion = await c.raw('read_chapter_version', { id: book.id, chapterId: chId });
    assert.equal(noVersion.ok, false);
    // 没有版本的章节列表是空，而不是报错
    const listed = await c.call('list_chapter_versions', { id: book.id, chapterId: 'c-none' });
    assert.deepEqual(listed, { items: [], total: 0 });
  } finally {
    c.close();
  }
});

/* ---------------- 历史写不下去时的契约 ---------------- */

needsCore('版本目录写不进去：整次保存失败，正文不更新也不留半条历史', async () => {
  const c = session();
  let blocked = null;
  try {
    const book = await c.call('create_book', { title: '新书' });
    const chId = book.chapters[0].id;
    const before = await c.call('read_book', { id: book.id });

    // 把版本目录换成同名文件 → 建目录 / 落版本必然失败
    const versionsDir = path.join(c.dir, 'book-versions', book.id);
    rmSync(versionsDir, { recursive: true, force: true });
    writeFileSync(versionsDir, 'not a directory');
    blocked = versionsDir;

    const edited = structuredClone(before);
    edited.chapters[0].content = '<p>这段正文不该落盘</p>';
    const res = await c.raw('write_book', { book: edited, expectedRev: before.rev });
    assert.equal(res.ok, false, '历史存不下就必须让这次保存失败');
    assert.match(res.error, /章节版本/);

    // 正文没被更新（不会出现「报了失败但文件已改」）
    const disk = await c.call('read_book', { id: book.id });
    assert.equal(disk.chapters[0].content, '', '正文不能被写进去');
    assert.equal(disk.rev, before.rev, 'rev 也不能推进');

    // 恢复目录后可以正常保存，且只多出一条历史
    rmSync(blocked, { force: true });
    blocked = null;
    const ok = await c.call('write_book', { book: edited, expectedRev: before.rev });
    assert.equal(ok.rev, before.rev + 1);
    assert.equal((await c.call('list_chapter_versions', { id: book.id, chapterId: chId })).total, 2);
  } finally {
    if (blocked) rmSync(blocked, { force: true });
    c.close();
  }
});

/* ---------------- 来源、发布锁和追加式恢复 ---------------- */

needsCore('章节恢复仅取正文，追加来源版本；状态命令不写正文版本', async () => {
  const c = session();
  try {
    const book = await c.call('create_book', { title: '旧稿' });
    const key = { id: book.id, chapterId: book.chapters[0].id };
    book.chapters[0].content = '<p>甲</p>';
    let meta = await c.call('write_book', { book, expectedRev: book.rev, source: 'human' });
    const later = await c.call('read_book', { id: book.id });
    Object.assign(later.chapters[0], { content: '<p>乙</p>', title: '新标题', vol: '新卷', synopsis: '新概要' });
    meta = await c.call('write_book', { book: later, expectedRev: meta.rev, source: 'agent' });
    meta = await c.call('set_chapter_state', { ...key, state: 'final', expectedRev: meta.rev });
    assert.equal(typeof meta.updatedAt, 'string');
    assert.deepEqual((await c.call('list_chapter_versions', key)).items.map(v => v.source), ['agent', 'human', 'human']);

    for (const [args, error] of [
      [{ version: 2 }, /expectedRev/],
      [{ version: 2, expectedRev: meta.rev - 1 }, /conflict/],
      [{ version: 200, expectedRev: meta.rev }, /读取章节版本失败/],
    ]) await assert.rejects(c.call('restore_chapter_version', { ...key, ...args }), error);
    assert.equal((await c.call('read_book', { id: book.id })).rev, meta.rev);
    assert.equal((await c.call('list_chapter_versions', key)).total, 3);

    for (let i = 0; i < 2; i++) {
      const rev = meta.rev;
      meta = await c.call('restore_chapter_version', { ...key, version: 2, expectedRev: rev, source: 'agent' });
      assert.equal(meta.rev, rev + 1);
    }
    const restored = (await c.call('read_book', { id: book.id })).chapters[0];
    assert.deepEqual(restored, { ...later.chapters[0], state: 'final', content: '<p>甲</p>', words: 1 });
    const { items } = await c.call('list_chapter_versions', key);
    assert.deepEqual(items.slice(0, 2).map(v => [v.version, v.source, v.restoredFrom]), [[5, 'restore', 2], [4, 'restore', 2]]);
    assert.deepEqual(await c.call('read_chapter_version', { ...key, version: 5 }), restored);
    assert.equal((await c.call('read_chapter_version', { ...key, version: 2 })).state, 'draft');
  } finally { c.close(); }
});

needsCore('普通写入不得改状态或编辑发布章；同卷排序和作品属性仍可保存', async () => {
  const c = session();
  try {
    const id = 'bold';
    const key = { id, chapterId: 'c-1' };
    const legacy = seedBook();
    legacy.chapters[0].state = 'revise';
    legacy.chapters[1].state = 'final';
    seedBookFile(c.dir, legacy);
    const before = await c.call('read_book', { id });
    assert.deepEqual(before.chapters.map(v => v.state), ['draft', 'final']);
    assert.equal(before.dailyWordGoal, 0);
    for (const state of ['final', 'published']) {
      const forged = structuredClone(before);
      forged.chapters[0].state = state;
      await assert.rejects(c.call('write_book', { book: forged, expectedRev: before.rev }), /状态只能/);
    }
    for (const args of [{}, { expectedRev: before.rev - 1 }, { state: 'revise', expectedRev: before.rev }]) {
      await assert.rejects(c.call('set_chapter_state', { ...key, state: 'published', ...args }), /expectedRev|conflict|状态必须/);
    }
    assert.deepEqual(await c.call('read_book', { id }), before);
    const publishedMeta = await c.call('set_chapter_state', { ...key, state: 'published', expectedRev: before.rev });
    const published = await c.call('read_book', { id });
    for (const [field, value] of Object.entries({ content: '<p>覆盖</p>', title: '改标题', synopsis: '改概要', vol: '改卷', state: 'draft' })) {
      const next = structuredClone(published);
      next.chapters[0][field] = value;
      await assert.rejects(c.call('write_book', { book: next, expectedRev: publishedMeta.rev, source: 'agent' }), /发布章节|状态只能/);
    }
    await assert.rejects(c.call('write_book', { book: published, expectedRev: published.rev, chapterId: 'c-1' }), /发布章节/);
    await assert.rejects(c.call('restore_chapter_version', { ...key, version: 1, expectedRev: published.rev }), /发布章节/);
    const added = structuredClone(published);
    added.chapters.push({ ...published.chapters[0], id: 'c-new' });
    await assert.rejects(c.call('write_book', { book: added, expectedRev: published.rev }), /新章节/);
    assert.deepEqual(await c.call('read_book', { id }), published);
    assert.equal((await c.call('list_chapter_versions', key)).total, 0);

    published.chapters.reverse();
    published.dailyWordGoal = 1_000_000;
    const next = await c.call('write_book', { book: published, expectedRev: published.rev });
    assert.equal((await c.call('list_chapter_versions', key)).total, 0);
    assert.equal((await c.call('read_book', { id })).dailyWordGoal, 1_000_000);
    const unlocked = await c.call('set_chapter_state', { ...key, state: 'final', expectedRev: next.rev });
    const edit = await c.call('read_book', { id });
    edit.chapters[1].content = '<p>解除发布后续写</p>';
    edit.dailyWordGoal = 1_000_001;
    await c.call('write_book', { book: edit, expectedRev: unlocked.rev });
    assert.equal((await c.call('read_book', { id })).dailyWordGoal, 0);
    assert.deepEqual((await c.call('list_chapter_versions', key)).items.map(v => v.source), ['human', 'baseline']);

    const first = { ...legacy, id: 'first', rev: 0, dailyWordGoal: 12.5 };
    first.chapters[0].state = 'published';
    await assert.rejects(c.call('write_book', { book: first, expectedRev: 0 }), /新章节/);
    first.chapters[0].state = 'revise';
    await c.call('write_book', { book: first, expectedRev: 0 });
    const seeded = await c.call('read_book', { id: first.id });
    assert.deepEqual(seeded.chapters.map(v => v.state), ['draft', 'final']);
    assert.equal(seeded.dailyWordGoal, 0);
  } finally { c.close(); }
});

needsCore('每日进度以活跃章节的首末真实正文保存为准，不累计中途版本', async () => {
  const c = session();
  try {
    const initial = seedBook();
    const { id } = initial;
    for (const n of [3, 4, 5]) initial.chapters.push({ ...initial.chapters[0], id: 'c-' + n });
    seedBookFile(c.dir, initial);
    const write = async (edit, args = {}) => {
      const book = await c.call('read_book', { id });
      edit(book);
      return c.call('write_book', { book, expectedRev: book.rev, ...args });
    };
    await write(b => { for (const ch of b.chapters.slice(0, 4)) ch.content = '<p>第一份实存</p>'; });
    await write(b => { b.chapters[0].content = '<p>中途改动很多</p>'; b.chapters[2].content = '<p>即将删除</p>'; b.chapters[3].content = '<p>后来撤销</p>'; }, { source: 'agent' });
    await write(b => { b.chapters[0].content = '<p>最后一稿</p>'; b.chapters[3].content = '<p>第一份实存</p>'; });
    await write(b => { b.chapters[1].title = '只改属性，不算正文保存'; });
    await write(b => { b.chapters[0].content = '<p>次日稿</p>'; b.chapters.splice(2, 1); });
    const day = { id, from: '2026-07-10T16:00:00Z', to: '2026-07-11T16:00:00Z' };
    const version = (ch, v) => path.join(c.dir, 'book-versions', id, ch, String(v).padStart(8, '0') + '.json');
    for (const ch of ['c-1', 'c-2', 'c-3', 'c-4']) {
      for (const file of versionFiles(c.dir, id, ch)) {
        const p = version(ch, Number(file.slice(0, -5)));
        const raw = readFileSync(p, 'utf8');
        const at = p === version('c-1', 5) ? day.to : p === version('c-1', 3) ? '2026-07-10T17:00:00Z' : day.from;
        writeFileSync(p, raw.replace(/"savedAt":"[^"]+"/, '"savedAt":"' + at + '"'));
      }
    }
    const old = version('c-5', 1);
    mkdirSync(path.dirname(old), { recursive: true });
    for (const v of [1, 2]) writeFileSync(version('c-5', v), JSON.stringify({
      version: v, savedAt: day.from, chapter: { ...initial.chapters[4], content: '<p>旧稿' + v + '</p>' },
    }, null, 2));
    assert.equal((await c.call('list_chapter_versions', { id, chapterId: 'c-5' })).items[0].source, null);
    const rev = (await c.call('read_book', { id })).rev;
    assert.deepEqual(await c.call('read_daily_chapter_pairs', day), {
      rev, pairs: [{ chapterId: 'c-1', before: '<p>第一份实存</p>', after: '<p>最后一稿</p>' }],
    });
    assert.deepEqual(await c.call('read_daily_chapter_pairs', { ...day, from: day.to, to: '2026-07-12T16:00:00Z' }), { rev, pairs: [] });
    await assert.rejects(c.call('read_daily_chapter_pairs', { ...day, from: day.to }), /ISO8601/);
    await assert.rejects(c.call('read_daily_chapter_pairs', { ...day, from: '2026-02-30T16:00:00Z' }), /ISO8601/);
  } finally { c.close(); }
});

needsCore('两个侧车用同一 rev 竞争：发布与普通保存只能成功其一', async () => {
  const a = session();
  const b = session(a.dir);
  try {
    const book = await a.call('create_book', { title: '竞争写入' });
    const { id, rev } = book;
    const key = { id, chapterId: book.chapters[0].id };
    book.chapters[0].content = '<p>并发正文</p>';
    const [normal, state] = await Promise.all([
      a.raw('write_book', { book, expectedRev: rev }),
      b.raw('set_chapter_state', { ...key, state: 'published', expectedRev: rev }),
    ]);
    assert.notEqual(normal.ok, state.ok);
    assert.match((normal.ok ? state : normal).error, /^conflict:/);
    const saved = await b.call('read_book', { id });
    assert.equal(saved.rev, rev + 1);
    assert.equal(saved.chapters[0].state, state.ok ? 'published' : 'draft');
    assert.equal(saved.chapters[0].content, normal.ok ? book.chapters[0].content : '');
    assert.equal((await a.call('list_chapter_versions', key)).total, normal.ok ? 2 : 1);
  } finally { b.close(); a.close(); }
});

needsCore('恢复已追加版本后若书写入失败，回滚新版本且不推进 rev', async () => {
  const c = session();
  try {
    const book = await c.call('create_book', { title: '恢复回滚' });
    const key = { id: book.id, chapterId: book.chapters[0].id };
    book.chapters[0].content = '<p>当前稿</p>';
    const { rev } = await c.call('write_book', { book, expectedRev: book.rev });
    const saved = await c.call('read_book', { id: book.id });
    const filenames = versionFiles(c.dir, book.id, key.chapterId);
    mkdirSync(path.join(c.dir, 'books', book.id + '.json.tmp'));
    await assert.rejects(c.call('restore_chapter_version', { ...key, version: 1, expectedRev: rev }), /章节版本已回滚/);
    await assert.rejects(c.call('set_chapter_state', { ...key, state: 'published', expectedRev: rev }), /写入失败/);
    assert.deepEqual(await c.call('read_book', { id: book.id }), saved);
    assert.deepEqual(versionFiles(c.dir, book.id, key.chapterId), filenames);
  } finally { c.close(); }
});
