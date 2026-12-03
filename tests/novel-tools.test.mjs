/* ============================================================
   妙蛙写作 · AI 工具集单测
   不依赖 Electron / node_modules：用一个内存版 CoreBridge 模拟
   crates/miaowa-core 的真实协议（rev 乐观锁、删除即消失）。

   跑：node --test tests/novel-tools.test.mjs
   ============================================================ */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createNovelTools, bookOutline, markdownToParagraphs, LIBRARY } from '../src/main/ai/tools.js';

/* ---------------- 内存版核心：协议与 main.rs 对齐 ---------------- */

function makeCore(seed = []) {
  const store = new Map(seed.map((b) => [b.id, JSON.parse(JSON.stringify(b))]));
  const calls = [];
  const hooks = { beforeWrite: null };
  let seq = 0;

  const metaOf = (b) => ({
    id: b.id,
    title: b.title,
    genre: b.genre,
    status: b.status,
    summary: b.summary,
    rev: b.rev || 0,
    chapters: (b.chapters || []).length,
    words: (b.chapters || []).reduce((a, c) => a + (c.words || 0), 0),
    roles: (b.roles || []).length,
    lore: (b.lore || []).length,
    updatedAt: b.updatedAt,
  });

  const invoke = async (cmd, args = {}) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case 'ping':
        return { version: 'test', dataDir: 'mem' };

      case 'list_books':
        return [...store.values()].map(metaOf);

      case 'create_book': {
        const id = `b-${++seq}`;
        const book = {
          id,
          title: args.title,
          genre: args.genre || '未分类',
          status: args.status || '构思中',
          rev: 1,
          createdAt: '2025-01-01T00:00:00Z',
          updatedAt: '2025-01-01T00:00:00Z',
          chapters: [{ id: `c-${seq}`, vol: '卷一', title: '第一章', state: 'draft', content: '', words: 0 }],
          roles: [],
          lore: [],
        };
        if (args.summary) book.summary = args.summary;
        store.set(id, book);
        return JSON.parse(JSON.stringify(book));
      }

      case 'read_book': {
        const book = store.get(args.id);
        if (!book) throw new Error(`读取失败: 书不存在 ${args.id}`);
        return JSON.parse(JSON.stringify(book));
      }

      case 'write_book': {
        const incoming = JSON.parse(JSON.stringify(args.book));
        const onDisk = store.get(incoming.id);
        // 核心行为：磁盘上没有这本书 → 拒绝写回（不复活已删除的作品）
        if (!onDisk) throw new Error(`书不存在或已被删除：${incoming.id}（拒绝写回已删除的作品）`);
        if (hooks.beforeWrite) {
          const hook = hooks.beforeWrite;
          hooks.beforeWrite = null;
          hook(store, incoming);
        }
        const diskRev = onDisk.rev || 0;
        if (typeof args.expectedRev === 'number' && args.expectedRev !== diskRev) {
          throw new Error(`conflict: 这本书已被别处修改（磁盘 rev=${diskRev}，期望 rev=${args.expectedRev}）`);
        }
        const saved = incoming;
        saved.rev = Math.max(diskRev, incoming.rev || 0) + 1;
        saved.updatedAt = '2025-01-02T00:00:00Z';
        store.set(saved.id, saved);
        return metaOf(saved);
      }

      case 'delete_book': {
        if (!store.has(args.id)) throw new Error('书不存在');
        store.delete(args.id);
        return { moved: `trash/${args.id}` };
      }

      default:
        throw new Error(`未知命令: ${cmd}`);
    }
  };

  return { invoke, calls, store, hooks };
}

const seedBook = (over = {}) => ({
  id: 'b-1',
  title: '长夜渡',
  genre: '悬疑',
  status: '连载中',
  rev: 3,
  createdAt: '2025-01-01T00:00:00Z',
  updatedAt: '2025-01-01T00:00:00Z',
  chapters: [
    { id: 'c-1', vol: '卷一', title: '第一章 雨夜来客', state: 'draft', content: '<p>雨下了一夜</p>', words: 6 },
    { id: 'c-2', vol: '卷一', title: '第二章 井', state: 'draft', content: '', words: 0 },
  ],
  roles: [{ id: 'r-1', name: '沈砚', sub: '捕头', main: true, intro: '', personality: '', states: [] }],
  lore: [{ id: 'l-1', name: '井底的水', cat: '地址', desc: '咸的', aliases: [] }],
  ...over,
});

const writes = (core) => core.calls.filter((c) => c.cmd === 'write_book');

const approved = () => true;

/* ---------------- 书目 / 作品 ---------------- */

test('没有打开的书时：书目工具可用，章节工具给出引导', async () => {
  const core = makeCore();
  const { byName, scope } = createNovelTools({ bridge: core, bookId: null, confirmDelete: approved });
  assert.equal(scope(), LIBRARY);

  const list = await byName('library_list').execute('t1', {});
  assert.match(list.content[0].text, /还没有作品/);

  await assert.rejects(() => byName('novel_outline').execute('t2', {}), /当前没有打开的作品/);
  await assert.rejects(() => byName('chapter_create').execute('t3', { title: 'x' }), /当前没有打开的作品/);
});

test('library_create 建书并通知 onMutate(kind=library, create)', async () => {
  const core = makeCore();
  const events = [];
  const { byName } = createNovelTools({ bridge: core, bookId: LIBRARY, onMutate: (book, change) => events.push({ bookId: book.id, change }), confirmDelete: approved });

  const res = await byName('library_create').execute('t1', { title: '新书', genre: '志怪', status: '连载中' });
  assert.equal(res.details.title, '新书');
  assert.equal(core.store.size, 1);
  assert.equal(core.calls.find(c => c.cmd === 'create_book').args.source, 'agent');
  assert.equal(events.length, 1);
  assert.equal(events[0].change.kind, 'library');
  assert.equal(events[0].change.action, 'create');
  assert.equal(events[0].bookId, res.details.id);

  // 非法状态在调核心之前就被挡住
  await assert.rejects(() => byName('library_create').execute('t2', { title: 'x', status: '瞎写' }), /状态必须是/);
});

test('library_update 改书名并带上 expectedRev 做乐观锁', async () => {
  const core = makeCore([seedBook()]);
  const { byName } = createNovelTools({ bridge: core, bookId: 'b-1', confirmDelete: approved });

  await byName('library_read').execute('read',{});
  const res = await byName('library_update').execute('t1', { title: '长夜渡 · 修订' });
  assert.equal(res.details.title, '长夜渡 · 修订');
  assert.equal(core.store.get('b-1').title, '长夜渡 · 修订');

  const w = writes(core).at(-1);
  assert.equal(typeof w.args.expectedRev, 'number');
  assert.equal(w.args.expectedRev, 3);
  assert.equal(w.args.source, 'agent');
  assert.equal(core.store.get('b-1').rev, 4);
});

test('library_delete 只在确认后移入回收站', async () => {
  const core = makeCore([seedBook()]);
  const asked = [];
  const events = [];
  const { byName } = createNovelTools({
    bridge: core,
    bookId: 'b-1',
    confirmDelete: async (desc) => {
      asked.push(desc);
      return false;
    },
    onMutate: (book, change) => events.push(change),
  });

  await byName('library_read').execute('read',{});
  const denied = await byName('library_delete').execute('t1', {});
  assert.equal(denied.details.deleted, false);
  assert.equal(core.store.has('b-1'), true, '没批准就不许删');
  assert.match(asked[0], /整本作品《长夜渡》/);
  assert.equal(events.length, 0);

  const core2 = makeCore([seedBook()]);
  const events2 = [];
  const h = createNovelTools({
    bridge: core2,
    bookId: 'b-1',
    confirmDelete: () => true,
    onMutate: (book, change) => events2.push({ bookId: book.id, change }),
  });
  await h.byName('library_read').execute('read',{});
  const ok = await h.byName('library_delete').execute('t2', {});
  assert.equal(ok.details.deleted, true);
  assert.equal(core2.store.has('b-1'), false);
  assert.equal(events2[0].change.action, 'delete');
  assert.equal(events2[0].change.kind, 'library');
});

/* ---------------- 删除确认 ---------------- */

test('删除角色：未确认时不写盘，确认后才删', async () => {
  const core = makeCore([seedBook()]);
  let verdict = false;
  const asks = [];
  const { byName } = createNovelTools({
    bridge: core,
    bookId: 'b-1',
    confirmDelete: async (desc) => {
      asks.push(desc);
      return verdict;
    },
  });

  await byName('role_read').execute('read',{role:'沈砚'});
  const denied = await byName('role_delete').execute('t1', { role: '沈砚' });
  assert.equal(denied.details.deleted, false);
  assert.equal(denied.details.cancelled, true);
  assert.equal(writes(core).length, 0, '未确认不允许任何写入');
  assert.equal(core.store.get('b-1').roles.length, 1);
  assert.match(asks[0], /角色「沈砚」/);

  verdict = true;
  const ok = await byName('role_delete').execute('t2', { role: '沈砚' });
  assert.equal(ok.details.deleted, true);
  assert.equal(core.store.get('b-1').roles.length, 0);
  assert.equal(writes(core).length, 1);
});

test('删除章节 / 设定同样必须确认，且 onMutate 带 change', async () => {
  const core = makeCore([seedBook()]);
  const events = [];
  const h = createNovelTools({
    bridge: core,
    bookId: 'b-1',
    confirmDelete: () => ({ approved: true }),
    onMutate: (book, change) => events.push(change),
  });

  await h.byName('chapter_read').execute('read',{chapter:'第二章 井'});
  const c = await h.byName('chapter_delete').execute('t1', { chapter: '第二章 井' });
  assert.equal(c.details.deleted, true);
  await h.byName('lore_read').execute('read',{lore:'井底的水'});
  const l = await h.byName('lore_delete').execute('t2', { lore: '井底的水' });
  assert.equal(l.details.deleted, true);

  assert.deepEqual(
    events.map((e) => `${e.kind}:${e.action}`),
    ['chapter:delete', 'lore:delete']
  );
  assert.equal(core.store.get('b-1').chapters.length, 1);
  assert.equal(core.store.get('b-1').lore.length, 0);
});

test('confirmDelete 返回真值但不明确批准 → 视作拒绝', async () => {
  const core = makeCore([seedBook()]);
  const { byName } = createNovelTools({ bridge: core, bookId: 'b-1', confirmDelete: () => 'yes' });
  await byName('lore_read').execute('read',{lore:'井底的水'});
  const res = await byName('lore_delete').execute('t1', { lore: '井底的水' });
  assert.equal(res.details.deleted, false);
  assert.equal(writes(core).length, 0);
});

test('没有 confirmDelete 通道时删除直接失败（fail-closed）', async () => {
  const core = makeCore([seedBook()]);
  const { byName } = createNovelTools({ bridge: core, bookId: 'b-1' });
  await byName('role_read').execute('read',{role:'沈砚'});
  await assert.rejects(() => byName('role_delete').execute('t1', { role: '沈砚' }), /删除确认通道/);
  assert.equal(writes(core).length, 0);
  assert.equal(core.store.get('b-1').roles.length, 1);
});

/* ---------------- 并发读改写 ---------------- */

test('并行写同一本书不会互相覆盖', async () => {
  const core = makeCore([seedBook()]);
  const { byName } = createNovelTools({ bridge: core, bookId: 'b-1', confirmDelete: approved });

  await byName('role_read').execute('read',{role:'沈砚'});
  await Promise.all([
    byName('role_create').execute('t1', { name: '阿七' }),
    byName('role_create').execute('t2', { name: '老周' }),
    byName('role_state_add').execute('t3', { role: '沈砚', cat: '位置', text: '蹲在井沿' }),
  ]);

  const saved = core.store.get('b-1');
  assert.deepEqual(
    saved.roles.map((r) => r.name).sort(),
    ['沈砚', '老周', '阿七'].sort()
  );
  assert.equal(saved.roles.find((r) => r.name === '沈砚').states.length, 1);
  assert.equal(writes(core).length, 3);
});

test('检测到别人先写（conflict）时重读重试，不静默覆盖', async () => {
  const core = makeCore([seedBook()]);
  const { byName } = createNovelTools({ bridge: core, bookId: 'b-1', confirmDelete: approved });

  // 模拟编辑器在我们读盘之后、落盘之前写了一次：rev 3 → 4，且多了一个角色
  core.hooks.beforeWrite = (store, incoming) => {
    const disk = store.get(incoming.id);
    disk.rev = 4;
    disk.roles.push({ id: 'r-ext', name: '外部角色', sub: '', main: false, intro: '', personality: '', states: [] });
  };

  const res = await byName('role_create').execute('t1', { name: '阿七' });
  assert.match(res.content[0].text, /已新建角色「阿七」/);

  const saved = core.store.get('b-1');
  assert.deepEqual(
    saved.roles.map((r) => r.name).sort(),
    ['沈砚', '外部角色', '阿七'].sort(),
    '外部写入的角色必须还在'
  );
  assert.equal(writes(core).length, 2, '一次冲突 + 一次重试');
  assert.ok(writes(core).every(w => w.args.source === 'agent'));
  assert.equal(saved.rev, 5);
});

test('一直冲突时明确报错，绝不静默覆盖', async () => {
  const core = makeCore([seedBook()]);
  const { byName } = createNovelTools({ bridge: core, bookId: 'b-1', confirmDelete: approved });
  const orig = core.invoke;
  let bump = 0;
  core.invoke = async (cmd, args) => {
    if (cmd === 'write_book') {
      bump += 1;
      core.store.get(args.book.id).rev = 100 + bump; // 每次都比期望的新
    }
    return orig(cmd, args);
  };

  await assert.rejects(() => byName('role_create').execute('t1', { name: '阿七' }), /刚被别处改过/);
  assert.equal(core.store.get('b-1').roles.length, 1, '没写进去');
});

/* ---------------- 不复活已删除的作品 ---------------- */

test('书被别处删掉后，写入失败且不会把作品写回来', async () => {
  const core = makeCore([seedBook()]);
  const { byName } = createNovelTools({ bridge: core, bookId: 'b-1', confirmDelete: approved });

  core.store.delete('b-1'); // 别的窗口 / 用户在书架里删了

  await assert.rejects(() => byName('role_create').execute('t1', { name: '阿七' }), /已被删除|不存在/);
  assert.equal(core.store.has('b-1'), false, '不许复活');

  const list = await byName('library_list').execute('t2', {});
  assert.match(list.content[0].text, /还没有作品/);
});

/* ---------------- 章节功能回归 ---------------- */

test('章节 CRUD 仍可用：新建 / 写入 / 追加 / 改属性 / 目录', async () => {
  const core = makeCore([seedBook()]);
  const { byName } = createNovelTools({ bridge: core, bookId: 'b-1', confirmDelete: approved });

  const created = await byName('chapter_create').execute('t1', { title: '第三章 供品' });
  const id = created.details.id;
  assert.ok(id.startsWith('c-'));

  await byName('chapter_read').execute('read',{chapter:id});
  await byName('chapter_write').execute('t2', { chapter: id, content: '第一段\n\n第二段' });
  assert.equal(writes(core).at(-1).args.chapterId, id);
  let saved = core.store.get('b-1');
  const target = saved.chapters.find((c) => c.id === id);
  assert.equal(target.content, '<p>第一段</p><p>第二段</p>');

  await byName('chapter_read').execute('read',{chapter:id});
  await byName('chapter_append').execute('t3', { chapter: id, content: '第三段' });
  assert.equal(writes(core).at(-1).args.chapterId, id);
  saved = core.store.get('b-1');
  assert.equal(saved.chapters.find((c) => c.id === id).content, '<p>第一段</p><p>第二段</p><p>第三段</p>');

  await byName('chapter_read').execute('read',{chapter:id});
  await byName('chapter_update').execute('t4', { chapter: id, vol: '卷二' });
  saved = core.store.get('b-1');
  assert.equal(saved.chapters.find((c) => c.id === id).state, 'draft');
  assert.equal(saved.chapters.find((c) => c.id === id).vol, '卷二');

  const outline = await byName('novel_outline').execute('t5', {});
  assert.match(outline.content[0].text, /第三章 供品/);

  const read = await byName('chapter_read').execute('t6', { chapter: '第三章 供品' });
  assert.match(read.content[0].text, /第三段/);

  const many = await byName('chapter_read_many').execute('t7', { chapters: ['第一章 雨夜来客', '第三章 供品'] });
  assert.equal(many.details.ids.length, 2);

  assert.equal(byName('chapter_update').parameters.properties.state, undefined);
  for (const state of ['瞎写', 'published', 'draft', '', null]) {
    await assert.rejects(() => byName('chapter_update').execute('t8', { chapter: id, state }), /章节状态只能由作者切换/);
  }
  assert.equal(writes(core).length, 4);
});

test('发布章不能被 Agent 覆盖、追加或改属性；等用户解锁才能写', async () => {
  const seed = seedBook();
  const chapter = seed.chapters[0].id;
  seed.chapters[0].state = 'published';
  const core = makeCore([seed]);
  const { byName } = createNovelTools({ bridge: core, bookId: seed.id });
  await byName('chapter_read').execute('read', { chapter });
  await assert.rejects(byName('chapter_write').execute('write', { chapter, content: '覆盖' }), /发布章节不可覆盖/);
  await assert.rejects(byName('chapter_append').execute('append', { chapter, content: '追加' }), /发布章节不可追加/);
  await assert.rejects(byName('chapter_update').execute('update', { chapter, title: '改名' }), /发布章节不可编辑/);
  assert.equal(writes(core).length, 0);
  assert.equal(byName('set_chapter_state'), null);
  assert.equal(byName('restore_chapter_version'), null);
  const saved = core.store.get(seed.id);
  saved.chapters[0].state = 'final';
  saved.rev += 1;
  await byName('chapter_read').execute('read-again', { chapter });
  await byName('chapter_append').execute('append', { chapter, content: '解除发布后可以追加' });
  assert.match(core.store.get(seed.id).chapters[0].content, /解除发布后可以追加/);
  assert.equal(writes(core).at(-1).args.source, 'agent');
});

test('角色 / 设定 CRUD：读、改、追加近况、别名', async () => {
  const core = makeCore([seedBook()]);
  const { byName } = createNovelTools({ bridge: core, bookId: 'b-1', confirmDelete: approved });

  await byName('role_read').execute('read',{role:'沈砚'});
  await byName('role_update').execute('t1', { role: '沈砚', personality: '话少' });
  await byName('role_read').execute('read',{role:'沈砚'});
  await byName('role_state_add').execute('t2', { role: '沈砚', cat: '装备', text: '一把旧刀' });
  const read = await byName('role_read').execute('t3', { role: '沈砚' });
  assert.match(read.content[0].text, /话少/);
  assert.match(read.content[0].text, /一把旧刀/);
  await assert.rejects(() => byName('role_state_add').execute('t4', { role: '沈砚', cat: '瞎写', text: 'x' }), /分类必须是/);

  const lore = await byName('lore_create').execute('t5', { name: '供品', cat: '事件', desc: '每年一次', aliases: ['祭品'] });
  await byName('lore_read').execute('read',{lore:lore.details.id});
  await byName('lore_update').execute('t6', { lore: lore.details.id, aliases: ['祭品', '献礼'] });
  const loreRead = await byName('lore_read').execute('t7', { lore: '供品' });
  assert.match(loreRead.content[0].text, /献礼/);
});

/* ---------------- 纯函数 ---------------- */

test('bookOutline / markdownToParagraphs 保持原行为', () => {
  const text = bookOutline(seedBook());
  assert.match(text, /《长夜渡》/);
  assert.match(text, /# 卷一/);
  assert.match(text, /\[r-1\] 沈砚 \/ 捕头/);
  assert.match(text, /\[l-1\] 井底的水（地址）/);

  assert.equal(markdownToParagraphs('一段\n\n二段'), '<p>一段</p><p>二段</p>');
  assert.equal(markdownToParagraphs('- a\n- b'), '<ul><li>a</li><li>b</li></ul>');
});

test('详情读凭据：列表不授权、并行不能抢读、每次改后必须重读；编辑器修改不被覆盖', async()=>{
  const core=makeCore([seedBook()]);let flushes=0, alter=false;
  const make=()=>createNovelTools({bridge:core,bookId:'b-1',beforeMutate:async()=>{flushes++;if(alter){core.store.get('b-1').roles[0].intro='编辑器刚保存';alter=false}}});
  const h=make(), call=(n,p={})=>h.byName(n).execute('t',p), change={role:'沈砚',intro:'AI 修改'};
  await call('role_list');await assert.rejects(call('role_update',change),/读取最新详情/);
  const results=await Promise.allSettled([call('role_read',change),call('role_update',change)]);assert.equal(results[1].status,'rejected');
  await assert.rejects(make().byName('role_update').execute('x',change),/读取最新详情/);
  alter=true;await assert.rejects(call('role_update',change),/读取最新详情/);assert.equal(core.store.get('b-1').roles[0].intro,'编辑器刚保存');
  await call('role_read',change);await call('role_update',change);await assert.rejects(call('role_update',change),/读取最新详情/);
  assert.ok(flushes>=4);assert.equal(writes(core).length,1);
});

test('分页只返回一页摘要；详情不截断',async()=>{
  const b=seedBook(),content='正文'.repeat(6000);b.lore=Array.from({length:72},(_,i)=>({id:'l'+i,name:'Item'+i,desc:content,cat:'规则'}));
  const h=createNovelTools({bookId:b.id,bridge:makeCore([b])});const list=await h.byName('lore_list').execute('t',{page:2,pageSize:5});
  assert.equal(list.details.total,72);assert.equal(list.details.count,5);assert.equal(list.details.hasMore,true);assert.match(list.content[0].text,/Item5/);assert.doesNotMatch(JSON.stringify(list),/Item4\b|正文/);
  assert.ok((await h.byName('lore_read').execute('r',{lore:'l5'})).content[0].text.includes(content));
});
