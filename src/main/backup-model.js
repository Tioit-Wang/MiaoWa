// Portable archive v1: admit only known, regular library files; never unpack arbitrary paths.
import sanitizeHtml from 'sanitize-html';
import {isDeepStrictEqual} from 'node:util';
import {normalizeSettings, PROVIDER_PRESETS} from './settings.js';
import {profiles, choose, derive} from './model-profiles.js';

export const roots = ['books', 'trash', 'snapshots', 'book-versions'];
export const enabledFile = 'skills/.enabled.json';
export function check(ok, message = '备份数据格式不正确') { if (!ok) throw new Error(message); }
const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const text = x => typeof x === 'string';
const integer = x => Number.isSafeInteger(x) && x >= 0 && x < Number.MAX_SAFE_INTEGER;
const safeId = x => text(x) && /^[A-Za-z0-9_-]{1,180}$/.test(x) && !Object.hasOwn(Object.prototype, x) &&
  !/^(?:CON|PRN|AUX|NUL|COM\d|LPT\d)$/i.test(x);
const optionalText = (v, keys) => keys.every(k => v[k] === undefined || text(v[k]));
const htmlTags = ['p','br','div','span','strong','em','b','i','u','s','code','pre','ul','ol','li','blockquote','h1','h2','h3','h4','h5','h6','sub','sup','hr'];
// Preserve safe editor HTML byte-for-byte (including entity spelling and <br>).
const outsidePlainMarkup = new RegExp(`<(?!/?(?:${htmlTags.join('|')})[ \\t\\n\\r]*/?>)`, 'i');
const htmlOptions = {
  allowedTags: htmlTags, allowedAttributes: {},
  onOpenTag(name, attrs) {
    check(htmlTags.includes(name) && !Object.keys(attrs).length, '章节含不支持的 HTML 标签或属性，不能安全导入');
  },
};

export function classify(name) {
  if (name === 'manifest.json' || name === 'settings.json' || name === enabledFile) return {kind:name};
  const [root, ...parts] = name.split('/');
  const file = parts.pop();
  check(file?.endsWith('.json'), '备份含未知文件');
  const stem = file.slice(0,-5);
  if (root === 'books' && !parts.length && safeId(stem)) return {kind:root, id:stem};
  const deleted = /^(.+)-(\d{1,16})$/.exec(stem);
  if (root === 'trash' && !parts.length && deleted && safeId(deleted[1])) return {kind:root, id:deleted[1]};
  if (root === 'snapshots' && parts.length === 1 && safeId(parts[0]) && /^\d{1,16}$/.test(stem)) return {kind:root, id:parts[0]};
  if (root === 'book-versions' && parts.length === 2 && parts.every(safeId) && integer(+stem) && +stem > 0 && String(+stem).padStart(8,'0') === stem) {
    return {kind:root, id:parts[0], chapterId:parts[1], version:+stem};
  }
  throw new Error('备份含不受支持的文件路径或标识符');
}

function checkChapter(c) {
  check(obj(c) && safeId(c.id) && text(c.title) && text(c.content) && optionalText(c,['vol','synopsis','createdAt','updatedAt']));
  // Keep accepting legacy revise in archives; the core normalizes it on read.
  check(c.state === undefined || ['draft','revise','final','published'].includes(c.state));
  check(c.words === undefined || integer(c.words));
  if (outsidePlainMarkup.test(c.content)) c.content = sanitizeHtml(c.content, htmlOptions);
}
function checkBook(b, id) {
  check(obj(b) && b.id === id && text(b.title) && optionalText(b,['genre','summary','place','status','color','createdAt','updatedAt']), '作品内容与文件名不符或元数据无效');
  check(b.schemaVersion === undefined || b.schemaVersion === 1, '不支持此作品数据版本');
  check(b.rev === undefined || integer(b.rev));
  check(!b.color || /^#(?:[a-f\d]{3}|[a-f\d]{6})$/i.test(b.color));
  check(!b.updatedAt || /^\d{4}-\d\d-\d\d(?:$|T[\d:.+Z-]+$)/.test(b.updatedAt));
  for (const group of ['chapters','roles','lore']) {
    const rows = b[group];
    check(Array.isArray(rows));
    const ids = new Set();
    for (const row of rows) {
      check(obj(row) && safeId(row.id) && !ids.has(row.id.toLowerCase()), '作品含非法或重复的标识符');
      ids.add(row.id.toLowerCase());
      if (group === 'chapters') checkChapter(row);
      else if (group === 'roles') {
        check(text(row.name) && optionalText(row,['sub','intro','personality']) && (row.main === undefined || typeof row.main === 'boolean'));
        check(row.states === undefined || (Array.isArray(row.states) && row.states.every(s => obj(s) && text(s.text) && optionalText(s,['at','ch','cat']))));
      } else check(text(row.name) && optionalText(row,['cat','desc']) && (row.aliases === undefined || (Array.isArray(row.aliases) && row.aliases.every(text))));
    }
  }
}

// Only portable preferences are shared. No proxy, paths, enabled commands, MCP credentials,
// provider key flags, secrets.json or arbitrary fields, even if present in the on-disk settings.
const prefs = ['onboardingDone','theme','accent','fontSize','lineHeight','locale'];
const tuning = ['temperature','maxTokens','thinkingLevel'];
const pick = (value, keys) => Object.fromEntries(keys.map(k => [k, value[k]]));
export function portableSettings(data) {
  const ps = profiles(data.providers, PROVIDER_PRESETS);
  return {...pick(data,prefs), model:pick(data.model,tuning), providers:ps, activeModel:choose(ps,data.activeModel)};
}
function checkedSettings(value) {
  check(obj(value) && obj(value.model));
  const normalized = portableSettings({...normalizeSettings({...pick(value,prefs),model:pick(value.model,tuning)}),providers:value.providers,activeModel:value.activeModel});
  check(isDeepStrictEqual(normalized,value), '配置备份含未知、敏感或无效字段');
  return normalized;
}
export function replacementSettings(local, portable) {
  const data = {...local, ...portable, model:{...local.model,...portable.model}};
  data.model = derive(data);
  return data;
}

export function validatePayload(name, value, refs) {
  const {kind,id,chapterId,version} = classify(name);
  if (kind === 'settings.json') return checkedSettings(value);
  if (kind === enabledFile) {
    check(obj(value));
    for (const [book,names] of Object.entries(value)) {
      check(safeId(book) && Array.isArray(names) && names.every(n => text(n) && n.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(n)) && new Set(names).size === names.length);
      refs.related.add(book);
    }
  } else if (kind === 'books' || kind === 'trash') {
    checkBook(value,id); refs.owners.add(id);
    if (kind === 'books') refs.books++;
  } else if (kind === 'snapshots') {
    check(obj(value) && text(value.at) && text(value.label));
    checkBook(value.book,id); refs.related.add(id);
  } else if (kind === 'book-versions') {
    check(obj(value) && value.version === version && text(value.savedAt) && value.chapter?.id === chapterId);
    checkChapter(value.chapter); refs.related.add(id);
  } else throw new Error('未知备份数据');
  return value;
}
export function verifyOwners(refs) {
  check(new Set([...refs.owners].map(id => id.toLowerCase())).size === refs.owners.size && [...refs.related].every(id => refs.owners.has(id)), '历史记录或技能名单缺少对应作品，或作品标识符冲突');
}
