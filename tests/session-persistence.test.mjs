import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {AiSessionStore} from '../src/main/ai/session-store.js';

function record({id='s-test',bookId='book-a',reply='answer',size=1}={}) { return {
  format:1,id,bookId,title:'write',updatedAt:'2026-04-15T12:00:00.000Z',
  messages:[{role:'system',content:'secret system prompt',timestamp:0},{role:'user',content:[{type:'text',text:'question'}],timestamp:1},{role:'assistant',content:[{type:'text',text:reply.repeat(size)},{type:'thinking',thinking:'private reasoning'}],timestamp:2}],
  turns:[{id:'t1',userText:'question',segments:[],refs:[],reply,thoughts:['private reasoning'],tools:[],status:'',error:''}]
}; }

test('Agent history survives store reconstruction, stays book-scoped, and excludes hidden reasoning', async t => {
  const root=await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR||os.tmpdir(),'miaowa-agent-history-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const store=new AiSessionStore(root), saved=record();
  saved.apiKey = 'configuration-secret';
  Object.assign(saved.messages[2],{diagnostics:[{authorization:'runtime-secret'}],deferred:{token:'runtime-secret'}});
  saved.messages[2].content[0].textSignature = 'opaque-signature';
  saved.messages[2].content[1].thinkingSignature = 'opaque-signature';
  store.save(saved);
  const disk=JSON.parse(await fs.readFile(path.join(root,'ai-sessions','s-test.json'),'utf8'));
  assert.equal(disk.messages[0].content,'secret system prompt');
  assert.doesNotMatch(JSON.stringify(disk), /configuration-secret|runtime-secret|opaque-signature|private reasoning/);
  assert.deepEqual(disk.messages[2].content,[{type:'text',text:'answer'}]);
  assert.deepEqual(disk.turns[0].thoughts,[]);
  assert.equal(store.list('book-b').length,0);
  const rebooted=new AiSessionStore(root);
  assert.equal(rebooted.list('book-a')[0].preview,'answer');
  assert.equal(rebooted.get('s-test','book-b'),null);
  assert.deepEqual(rebooted.get('s-test','book-a').turns[0].refs,[]);
});

test('rejects traversal, links, malformed JSON and size caps without harming other sessions', async t => {
  const root=await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR||os.tmpdir(),'miaowa-agent-history-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const store=new AiSessionStore(root);store.save(record());
  assert.throws(()=>store.get('../settings','book-a'));
  await fs.writeFile(path.join(store.directory,'bad.json'),'{');
  assert.equal(store.list('book-a').length,1);
  const outside=path.join(root,'outside.json');await fs.writeFile(outside,'{}');
  try{await fs.symlink(outside,path.join(store.directory,'link.json'));assert.equal(store.list('book-a').length,1);}catch(e){if(process.platform!=='win32')throw e;}
  assert.throws(()=>store.save(record({id:'too-large',reply:'x',size:10*1024*1024})),/超过 8 MiB/);
  assert.equal(store.list('book-a').length,1);
  assert.equal(store.remove('s-test'),true);assert.equal(store.list('book-a').length,0);
});

test('update creates a record on first write and keeps binding to its book', async t => {
  const root=await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR||os.tmpdir(),'miaowa-agent-history-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const store=new AiSessionStore(root);
  const record=store.update('s-new','book-a',{title:'首轮提问',turns:[{id:'t1',userText:'问',segments:[],refs:[],reply:'答',thoughts:[],tools:[],status:'',error:''}]});
  assert.equal(record.bookId,'book-a');
  assert.equal(record.turns[0].reply,'答');
  assert.equal(new AiSessionStore(root).list('book-a').length,1);
  assert.throws(()=>store.update('../x','book-a',{}));
  assert.throws(()=>store.update('s-new','book-b',{}), /其他书/);
  assert.equal(store.get('s-new','book-b'),null);
});

test('restore rebinds the current system prompt and drops unresolved tool calls', async () => {
  const {restoredMessages}=await import('../src/main/ai/service.js');
  const previous=[
    {role:'system',content:'old prompt',timestamp:0},
    {role:'user',content:[{type:'text',text:'问一'}],timestamp:1},
    {role:'assistant',content:[{type:'toolCall',id:'c1',name:'chapter_read',arguments:{}}],timestamp:2},
  ];
  const tools=[{name:'chapter_read',description:'读',parameters:{type:'object'}}];
  const out=restoredMessages(previous,'new prompt',tools);
  assert.equal(out[0].role,'system');
  assert.equal(out[0].content,'new prompt');
  assert.equal(out[0].toolsAdded[0].name,'chapter_read');
  assert.equal(out.at(-1).role,'user','unfinished tool call must be trimmed');
  assert.throws(()=>restoredMessages([{role:'user',content:[]}],'p',tools),/系统消息/);
});

test('a book session stays live without a tab, reopens mid-stream, and persists the complete turn', {timeout:30000}, async t => {
  const {AiService} = await import('../src/main/ai/service.js');
  const {DEFAULT_SETTINGS} = await import('../src/main/settings.js');
  const root = await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR||os.tmpdir(),'mw-live-session-'));
  const head = Promise.withResolvers(), tail = Promise.withResolvers();
  let finishStream, firstStream = true;
  const posts = [];
  const server = http.createServer(async (req,res) => {
    req.setEncoding('utf8'); let body=''; for await (const chunk of req) body+=chunk;
    const data=JSON.parse(body); posts.push(data);
    res.writeHead(200,{'content-type':'text/event-stream'});
    const chunk = (delta,finish_reason=null) => res.write('data: '+JSON.stringify({id:'fixture',model:'fixture',choices:[{index:0,delta,finish_reason}]})+'\n\n');
    const finish = reason => {chunk({},reason);res.end('data: [DONE]\n\n');};
    if(data.tool_choice?.function?.name==='novel_outline') {
      chunk({role:'assistant',tool_calls:[{index:0,id:'outline',type:'function',function:{name:'novel_outline',arguments:'{}'}}]});
      finish('tool_calls');
    } else if(firstStream) {
      firstStream=false;
      finishStream=()=>{chunk({content:'尾部'});finish('stop');};
      chunk({role:'assistant',reasoning_content:'hidden-reasoning'});
      chunk({content:'前缀'});
    } else { chunk({role:'assistant',content:'续写'});finish('stop'); }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const baseUrl='http://127.0.0.1:'+server.address().port+'/v1';
  const settings={...structuredClone(DEFAULT_SETTINGS),model:{...DEFAULT_SETTINGS.model,providerId:'custom',baseUrl,apiKey:'provider-fixture-secret',modelId:'fixture'}};
  const bridge={async invoke(){return {id:'book-a',title:'作品',chapters:[],roles:[],lore:[]}}};
  let receive;
  const ai=new AiService({bridge,sessionStore:new AiSessionStore(root),onEvent:e=>receive?.(e)});
  const restart=new AiService({bridge,sessionStore:new AiSessionStore(root)});
  t.after(async()=>{
    server.closeAllConnections(); await new Promise(resolve=>server.close(resolve));
    await ai.disposeAll(); await restart.disposeAll(); await fs.rm(root,{recursive:true,force:true});
  });
  const session=await ai.createSession({settings,bookId:'book-a'});
  const {id}=session;
  assert.deepEqual(restart.listSessions('book-a').map(s=>[s.id,s.messageCount]),[[id,0]]);
  assert.deepEqual(ai.listSessions('book-b'),[]);
  const [empty,duplicate]=await Promise.all([0,1].map(()=>restart.resumeSession(id,{settings,bookId:'book-a'})));
  assert.equal(empty.id,duplicate.id);
  assert.deepEqual(empty.turns,[]);
  assert.equal(empty.running,false);
  assert.equal(restart.sessions.size,1);
  assert.equal(restart.sessions.get(id).startup.read,false);
  await restart.dispose(id);

  const agent=ai.sessions.get(id).agent;
  receive=e=>{if(e.type==='assistant:delta'&&e.text==='前缀')head.resolve(e);};
  const sending=ai.send({sessionId:id,text:'第一轮'});
  const first=await head.promise;
  receive=null; // A closed tab drops its event consumer, not the Agent.
  const summary=ai.listSessions('book-a').find(row=>row.id===id);
  assert.equal(summary.running,true);
  assert.equal(summary.preview,'前缀');
  await assert.rejects(ai.resumeSession(id,{bookId:'book-b'}),/不属于/);
  const reopened=await ai.resumeSession(id,{bookId:'book-a'}); // No credentials needed to reattach.
  assert.equal(ai.sessions.get(id).agent,agent);
  assert.equal(reopened.running,true);
  assert.equal(reopened.waiting,false);
  assert.equal(reopened.turns[0].reply,'前缀');
  assert.deepEqual(reopened.turns[0].thoughts,[]);
  assert.equal(reopened.turns[0].tools[0].state,'success');
  assert.ok(reopened.eventSeq>=first.eventSeq);
  receive=e=>{if(e.type==='assistant:delta'&&e.text==='尾部')tail.resolve(e);};
  finishStream();
  const last=await tail.promise;
  assert.ok(last.eventSeq>reopened.eventSeq);
  receive=null;
  await sending;
  assert.equal(reopened.turns[0].reply,'前缀','snapshot changed after later chunk');
  await ai.closeBookSessions('book-a');
  const disk=await fs.readFile(path.join(root,'ai-sessions',id+'.json'),'utf8');
  assert.doesNotMatch(disk,/provider-fixture-secret|hidden-reasoning/);
  const restored=await restart.resumeSession(id,{settings,bookId:'book-a'});
  assert.equal(restored.running,false);
  assert.equal(restored.turns[0].reply,'前缀尾部');
  await restart.send({sessionId:id,text:'第二轮'});
  assert.equal(posts[0].tool_choice.function.name,'novel_outline');
  assert.ok(!posts.at(-1).tool_choice);
  assert.match(JSON.stringify(posts.at(-1).messages),/前缀尾部/);
});

test('idle Agent eviction keeps empty history and does not reuse stale event cursors', async t => {
  const {AiService} = await import('../src/main/ai/service.js');
  const {DEFAULT_SETTINGS} = await import('../src/main/settings.js');
  const root=await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR||os.tmpdir(),'mw-session-limit-'));
  const service=new AiService({bridge:{invoke(){throw Error('unexpected tool call');}},sessionStore:new AiSessionStore(root)});
  const settings={...structuredClone(DEFAULT_SETTINGS),model:{...DEFAULT_SETTINGS.model,providerId:'custom',baseUrl:'http://127.0.0.1:1/v1',apiKey:'fixture',modelId:'fixture'}};
  t.after(async()=>{await service.disposeAll();await fs.rm(root,{recursive:true,force:true});});
  const first=await service.createSession({settings,bookId:'book-a'});
  const old=service.sessions.get(first.id);
  service.publish(old,{type:'idle'});
  for(let i=0;i<12;i++) await service.createSession({settings,bookId:'book-a'});
  assert.equal(service.sessions.size,12);
  assert.ok(!service.sessions.has(first.id));
  assert.ok(service.listSessions('book-a').some(row=>row.id===first.id&&row.messageCount===0));
  const reopened=await service.resumeSession(first.id,{settings,bookId:'book-a'});
  assert.ok(reopened.eventSeq>=old.eventSeq);
  assert.notEqual(service.sessions.get(first.id).agent,old.agent);
  assert.equal(await service.forgetSession(first.id,'book-a'),true);
  assert.ok(!service.sessions.has(first.id));
  await assert.rejects(service.resumeSession(first.id,{settings,bookId:'book-a'}),/历史记录/);
});

test('AI history pagination reaches disk records past 30 with stable, book-scoped cursors', async t => {
  const {AiService}=await import('../src/main/ai/service.js');
  const {DEFAULT_SETTINGS}=await import('../src/main/settings.js');
  const root=await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR||os.tmpdir(),'mw-history-pages-'));
  const writer=new AiSessionStore(root);
  const idAt=n=>'s-'+String(n).padStart(2,'0');
  const ids=Array.from({length:67},(_,i)=>idAt(i+1));
  for(const id of [...ids].reverse()) writer.save(record({id,reply:'reply '+id})); // All timestamps tie.
  writer.save(record({id:'foreign',bookId:'book-b'}));
  const sessionStore=new AiSessionStore(root); // Reconstruct from files, not the write cache.
  const service=new AiService({bridge:{invoke(){throw Error('unexpected tool call');}},sessionStore});
  const settings={...structuredClone(DEFAULT_SETTINGS),model:{...DEFAULT_SETTINGS.model,providerId:'custom',baseUrl:'http://127.0.0.1:1/v1',apiKey:'fixture',modelId:'fixture'}};
  t.after(async()=>{await service.disposeAll();await fs.rm(root,{recursive:true,force:true});});
  assert.equal(service.listSessions('book-a').length,30,'default list remains an array of at most 30');
  assert.ok(sessionStore.get(idAt(31),'book-a') && sessionStore.get(idAt(67),'book-a'),'older records exist on disk');
  const page=(book,cursor)=>service.listSessionPage?.(book,cursor) ?? {sessions:service.listSessions(book),nextCursor:null};
  const first=page('book-a',null);
  const second=first.nextCursor && page('book-a',first.nextCursor);
  const third=second?.nextCursor && page('book-a',second.nextCursor);
  const listed=[...first.sessions,...(second?.sessions||[]),...(third?.sessions||[])];
  assert.equal(listed.length,67,'all on-disk sessions must be reachable from history');
  assert.deepEqual(listed.map(row=>row.id),ids);
  assert.deepEqual([first.sessions.length,second.sessions.length,third.sessions.length],[30,30,7]);
  assert.equal(third.nextCursor,null);
  assert.throws(()=>page('book-b',first.nextCursor),/分页/);
  assert.throws(()=>page('book-a','invalid'),/分页/);
  for (const row of [second.sessions[0],third.sessions.at(-1)]) {
    const restored=await service.resumeSession(row.id,{bookId:row.bookId,settings});
    assert.equal(restored.id,row.id);
    assert.equal(restored.turns[0].reply,'reply '+row.id);
  }
  sessionStore.remove(idAt(30)); // The cursor doesn't depend on its anchor still existing.
  sessionStore.save({...record({id:'newest'}),updatedAt:'2026-05-01T12:00:00.000Z'});
  assert.deepEqual(page('book-a',first.nextCursor).sessions,second.sessions);
  assert.equal(page('book-a',null).sessions[0].id,'newest');
});

test('closing a book cancels in-flight Agent initialization and evicted sends without blocking reopening', {timeout:20000}, async t => {
  const {AiService}=await import('../src/main/ai/service.js');
  const {DEFAULT_SETTINGS}=await import('../src/main/settings.js');
  const {createMcpHandler}=await import('./fixtures/mcp-handler.mjs');
  const root=await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR||os.tmpdir(),'mw-book-close-race-'));
  const store=new AiSessionStore(root);
  const evicted=record({id:'evicted'});
  Object.assign(evicted.messages.at(-1),{
    api:'openai-completions',provider:'custom',model:'fixture',stopReason:'stop',
    usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},
  });
  store.save(evicted);
  store.save(record({id:'history'}));
  const events=[], modelRequests=[], released=[], initialized=[];
  const service=new AiService({bridge:{invoke(){throw Error('unexpected tool call');}},sessionStore:store,onEvent:e=>events.push(e)});
  const model = http.createServer(async (req,res) => {
    let body=''; for await (const chunk of req) body+=chunk;
    modelRequests.push(JSON.parse(body));
    res.writeHead(200,{'content-type':'text/event-stream'});
    for (const [delta,finish_reason] of [[{role:'assistant',content:'新回复'},null],[{},'stop']]) {
      const data={id:'fixture',model:'fixture',object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason}]};
      res.write('data: '+JSON.stringify(data)+'\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));
  const baseUrl='http://127.0.0.1:'+model.address().port+'/v1';
  const settings={...structuredClone(DEFAULT_SETTINGS),model:{...DEFAULT_SETTINGS.model,providerId:'custom',baseUrl,apiKey:'fixture',modelId:'fixture'}};
  const config = name => ({...settings,mcpServers:{fixture:{url:'https://mcp.example.test/'+name}}});
  const gates=new Map(['create','restore','send','reopened'].map(name=>[name,{entered:Promise.withResolvers(),release:Promise.withResolvers()}]));
  const handle=createMcpHandler();
  service.setProxy(async (input, init) => {
    const url=new URL(input instanceof Request ? input.url : input);
    if(url.hostname==='127.0.0.1') return fetch(input,init);
    if(init.method==='GET') return new Response(null,{status:405});
    if(init.method==='DELETE') {released.push(new Headers(init.headers).get('mcp-session-id'));return new Response(null,{status:204});}
    const message=JSON.parse(init.body), name=url.pathname.slice(1);
    if(message.method==='initialize') {
      initialized.push(name);
      const gate=gates.get(name);
      gate.entered.resolve();
      await gate.release.promise;
    }
    const reply=handle(message);
    return reply ? Response.json(reply,{headers:{'mcp-session-id':name}}) : new Response(null,{status:202});
  });
  t.after(async()=>{
    model.closeAllConnections(); await new Promise(resolve=>model.close(resolve));
    for(const {release} of gates.values()) release.resolve();
    await service.disposeAll(); await fs.rm(root,{recursive:true,force:true});
  });
  const other=await service.createSession({settings,bookId:'book-b'});
  const bookId='book-a';
  const bound=(id,name)=>service.resumeSession(id,{bookId,settings:config(name)});
  const requests=Promise.allSettled([
    service.createSession({bookId,settings:config('create')}),
    bound('history','restore'),
    service.send({sessionId:'evicted',text:'不得发送旧请求',context:{book:{id:bookId}},settings:config('send')}),
    bound('evicted','send'), // Shares the evicted send's in-flight initialization.
  ]);
  await Promise.all(['create','restore','send'].map(name=>gates.get(name).entered.promise));
  await service.closeBookSessions(bookId); // The gates are still closed; close must not wait for them.
  assert.equal(service.sessions.get(other.id)?.bookId,'book-b');
  const reopening=bound('evicted','reopened');
  await gates.get('reopened').entered.promise; // A new restore must not join the old generation.
  for(const name of ['create','restore','send']) gates.get(name).release.resolve();
  const cancelled=await requests;
  assert.deepEqual(events.filter(e=>e.type==='user'),[],'late send must not publish user events after book close');
  assert.equal(modelRequests.length,0);
  for(const result of cancelled) {
    assert.equal(result.status,'rejected');
    assert.match(result.reason.message,/作品已关闭/);
  }
  assert.deepEqual([...service.sessions.keys()],[other.id]);
  assert.deepEqual([...released].sort(),['create','restore','send'],'all late MCP connections must be released');
  assert.deepEqual(store.list(bookId).map(row=>row.id).sort(),['evicted','history'],'do not persist cancelled creates or change old history');
  assert.equal(store.get('evicted',bookId).turns.length,1);

  const duplicate=bound('evicted','reopened');
  gates.get('reopened').release.resolve();
  assert.deepEqual((await Promise.all([reopening,duplicate])).map(result=>result.id),['evicted','evicted']);
  assert.deepEqual([...initialized].sort(),['create','reopened','restore','send'],'restores should be deduplicated within each generation');
  await service.send({sessionId:'evicted',text:'切回作品后发送',context:{book:{id:bookId}}});
  assert.deepEqual(events.filter(e=>e.type==='user').map(e=>e.text),['切回作品后发送']);
  assert.deepEqual(events.filter(e=>e.type==='assistant:error').map(e=>e.error),[],'reopened turn must reach the model');
  assert.equal(modelRequests.length,1);
  assert.equal(store.get('evicted',bookId).turns.at(-1).reply,'新回复');
});

test('AI history diagnostics: provider 502 content stays live and does not enter disk history', {timeout:20000}, async t => {
  const {AiService}=await import('../src/main/ai/service.js');
  const {DEFAULT_SETTINGS}=await import('../src/main/settings.js');
  const marker='synthetic-upstream-detail-nebula-copper';
  const root=await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR||os.tmpdir(),'mw-error-history-'));
  const server=http.createServer((_req,res)=>{
    res.writeHead(502,{'content-type':'application/json'});
    res.end(JSON.stringify({error:{message:marker}}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const baseUrl='http://127.0.0.1:'+server.address().port+'/v1';
  const settings={...structuredClone(DEFAULT_SETTINGS),model:{...DEFAULT_SETTINGS.model,providerId:'custom',baseUrl,apiKey:'fixture',modelId:'fixture'}};
  const bridge={invoke(){throw Error('unexpected tool call');}};
  const events=[], store=new AiSessionStore(root);
  const service=new AiService({bridge,sessionStore:store,onEvent:e=>events.push(e)});
  const restarted=new AiService({bridge,sessionStore:new AiSessionStore(root)});
  t.after(async()=>{
    server.closeAllConnections(); await new Promise(resolve=>server.close(resolve));
    await service.disposeAll(); await restarted.disposeAll(); await fs.rm(root,{recursive:true,force:true});
  });
  const {id}=await service.createSession({settings,bookId:'book-a'});
  await service.send({sessionId:id,text:'请求测试回复'});
  assert.ok(events.some(e=>e.type==='assistant:error'&&e.error.includes(marker)),'fixture must emit the upstream diagnostic in the live event');
  const raw=await fs.readFile(store.file(id),'utf8');
  assert.ok(!raw.includes(marker),'provider diagnostics must not be written to the transcript');
  const disk=JSON.parse(raw), failed=disk.turns.at(-1);
  assert.equal(failed.status,'failed');
  assert.match(failed.error,/失败/);
  const restored=await restarted.resumeSession(id,{settings,bookId:'book-a'});
  assert.deepEqual(restored.turns.at(-1),failed);
  assert.ok(!JSON.stringify(restored).includes(marker));
  assert.ok(!JSON.stringify(await service.resumeSession(id,{bookId:'book-a'})).includes(marker),'history reopening must be safe even when it reuses the live Agent');
});

test('AI history diagnostics: new and legacy projections keep failure states but drop diagnostic payloads', async t => {
  const {AiService}=await import('../src/main/ai/service.js');
  const {DEFAULT_SETTINGS}=await import('../src/main/settings.js');
  const marker='synthetic-tool-detail-amber-slate';
  const diagnostics={payload:{body:marker}};
  const root=await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR||os.tmpdir(),'mw-legacy-errors-'));
  const store=new AiSessionStore(root);
  const settings={...structuredClone(DEFAULT_SETTINGS),model:{...DEFAULT_SETTINGS.model,providerId:'custom',baseUrl:'http://127.0.0.1:1/v1',apiKey:'fixture',modelId:'fixture'}};
  const service=new AiService({bridge:{invoke(){throw Error('unexpected tool call');}},sessionStore:new AiSessionStore(root)});
  t.after(async()=>{await service.disposeAll();await fs.rm(root,{recursive:true,force:true});});
  const row=record({id:'tool-errors'}), [turn]=row.turns;
  turn.tools=[
    {key:'bad',toolCallId:'bad',name:'chapter_read',label:'读章',state:'error',error:marker,diagnostics,
      preview:{target:'第一章',area:'正文',excerpt:'安全预览',diagnostics}},
    {key:'ok',name:'chapter_read',label:'读章',state:'success',error:marker},
    {key:'stop',name:'chapter_read',label:'读章',state:'stopped',error:marker},
  ];
  Object.assign(turn,{status:'failed',error:marker,diagnostics});
  row.turns.push({...turn,id:'t2',status:'aborted',tools:[],error:marker});
  row.messages.push(
    {role:'toolResult',toolCallId:'bad',toolName:'chapter_read',isError:true,timestamp:3,content:[{type:'text',text:marker}],details:diagnostics},
    {role:'toolResult',toolCallId:'ok',toolName:'chapter_read',isError:false,timestamp:4,content:[{type:'text',text:'正常结果'}]},
  );
  store.save(row);
  const raw=await fs.readFile(store.file(row.id),'utf8');
  assert.ok(!raw.includes(marker),'written history includes raw assistant/tool diagnostics');
  const clean=JSON.parse(raw);
  assert.deepEqual(clean.turns.map(t=>t.status),['failed','aborted']);
  assert.match(clean.turns[0].error,/失败/);
  assert.equal(clean.turns[1].error,'');
  assert.deepEqual(clean.turns[0].tools.map(t=>t.state),['error','success','stopped']);
  assert.match(clean.turns[0].tools[0].error,/失败/);
  assert.equal(clean.turns[0].tools[0].preview.target,'第一章');
  assert.equal(clean.turns[0].tools[1].error,'');
  assert.equal(clean.turns[0].tools[2].error,'');
  assert.equal(clean.messages.at(-2).isError,true);
  assert.match(clean.messages.at(-2).content[0].text,/失败/);
  assert.equal(clean.messages.at(-1).content[0].text,'正常结果');

  const legacy={...row,id:'legacy-errors'};
  turn.error=diagnostics;
  turn.tools[0].error=diagnostics;
  await fs.writeFile(store.file(legacy.id),JSON.stringify(legacy));
  const loaded=service.sessionStore.get(legacy.id,'book-a');
  assert.ok(loaded,'structured diagnostics in a legacy file should not hide the session');
  assert.ok(!JSON.stringify(loaded).includes(marker));
  const restored=await service.resumeSession(legacy.id,{settings,bookId:'book-a'});
  assert.deepEqual(restored.turns,clean.turns);
  assert.ok(!JSON.stringify(restored).includes(marker));
});
