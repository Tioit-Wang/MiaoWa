import test from 'node:test';
import assert from 'node:assert/strict';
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
  const store=new AiSessionStore(root), saved=record();store.save(saved);
  const disk=JSON.parse(await fs.readFile(path.join(root,'ai-sessions','s-test.json'),'utf8'));
  assert.equal(disk.messages[0].content,'secret system prompt');
  assert.deepEqual(disk.messages[2].content,[{type:'text',text:'answer'}]);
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
