/* Local Agent transcript store. Restore current tools and permissions from live config. */
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

const FORMAT=1, MAX_SESSIONS=30, MAX_RECORD=8*1024*1024, MAX_TOTAL=128*1024*1024;
const safeId=id=>typeof id==='string' && /^[A-Za-z0-9_-]{1,120}$/.test(id);
const text=s=>typeof s==='string' && s.length<=MAX_TOTAL;
const MAX_PARTS=65536;
function validPart(p){
  if(!p||typeof p!=='object')return false;
  if(p.type==='text')return text(p.text);
  if(p.type==='thinking')return text(p.thinking);
  if(p.type==='image')return typeof p.data==='string'&&p.data.length<=7000000&&typeof p.mimeType==='string'&&['base64','url'].includes(p.dataEncoding);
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
export class AiSessionStore{
 constructor(directory){this.directory=path.join(path.resolve(directory),'ai-sessions');this.live=new Map();fs.mkdirSync(this.directory,{recursive:true});const s=fs.lstatSync(this.directory);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Agent 历史目录不能是符号链接');}
 file(id){if(!safeId(id))throw Error('Agent 会话 ID 无效');return path.join(this.directory,id+'.json');}
 read(id){try{const f=this.file(id),s=fs.lstatSync(f);if(!s.isFile()||s.isSymbolicLink()||s.size>MAX_RECORD)return null;const r=JSON.parse(fs.readFileSync(f,'utf8'));return validRecord(r)?r:null;}catch{return null;}}
 list(bookId){const out=[];let files=[];try{files=fs.readdirSync(this.directory);}catch{return out;}for(const n of files){if(!n.endsWith('.json'))continue;const id=n.slice(0,-5);if(!safeId(id))continue;const r=this.live.get(id)||this.read(id);if(r&&r.bookId===bookId){const turns=r.turns||[],last=turns.at(-1);out.push({id:r.id,bookId:r.bookId,title:r.title,updatedAt:r.updatedAt,messageCount:r.messages.length,preview:String(last?.reply||last?.userText||'').replace(/\s+/g,' ').slice(0,180)});}}return out.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).slice(0,MAX_SESSIONS);}
 getSummaries(bookId){return this.list(bookId).map(({id,bookId,title,updatedAt,messageCount,preview})=>({id,bookId,title,updatedAt,messageCount,preview}));}
 getLive(id,bookId){const r=this.live.get(id);return r&&r.bookId===bookId?r:null;}
 get(id,bookId){if(!safeId(id))throw Error('Agent 会话 ID 无效');const r=this.live.get(id)||this.read(id);return r&&r.bookId===bookId?r:null;}
 update(id,bookId,patch){if(!safeId(id)||!safeId(bookId))throw Error('Agent 会话 ID 无效');const r=this.get(id,bookId);const base=r||{format:FORMAT,id,bookId,title:'新会话',messages:[],turns:[]};return this.save({...base,...patch,format:FORMAT,id,bookId,updatedAt:new Date().toISOString()});}
 save(r){const safe={...r,messages:(r.messages||[]).map(m=>m.role==='assistant'?{...m,content:(m.content||[]).filter(p=>p.type!=='thinking')} : m)};if(!validRecord(safe))throw Error('Agent 会话格式无效');const bytes=Buffer.from(JSON.stringify(safe));if(bytes.length>MAX_RECORD)throw Error('单条 Agent 会话超过 8 MiB，未保存本次内容');let total=0;for(const n of fs.readdirSync(this.directory)){if(!n.endsWith('.json'))continue;try{total+=fs.statSync(path.join(this.directory,n)).size;}catch{}}try{total-=fs.statSync(this.file(safe.id)).size;}catch{}if(total+bytes.length>MAX_TOTAL)throw Error('Agent 历史总量达到 128 MiB，请删除旧会话');const dst=this.file(safe.id),tmp=path.join(this.directory,'.'+randomUUID()+'.tmp');try{fs.writeFileSync(tmp,bytes,{flag:'wx',mode:0o600});fs.renameSync(tmp,dst);}finally{fs.rmSync(tmp,{force:true});}this.live.set(safe.id,safe);return safe;}
 remove(id){this.live.delete(id);try{fs.unlinkSync(this.file(id));return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
 evict(ids){for(const id of ids)this.live.delete(id);}
}
