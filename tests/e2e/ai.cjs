'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { startLoopback } = require('./loopback.cjs');
const H = require('./ai-helpers.cjs');
const { A, B } = H;
const reply = '测试模型返回的独立合成回复。';
const parts = ['开头合成段。', '中间合成段。', '末尾合成段。'];
const closeDialog = h => h.click('.ai-history-dialog[open] .ai-history-close');
const syntheticFailure = 'synthetic-provider-detail-horizon-e2e';

async function active(h,id,mode='send',disabled=true) {
  const row=await H.state(h);
  assert.equal(row.active,id); assert.deepEqual(row.pressed,id?[id]:[]);
  assert.equal(row.mode,mode); assert.equal(row.disabled,disabled);
  return row;
}
async function waitText(h,text) {
  await h.until('visible reply '+text,async()=> (await H.state(h)).replies===text);
}
async function doTurn(h,mock,bookId,marker,text=reply) {
  mock.scriptText({marker,reply:text});
  const id=await H.add(h);
  await H.send(h,marker);
  const user=await H.beforeIdle(h,id,bookId,marker);
  const disk=await H.diskTurn(h,user,text);
  await waitText(h,text); await active(h,id);
  H.expectConversation(mock,marker,bookId,text);
  assert.ok(!JSON.stringify(disk).includes(mock.key));
  assert.ok(disk.messages.some(m=>m.role==='assistant'&&m.content.some(p=>p.type==='text'&&p.text===text)));
  return {id,user};
}
async function startStream(h,mock,marker) {
  mock.scriptText({marker,parts});
  const id=await H.add(h);
  await H.send(h,marker);
  const user=await H.beforeIdle(h,id,A,marker);
  const row=await mock.waitRequest(marker,'text');
  await waitText(h,parts[0]); await active(h,id,'stop',false);
  assert.equal(row.terminal,null);
  return {id,user,row};
}
async function assertPagedDisk(h,book,ids) {
  const pages=await H.paged(h,book), summaries=pages.flat();
  assert.deepEqual(summaries.map(x=>x.id).sort(),[...ids].sort());
  for(const {id,bookId} of summaries) assert.equal((await H.readDisk(h,id)).bookId,bookId);
  return pages;
}
async function diskInventory(h,expected) {
  const ids=(await fs.readdir(H.historyDir(h))).filter(f=>f.endsWith('.json')).map(f=>f.slice(0,-5)).sort();
  const expectedIds=Object.values(expected).flat().sort();
  assert.deepEqual(ids,expectedIds,'unexpected or missing history files');
  for (const [book,owned] of Object.entries(expected)) {
    for (const id of owned) assert.equal((await H.readDisk(h,id)).bookId,book);
  }
}
function direct(options,body) { return async h => H.withSetup(h,options,mock=>body(h,mock)); }
const one = (priority, options, body) => ({priority,phases:[direct(options,body)]});
const restartRecord = h => path.join(h.paths.root,'phase-one-session.json');

const cases = {
  'E2E-AI-01': one('P0',{ui:true},async(h,mock)=>{
    await H.configureUi(h,mock); await H.openBook(h);
    assert.match(await h.eval(()=>document.querySelector('#model-chip-name').textContent),/e2e-loopback/);
    await doTurn(h,mock,A,'【E2E-AI-01】模型设置生效');
    assert.equal(mock.rows().length,2);
  }),
  'E2E-AI-02': one('P0',{},async(h,mock)=>{
    await H.openBook(h);
    await active(h,null);
    const a=await H.add(h), b=await H.add(h), c=await H.add(h), d=await H.add(h);
    assert.ok((await H.state(h)).buttons.every(b=>b.select==='BUTTON'&&b.close==='BUTTON'&&b.label&&!b.nested));
    await H.choose(h,b); await H.close(h,a);
    assert.deepEqual((await active(h,b)).ids,[b,c,d]);
    await H.choose(h,c); await H.close(h,c);
    assert.deepEqual((await active(h,d)).ids,[b,d]);
    await H.close(h,d); assert.deepEqual((await active(h,b)).ids,[b]);
    await H.choose(h,b); await h.key('Tab');
    assert.equal(await h.eval(()=>document.activeElement.classList.contains('ai-tab-x')&&document.activeElement.parentElement.dataset.session===document.querySelector('.ai-tab.is-active').dataset.session),true);
    const enter={key:'Enter',code:'Enter',windowsVirtualKeyCode:13};
    await h.cdp('Input.dispatchKeyEvent',{...enter,type:'keyDown',text:'\r'});
    await h.cdp('Input.dispatchKeyEvent',{...enter,type:'keyUp'});
    await h.until('native Enter closed last tab',async()=> !(await H.state(h)).ids.length);
    const empty=await active(h,null);
    assert.deepEqual(empty.ids,[]); assert.equal(empty.focused,'ai-tab-add');
    assert.equal(await h.eval(()=>['#ai-tab-add','#ai-history-open'].every(s=>document.querySelector(s).getClientRects().length)),true);
    const sessions=(await H.paged(h,A)).flat();
    assert.deepEqual(sessions.map(x=>x.id).sort(),[a,b,c,d].sort());
    await H.history(h);
    assert.equal(await h.eval(()=>[...document.querySelectorAll('.ai-history-dialog[open] .ai-history-open')].filter(x=>/0 条消息/.test(x.textContent)).length),4);
    await h.click('.ai-history-dialog[open] .ai-history-open',sessions.findIndex(x=>x.id===b));
    await h.until('empty conversation restored',async()=> (await H.state(h)).active===b);
    const reopened=await active(h,b); assert.equal(reopened.count,0);
    assert.ok(await h.eval(()=>!!document.querySelector('.ai-pane.is-active .ai-empty')));
    for(const id of [a,b,c,d]) assert.deepEqual((await H.readDisk(h,id)).turns,[]);
    assert.equal(mock.rows().length,0);
  }),
  'E2E-AI-03': one('P0',{},async(h,mock)=>{
    await H.openBook(h);
    const neighbor=await H.add(h), marker='【E2E-AI-03】不中断重开';
    const {id,user,row}=await startStream(h,mock,marker);
    await H.close(h,id); assert.deepEqual((await active(h,neighbor)).ids,[neighbor]);
    assert.equal(row.terminal,null); assert.equal(mock.rows().length,2);
    assert.ok((await H.history(h)).includes(marker));
    assert.ok(await h.eval(name=>[...document.querySelectorAll('.ai-history-open')].some(x=>x.querySelector('strong').textContent===name&&x.textContent.includes('生成中')),marker));
    await H.reopen(h,marker,id);
    assert.equal((await active(h,id,'stop',false)).count,1);
    await waitText(h,parts[0]); assert.equal(row.terminal,null); assert.equal(mock.rows().length,2);
    assert.equal(mock.release(marker).id,row.id);
    await waitText(h,parts.slice(0,2).join('')); await active(h,id,'stop',false);
    assert.equal(row.terminal,null); assert.equal(mock.release(marker).id,row.id);
    const complete=parts.join('');
    await H.diskTurn(h,user,complete); await waitText(h,complete); await active(h,id);
    H.expectConversation(mock,marker,A,complete); assert.equal(mock.rows().length,2);
  }),
  'E2E-AI-04': {priority:'P0',phases:[direct({},async(h,mock)=>{
    await H.openBook(h);
    const marker='【E2E-AI-04】关闭后完成且重启';
    const {id,user,row}=await startStream(h,mock,marker);
    await H.close(h,id); assert.deepEqual((await active(h,null)).ids,[]);
    assert.equal(row.terminal,null);
    assert.equal(mock.release(marker).id,row.id); assert.equal(mock.release(marker).id,row.id);
    const complete=parts.join('');
    await H.diskTurn(h,user,complete); await active(h,null);
    H.expectConversation(mock,marker,A,complete); assert.equal(mock.rows().length,2);
    await fs.writeFile(restartRecord(h),JSON.stringify({id,marker,turnId:user.turnId,reply:complete,hash:await H.hashDisk(h,id),
      port:Number(new URL(mock.baseUrl).port),pid:process.pid}),{flag:'wx'});
  }),async h=>{
    const saved=await H.readJson(restartRecord(h));
    assert.notEqual(process.pid,saved.pid,'the restart phase reused the previous process');
    const fixtureSlot='profile:e2e-fixture@http://127.0.0.1:'+saved.port;
    const fixtureKey=(await H.readJson(path.join(h.paths.profile,'secrets.json')))[fixtureSlot];
    assert.ok(typeof fixtureKey==='string' && fixtureKey.startsWith('miaowa-e2e-'));
    const mock=await startLoopback({port:saved.port,key:fixtureKey});
    try {
      await H.launch(h); await H.openBook(h); assert.deepEqual((await active(h,null)).ids,[]);
      assert.ok((await H.history(h)).includes(saved.marker)); await H.reopen(h,saved.marker,saved.id);
      await waitText(h,saved.reply); assert.equal((await active(h,saved.id)).count,1);
      const disk=await H.readDisk(h,saved.id);
      assert.equal(disk.bookId,A); assert.equal(disk.turns[0].id,saved.turnId); assert.equal(disk.turns[0].reply,saved.reply);
      assert.equal(await H.hashDisk(h,saved.id),saved.hash); assert.equal(mock.rows().length,0); mock.assertClean();
      h.log('restart',{priorPid:saved.pid,pid:process.pid,recordHash:saved.hash,sessionId:saved.id,turnId:saved.turnId});
    } finally { try { h.log('loopback',mock.summary()); } finally { await mock.close(); } }
  }]},
  'E2E-AI-05': one('P0',{books:[A,B]},async(h,mock)=>{
    const ma='【E2E-AI-05 甲】', mb='【E2E-AI-05 乙】', ra='独立甲回复。', rb='独立乙回复。';
    await H.openBook(h,A); const a=(await doTurn(h,mock,A,ma,ra)).id;
    assert.deepEqual(await H.history(h),[ma]); await closeDialog(h);
    await H.home(h); await H.openBook(h,B); assert.deepEqual((await active(h,null)).ids,[]);
    assert.deepEqual(await H.history(h),[]); await closeDialog(h);
    const b=(await doTurn(h,mock,B,mb,rb)).id;
    assert.deepEqual(await H.history(h),[mb]); await closeDialog(h);
    await assertPagedDisk(h,A,[a]); await assertPagedDisk(h,B,[b]);
    await diskInventory(h,{[A]:[a],[B]:[b]});
    assert.equal((await H.readDisk(h,a)).turns[0].reply,ra); assert.equal((await H.readDisk(h,b)).turns[0].reply,rb);
    await H.home(h); await H.openBook(h,A); assert.deepEqual((await active(h,null)).ids,[]);
    assert.deepEqual(await H.history(h),[ma]); await H.reopen(h,ma,a); await waitText(h,ra);
    assert.equal(mock.rows().length,4);
  }),
  'E2E-AI-06': one('P0',{books:[A,B],prepare:async h=>{
    await H.seedHistory(h,A,67); await H.seedHistory(h,B,36);
  }},async(h,mock)=>{
    const ns = (n,fn)=>Array.from({length:n},(_,i)=>fn(i+1));
    const aid = ns(67,n=>H.seedId(A,n)), bid = ns(36,n=>H.seedId(B,n));
    const names = ns(67,n=>H.seedTitle(A,n)), bn = ns(36,n=>H.seedTitle(B,n));
    const hashes=new Map(await Promise.all([...aid,...bid].map(async id=>[id,await H.hashDisk(h,id)])));
    await H.openBook(h,A);
    const pages=await assertPagedDisk(h,A,aid);
    assert.deepEqual(pages.map(p=>p.length),[30,30,7]);
    assert.deepEqual(pages.flat().map(x=>x.id),aid);
    assert.deepEqual((await assertPagedDisk(h,B,bid)).flat().map(x=>x.id),bid);
    assert.deepEqual(await H.history(h),names.slice(0,30));
    assert.deepEqual(await H.more(h,60),names.slice(0,60));
    await H.reopen(h,names[30],aid[30]); await waitText(h,H.seedReply(A,31)); await H.close(h,aid[30]);
    async function allA() {
      assert.deepEqual(await H.history(h),names.slice(0,30));
      await H.more(h,60); assert.deepEqual(await H.more(h,67),names);
      assert.equal(await h.eval(s=>!!document.querySelector(s),H.moreSelector),false);
    }
    await allA(); await H.reopen(h,names[66],aid[66]); await waitText(h,H.seedReply(A,67));
    await allA(); await H.reopen(h,names[66],aid[66]);
    assert.deepEqual((await active(h,aid[66])).ids,[aid[66]]); assert.equal(mock.rows().length,0);
    await H.home(h); await H.openBook(h,B);
    assert.deepEqual(await H.history(h),bn.slice(0,30)); assert.deepEqual(await H.more(h,36),bn);
    await H.reopen(h,bn[35],bid[35]); await waitText(h,H.seedReply(B,36));
    const b=(await doTurn(h,mock,B,'【E2E-AI-06 乙】','乙校验回复。')).id;
    await H.home(h); await H.openBook(h,A);
    const a=(await doTurn(h,mock,A,'【E2E-AI-06 甲】','甲校验回复。')).id;
    await assertPagedDisk(h,A,[...aid,a]); await assertPagedDisk(h,B,[...bid,b]);
    await diskInventory(h,{[A]:[...aid,a],[B]:[...bid,b]});
    for(const [id,hash] of hashes) assert.equal(await H.hashDisk(h,id),hash,'legacy record changed: '+id);
    assert.equal(mock.rows().length,4);
  }),
  'E2E-AI-07': one('P0',{prepare:h=>H.seedHistory(h,A,6,{long:true})},async(h,mock)=>{
    await H.openBook(h);
    for(let n=1;n<=6;n++) {
      await H.history(h);
      await H.reopen(h,H.seedTitle(A,n)+'很长的窄栏标签标题'.repeat(5),H.seedId(A,n));
    }
    const metrics = () => h.eval(()=>{
      const rect=s=>{const e=document.querySelector(s),r=e.getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,width:r.width,height:r.height};};
      const strip=document.querySelector('.ai-tab-strip'),root=document.documentElement;
      return {resizer:rect('#ai-resizer'),panel:rect('#panel-ai'),strip:rect('.ai-tab-strip'),history:rect('#ai-history-open'),add:rect('#ai-tab-add'),
        left:strip.scrollLeft,scrollWidth:strip.scrollWidth,clientWidth:strip.clientWidth,outer:root.scrollLeft,outerWidth:root.scrollWidth};
    });
    const initial=await metrics(), x=Math.round(initial.resizer.x+initial.resizer.width/2), y=Math.round(initial.resizer.y+initial.resizer.height/2);
    const pointer=(type,x,buttons)=>h.cdp('Input.dispatchMouseEvent',{type,x,y,button:'left',buttons,clickCount:type==='mouseMoved'?0:1});
    assert.ok(await h.eval((x,y)=>Boolean(document.elementFromPoint(x,y)?.closest('#ai-resizer')),x,y),'resizer not hit');
    await h.eval(()=>{
      const rows=window.__e2eResize=[];
      for(const name of ['pointerdown','pointermove','gotpointercapture','pointerup','pointercancel']) {
        document.addEventListener(name,e=>rows.push([name,e.clientX,e.buttons,e.target.id,e.isTrusted]),{capture:true});
      }
    });
    h.log('geometry before native resize',initial);
    await pointer('mouseMoved',x,0);
    await pointer('mousePressed',x,1);
    let captured;
    try {
      captured=await h.eval(()=>document.querySelector('#ai-resizer').classList.contains('is-active'));
      for(const dx of [12,36,80,120]) {
        await pointer('mouseMoved',x+dx,1);
        await h.eval(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve())));
      }
    } finally { await pointer('mouseReleased',x+120,0); }
    h.log('native resize events',await h.eval(()=>({events:window.__e2eResize,style:document.querySelector('.studio-grid').style.getPropertyValue('--ai-w')})));
    assert.ok(captured,'real pointer did not begin resize');
    const narrow=await h.until('AI panel at 300px after drag',async()=>{const m=await metrics();return m.panel.width<=302&&m;});
    assert.ok(narrow.panel.width<=initial.panel.width && narrow.panel.width<=302,'AI column did not shrink to product minimum');
    const wx=Math.round(narrow.strip.x+narrow.strip.width/2),wy=Math.round(narrow.strip.y+narrow.strip.height/2);
    await h.wheel(wx,wy,-900,0);
    const left=await h.until('native horizontal scroll to left',async()=>{const m=await metrics();return m.left<=2&&m;});
    await h.wheel(wx,wy,900,0);
    const right=await h.until('native horizontal scroll to right',async()=>{const m=await metrics();return m.left>left.left+15&&m;});
    assert.ok(right.scrollWidth>right.clientWidth); assert.equal(right.outer,left.outer); assert.equal(right.outerWidth,left.outerWidth);
    for(const key of ['history','add']) {
      assert.ok(left[key].x>=left.panel.x && left[key].right<=left.panel.right);
      assert.ok(Math.abs(left[key].x-right[key].x)<=2 && Math.abs(left[key].y-right[key].y)<=2);
    }
    assert.ok(Math.abs(right.add.y-right.history.y)<=2);
    h.log('geometry',{initial,left,right});
    assert.equal((await H.history(h)).length,6); await closeDialog(h);
    await H.close(h,H.seedId(A,6)); await H.add(h);
    assert.equal((await H.state(h)).ids.length,6); assert.equal(mock.rows().length,0);
  }),
  'E2E-AI-08': one('P1',{},async(h,mock)=>{
    await H.openBook(h);
    const marker='【E2E-AI-08】真实停止';
    const {id,user,row}=await startStream(h,mock,marker);
    await H.close(h,id); await H.history(h); await H.reopen(h,marker,id);
    await active(h,id,'stop',false); assert.equal(row.terminal,null);
    await h.click('#btn-send');
    await H.diskTurn(h,user,parts[0],'aborted');
    const s=await active(h,id); assert.match(s.currentText,/已停止生成/);
    assert.equal(row.frames.map(f=>f.text||'').join(''),parts[0]);
    assert.equal(await mock.waitTerminal(row),'disconnected');
    assert.deepEqual(mock.rows(marker).map(r=>r.step),['outline','text']);
  }),
  'E2E-AI-09': one('P1',{},async(h,mock)=>{
    await H.openBook(h);
    const marker='【E2E-AI-09】合成服务异常', id=await H.add(h);
    mock.scriptError({marker,diagnostic:syntheticFailure});
    await H.send(h,marker); const user=await H.beforeIdle(h,id,A,marker);
    const disk=await H.diskTurn(h,user,'','failed');
    assert.match((await active(h,id)).currentText,/synthetic-provider-detail-horizon-e2e/);
    assert.match(disk.turns[0].error,/失败/); assert.ok(!JSON.stringify(disk).includes(syntheticFailure));
    assert.equal(mock.rows()[0].step,'outline'); assert.ok(mock.rows().slice(1).length>=1 && mock.rows().slice(1).every(x=>x.terminal==='http-502'));
    const before=mock.rows().length;
    await H.close(h,id); await H.history(h); await H.reopen(h,marker,id);
    const restored=await active(h,id); assert.match(restored.currentText,/回复生成失败/); assert.ok(!restored.currentText.includes(syntheticFailure));
    assert.equal(mock.rows().length,before);
  }),
};
module.exports = { cases };
