import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {SettingsStore,DEFAULT_SETTINGS} from '../src/main/settings.js';
const temp=async t=>{const d=await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR||os.tmpdir(),'profiles-'));t.after(()=>fs.rm(d,{recursive:true,force:true}));return d};
const make=id=>({id,name:id,providerId:'custom',baseUrl:'https://test.invalid/v1',apiStyle:'openai-completions',enabled:true,models:[{id:'shared',name:'alias '+id},{id:'second'}],apiKey:'private-'+id});
test('separate accounts at one URL, model aliases, fallback, empty library and restart',async t=>{
 const dir=await temp(t),s=new SettingsStore(dir);const cfg=s.update({providers:[make('a'),make('b')],activeModel:{providerId:'a',modelId:'shared'}});
 assert.equal(s.runtime().model.apiKey,'private-a');assert.ok(cfg.providers.every(p=>p.apiKeySet&&!p.apiKey));
 s.update({activeModel:{providerId:'b',modelId:'shared'}});assert.equal(s.runtime().model.apiKey,'private-b');
 assert.equal(s.runtime({model:{profileId:'a',providerId:'custom'}}).model.apiKey,'private-a');assert.equal(s.runtime({model:{profileId:'a',baseUrl:'https://different.invalid'}}).model.apiKey,'');
 assert.throws(()=>s.update({activeModel:{providerId:'a',modelId:'missing'}}));
 const reloaded=new SettingsStore(dir);assert.deepEqual(reloaded.get().activeModel,{providerId:'b',modelId:'shared'});
 const ps=reloaded.get().providers;ps[1].enabled=false;reloaded.update({providers:ps});assert.equal(reloaded.runtime().model.profileId,'a');
 ps[0].enabled=false;assert.equal(reloaded.update({providers:ps}).activeModel,null);assert.equal(reloaded.runtime().model.modelId,'');
 reloaded.update({providers:[]});assert.deepEqual(new SettingsStore(dir).get().providers,[]);
 assert.doesNotMatch(await fs.readFile(path.join(dir,'settings.json'),'utf8'),/private-[ab]/);
});
test('legacy active connection and its origin-bound credential migrate without exposing the key',async t=>{
 const dir=await temp(t),m={...DEFAULT_SETTINGS.model,baseUrl:'https://test.invalid/v1',providerId:'custom',modelId:'original'};
 await fs.writeFile(path.join(dir,'settings.json'),JSON.stringify({...DEFAULT_SETTINGS,model:m}));await fs.writeFile(path.join(dir,'secrets.json'),JSON.stringify({'custom@https://test.invalid':'old-secret'}));
 const s=new SettingsStore(dir);const c=s.get();assert.equal(c.providers.length,1);assert.equal(c.activeModel.modelId,'original');assert.equal(s.runtime().model.apiKey,'old-secret');assert.equal(s.runtime({model:{profileId:'other',apiKey:''}}).model.apiKey,'');
 s.update({model:{thinkingLevel:'low'}});assert.equal(new SettingsStore(dir).runtime().model.apiKey,'old-secret');assert.ok(!JSON.stringify(c).includes('old-secret'));
});
