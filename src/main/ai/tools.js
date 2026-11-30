/* ============================================================
   妙蛙写作 · AI 工具集
   只在主进程里跑，通过 argv 拼出来的参数落回 CoreBridge。
   工具面刻意收窄：章节 / 角色 / 设定的 CRUD + 一次批量读取。
   ============================================================ */
import { defineTool } from '@earendil-works/pi-coding-agent';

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

/**
 * 把一本书压成模型能看懂的目录：卷 → 章，带字数与状态。
 * 不给正文，避免一上来就把上下文吃光。
 */
export function bookOutline(book) {
  const lines = [];
  lines.push(`《${book.title || '未命名'}》${book.genre ? ' · ' + book.genre : ''}${book.status ? ' · ' + book.status : ''}`);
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
 * @param bridge   CoreBridge 实例（invoke(cmd,args)）
 * @param getBookId  () => 当前书 id
 */
export function createNovelTools({ bridge, onMutate }) {
  let getBookId = () => null;
  const setBookId = (fn) => {
    getBookId = fn;
  };

  const readBook = async () => {
    const bookId = getBookId();
    if (!bookId) throw new Error('当前没有打开的书');
    return bridge.invoke('read_book', { id: bookId });
  };

  /** 读 → 改 → 写，统一收口，保证每次落盘都经过核心 */
  const mutate = async (mutator) => {
    const book = await readBook();
    const result = mutator(book);
    await bridge.invoke('write_book', { book });
    if (onMutate) onMutate(book);
    return { book, result };
  };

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
    defineTool({
      name: 'novel_outline',
      label: '读取作品目录',
      description: '读取当前作品的完整目录：卷、章节（含 id、字数、状态）、角色与设定清单。写作前先调它了解全局。',
      promptSnippet: 'novel_outline — 读取当前作品的卷/章/角色/设定目录',
      parameters: obj({}, []),
      execute: async () => {
        const book = await readBook();
        return { content: [{ type: 'text', text: bookOutline(book) }], details: { bookId: book.id } };
      },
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
        const { result } = await mutate((book) => {
          const c = resolveChapter(book, params.chapter);
          if (!c) throw new Error(`找不到章节：${params.chapter}`);
          c.content = markdownToParagraphs(params.content);
          c.words = plain(c.content).length;
          book.updatedAt = new Date().toISOString();
          return { title: c.title, words: c.words };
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
        const { result } = await mutate((book) => {
          const c = resolveChapter(book, params.chapter);
          if (!c) throw new Error(`找不到章节：${params.chapter}`);
          c.content = (c.content || '') + markdownToParagraphs(params.content);
          c.words = plain(c.content).length;
          book.updatedAt = new Date().toISOString();
          return { title: c.title, words: c.words };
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
        const { result } = await mutate((book) => {
          const chapters = book.chapters || (book.chapters = []);
          const lastVol = chapters.length ? chapters[chapters.length - 1].vol : '第一卷';
          const c = {
            id: `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            vol: params.vol || lastVol || '第一卷',
            title: params.title,
            state: 'draft',
            content: params.content ? markdownToParagraphs(params.content) : '',
            words: 0,
          };
          c.words = plain(c.content).length;
          chapters.push(c);
          book.updatedAt = new Date().toISOString();
          return { id: c.id, title: c.title };
        });
        return { content: [{ type: 'text', text: `已新建章节《${result.title}》（${result.id}）。` }], details: result };
      },
    }),

    defineTool({
      name: 'chapter_update',
      label: '修改章节属性',
      description: '修改章节的标题、卷或状态（draft / revise / final），不改正文。',
      promptSnippet: 'chapter_update — 改章节标题/卷/状态',
      parameters: obj(
        {
          chapter: str('章节 id'),
          title: str('新标题，可选'),
          vol: str('新卷名，可选'),
          state: str('新状态：draft | revise | final，可选'),
        },
        ['chapter']
      ),
      execute: async (_id, params) => {
        const { result } = await mutate((book) => {
          const c = resolveChapter(book, params.chapter);
          if (!c) throw new Error(`找不到章节：${params.chapter}`);
          if (params.title) c.title = params.title;
          if (params.vol) c.vol = params.vol;
          if (params.state && ['draft', 'revise', 'final'].includes(params.state)) c.state = params.state;
          book.updatedAt = new Date().toISOString();
          return { id: c.id, title: c.title, vol: c.vol, state: c.state };
        });
        return { content: [{ type: 'text', text: `已更新章节：${result.title}（${result.vol} · ${result.state}）。` }], details: result };
      },
    }),

    defineTool({
      name: 'chapter_delete',
      label: '删除章节',
      description: '删除一章。这是破坏性操作，会一并删掉正文，调用前应向用户确认。',
      promptSnippet: 'chapter_delete — 删除章节（破坏性）',
      parameters: obj({ chapter: str('章节 id') }, ['chapter']),
      execute: async (_id, params) => {
        const { result } = await mutate((book) => {
          const idx = (book.chapters || []).findIndex((c) => c.id === params.chapter || c.title === params.chapter);
          if (idx < 0) throw new Error(`找不到章节：${params.chapter}`);
          const [removed] = book.chapters.splice(idx, 1);
          book.updatedAt = new Date().toISOString();
          return { title: removed.title };
        });
        return { content: [{ type: 'text', text: `已删除章节《${result.title}》。` }], details: result };
      },
    }),

    defineTool({
      name: 'role_list',
      label: '列出角色',
      description: '列出全部角色，含简介、性格与近况条数。',
      promptSnippet: 'role_list — 列出全部角色',
      parameters: obj({}, []),
      execute: async () => {
        const book = await readBook();
        const lines = (book.roles || []).map(
          (r) =>
            `- [${r.id}] ${r.name}${r.sub ? ' / ' + r.sub : ''}${r.main ? '（主角）' : ''}\n  简介：${snippet(r.intro, 80) || '—'}\n  性格：${snippet(r.personality, 80) || '—'}\n  近况：${(r.states || []).length} 条`
        );
        return { content: [{ type: 'text', text: lines.join('\n') || '（还没有角色）' }], details: { count: (book.roles || []).length } };
      },
    }),

    defineTool({
      name: 'role_read',
      label: '读取角色',
      description: '读取单个角色的全部信息，含按章节累积的近况（年龄/位置/装备/秘密/关系）。',
      promptSnippet: 'role_read — 读取某个角色的完整信息',
      parameters: obj({ role: str('角色 id 或姓名') }, ['role']),
      execute: async (_id, params) => {
        const book = await readBook();
        const r = (book.roles || []).find((x) => x.id === params.role || x.name === params.role);
        if (!r) throw new Error(`找不到角色：${params.role}`);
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
      parameters: obj({ name: str('姓名'), sub: str('身份/称谓，可选'), intro: str('简介，可选'), personality: str('性格，可选'), main: { type: 'boolean', description: '是否主角' } }, ['name']),
      execute: async (_id, params) => {
        const { result } = await mutate((book) => {
          const roles = book.roles || (book.roles = []);
          const r = {
            id: `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            name: params.name,
            sub: params.sub || '',
            intro: params.intro || '',
            personality: params.personality || '',
            main: !!params.main,
            states: [],
          };
          roles.push(r);
          book.updatedAt = new Date().toISOString();
          return { id: r.id, name: r.name };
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
        const { result } = await mutate((book) => {
          const r = (book.roles || []).find((x) => x.id === params.role || x.name === params.role);
          if (!r) throw new Error(`找不到角色：${params.role}`);
          if (params.name) r.name = params.name;
          if (params.sub !== undefined) r.sub = params.sub;
          if (params.intro !== undefined) r.intro = params.intro;
          if (params.personality !== undefined) r.personality = params.personality;
          if (typeof params.main === 'boolean') r.main = params.main;
          book.updatedAt = new Date().toISOString();
          return { id: r.id, name: r.name };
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
        const cats = ['年龄', '位置', '装备', '秘密', '关系'];
        if (!cats.includes(params.cat)) throw new Error(`分类必须是 ${cats.join(' / ')} 之一`);
        const { result } = await mutate((book) => {
          const r = (book.roles || []).find((x) => x.id === params.role || x.name === params.role);
          if (!r) throw new Error(`找不到角色：${params.role}`);
          r.states = r.states || [];
          r.states.push({ cat: params.cat, ch: params.ch || '', text: params.text });
          book.updatedAt = new Date().toISOString();
          return { id: r.id, name: r.name, count: r.states.length };
        });
        return { content: [{ type: 'text', text: `已给「${result.name}」追加 ${params.cat} 近况，共 ${result.count} 条。` }], details: result };
      },
    }),

    defineTool({
      name: 'role_delete',
      label: '删除角色',
      description: '删除一个角色及其全部近况。破坏性操作，调用前应向用户确认。',
      promptSnippet: 'role_delete — 删除角色（破坏性）',
      parameters: obj({ role: str('角色 id 或姓名') }, ['role']),
      execute: async (_id, params) => {
        const { result } = await mutate((book) => {
          const idx = (book.roles || []).findIndex((x) => x.id === params.role || x.name === params.role);
          if (idx < 0) throw new Error(`找不到角色：${params.role}`);
          const [removed] = book.roles.splice(idx, 1);
          book.updatedAt = new Date().toISOString();
          return { name: removed.name };
        });
        return { content: [{ type: 'text', text: `已删除角色「${result.name}」。` }], details: result };
      },
    }),

    defineTool({
      name: 'lore_list',
      label: '列出设定',
      description: '列出全部设定条目（类别、名称、描述）。',
      promptSnippet: 'lore_list — 列出全部设定',
      parameters: obj({ cat: str('只看某一类别，可选') }, []),
      execute: async (_id, params) => {
        const book = await readBook();
        const items = (book.lore || []).filter((l) => !params.cat || l.cat === params.cat);
        const lines = items.map((l) => `- [${l.id}] ${l.name}（${l.cat || '未分类'}）：${snippet(l.desc, 100)}`);
        return { content: [{ type: 'text', text: lines.join('\n') || '（还没有设定）' }], details: { count: items.length } };
      },
    }),

    defineTool({
      name: 'lore_create',
      label: '新建设定',
      description: '新建一条设定。类别建议用：地址 / 物品 / 规则 / 组织 / 事件。',
      promptSnippet: 'lore_create — 新建设定',
      parameters: obj({ name: str('名称'), cat: str('类别：地址/物品/规则/组织/事件，可选'), desc: str('描述') }, ['name', 'desc']),
      execute: async (_id, params) => {
        const { result } = await mutate((book) => {
          const lore = book.lore || (book.lore = []);
          const l = {
            id: `l-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            name: params.name,
            cat: params.cat || '物品',
            desc: params.desc,
          };
          lore.push(l);
          book.updatedAt = new Date().toISOString();
          return { id: l.id, name: l.name };
        });
        return { content: [{ type: 'text', text: `已新建设定「${result.name}」（${result.id}）。` }], details: result };
      },
    }),

    defineTool({
      name: 'lore_update',
      label: '修改设定',
      description: '修改设定的名称、类别或描述。只传要改的字段。',
      promptSnippet: 'lore_update — 修改设定',
      parameters: obj({ lore: str('设定 id 或名称'), name: str('新名称，可选'), cat: str('新类别，可选'), desc: str('新描述，可选') }, ['lore']),
      execute: async (_id, params) => {
        const { result } = await mutate((book) => {
          const l = (book.lore || []).find((x) => x.id === params.lore || x.name === params.lore);
          if (!l) throw new Error(`找不到设定：${params.lore}`);
          if (params.name) l.name = params.name;
          if (params.cat) l.cat = params.cat;
          if (params.desc !== undefined) l.desc = params.desc;
          book.updatedAt = new Date().toISOString();
          return { id: l.id, name: l.name };
        });
        return { content: [{ type: 'text', text: `已更新设定「${result.name}」。` }], details: result };
      },
    }),

    defineTool({
      name: 'lore_delete',
      label: '删除设定',
      description: '删除一条设定。破坏性操作，调用前应向用户确认。',
      promptSnippet: 'lore_delete — 删除设定（破坏性）',
      parameters: obj({ lore: str('设定 id 或名称') }, ['lore']),
      execute: async (_id, params) => {
        const { result } = await mutate((book) => {
          const idx = (book.lore || []).findIndex((x) => x.id === params.lore || x.name === params.lore);
          if (idx < 0) throw new Error(`找不到设定：${params.lore}`);
          const [removed] = book.lore.splice(idx, 1);
          book.updatedAt = new Date().toISOString();
          return { name: removed.name };
        });
        return { content: [{ type: 'text', text: `已删除设定「${result.name}」。` }], details: result };
      },
    }),
  ];

  return { tools, setBookId };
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
