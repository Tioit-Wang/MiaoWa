import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import yazl from 'yazl';
import yauzl from 'yauzl';
import {exportZip,importZip} from '../src/main/backup.js';
import {classify} from '../src/main/backup-model.js';
import {SettingsStore} from '../src/main/settings.js';

const appVersion='0.1.10';
const json = x=>Buffer.from(JSON.stringify(x));
const chapter = {id:'c1',title:'第一章',state:'revise',content:'<p>书稿&nbsp;<em>原文</em></p>',words:4};
const book = {id:'b1',title:'长夜渡',rev:3,chapters:[chapter],roles:[{id:'r1',name:'沈砚',states:[{cat:'位置',text:'井边'}]}],lore:[{id:'l1',name:'井',aliases:['井下']}]};
const files = {
  'books/b1.json':book, 'snapshots/b1/1711111111111.json':{book,at:'2025-01-01',label:'手动'},
  'book-versions/b1/c1/00000001.json':{chapter,version:1,savedAt:'2025-01-01'},
  'book-versions/b1/deleted-chapter/00000002.json':{chapter:{...chapter,id:'deleted-chapter',state:'published'},version:2,savedAt:'2025-01-01'},
  'trash/gone-12345.json':{...book,id:'gone'}, 'skills/.enabled.json':{b1:['create-skill'],gone:[]},
};
function put(root,name,bytes) {
  const file=path.join(root,name); fs.mkdirSync(path.dirname(file),{recursive:true}); fs.writeFileSync(file,bytes);
}
function fixture(t) {
  const temp=fs.mkdtempSync(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(),'mw-backup-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  function workspace(name) {
    const dataDir=path.join(temp,name), store=new SettingsStore(path.join(temp,name+'-config'));
    fs.mkdirSync(dataDir); return {appVersion,file:path.join(temp,'book.zip'),dataDir,store,confirm:()=>true,checkClean:()=>{}};
  }
  const src=workspace('src'), dest=workspace('dest');
  for (const [name,value] of Object.entries(files)) put(src.dataDir,name,json(value));
  return {src,dest,temp};
}
async function readArchive(file) {
  const zip=await yauzl.openPromise(file,{lazyEntries:true}), entries={};
  for await (const e of zip.eachEntry()) {
    const chunks=[]; for await (const chunk of await zip.openReadStreamPromise(e)) chunks.push(chunk);
    entries[e.fileName]=JSON.parse(Buffer.concat(chunks));
  }
  return entries;
}
async function archive(file, entries, overrides={}) {
  const files=Object.fromEntries(entries.map(([n,b])=>[n,createHash('sha256').update(b).digest('hex')]));
  const zip=new yazl.ZipFile();
  zip.addBuffer(json({product:'miaowa-library',formatVersion:1,appVersion,bookCount:1,includeSettings:false,files,...overrides}),'manifest.json');
  for (const [name,data,opts] of entries) zip.addBuffer(data,name,opts);
  zip.end(); await pipeline(zip.outputStream,fs.createWriteStream(file));
}
for (const includeSettings of [false,true]) test(`真实 ZIP 往返；${includeSettings?'覆盖可移植配置':'书本模式不触碰配置'}`,async t=>{
  const {src,dest}=fixture(t);
  const existing = dest.store.data.providers[0];
  dest.store.update({providers:[existing,{...existing,id:'target-only',name:'仅本机'}]});
  src.store.update({theme:'dark',locale:'en',network:{mode:'manual',proxyUrl:'http://secret-proxy:8888'},model:{apiKey:'SECRET-SOURCE-KEY'},mcpServers:{private:{command:'LOCAL-COMMAND',env:{TOKEN:'SECRET-MCP'}}}});
  put(src.dataDir,'skills/local/SKILL.md','PRIVATE-SKILL-FILE');
  put(dest.dataDir,'skills/local/SKILL.md','TARGET-LOCAL');
  dest.store.update({theme:'sepia',model:{apiKey:'SECRET-TARGET-KEY'}});
  const oldSettings=fs.readFileSync(dest.store.file), oldSecrets=fs.readFileSync(dest.store.secretFile);
  const out=await exportZip({...src,includeSettings});
  assert.deepEqual(out,{ok:true,bookCount:1,formatVersion:1,appVersion,includeSettings});
  const entries=await readArchive(src.file);
  assert.equal(Object.hasOwn(entries,'settings.json'),includeSettings);
  assert.doesNotMatch(JSON.stringify(entries),/SECRET-|LOCAL-ONLY|secret-proxy|LOCAL-COMMAND|PRIVATE-SKILL-FILE|apiKeySet/);
  assert.deepEqual(await importZip({...dest,appVersion:'0.2.0'}),out);
  for (const [name,expected] of Object.entries(files)) assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dest.dataDir,name))),expected);
  assert.equal(fs.existsSync(path.join(dest.dataDir,'books/gone.json')),false);
  assert.deepEqual(fs.readFileSync(dest.store.secretFile),oldSecrets);
  if (!includeSettings) assert.deepEqual(fs.readFileSync(dest.store.file),oldSettings);
  assert.equal(dest.store.get().providers.some(p=>p.id==='target-only'),!includeSettings);
  assert.equal(dest.store.get().theme,includeSettings?'dark':'sepia');
  assert.equal(fs.readFileSync(path.join(dest.dataDir,'skills/local/SKILL.md'),'utf8'),'TARGET-LOCAL');
  assert.deepEqual(new SettingsStore(dest.store.dir).get(),dest.store.get());
  await assert.rejects(importZip(dest),/目标库/);
});

test('不信任清单、版本、路径、JSON、文件类型、所有者或 HTML；坏包不改目标',async t=>{
  const {dest}=fixture(t);
  dest.store.update({theme:'dark'}); const before=fs.readFileSync(dest.store.file);
  const good=['books/b1.json',json(book)];
  const cases=[
    [[good],{appVersion:'0.1.11'}], [[good],{appVersion:'0.1.10.0'}], [[good],{formatVersion:2}],
    [[good],{bookCount:2}], [[good],{includeSettings:true}], [[good],{files:{}}], [[good],{files:{'books/b1.json':'bad'}}],
    [[good,good]], [[good,['books/B1.json',json({...book,id:'B1'})]]],
    [[good,['skills/local/SKILL.md',Buffer.from('unsupported')]]], [[good,['secrets.json',json({})]]],
    [[['books/CON.json',json({...book,id:'CON'})]]], [[['books/b1.json',Buffer.from('{')]]],
    [[['books/b1.json',json({...book,id:'wrong'})]]], [[['books/b1.json',json({...book,schemaVersion:2})]]],
    [[['books/b1.json',json({...book,chapters:[{...chapter,content:'<p style="color:red">unsupported attribute</p>'}]})]]],
    [[['books/b1.json',json(book),{mode:0o120777}]]],
    [[good,['snapshots/absent/123.json',json({at:'now',label:'snap',book:{...book,id:'absent'}})]]],
    [[good,['book-versions/b1/c1/00000001.json',json({version:2,savedAt:'now',chapter})]]],
    [[good,['settings.json',json({mcpServers:{private:{}},model:{apiKey:'NO'}})]],{includeSettings:true}],
    [[['books/b1.json',Buffer.alloc(16*1024*1024+1,32)]]],
  ];
  for (const [entries,meta] of cases) {
    await archive(dest.file,entries,meta);
    let confirmed=false;
    await assert.rejects(importZip({...dest,confirm:()=>{confirmed=true;return true}}));
    assert.equal(confirmed,false); assert.deepEqual(fs.readdirSync(dest.dataDir),[]);
    assert.deepEqual(fs.readFileSync(dest.store.file),before);
  }
});

test('归档名只接受存储模型白名单，不允许系统路径或设备名',()=>{
  for (const name of ['../books/b1.json','/books/b1.json','books/../out.json','C:/books/b1.json','books/a:b.json','books/a\\b.json','books/AUX.json','books/file .json','books/b1.json/','skills/../secrets.json']) {
    assert.throws(()=>classify(name));
  }
});

test('损坏的 ZIP CRC32 即使 JSON 仍可解析也被拒绝',async t=>{
  const {dest}=fixture(t);
  await archive(dest.file,[['books/b1.json',json(book),{compress:false}]]);
  const bytes=fs.readFileSync(dest.file), i=bytes.indexOf(Buffer.from('长夜渡'));
  assert.notEqual(i,-1); Buffer.from('长夜里').copy(bytes,i); fs.writeFileSync(dest.file,bytes);
  await assert.rejects(importZip(dest),/ZIP 条目校验失败/);
  assert.deepEqual(fs.readdirSync(dest.dataDir),[]);
});

test('临时目录清理、取消、确认期间新增数据、导出失败保留原 ZIP', async t=>{
  const {src,dest}=fixture(t); await exportZip(src);
  assert.deepEqual(await importZip({...dest,confirm:()=>false}),{ok:false,canceled:true});
  assert.deepEqual(fs.readdirSync(dest.dataDir),[]);
  await assert.rejects(importZip({...dest,confirm:()=>{put(dest.dataDir,'snapshots/existing','keep');return true}}),/目标库/);
  assert.equal(fs.readFileSync(path.join(dest.dataDir,'snapshots/existing'),'utf8'),'keep');
  const before=fs.readFileSync(src.file); put(src.dataDir,'books/damaged.json','broken');
  await assert.rejects(exportZip(src)); assert.deepEqual(fs.readFileSync(src.file),before);
});

test('最终配置替换失败时已新增的多个文件也回滚，配置和密钥原样保留',async t=>{
  const {src,dest}=fixture(t); await exportZip({...src,includeSettings:true});
  dest.store.update({theme:'sepia',model:{apiKey:'test-key'}});
  const cfg=fs.readFileSync(dest.store.file), sec=fs.readFileSync(dest.store.secretFile);
  const rename=fs.renameSync;
  let tried=false;
  const mock=t.mock.method(fs,'renameSync',(from,to)=>{
    if (to === dest.store.file) {tried=true;assert.ok(fs.existsSync(path.join(dest.dataDir,'books/b1.json')));throw new Error('injected rename failure');}
    return rename(from,to);
  });
  await assert.rejects(importZip(dest),/injected rename failure/); mock.mock.restore();
  assert.ok(tried); assert.deepEqual(fs.readdirSync(dest.dataDir),[]);
  assert.deepEqual(fs.readFileSync(dest.store.file),cfg); assert.deepEqual(fs.readFileSync(dest.store.secretFile),sec);
  assert.equal(dest.store.get().theme,'sepia');
});

test('Rust clean check rejects damaged books, trash, history and project associations', t=>{
  const {dest}=fixture(t), exe=process.platform==='win32'?'miaowa-core.exe':'miaowa-core';
  const bin=['release','debug'].map(mode=>path.resolve('crates/miaowa-core/target',mode,exe)).find(fs.existsSync);
  if (!bin) return t.skip('build miaowa-core first');
  const call=cmd=>JSON.parse(execFileSync(bin,[`--data-dir=${dest.dataDir}`],{input:JSON.stringify({id:1,cmd})+'\n',encoding:'utf8'}));
  assert.equal(call('backup_check_clean').ok,true);
  for (const name of ['books/broken.json','trash/deleted','snapshots/orphan','book-versions/orphan','skills/.enabled.json']) {
    put(dest.dataDir,name,'broken'); assert.equal(call('list_books').data.length,0); assert.equal(call('backup_check_clean').ok,false);
    fs.unlinkSync(path.join(dest.dataDir,name));
  }
  assert.equal(call('backup_check_clean').ok,true);
});

test('真实核心的发布状态、目标、历史来源、快照和回收站可无损往返 ZIP',async t=>{
  const {src,dest}=fixture(t), exe=process.platform==='win32'?'miaowa-core.exe':'miaowa-core';
  const bin=['release','debug'].map(mode=>path.resolve('crates/miaowa-core/target',mode,exe)).find(fs.existsSync);
  if (!bin) return t.skip('build miaowa-core first');
  const call=(root,cmd,args={})=>{
    const result=JSON.parse(execFileSync(bin,[`--data-dir=${root}`],{input:JSON.stringify({id:1,cmd,args})+'\n',encoding:'utf8'}));
    assert.ok(result.ok,result.error); return result.data;
  };
  const b=call(src.dataDir,'create_book',{title:'端到端'}), id=b.id, chapterId=b.chapters[0].id;
  const snapshot=call(src.dataDir,'snapshot',{id}); b.chapters[0].content='<p>新稿</p>';
  b.dailyWordGoal=1200;
  const saved=call(src.dataDir,'write_book',{book:b,expectedRev:b.rev,source:'agent'});
  const restored=call(src.dataDir,'restore_chapter_version',{id,chapterId,version:1,expectedRev:saved.rev});
  const published=call(src.dataDir,'set_chapter_state',{id,chapterId,state:'published',expectedRev:restored.rev});
  const sourceVersions=call(src.dataDir,'list_chapter_versions',{id,chapterId});
  assert.deepEqual(sourceVersions.items.map(v=>[v.source,v.restoredFrom]),[['restore',1],['agent',null],['human',null]]);
  const gone=call(src.dataDir,'create_book',{title:'已删除'}); call(src.dataDir,'delete_book',{id:gone.id});
  await exportZip(src);
  for (const lower of ['0.1.2','0.1.10-beta.1']) await assert.rejects(importZip({...dest,appVersion:lower}),/更高版本/);
  await importZip({...dest,checkClean:()=>call(dest.dataDir,'backup_check_clean')});
  assert.equal(call(dest.dataDir,'read_snapshot',{id,name:snapshot.name}).chapters[0].content,'');
  assert.deepEqual(call(dest.dataDir,'list_chapter_versions',{id,chapterId}),sourceVersions);
  const versionFile=path.join('book-versions',id,chapterId,'00000003.json');
  const sourceEnvelope=JSON.parse(fs.readFileSync(path.join(src.dataDir,versionFile)));
  assert.equal(sourceEnvelope.bodySaved,true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dest.dataDir,versionFile))),sourceEnvelope);
  assert.equal(call(dest.dataDir,'read_chapter_version',{id,chapterId,version:2}).content,'<p>新稿</p>');
  assert.ok(!call(dest.dataDir,'list_books').some(meta=>meta.id===gone.id));
  const current=call(dest.dataDir,'read_book',{id});
  assert.equal(current.rev,published.rev);
  assert.equal(current.dailyWordGoal,1200);
  assert.equal(current.chapters[0].state,'published');
  assert.equal(current.chapters[0].content,'');
  const unlocked=call(dest.dataDir,'set_chapter_state',{id,chapterId,state:'final',expectedRev:current.rev});
  const editable=call(dest.dataDir,'read_book',{id}); editable.chapters[0].content='<p>继续写</p>';
  assert.equal(call(dest.dataDir,'write_book',{book:editable,expectedRev:unlocked.rev}).rev,unlocked.rev+1);
  assert.equal(call(dest.dataDir,'list_chapter_versions',{id,chapterId}).total,4);
});
