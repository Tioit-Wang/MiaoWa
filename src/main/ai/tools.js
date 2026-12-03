/* ============================================================
   妙蛙写作 · AI 工具集
   只在主进程里跑，通过 argv 拼出来的参数落回 CoreBridge。
   工具面刻意收窄：书目（library）+ 章节 / 角色 / 设定 的 CRUD。
   没有通用 shell / fs 工具 —— 模型只能碰这本书里的东西。

   五条「不许出错」的规矩：
   1) 删除一律先 await confirmDelete 拿到明确批准，没批准就不删；
   2) 改 / 删既有条目之前必须先用 read 工具成功读过它的详情：读成功才发一张
      只在本会话有效、绑定具体条目与当时内容签名的「读票据」，写入成功即作废；
      条目内容变了票据就失效，必须重读。列表工具（library_list / role_list /
      lore_list / novel_outline）只给分页摘要、不发票据 —— novel_outline 只发
      作品元数据那一张，不能拿来改章节。新条目可以创建，不需要先读。
   3) 读 → 改 → 写全程走同一把书级写锁，并用核心的 rev 做乐观锁，
      别人先写了就重读重来，不静默覆盖；
   4) 每次真正写盘 / 删除前先 await beforeMutate(bookId)（宿主握手），回绝不写；
   5) 书被别人删掉时写入直接失败，绝不把作品写回来（不复活）。

   大集合（书目 / 角色 / 设定 / 卷章目录）一律分页，带 total / hasMore，只给摘要；
   单项 read 返回完整内容，不分页。
   ============================================================ */

import { defineTool } from '@earendil-works/pi-coding-agent';

/** 书目作用域：没有打开任何作品时，工具的「当前书」就是这个哨兵值 */
export const LIBRARY = 'library';

const BOOK_STATUS = ['构思中', '连载中', '已完成'];
const ROLE_STATE_CATS = ['年龄', '位置', '装备', '秘密', '关系'];

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const num = (description) => ({ type: 'number', description });
const obj = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });

/** 到正文的纯文本长度（正文存的是 HTML 片段） */
function plain(text) {
  return String(text || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"');
}

function snippet(text, n = 120) {
  const t = plain(text).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

function uid(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/* ---------------- 大集合分页 ---------------- */

const PAGE_SIZE_DEFAULT = 20;
const PAGE_SIZE_MAX = 50;

/** page 从 1 开始，pageSize 有上限：列表永远只是「一页摘要」，不是全量 */
function pageOf(params = {}, total = 0) {
  const size = Math.floor(Number(params?.pageSize));
  const pageSize = Math.min(PAGE_SIZE_MAX, Math.max(1, Number.isFinite(size) && size > 0 ? size : PAGE_SIZE_DEFAULT));
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const asked = Math.floor(Number(params?.page));
  const page = Math.min(totalPages, Math.max(1, Number.isFinite(asked) && asked > 0 ? asked : 1));
  const start = (page - 1) * pageSize;
  const end = Math.min(start + pageSize, total);
  return { page, pageSize, start, end, total, totalPages, hasMore: end < total };
}

/** 分页页脚：模型据此知道还有没有下一页 */
function pageNote(p) {
  if (!p.total) return '';
  const more = p.hasMore ? `，用 page=${p.page + 1} 看下一页` : '，已到最后一页';
  return `（第 ${p.page}/${p.totalPages} 页 · 本页 ${p.end - p.start} 条 / 共 ${p.total} 条${more}）`;
}

/** 分页参数，拼进列表工具的 parameters */
const PAGE_PARAMS = {
  page: num('第几页，从 1 开始，默认 1'),
  pageSize: num(`每页条数，默认 ${PAGE_SIZE_DEFAULT}，最多 ${PAGE_SIZE_MAX}`),
};

const pageDetails = (p) => ({ page: p.page, pageSize: p.pageSize, total: p.total, totalPages: p.totalPages, hasMore: p.hasMore, count: p.end - p.start });

/* ---------------- 读票据的内容签名 ---------------- */

/**
 * 读成功时记下条目签名，写之前重算一遍对比：
 * 条目被人动过（内容 / 版本变了）签名就对不上，票据作废，必须重读。
 */
function signature(kind, item) {
  if (!item) return null;
  switch (kind) {
    case 'book':
      return JSON.stringify([item.id, item.title, item.genre, item.status, item.summary, item.place, item.color]);
    case 'chapter':
      return JSON.stringify([item.id, item.title, item.vol, item.state, item.content, item.words]);
    case 'role':
      return JSON.stringify([item.id, item.name, item.sub, item.intro, item.personality, !!item.main, item.states || []]);
    case 'lore':
      return JSON.stringify([item.id, item.name, item.cat, item.desc, item.aliases || []]);
    default:
      return null;
  }
}

/** 从（刚读到的）一本书里取出票据指向的那一项 */
function itemOf(book, kind, id) {
  if (!book) return null;
  if (kind === 'book') return book;
  if (kind === 'chapter') return (book.chapters || []).find((c) => c.id === id) || null;
  if (kind === 'role') return (book.roles || []).find((r) => r.id === id) || null;
  if (kind === 'lore') return (book.lore || []).find((l) => l.id === id) || null;
  return null;
}

/** 核心把「别人先写了」这件事报成 conflict: 开头，据此判断要不要重来 */
function isConflict(err) {
  return String(err?.message || '').toLowerCase().includes('conflict');
}

/** 每本书一条串行队列：同一本书的读改写排队做，不会互相踩 */
function createWriteQueue() {
  const tails = new Map();
  return (key, task) => {
    const prev = tails.get(key) || Promise.resolve();
    const run = prev.then(task);
    const tail = run.then(
      () => {},
      () => {}
    );
    tails.set(key, tail);
    tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    return run;
  };
}

/**
 * 把一本书压成模型能看懂的目录：卷 → 章，带字数与状态。
 * 不给正文，避免一上来就把上下文吃光。
 */
export function bookOutline(book) {
  const lines = [];
  lines.push(`《${book.title || '未命名'}》${book.genre ? ' · ' + book.genre : ''}${book.status ? ' · ' + book.status : ''}`);
  if (book.summary) lines.push('作品简介：' + book.summary);
  let vol = '';
  for (const c of book.chapters || []) {
    if (c.vol && c.vol !== vol) {
      vol = c.vol;
      lines.push(`\n# ${vol}`);
    }
    const words = c.words ?? plain(c.content).length;
    lines.push(`- [${c.id}] ${c.title || '无题'} · ${words} 字 · ${c.state || 'draft'}`);
  }
  if ((book.roles || []).length) {
    lines.push('\n## 角色');
    for (const r of book.roles) lines.push(`- [${r.id}] ${r.name}${r.sub ? ' / ' + r.sub : ''}`);
  }
  if ((book.lore || []).length) {
    lines.push('\n## 设定');
    for (const l of book.lore) lines.push(`- [${l.id}] ${l.name}（${l.cat || '未分类'}）`);
  }
  return lines.join('\n');
}

/**
 * @param bridge        CoreBridge 实例（invoke(cmd,args)）
 * @param bookId        本次会话固定的书 id；传 LIBRARY / null 表示还没打开任何作品
 * @param onMutate      (book, change) => void，落盘成功后通知宿主刷新
 * @param confirmDelete (description) => boolean | {approved}，删除前必须拿到明确批准
 */
export function createNovelTools({ bridge, bookId = null, onMutate, confirmDelete, beforeMutate } = {}) {
  if (!bridge || typeof bridge.invoke !== 'function') throw new Error('createNovelTools 需要一个 bridge');

  const currentBookId = () => bookId || null;

  /** 章节 / 角色 / 设定都要有一本打开着的书 */
  const requireBook = () => {
    const id = currentBookId();
    if (!id || id === LIBRARY) {
      throw new Error('当前没有打开的作品。先调 library_list 看看有哪些作品，或用 library_create 新建一本。');
    }
    return id;
  };

  /** 书目/作品级工具的 id 解析：显式 id 优先，否则退回当前打开的书 */
  const resolveBookId = (given) => {
    const k = String(given || '').trim();
    if (k && k !== LIBRARY) return k;
    return requireBook();
  };

  const readBook = (id = requireBook()) => bridge.invoke('read_book', { id });
  const listBooks = () => bridge.invoke('list_books');

  const queue = createWriteQueue();
  const tickets = new Map();
  const ticketKey = (book,kind,id)=>JSON.stringify([book,kind,id]);
  const recordRead=(book,kind,item)=>tickets.set(ticketKey(book,kind,item.id),signature(kind,item));
  function checkRead(seen,book,kind,item){
    const key=ticketKey(book,kind,item.id);
    if(!seen.has(key)||seen.get(key)!==signature(kind,item))throw new Error('请先读取最新详情再编辑：'+(kind==='book'?'library_read':kind+'_read')+'（'+item.id+'）。');
    return key;
  }
  async function prepareWrite(id){if(await beforeMutate?.(id)===false)throw new Error('编辑器尚未保存，取消写入');}
  const MUTATE_RETRIES = 2;

  /**
   * 读 → 改 → 写，统一收口：
   *   · 同一本书的写排队，工具之间不会互相覆盖；
   *   · 每次重新读盘，把读到的 rev 交给核心做乐观锁，冲突就重读重来；
   *   · 书已不存在（被删掉）时写入失败原样抛出，不会再写回一本新书。
   */
  const mutate = (id, mutator) => {
    const seen = new Map(tickets); // a read racing this write is not a prior read
    return queue(id, async () => {
      await prepareWrite(id);
      for (let attempt = 0; ; attempt += 1) {
        const book = await readBook(id);
        const rev = Number.isInteger(book.rev) ? book.rev : 0;
        const before = structuredClone(book);
        const out = mutator(book) || {};
        const change=out.change;
        let used=null;
        if(change && change.action!=='create'){
          const kind=change.kind==='library'?'book':change.kind;
          const target=itemOf(before,kind,change.target.id);
          used=checkRead(seen,id,kind,target);
          checkRead(tickets,id,kind,target);
        }
        let meta;
        try {
          meta = await bridge.invoke('write_book', {
            book, expectedRev: rev, source: 'agent', ...(out.chapterId ? { chapterId: out.chapterId } : {}),
          });
        } catch (err) {
          if (isConflict(err)) {
            if (attempt < MUTATE_RETRIES) continue;
            throw new Error('这本书刚被别处改过，本次改动没有写入。请先重新读取再重试。');
          }
          throw err;
        }
        if (meta && Number.isInteger(meta.rev)) book.rev = meta.rev;
        if (meta && meta.updatedAt) book.updatedAt = meta.updatedAt;
        if(used)tickets.delete(used);
        if (onMutate) onMutate(book, change);
        return { book, result: out.result, change, meta };
      }
    });
  };

  /** 删除前把「要删的是什么」讲清楚，再要一个明确的「是」 */
  const askApproval = async (description) => {
    if (typeof confirmDelete !== 'function') {
      throw new Error('这个会话没有接上删除确认通道，为避免误删，删除操作已禁用。');
    }
    const verdict = await confirmDelete(description);
    if (verdict === true) return true;
    if (verdict && typeof verdict === 'object') return verdict.approved === true || verdict.ok === true || verdict.confirmed === true;
    return false;
  };

  /**
   * 删除骨架：读一次 → 描述给用户 → 拿到批准 → 回到写锁里重新定位再删。
   * 用户没点头就一个字节都不写。
   */
  const deleteWithConfirm = async ({ id, kind, what, missing, locate, describe, remove }) => {
    const book = await readBook(id);
    const target = locate(book);
    if (!target) throw new Error(missing);
    checkRead(tickets,id,kind,target);
    const description = describe(target);
    if (!(await askApproval(description))) {
      return {
        content: [{ type: 'text', text: `未删除${what}：${description}。用户没有确认。` }],
        details: { deleted: false, cancelled: true, bookId: id },
      };
    }
    const { result } = await mutate(id, (fresh) => {
      const again = locate(fresh);
      if (!again) throw new Error(`${missing}（确认之后它已经不见了，可能已被删掉或改名）`);
      const removed = remove(fresh, again);
      return { result: removed, change: { kind, action: 'delete', target: removed } };
    });
    return {
      content: [{ type: 'text', text: `已删除${what}：${description}。` }],
      details: { deleted: true, bookId: id, ...result },
    };
  };

  const findRole = (book, key) => (book.roles || []).find((x) => x.id === key || x.name === key) || null;
  const findLore = (book, key) => (book.lore || []).find((x) => x.id === key || x.name === key) || null;

  const resolveChapter = (book, key) => {
    const k = String(key || '').trim();
    if (!k) return null;
    const chapters = book.chapters || [];
    const byId = chapters.find((c) => c.id === k);
    if (byId) return byId;
    const byTitle = chapters.find((c) => c.title === k);
    if (byTitle) return byTitle;
    const index = Number(k);
    if (Number.isInteger(index) && index >= 1 && index <= chapters.length) return chapters[index - 1];
    return null;
  };

  const tools = [
    /* ---------------- 书目 / 作品（library） ---------------- */

    defineTool({
      name:'library_list',label:'作品列表',description:'分页列出本地作品名称、ID 与统计；详情用 library_read。',parameters:obj(PAGE_PARAMS,[]),
      execute:async(_id,params)=>{const all=await listBooks(), p=pageOf(params,all.length);const rows=all.slice(p.start,p.end).map(b=>'['+b.id+'] '+snippet(b.title,100)+' · '+b.chapters+' 章');return {content:[{type:'text',text:rows.length?[...rows,pageNote(p)].join('\n'):'（书架上还没有作品）'}],details:pageDetails(p)};},
    }),
    defineTool({name:'library_read',label:'作品详情',description:'读取作品的完整元数据与简介，不读取章节正文；修改作品信息前先读。',parameters:obj({book:str('作品 ID；缺省为当前书')},[]),
      execute:async(_id,params={})=>{const id=resolveBookId(params.book),book=await readBook(id);recordRead(id,'book',book);const {chapters,roles,lore,...meta}=book;return {content:[{type:'text',text:JSON.stringify(meta)}],details:{id}};},
    }),

    defineTool({
      name: 'library_create',
      label: '新建作品',
      description: '新建一本作品（会成为独立的一个书文件）。刚建好会自带一章「第一章」。返回新作品 id。',
      promptSnippet: 'library_create — 新建一本作品',
      parameters: obj({ title: str('书名'), genre: str('类型，如 悬疑 · 志怪，可选'), status: str('状态：构思中 | 连载中 | 已完成，可选'), summary: str('一句话简介，可选') }, [
        'title',
      ]),
      execute: async (_id, params) => {
        const title = String(params.title || '').trim();
        if (!title) throw new Error('书名不能为空');
        const args = { title };
        if (params.genre) args.genre = params.genre;
        if (params.summary) args.summary = params.summary;
        if (params.status) {
          if (!BOOK_STATUS.includes(params.status)) throw new Error(`状态必须是 ${BOOK_STATUS.join(' / ')} 之一`);
          args.status = params.status;
        }
        await prepareWrite(bookId);
        const book = await bridge.invoke('create_book', { ...args, source: 'agent' });
        const change = { kind: 'library', action: 'create', target: { id: book.id, title: book.title } };
        if (onMutate) onMutate(book, change);
        return {
          content: [{ type: 'text', text: `已新建作品《${book.title}》（${book.id}）。` }],
          details: { id: book.id, title: book.title, change },
        };
      },
    }),

    defineTool({
      name: 'library_update',
      label: '修改作品信息',
      description: '修改作品的书名、类型、状态、简介或封面色。不传 book 就改当前打开的作品。只传要改的字段。',
      promptSnippet: 'library_update — 改书名 / 类型 / 状态 / 简介',
      parameters: obj(
        {
          book: str('作品 id，留空表示当前打开的作品'),
          title: str('新书名，可选'),
          genre: str('新类型，可选'),
          status: str('新状态：构思中 | 连载中 | 已完成，可选'),
          summary: str('新简介，可选'),
          place: str('书架「继续写」提示，可选'),
          color: str('封面底色 HEX，如 #2F4356，可选'),
        },
        []
      ),
      execute: async (_id, params) => {
        const id = resolveBookId(params.book);
        if (params.status && !BOOK_STATUS.includes(params.status)) throw new Error(`状态必须是 ${BOOK_STATUS.join(' / ')} 之一`);
        const { result } = await mutate(id, (book) => {
          if (params.title !== undefined) {
            const title = String(params.title).trim();
            if (!title) throw new Error('书名不能为空');
            book.title = title;
          }
          for (const key of ['genre', 'status', 'summary', 'place', 'color']) {
            if (params[key] !== undefined) book[key] = params[key];
          }
          return {
            result: { id: book.id, title: book.title },
            change: { kind: 'library', action: 'update', target: { id: book.id, title: book.title } },
          };
        });
        return { content: [{ type: 'text', text: `已更新作品信息：《${result.title}》。` }], details: result };
      },
    }),

    defineTool({
      name: 'library_delete',
      label: '删除作品',
      description: '把一本作品移入回收站（整本书连同章节、角色、设定）。破坏性操作，会先请用户确认。',
      promptSnippet: 'library_delete — 删除整本作品（破坏性）',
      parameters: obj({ book: str('作品 id，留空表示当前打开的作品') }, []),
      execute: async (_id, params) => {
        const id = resolveBookId(params.book);
        const book = await readBook(id);
        checkRead(tickets,id,'book',book);
        const description = `整本作品《${book.title || '未命名'}》（${id}，${(book.chapters || []).length} 章）`;
        if (!(await askApproval(description))) {
          return {
            content: [{ type: 'text', text: `未删除作品：《${book.title || '未命名'}》。用户没有确认。` }],
            details: { deleted: false, cancelled: true, bookId: id },
          };
        }
        const res = await queue(id,async()=>{await prepareWrite(id); const fresh=await readBook(id);checkRead(tickets,id,'book',fresh);const reply=await bridge.invoke('delete_book',{id,expectedRev:fresh.rev??0});tickets.delete(ticketKey(id,'book',id));return reply;});
        const change = { kind: 'library', action: 'delete', target: { id, title: book.title } };
        if (onMutate) onMutate({ id, title: book.title }, change);
        return {
          content: [{ type: 'text', text: `已删除作品《${book.title || '未命名'}》，可在回收站找回。` }],
          details: { deleted: true, bookId: id, trash: res?.moved || null, change },
        };
      },
    }),

    /* ---------------- 章节 ---------------- */

    defineTool({
      name:'novel_outline',label:'读取作品详情',description:'读取本书元信息，以及一页目录/角色/设定的 ID 索引（无正文）。编辑条目前需读对应详情。',parameters:obj(PAGE_PARAMS,[]),
      execute:async(_id,params)=>{const book=await readBook();recordRead(book.id,'book',book);const all=[...(book.chapters||[]).map(c=>['章节',c.id,c.title]),...(book.roles||[]).map(r=>['角色',r.id,r.name]),...(book.lore||[]).map(l=>['设定',l.id,l.name])],p=pageOf(params,all.length);const rows=all.slice(p.start,p.end).map(([k,id,n])=>k+' ['+id+'] '+snippet(n,100));const text=[book.title,book.genre,book.status,snippet(book.summary,240),...rows,pageNote(p)].filter(Boolean).join('\n');return {content:[{type:'text',text}],details:{bookId:book.id,...pageDetails(p)}};},
    }),

    defineTool({
      name: 'chapter_read',
      label: '读取章节',
      description: '读取指定章节的正文。chapter 可以是章节 id、章节标题，或从 1 开始的序号。',
      promptSnippet: 'chapter_read — 读取某一章正文',
      parameters: obj({ chapter: str('章节 id / 标题 / 序号（从 1 开始）') }, ['chapter']),
      execute: async (_id, params) => {
        const book = await readBook();
        const c = resolveChapter(book, params.chapter);
        if (!c) throw new Error(`找不到章节：${params.chapter}。先用 novel_outline 看目录。`);
        const text = plain(c.content);
        recordRead(book.id,'chapter',c);
        return {
          content: [
            { type: 'text', text: `【${c.title}】(${c.id}, ${text.length} 字, ${c.state || 'draft'})\n\n${text || '（空章）'}` },
          ],
          details: { id: c.id, title: c.title, words: text.length },
        };
      },
    }),

    defineTool({
      name: 'chapter_read_many',
      label: '批量读取章节',
      description: '一次读取多章正文，用于前后文连续性检查。最多 6 章。',
      promptSnippet: 'chapter_read_many — 一次读多章',
      parameters: obj({ chapters: { type: 'array', items: { type: 'string' }, description: '章节 id / 标题 / 序号，最多 6 个' } }, ['chapters']),
      execute: async (_id, params) => {
        const list = (params.chapters || []).slice(0, 6);
        if (!list.length) throw new Error('chapters 不能为空');
        const book = await readBook();
        const parts = [];
        const seen = [];
        for (const key of list) {
          const c = resolveChapter(book, key);
          if (!c) {
            parts.push(`【未找到】${key}`);
            continue;
          }
          seen.push(c.id);
          recordRead(book.id,'chapter',c);
          parts.push(`【${c.title}】(${c.id})\n${plain(c.content) || '（空章）'}`);
        }
        return { content: [{ type: 'text', text: parts.join('\n\n---\n\n') }], details: { ids: seen } };
      },
    }),

    defineTool({
      name: 'chapter_write',
      label: '写入章节',
      description:
        '用 Markdown 覆盖指定章节的正文（段落间空一行）。用于改写、续写后落盘。必须先读过或确认过章节 id。',
      promptSnippet: 'chapter_write — 覆盖某章正文',
      parameters: obj({ chapter: str('章节 id'), content: str('新的正文，Markdown 纯文本，不要 HTML') }, ['chapter', 'content']),
      execute: async (_id, params) => {
        const bookId = requireBook();
        const { result } = await mutate(bookId, (book) => {
          const c = resolveChapter(book, params.chapter);
          if (!c) throw new Error(`找不到章节：${params.chapter}`);
          if (c.state === 'published') throw new Error('发布章节不可覆盖，请让作者先切换为草稿或定稿。');
          c.content = markdownToParagraphs(params.content);
          c.words = plain(c.content).length;
          book.updatedAt = new Date().toISOString();
          return {
            result: { title: c.title, words: c.words },
            chapterId: c.id,
            change: { kind: 'chapter', action: 'update', target: { id: c.id, title: c.title } },
          };
        });
        return { content: [{ type: 'text', text: `已写入《${result.title}》，${result.words} 字。` }], details: result };
      },
    }),

    defineTool({
      name: 'chapter_append',
      label: '追加续写',
      description: '在指定章节末尾追加正文，不改动已有内容。适合续写。',
      promptSnippet: 'chapter_append — 在章节末尾追加正文',
      parameters: obj({ chapter: str('章节 id'), content: str('要追加的正文，Markdown 纯文本') }, ['chapter', 'content']),
      execute: async (_id, params) => {
        const bookId = requireBook();
        const { result } = await mutate(bookId, (book) => {
          const c = resolveChapter(book, params.chapter);
          if (!c) throw new Error(`找不到章节：${params.chapter}`);
          if (c.state === 'published') throw new Error('发布章节不可追加，请让作者先切换为草稿或定稿。');
          c.content = (c.content || '') + markdownToParagraphs(params.content);
          c.words = plain(c.content).length;
          book.updatedAt = new Date().toISOString();
          return {
            result: { title: c.title, words: c.words },
            chapterId: c.id,
            change: { kind: 'chapter', action: 'update', target: { id: c.id, title: c.title } },
          };
        });
        return { content: [{ type: 'text', text: `已在《${result.title}》追加，现 ${result.words} 字。` }], details: result };
      },
    }),

    defineTool({
      name: 'chapter_create',
      label: '新建章节',
      description: '新建一章，追加到某一卷末尾。返回新章节 id。',
      promptSnippet: 'chapter_create — 新建章节',
      parameters: obj(
        { title: str('章节标题'), vol: str('所属卷名，留空沿用最后一章的卷'), content: str('初始正文，可空') },
        ['title']
      ),
      execute: async (_id, params) => {
        const bookId = requireBook();
        const { result } = await mutate(bookId, (book) => {
          const chapters = book.chapters || (book.chapters = []);
          const lastVol = chapters.length ? chapters[chapters.length - 1].vol : '第一卷';
          const c = {
            id: uid('c'),
            vol: params.vol || lastVol || '第一卷',
            title: params.title,
            state: 'draft',
            content: params.content ? markdownToParagraphs(params.content) : '',
            words: 0,
          };
          c.words = plain(c.content).length;
          chapters.push(c);
          book.updatedAt = new Date().toISOString();
          return {
            result: { id: c.id, title: c.title },
            change: { kind: 'chapter', action: 'create', target: { id: c.id, title: c.title } },
          };
        });
        return { content: [{ type: 'text', text: `已新建章节《${result.title}》（${result.id}）。` }], details: result };
      },
    }),

    defineTool({
      name: 'chapter_update',
      label: '修改章节属性',
      description: '修改章节的标题或卷，不改正文或状态。发布章节不可编辑。',
      promptSnippet: 'chapter_update — 改章节标题/卷',
      parameters: obj(
        {
          chapter: str('章节 id'),
          title: str('新标题，可选'),
          vol: str('新卷名，可选'),
        },
        ['chapter']
      ),
      execute: async (_id, params) => {
        if (Object.hasOwn(params, 'state')) throw new Error('章节状态只能由作者切换。');
        const bookId = requireBook();
        const { result } = await mutate(bookId, (book) => {
          const c = resolveChapter(book, params.chapter);
          if (!c) throw new Error(`找不到章节：${params.chapter}`);
          if (c.state === 'published') throw new Error('发布章节不可编辑，请让作者先切换为草稿或定稿。');
          if (params.title) c.title = params.title;
          if (params.vol) c.vol = params.vol;
          book.updatedAt = new Date().toISOString();
          return {
            result: { id: c.id, title: c.title, vol: c.vol, state: c.state },
            change: { kind: 'chapter', action: 'update', target: { id: c.id, title: c.title } },
          };
        });
        return { content: [{ type: 'text', text: `已更新章节：${result.title}（${result.vol} · ${result.state}）。` }], details: result };
      },
    }),

    defineTool({
      name: 'chapter_delete',
      label: '删除章节',
      description: '删除一章，连同正文一起消失。会先请用户确认，用户不同意就不删。',
      promptSnippet: 'chapter_delete — 删除章节（破坏性，需确认）',
      parameters: obj({ chapter: str('章节 id / 标题 / 序号') }, ['chapter']),
      execute: async (_id, params) => {
        const bookId = requireBook();
        return deleteWithConfirm({
          id: bookId,
          kind: 'chapter',
          what: '章节',
          missing: `找不到章节：${params.chapter}`,
          locate: (book) => resolveChapter(book, params.chapter),
          describe: (c) => `章节《${c.title || '无题'}》（${c.id}，${c.words ?? plain(c.content).length} 字）`,
          remove: (book, c) => {
            const idx = book.chapters.indexOf(c);
            book.chapters.splice(idx, 1);
            book.updatedAt = new Date().toISOString();
            return { id: c.id, title: c.title };
          },
        });
      },
    }),

    /* ---------------- 角色 ---------------- */

    defineTool({
      name:'role_list',label:'角色列表',description:'分页返回 ID、名称与分类，不含正文。',parameters:obj({...PAGE_PARAMS},[]),
      execute:async(_id,params={})=>{const book=await readBook(),items=(book.roles||[]),p=pageOf(params,items.length);const rows=items.slice(p.start,p.end).map(r=>'['+r.id+'] '+snippet(r.name,80)+' · '+snippet(r.sub,60));return {content:[{type:'text',text:[...rows,pageNote(p)].join('\n')||'没有条目'}],details:pageDetails(p)};},
    }),

    defineTool({
      name: 'role_read',
      label: '读取角色',
      description: '读取单个角色的全部信息，含按章节累积的近况（年龄/位置/装备/秘密/关系）。',
      promptSnippet: 'role_read — 读取某个角色的完整信息',
      parameters: obj({ role: str('角色 id 或姓名') }, ['role']),
      execute: async (_id, params) => {
        const book = await readBook();
        const r = findRole(book, params.role);
        if (!r) throw new Error(`找不到角色：${params.role}`);
        recordRead(book.id,'role',r);
        const states = (r.states || []).map((s) => `  · ${s.cat}${s.ch ? ' @' + s.ch : ''}：${s.text}`).join('\n');
        return {
          content: [
            {
              type: 'text',
              text: `【${r.name}】${r.sub || ''}${r.main ? '（主角）' : ''}\n简介：${r.intro || '—'}\n性格：${r.personality || '—'}\n近况：\n${states || '  （空）'}`,
            },
          ],
          details: { id: r.id, name: r.name },
        };
      },
    }),

    defineTool({
      name: 'role_create',
      label: '新建角色',
      description: '新建一个角色。简介与性格可留空，后续可补。',
      promptSnippet: 'role_create — 新建角色',
      parameters: obj(
        { name: str('姓名'), sub: str('身份/称谓，可选'), intro: str('简介，可选'), personality: str('性格，可选'), main: { type: 'boolean', description: '是否主角' } },
        ['name']
      ),
      execute: async (_id, params) => {
        const name = String(params.name || '').trim();
        if (!name) throw new Error('角色姓名不能为空');
        const bookId = requireBook();
        const { result } = await mutate(bookId, (book) => {
          const roles = book.roles || (book.roles = []);
          const r = {
            id: uid('r'),
            name,
            sub: params.sub || '',
            intro: params.intro || '',
            personality: params.personality || '',
            main: !!params.main,
            states: [],
          };
          roles.push(r);
          book.updatedAt = new Date().toISOString();
          return {
            result: { id: r.id, name: r.name },
            change: { kind: 'role', action: 'create', target: { id: r.id, name: r.name } },
          };
        });
        return { content: [{ type: 'text', text: `已新建角色「${result.name}」（${result.id}）。` }], details: result };
      },
    }),

    defineTool({
      name: 'role_update',
      label: '修改角色',
      description: '修改角色的姓名、身份、简介、性格或主角标记。只传要改的字段。',
      promptSnippet: 'role_update — 修改角色信息',
      parameters: obj(
        {
          role: str('角色 id 或姓名'),
          name: str('新姓名，可选'),
          sub: str('新身份，可选'),
          intro: str('新简介，可选'),
          personality: str('新性格，可选'),
          main: { type: 'boolean', description: '是否主角，可选' },
        },
        ['role']
      ),
      execute: async (_id, params) => {
        const bookId = requireBook();
        const { result } = await mutate(bookId, (book) => {
          const r = findRole(book, params.role);
          if (!r) throw new Error(`找不到角色：${params.role}`);
          if (params.name) r.name = params.name;
          if (params.sub !== undefined) r.sub = params.sub;
          if (params.intro !== undefined) r.intro = params.intro;
          if (params.personality !== undefined) r.personality = params.personality;
          if (typeof params.main === 'boolean') r.main = params.main;
          book.updatedAt = new Date().toISOString();
          return {
            result: { id: r.id, name: r.name },
            change: { kind: 'role', action: 'update', target: { id: r.id, name: r.name } },
          };
        });
        return { content: [{ type: 'text', text: `已更新角色「${result.name}」。` }], details: result };
      },
    }),

    defineTool({
      name: 'role_state_add',
      label: '追加角色近况',
      description:
        '给角色追加一条近况。分类只能是：年龄 / 位置 / 装备 / 秘密 / 关系。近况按章节累积，一条一条加，不要整段重写。',
      promptSnippet: 'role_state_add — 给角色追加一条近况',
      parameters: obj(
        {
          role: str('角色 id 或姓名'),
          cat: str('分类：年龄 | 位置 | 装备 | 秘密 | 关系'),
          text: str('这条近况的内容，一句话'),
          ch: str('关联章节标题，可选'),
        },
        ['role', 'cat', 'text']
      ),
      execute: async (_id, params) => {
        if (!ROLE_STATE_CATS.includes(params.cat)) throw new Error(`分类必须是 ${ROLE_STATE_CATS.join(' / ')} 之一`);
        const bookId = requireBook();
        const { result } = await mutate(bookId, (book) => {
          const r = findRole(book, params.role);
          if (!r) throw new Error(`找不到角色：${params.role}`);
          r.states = r.states || [];
          r.states.push({ cat: params.cat, ch: params.ch || '', text: params.text });
          book.updatedAt = new Date().toISOString();
          return {
            result: { id: r.id, name: r.name, count: r.states.length },
            change: { kind: 'role', action: 'update', target: { id: r.id, name: r.name } },
          };
        });
        return { content: [{ type: 'text', text: `已给「${result.name}」追加 ${params.cat} 近况，共 ${result.count} 条。` }], details: result };
      },
    }),

    defineTool({
      name: 'role_delete',
      label: '删除角色',
      description: '删除一个角色及其全部近况。破坏性操作，会先请用户确认，用户不同意就不删。',
      promptSnippet: 'role_delete — 删除角色（破坏性，需确认）',
      parameters: obj({ role: str('角色 id 或姓名') }, ['role']),
      execute: async (_id, params) => {
        const bookId = requireBook();
        return deleteWithConfirm({
          id: bookId,
          kind: 'role',
          what: '角色',
          missing: `找不到角色：${params.role}`,
          locate: (book) => findRole(book, params.role),
          describe: (r) => `角色「${r.name}」（${r.id}，${(r.states || []).length} 条近况）`,
          remove: (book, r) => {
            book.roles.splice(book.roles.indexOf(r), 1);
            book.updatedAt = new Date().toISOString();
            return { id: r.id, name: r.name };
          },
        });
      },
    }),

    /* ---------------- 设定 ---------------- */

    defineTool({
      name:'lore_list',label:'设定列表',description:'分页返回 ID、名称与分类，不含正文。',parameters:obj({...PAGE_PARAMS,cat:str('可选分类')},[]),
      execute:async(_id,params={})=>{const book=await readBook(),items=(book.lore||[]).filter(l=>!params.cat||l.cat===params.cat),p=pageOf(params,items.length);const rows=items.slice(p.start,p.end).map(r=>'['+r.id+'] '+snippet(r.name,80)+' · '+snippet(r.cat,60));return {content:[{type:'text',text:[...rows,pageNote(p)].join('\n')||'没有条目'}],details:pageDetails(p)};},
    }),

    defineTool({
      name: 'lore_read',
      label: '读取设定',
      description: '读取单条设定的完整描述与别名。',
      promptSnippet: 'lore_read — 读一条设定的全文',
      parameters: obj({ lore: str('设定 id 或名称') }, ['lore']),
      execute: async (_id, params) => {
        const book = await readBook();
        const l = findLore(book, params.lore);
        if (!l) throw new Error(`找不到设定：${params.lore}`);
        recordRead(book.id,'lore',l);
        const aliases = (l.aliases || []).length ? `\n别名：${l.aliases.join(' / ')}` : '';
        return {
          content: [{ type: 'text', text: `【${l.name}】（${l.cat || '未分类'}，${l.id}）${aliases}\n${l.desc || '（暂无描述）'}` }],
          details: { id: l.id, name: l.name },
        };
      },
    }),

    defineTool({
      name: 'lore_create',
      label: '新建设定',
      description: '新建一条设定。类别建议用：地址 / 物品 / 规则 / 组织 / 事件。',
      promptSnippet: 'lore_create — 新建设定',
      parameters: obj({ name: str('名称'), cat: str('类别：地址/物品/规则/组织/事件，可选'), desc: str('描述'), aliases: { type: 'array', items: { type: 'string' }, description: '别名，可选' } }, [
        'name',
        'desc',
      ]),
      execute: async (_id, params) => {
        const bookId = requireBook();
        const { result } = await mutate(bookId, (book) => {
          const lore = book.lore || (book.lore = []);
          const l = {
            id: uid('l'),
            name: params.name,
            cat: params.cat || '物品',
            desc: params.desc,
            aliases: Array.isArray(params.aliases) ? params.aliases.filter(Boolean) : [],
          };
          lore.push(l);
          book.updatedAt = new Date().toISOString();
          return {
            result: { id: l.id, name: l.name },
            change: { kind: 'lore', action: 'create', target: { id: l.id, name: l.name } },
          };
        });
        return { content: [{ type: 'text', text: `已新建设定「${result.name}」（${result.id}）。` }], details: result };
      },
    }),

    defineTool({
      name: 'lore_update',
      label: '修改设定',
      description: '修改设定的名称、类别、描述或别名。只传要改的字段。',
      promptSnippet: 'lore_update — 修改设定',
      parameters: obj(
        {
          lore: str('设定 id 或名称'),
          name: str('新名称，可选'),
          cat: str('新类别，可选'),
          desc: str('新描述，可选'),
          aliases: { type: 'array', items: { type: 'string' }, description: '新别名列表，可选（整体替换）' },
        },
        ['lore']
      ),
      execute: async (_id, params) => {
        const bookId = requireBook();
        const { result } = await mutate(bookId, (book) => {
          const l = findLore(book, params.lore);
          if (!l) throw new Error(`找不到设定：${params.lore}`);
          if (params.name) l.name = params.name;
          if (params.cat) l.cat = params.cat;
          if (params.desc !== undefined) l.desc = params.desc;
          if (Array.isArray(params.aliases)) l.aliases = params.aliases.filter(Boolean);
          book.updatedAt = new Date().toISOString();
          return {
            result: { id: l.id, name: l.name },
            change: { kind: 'lore', action: 'update', target: { id: l.id, name: l.name } },
          };
        });
        return { content: [{ type: 'text', text: `已更新设定「${result.name}」。` }], details: result };
      },
    }),

    defineTool({
      name: 'lore_delete',
      label: '删除设定',
      description: '删除一条设定。破坏性操作，会先请用户确认，用户不同意就不删。',
      promptSnippet: 'lore_delete — 删除设定（破坏性，需确认）',
      parameters: obj({ lore: str('设定 id 或名称') }, ['lore']),
      execute: async (_id, params) => {
        const bookId = requireBook();
        return deleteWithConfirm({
          id: bookId,
          kind: 'lore',
          what: '设定',
          missing: `找不到设定：${params.lore}`,
          locate: (book) => findLore(book, params.lore),
          describe: (l) => `设定「${l.name}」（${l.id}，${l.cat || '未分类'}）`,
          remove: (book, l) => {
            book.lore.splice(book.lore.indexOf(l), 1);
            book.updatedAt = new Date().toISOString();
            return { id: l.id, name: l.name };
          },
        });
      },
    }),
  ];

  /** 供宿主（IPC / 测试）按名字取工具 */
  const byName = (name) => tools.find((t) => t.name === name) || null;

  return {
    tools,
    byName,
    getBookId: currentBookId,
    /** 当前作用域：打开的书 id，或 LIBRARY */
    scope: () => currentBookId() || LIBRARY,
  };
}

/** Markdown 纯文本 → 正文 HTML 片段（段落 + 空行分隔，保留简单强调） */
export function markdownToParagraphs(md) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const inline = (s) =>
    esc(s)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');

  const blocks = String(md || '')
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  return blocks
    .map((b) => {
      const lines = b.split('\n');
      if (lines.length > 1 && lines.every((l) => /^[-*]\s+/.test(l))) {
        return '<ul>' + lines.map((l) => '<li>' + inline(l.replace(/^[-*]\s+/, '')) + '</li>').join('') + '</ul>';
      }
      if (/^#{1,6}\s+/.test(b)) return '<h3>' + inline(b.replace(/^#{1,6}\s+/, '')) + '</h3>';
      return '<p>' + lines.map(inline).join('<br>') + '</p>';
    })
    .join('');
}
