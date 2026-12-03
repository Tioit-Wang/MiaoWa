'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { startLoopback } = require('./loopback.cjs');

const A = 'e2e-book-a', B = 'e2e-book-b';
const titles = { [A]: 'E2E 合成作品甲', [B]: 'E2E 合成作品乙' };
const stamp = '2026-01-02T00:00:00.000Z';
const historyDir = h => path.join(h.paths.profile, 'agent-history', 'ai-sessions');
const sessionFile = (h, id) => { assert.match(id,/^[A-Za-z0-9_-]+$/); return path.join(historyDir(h), id + '.json'); };
const readJson = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const readDisk = (h, id) => readJson(sessionFile(h, id));
const hashDisk = async (h,id) => createHash('sha256').update(await fs.readFile(sessionFile(h,id))).digest('hex');
const tab = id => '.ai-tab[data-session="' + id + '"]';

async function verifyPaths(h) {
  const root = await fs.realpath(h.paths.root);
  for (const directory of [h.paths.dataDir,h.paths.profile,h.paths.artifactDir]) {
    const full = path.resolve(directory), rel = path.relative(root,full);
    assert.ok(rel && !rel.startsWith('..') && !path.isAbsolute(rel), 'test directory outside owned root');
    await fs.mkdir(full,{recursive:true});
    assert.equal(path.relative(full,await fs.realpath(full)),'','test directory resolves away from owned path');
  }
}
async function seed(h, books = [A]) {
  await verifyPaths(h);
  const dir = path.join(h.paths.dataDir,'books');
  await fs.mkdir(dir,{recursive:true});
  for (const id of books) {
    const chId = id + '-chapter', marker = '正文仅属于 ' + id;
    const book = { id, title:titles[id], rev:1, genre:'测试', status:'构思中', color:'#304050', dailyWordGoal:0,
      createdAt:stamp,updatedAt:stamp,roles:[],lore:[],chapters:[{id:chId, title:'静夜', vol:'卷一', state:'draft', content:'<p>'+marker+'</p>',words:marker.replace(/\s/g,'').length}] };
    await fs.writeFile(path.join(dir,id+'.json'),JSON.stringify(book),{flag:'wx'});
  }
}
async function provision(h, mock) {
  // Documented on-disk settings shape; no SDK import before formal app launch.
  const prefs = { locale:'zh-CN',theme:'light',onboardingDone:true,mcpServers:{},network:{mode:'none'},model:{thinkingLevel:'off'},providers:[] };
  if (mock) {
    const endpoint = new URL(mock.baseUrl);
    assert.equal(endpoint.hostname,'127.0.0.1');
    assert.match(mock.key,/^miaowa-e2e-/);
    prefs.providers=[{id:'e2e-fixture',providerId:'custom',name:'E2E Loopback',baseUrl:mock.baseUrl,apiStyle:'openai-completions',enabled:true,models:[{id:mock.model}]}];
    prefs.activeModel={providerId:'e2e-fixture',modelId:mock.model};
    const slot = 'profile:e2e-fixture@'+endpoint.origin;
    await fs.writeFile(path.join(h.paths.profile,'secrets.json'),JSON.stringify({[slot]:mock.key}),{flag:'wx',mode:0o600});
  }
  await fs.writeFile(path.join(h.paths.profile,'settings.json'),JSON.stringify(prefs));
}
async function launch(h) {
  await h.launch();
  const info=await h.eval(async () => window.miaowa.info());
  assert.equal(path.relative(h.paths.profile,info.settingsDir),'','profile mismatch');
  assert.equal(path.relative(h.paths.dataDir,info.dataDir),'','library mismatch');
  assert.ok(info.coreBin && info.electron,'formal Electron/core missing');
  await h.until('formal home and settings controls ready',()=>h.eval(()=>Boolean(document.querySelector('#shelf.is-active #grid .book')&&document.querySelector('#btn-settings'))));
  await h.eval(() => {
    const rows=[];
    window.__E2E_AI_EVENTS=rows;
    window.miaowa.ai.onEvent(ev=>rows.push({type:ev.type,sessionId:ev.sessionId,bookId:ev.bookId,eventSeq:ev.eventSeq,
      turnId:ev.turnId,text:ev.type==='user'||ev.type==='assistant:delta'?ev.text:undefined,aborted:ev.aborted}));
  });
}
async function withSetup(h, options, body) {
  await seed(h,options.books);
  h.log('synthetic book fixtures ready');
  const mock = await startLoopback();
  h.log('loopback ready');
  try {
    await provision(h,options.ui ? null : mock);
    h.log('synthetic settings ready');
    if (options.prepare) await options.prepare(h);
    await launch(h);
    await body(mock);
    mock.assertClean();
  } finally {
    try { h.log('loopback',mock.summary()); } finally { await mock.close(); }
  }
}
async function type(h, selector, value) {
  await h.click(selector);
  await h.key('a',2);
  await h.text(value);
  await h.key('Tab');
}
async function configureUi(h, mock) {
  await h.click('#btn-settings');
  await h.until('settings visible',()=>h.eval(()=>!!document.querySelector('.st-dialog [data-sec="model"]')));
  await h.click('.st-dialog [data-sec="model"]');
  await h.click('[data-act="add-profile"]');
  await type(h,'[data-field="provider.name"]','E2E Loopback');
  await type(h,'[data-field="provider.baseUrl"]',mock.baseUrl);
  await type(h,'#st-edit-key',mock.key);
  await type(h,'[data-manual-for]',mock.model);
  await h.click('[data-act="add-manual"]');
  await h.click('[data-act="activate-model"][data-model-id="'+mock.model+'"]');
  await h.click('[data-act="back-profiles"]');
  await h.click('.st-foot [data-act="save"]');
  await h.until('model settings saved',()=>h.eval(async (base,model)=>{
    if(document.querySelector('.st-dialog')) return false;
    const s=await window.miaowa.settings.get();
    const p=s.providers.find(x=>x.id===s.activeModel?.providerId);
    return p?.providerId==='custom' && p.baseUrl===base && p.apiStyle==='openai-completions' && p.apiKeySet && s.activeModel.modelId===model;
  },mock.baseUrl,mock.model));
}
async function openBook(h,id=A) {
  await h.click('#shelf.is-active .book[data-id="'+id+'"]');
  await h.until('studio for '+id,()=>h.eval(book=>window.MW_CURRENT_BOOK_ID===book && !!document.querySelector('#studio.is-active #doc h1'),id));
  const value=await h.eval(book=>window.miaowa.invoke('read_book',{id:book}),id);
  assert.equal(value.id,id); assert.equal(value.title,titles[id]);
}
async function home(h) {
  await h.click('#btn-home');
  await h.until('returned to shelf',()=>h.eval(()=>window.MW_CURRENT_BOOK_ID===null && !!document.querySelector('#shelf.is-active')));
}
async function state(h) {
  return h.eval(()=>{
    const tabs=[...document.querySelectorAll('.ai-tab[data-session]')];
    const pane=document.querySelector('.ai-pane.is-active');
    const send=document.querySelector('#btn-send');
    return { ids:tabs.map(e=>e.dataset.session), pressed:tabs.filter(x=>x.querySelector('.ai-tab-select').getAttribute('aria-pressed')==='true').map(e=>e.dataset.session),
      active:pane?.dataset.session||null, replies:[...(pane?.querySelectorAll('.msg.ai .ai-text')||[])].map(e=>e.textContent).join(''),
      currentText:pane?.textContent||'', count:pane?.querySelectorAll('.chat-turn').length||0,
      mode:send.dataset.mode,disabled:send.disabled,focused:document.activeElement.id||document.activeElement.className,
      buttons:tabs.map(e=>({select:e.querySelector('.ai-tab-select').tagName,close:e.querySelector('.ai-tab-x').tagName, label:e.querySelector('.ai-tab-x').getAttribute('aria-label'),nested:!!e.querySelector('.ai-tab-x').parentElement.closest('button')})) };
  });
}
async function add(h) {
  const {ids}=await state(h);
  await h.click('#ai-tab-add');
  return h.until('new tab selected',async()=>{const s=await state(h);return s.ids.length===ids.length+1 && !ids.includes(s.active) && s.active;});
}
const choose = (h,id)=>h.click(tab(id)+' .ai-tab-select');
const close = (h,id)=>h.click(tab(id)+' .ai-tab-x');
const rowSelector = '.ai-history-dialog[open] .ai-history-open';
const moreSelector = '.ai-history-dialog[open] .ai-history-more:not([hidden])';
async function history(h) {
  await h.click('#ai-history-open');
  await h.until('book history loaded',()=>h.eval(()=>!!document.querySelector('.ai-history-dialog[open] .ai-history-row') ||
    [...document.querySelectorAll('.ai-history-dialog[open] .ai-history-empty')].some(e=>!e.textContent.includes('正在读取'))));
  return historyTitles(h);
}
const historyTitles = h=>h.eval(s=>[...document.querySelectorAll(s)].map(e=>e.querySelector('strong').textContent),rowSelector);
async function more(h,count) {
  await h.click(moreSelector);
  return h.until('history accumulated '+count,async()=>{const names=await historyTitles(h);return names.length===count && names;});
}
async function reopen(h,title,id) {
  const names=await historyTitles(h);
  const index=names.indexOf(title);
  assert.ok(index>=0,'history row not found: '+title);
  await h.click(rowSelector,index);
  await h.until('restore '+id,async()=> (await state(h)).active===id && await h.eval(()=>!document.querySelector('.ai-history-dialog[open]')));
}
async function paged(h,bookId) {
  let cursor=null;
  const pages=[], seen=new Set();
  do {
    const p=await h.eval((id,c)=>window.miaowa.ai.list(id,{cursor:c}),bookId,cursor);
    assert.equal(p.ok,true); assert.ok(Array.isArray(p.sessions) && p.sessions.length<=30);
    for(const row of p.sessions) {assert.equal(row.bookId,bookId);assert.ok(!seen.has(row.id),'duplicate paged ID');seen.add(row.id);}
    pages.push(p.sessions);
    assert.ok(!p.nextCursor || (p.nextCursor!==cursor && pages.length<8),'non-advancing or unbounded history cursor');
    cursor=p.nextCursor;
  } while(cursor);
  return pages;
}
async function send(h, text) {
  await h.click('#ask'); await h.text(text);
  await h.until('send enabled',()=>h.eval(()=>!document.querySelector('#btn-send').disabled && document.querySelector('#btn-send').dataset.mode!=='stop'));
  await h.click('#btn-send');
}
async function beforeIdle(h,id,bookId,marker) {
  return h.until('recorded user event for '+marker,async()=>{
    const events=await h.eval(s=>window.__E2E_AI_EVENTS.filter(e=>e.sessionId===s),id);
    const user=events.find(e=>e.type==='user'&&e.bookId===bookId&&e.text===marker);
    if(user) {assert.ok(user.turnId && Number.isSafeInteger(user.eventSeq));return user;}
  });
}
const expectedPrompt = (marker,bookId) => marker+'\n\n编辑器当前章 ID：'+JSON.stringify(bookId+'-chapter');
async function diskTurn(h,user,reply,status='') {
  const ev=await h.until('idle for '+user.turnId,()=>h.eval((id,seq)=>window.__E2E_AI_EVENTS.find(e=>e.sessionId===id&&e.type==='idle'&&e.eventSeq>seq),user.sessionId,user.eventSeq));
  assert.equal(ev.bookId,user.bookId);
  const events=await h.eval((id,lo,hi)=>window.__E2E_AI_EVENTS.filter(e=>e.sessionId===id&&e.eventSeq>=lo&&e.eventSeq<=hi),user.sessionId,user.eventSeq,ev.eventSeq);
  assert.deepEqual(events.filter(e=>e.type==='user').map(e=>e.turnId),[user.turnId]);
  assert.ok(events.every((e,i)=>e.bookId===user.bookId && (i===0 || e.eventSeq>events[i-1].eventSeq)));
  const actual=await readDisk(h,user.sessionId);
  const turns=actual.turns.filter(t=>t.id===user.turnId);
  assert.equal(actual.id,user.sessionId); assert.equal(actual.bookId,user.bookId); assert.equal(turns.length,1);
  assert.equal(turns[0].userText,user.text); assert.equal(turns[0].reply,reply); assert.equal(turns[0].status,status);
  // These cases send a single turn in a new session. UI text stays bare; the
  // SDK transcript must retain exactly the same book context as the HTTP prompt.
  const sdkUsers=actual.messages.filter(m=>m.role==='user').map(m=>m.content.map(p=>p.text).join(''));
  assert.deepEqual(sdkUsers,[expectedPrompt(user.text,user.bookId)],'persisted SDK user prompt');
  assert.equal(events.filter(e=>e.type==='assistant:delta').map(e=>e.text).join(''),reply);
  h.log('turn', {sessionId:user.sessionId,bookId:user.bookId,turnId:user.turnId,eventSeqs:events.map(e=>[e.type,e.eventSeq]),reply,status});
  return actual;
}
function expectConversation(mock,marker,bookId,reply) {
  const rows=mock.rows(marker);
  assert.deepEqual(rows.map(r=>r.step),['outline','text']);
  assert.deepEqual(rows.map(r=>r.terminal),['tool_calls','stop']);
  assert.equal(rows[0].forced.function.name,'novel_outline');
  const prompt = expectedPrompt(marker,bookId);
  assert.equal(rows[0].user,prompt); assert.equal(rows[1].user,prompt);
  assert.ok(rows[1].toolResults.some(r=>r.content.includes(titles[bookId])&&r.content.includes(bookId+'-chapter')));
  assert.equal(rows[1].frames.map(frame=>frame.text||'').join(''),reply);
  assert.ok(rows[1].frames.every(f=>f.id===rows[1].id) && rows[0].id!==rows[1].id);
}
const seedId=(bookId,n)=>'p'+String(n).padStart(2,'0')+'-'+(bookId===A?'a':'b');
const seedTitle=(bookId,n)=>'历史-'+(bookId===A?'甲':'乙')+'-'+String(n).padStart(2,'0');
const seedReply=(bookId,n)=>'独立回复-'+seedId(bookId,n);
async function seedHistory(h, bookId, count, { long=false } = {}) {
  const { AiSessionStore } = require('../../src/main/ai/session-store.js');
  const store = new AiSessionStore(path.dirname(historyDir(h)));
  const usage={input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}};
  for(let n=count;n>=1;n--) {
    const id=seedId(bookId,n), reply=seedReply(bookId,n), userText='已存-'+id;
    const title=seedTitle(bookId,n)+(long?'很长的窄栏标签标题'.repeat(5):'');
    store.save({format:1,id,bookId,title,updatedAt:stamp,messages:[
      {role:'system',content:'合成测试系统消息',timestamp:0},
      {role:'user',content:[{type:'text',text:userText}],timestamp:1},
      {role:'assistant',content:[{type:'text',text:reply}],timestamp:2,api:'openai-completions',provider:'e2e-fixture',model:'e2e-loopback',stopReason:'stop',usage},
    ],turns:[{id:'turn-'+id,userText,segments:[],refs:[],reply,thoughts:[],tools:[],status:'',error:''}]});
  }
}
module.exports={A,B,readJson,readDisk,hashDisk,historyDir,verifyPaths,seed,provision,launch,withSetup,configureUi,openBook,home,state,add,choose,close,history,more,historyTitles,reopen,paged,send,beforeIdle,diskTurn,expectConversation,seedId,seedTitle,seedReply,seedHistory,moreSelector,tab};
