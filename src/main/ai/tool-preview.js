// Project SDK partial arguments to a small, read-only UI model. Never forward a whole
// manuscript (or arbitrary MCP arguments) on each token. Counts refer to proposed text,
// not a disk diff: replacing a chapter does not imply that the book grew by N lines.
const AREAS = { chapter: '章节', role: '角色', lore: '设定', library: '作品', skill: '技能' };
const FIELDS = { content: '正文', title: '标题', vol: '卷名', state: '章节状态', name: '名称',
  sub: '身份', intro: '简介', personality: '性格', main: '主角标记', text: '近况', cat: '分类',
  desc: '描述', aliases: '别名', summary: '作品简介', genre: '类型', status: '作品状态',
  place: '书架提示', color: '封面色', description: '说明', body: '技能正文' };
const BODY_FIELDS = { chapter_create: ['content'], chapter_write: ['content'], chapter_append: ['content'],
  role_create: ['intro', 'personality'], role_update: ['intro', 'personality'], role_state_add: ['text'],
  lore_create: ['desc'], lore_update: ['desc'], library_create: ['summary'], library_update: ['summary'], skill_create: ['body'] };

const short = value => typeof value === 'string' ? value.slice(0, 96) : '';
function lines(text) {
  if (!text) return 0;
  let count = /[\r\n]$/.test(text) ? 0 : 1;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\r') { count++; if (text[i + 1] === '\n') i++; }
    else if (text[i] === '\n') count++;
  }
  return count;
}

export function toolPreview(name = '', args = {}, bookId) {
  const [kind, action] = name.split('_');
  const area = Object.hasOwn(AREAS, kind) ? AREAS[kind] : '';
  if (!area && name !== 'novel_outline') return {}; // unknown extension schema
  const a = args || {};
  const target = short(a[kind === 'library' ? 'book' : kind]) || short(a.name) || short(a.title)
    || (Array.isArray(a.chapters) ? a.chapters.slice(0, 6).map(short).filter(Boolean).join('、') : '')
    || (kind === 'library' || name === 'novel_outline' ? short(bookId) : '');
  const preview = { target: [area || '作品', target].filter(Boolean).join(' · ') };
  if (!['create', 'update', 'write', 'append', 'state'].includes(action)) return preview;
  const bodies = BODY_FIELDS[name] || [];
  const fields = Object.keys(FIELDS).filter(k => Object.hasOwn(a, k));
  preview.area = fields.map(k => FIELDS[k]).join('、') || bodies.map(k => FIELDS[k]).join('、') || area;
  const text = bodies.map(k => a[k]).filter(v => typeof v === 'string');
  if (text.length || (bodies.length && ['chapter', 'skill'].includes(kind))) {
    preview.lines = text.reduce((n, v) => n + lines(v), 0);
    const tail = text.at(-1) || '';
    preview.excerpt = (tail.length > 240 ? '…' : '') + tail.slice(-240);
  }
  return preview;
}
