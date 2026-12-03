/* Local Agent transcript store. Restore current tools and permissions from live config. */
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

const FORMAT=1, MAX_SESSIONS=30, MAX_RECORD=8*1024*1024, MAX_TOTAL=128*1024*1024;
const HISTORY_PAGE_SIZE = 30;
const safeId=id=>typeof id==='string' && /^[A-Za-z0-9_-]{1,120}$/.test(id);
const text=s=>typeof s==='string' && s.length<=MAX_TOTAL;
const MAX_PARTS=65536;
function validPart(p){
  if(!p||typeof p!=='object')return false;
  if(p.type==='text')return text(p.text);
  if(p.type==='thinking')return text(p.thinking);
  if(p.type==='image')return typeof p.data==='string'&&p.data.length<=7000000&&typeof p.mimeType==='string'&&(p.dataEncoding===undefined||['base64','url'].includes(p.dataEncoding));
  if(p.type==='toolCall')return typeof p.id==='string'&&typeof p.name==='string'&&p.arguments!==null&&typeof p.arguments==='object';
  if(p.type==='toolResult')return typeof p.toolCallId==='string'&&Array.isArray(p.content)&&p.content.length<=64&&p.content.every(c=>c&&typeof c==='object'&&typeof c.text==='string'&&c.text.length<=500000);
  return false;
}
function validMessage(m){
  if(!m||!['system','user','assistant','toolResult'].includes(m.role)||!Number.isFinite(m.timestamp))return false;
  if(m.role==='system')return typeof m.content==='string'&&m.content.length<=20000&&Array.isArray(m.toolsAdded||[]);
  return Array.isArray(m.content)&&m.content.length<=MAX_PARTS&&m.content.every(validPart);
}
function validTurn(t){
  return !!t&&typeof t.id==='string'&&text(t.userText)&&Array.isArray(t.segments)&&t.segments.length<1000&&t.segments.every(s=>s&&typeof s==='object'&&(typeof s.text==='string'||s.ref&&typeof s.ref.label==='string'))&&Array.isArray(t.refs)&&t.refs.length<1000&&text(t.reply)&&Array.isArray(t.thoughts)&&t.thoughts.every(text)&&Array.isArray(t.tools)&&t.tools.every(x=>x&&typeof x.key==='string'&&typeof x.name==='string'&&typeof x.label==='string'&&['running','success','error','stopped','input','ready'].includes(x.state))&&['','aborted','failed'].includes(t.status||'')&&typeof (t.error||'')==='string';
}
function validRecord(r){
  return !!r&&r.format===FORMAT&&safeId(r.id)&&typeof r.title==='string'&&(r.bookId===null||safeId(r.bookId))&&typeof r.updatedAt==='string'&&Array.isArray(r.messages)&&r.messages.length<=10000&&r.messages.every(validMessage)&&Array.isArray(r.turns)&&r.turns.length<=10000&&r.turns.every(validTurn);
}

const ASSISTANT_FAILED = '回复生成失败。';
const TOOL_FAILED = '工具调用失败。';

// Keep only replayable transcript fields. Tool/runtime details, provider diagnostics,
// deferred handles and all reasoning (including opaque signatures) stay in memory.
function transcriptPart(part) {
  if (part?.type === 'text') return { type: 'text', text: part.text };
  if (part?.type === 'toolCall') {
    const { type, id, name, arguments: args, namespace } = part;
    return { type, id, name, arguments: args, namespace };
  }
  return part;
}

function transcriptMessage(message) {
  if (!message || typeof message !== 'object') return message;
  const { role, content, timestamp } = message;
  if (role === 'system') return { role, content, timestamp }; // Rebind the current tool declarations on restore.
  const parts = Array.isArray(content) ? content.filter(p => p?.type !== 'thinking').map(transcriptPart)
    : role === 'user' && typeof content === 'string' ? [{ type: 'text', text: content }] : content;
  const base = { role, content: parts, timestamp };
  if (role === 'assistant') {
    const { api, provider, model, usage, stopReason } = message;
    return { ...base, api, provider, model, usage, stopReason };
  }
  if (role === 'toolResult') {
    const { toolCallId, toolName, isError } = message;
    return { ...base, toolCallId, toolName, isError,
      // SDK tool failures can put the same raw diagnostic in replayable text.
      content: isError ? [{ type: 'text', text: TOOL_FAILED }] : parts };
  }
  return base;
}

function historyTool(tool) {
  if (!tool || typeof tool !== 'object') return tool;
  const { key, name, label, state, preview, toolCallId, durationMs } = tool;
  const row = { key, name, label, state, error: state === 'error' ? TOOL_FAILED : '' };
  if (typeof toolCallId === 'string') row.toolCallId = toolCallId;
  if (Number.isFinite(durationMs)) row.durationMs = durationMs;
  if (preview && typeof preview === 'object') {
    row.preview = {};
    for (const field of ['target', 'area', 'excerpt']) {
      if (typeof preview[field] === 'string') row.preview[field] = preview[field];
    }
    if (Number.isFinite(preview.lines)) row.preview.lines = preview.lines;
  }
  return row;
}

// History keeps the outcome, never diagnostic payloads. This also projects legacy
// records with structured errors, without mutating the current live event or old file.
export function historyTurn(turn) {
  if (!turn || typeof turn !== 'object') return turn;
  const { id, userText, segments, refs, reply, tools, status } = turn;
  return { id, userText, segments, refs, reply, thoughts: [],
    tools: Array.isArray(tools) ? tools.map(historyTool) : tools,
    status, error: status === 'failed' ? ASSISTANT_FAILED : '' };
}

function transcript(r) {
  if (!r || !Array.isArray(r.messages) || !Array.isArray(r.turns)) return r;
  const { format, id, bookId, title, updatedAt, messages, turns } = r;
  return { format, id, bookId, title, updatedAt, messages: messages.map(transcriptMessage), turns: turns.map(historyTurn) };
}

// A keyset boundary needs no live reference to the record that ended the last page.
function historyTime(updatedAt) {
  const time = Date.parse(updatedAt);
  return Number.isNaN(time) ? Number.MIN_SAFE_INTEGER : time;
}
const compareHistory = (a, b) => b.time - a.time || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const encodeCursor = (bookId, { time, id }) => Buffer.from(JSON.stringify([bookId, time, id])).toString('base64url');
function decodeCursor(bookId, cursor) {
  if (cursor === null) return null;
  try {
    if (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]{1,512}$/.test(cursor)) throw Error();
    const key = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (Array.isArray(key) && key.length === 3) {
      const [book, time, id] = key;
      if (book === bookId && Number.isSafeInteger(time) && safeId(id) && encodeCursor(book, { time, id }) === cursor) return { time, id };
    }
  } catch { /* Malformed cursors and cursors for another book are both invalid. */ }
  throw Error('会话历史分页游标无效，请刷新后重试。');
}
export class AiSessionStore{
 constructor(directory){this.directory=path.join(path.resolve(directory),'ai-sessions');this.live=new Map();fs.mkdirSync(this.directory,{recursive:true});const s=fs.lstatSync(this.directory);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Agent 历史目录不能是符号链接');}
 file(id){if(!safeId(id))throw Error('Agent 会话 ID 无效');return path.join(this.directory,id+'.json');}
 read(id){try{const f=this.file(id),s=fs.lstatSync(f);if(!s.isFile()||s.isSymbolicLink()||s.size>MAX_RECORD)return null;const r=transcript(JSON.parse(fs.readFileSync(f,'utf8')));return validRecord(r)&&r.id===id?r:null;}catch{return null;}}
 *summaries(bookId) {
   let files;
   try { files = fs.readdirSync(this.directory); } catch { return; }
   for (const n of files) {
     if (!n.endsWith('.json')) continue;
     const id = n.slice(0, -5);
     if (!safeId(id)) continue;
     const r = this.live.get(id) || this.read(id);
     if (!r || r.bookId !== bookId) continue;
     const last = r.turns.at(-1);
     yield { id: r.id, bookId: r.bookId, title: r.title, updatedAt: r.updatedAt,
       messageCount: r.messages.filter(m => m.role === 'user' || m.role === 'assistant').length,
       preview: String(last?.reply || last?.userText || '').replace(/\s+/g, ' ').slice(0, 180) };
   }
 }
 list(bookId, runningIds = new Set()) {
   return [...this.summaries(bookId)].sort((a,b) => Number(runningIds.has(b.id)) - Number(runningIds.has(a.id)) ||
     b.updatedAt.localeCompare(a.updatedAt)).slice(0, MAX_SESSIONS);
 }
 listPage(bookId, cursor = null) {
   const after = decodeCursor(bookId, cursor);
   const candidates = [];
   for (const row of this.summaries(bookId)) {
     const key = { id: row.id, time: historyTime(row.updatedAt) };
     if (after && compareHistory(key, after) <= 0) continue;
     // Retain only a page plus one to signal that more records exist.
     if (candidates.length > HISTORY_PAGE_SIZE && compareHistory(key, candidates.at(-1)) >= 0) continue;
     candidates.push({ ...key, row });
     candidates.sort(compareHistory);
     if (candidates.length > HISTORY_PAGE_SIZE + 1) candidates.pop();
   }
   const hasMore = candidates.length > HISTORY_PAGE_SIZE;
   const page = candidates.slice(0, HISTORY_PAGE_SIZE);
   return { sessions: page.map(item => item.row), nextCursor: hasMore ? encodeCursor(bookId, page.at(-1)) : null };
 }
 getSummaries(bookId){return this.list(bookId).map(({id,bookId,title,updatedAt,messageCount,preview})=>({id,bookId,title,updatedAt,messageCount,preview}));}
 getLive(id,bookId){const r=this.live.get(id);return r&&r.bookId===bookId?r:null;}
 get(id,bookId){if(!safeId(id))throw Error('Agent 会话 ID 无效');const r=this.live.get(id)||this.read(id);return r&&r.bookId===bookId?r:null;}
 update(id,bookId,patch){if(!safeId(id)||!safeId(bookId))throw Error('Agent 会话 ID 无效');const existing=this.live.get(id)||this.read(id);if(existing&&existing.bookId!==bookId)throw Error('不能更新其他书的会话。');const base=existing||{format:FORMAT,id,bookId,title:'新会话',messages:[],turns:[]};return this.save({...base,...patch,format:FORMAT,id,bookId,updatedAt:new Date().toISOString()});}
 save(r){
   const safe=transcript(r);if(!validRecord(safe))throw Error('Agent 会话格式无效');
   const bytes=Buffer.from(JSON.stringify(safe));if(bytes.length>MAX_RECORD)throw Error('单条 Agent 会话超过 8 MiB，未保存本次内容');
   let total=0;for(const n of fs.readdirSync(this.directory)){if(!n.endsWith('.json'))continue;try{total+=fs.statSync(path.join(this.directory,n)).size;}catch{}}
   try{total-=fs.statSync(this.file(safe.id)).size;}catch{}
   if(total+bytes.length>MAX_TOTAL)throw Error('Agent 历史总量达到 128 MiB，请删除旧会话');
   const dst=this.file(safe.id),tmp=path.join(this.directory,'.'+randomUUID()+'.tmp');
   try{fs.writeFileSync(tmp,bytes,{flag:'wx',mode:0o600});fs.renameSync(tmp,dst);}finally{fs.rmSync(tmp,{force:true});}
   this.live.delete(safe.id);this.live.set(safe.id,JSON.parse(bytes.toString('utf8')));
   if(this.live.size>MAX_SESSIONS)this.live.delete(this.live.keys().next().value);
   return safe;
 }
 remove(id){this.live.delete(id);try{fs.unlinkSync(this.file(id));return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
 evict(ids){for(const id of ids)this.live.delete(id);}
}
