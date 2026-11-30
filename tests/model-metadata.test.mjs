import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ModelMetadata, resolveMetadata } from '../src/main/ai/model-metadata.js';
import { normalizeModelList } from '../src/main/ai/discovery.js';
import { DEFAULT_SETTINGS } from '../src/main/settings.js';
import { AiService } from '../src/main/ai/service.js';

const id = 'gpt-6.1-terra';
const catalog = {openai:{models:{[id]:{name:'Terra',limit:{context:1050000,output:128000},reasoning:true}}}};
const settings = { ...DEFAULT_SETTINGS, model: {...DEFAULT_SETTINGS.model, providerId:'custom', baseUrl:'https://fixture.invalid/v1', modelId:id, maxTokens:96, apiKey:'qa-only'} };
const row = normalizeModelList({data:[{id, owned_by:'openai'}]})[0];

test('reported capabilities take priority field-by-field; catalog matching is exact', () => {
  const [specific] = normalizeModelList({data:[{id, owned_by:'openai', limit:{context:64000}, reasoning:false}]});
  const result = resolveMetadata(specific, 'custom', catalog);
  assert.deepEqual([result.contextWindow, result.contextWindowSource, result.maxTokens, result.maxTokensSource, result.reasoning], [64000,'provider',128000,'models.dev',false]);
  assert.equal(resolveMetadata({modelId:'openai/'+id}, 'custom', catalog).contextWindowSource,'models.dev');
  const unknown = resolveMetadata({modelId:id+'-unlisted-alias'}, 'custom', catalog);
  assert.equal(unknown.contextWindowSource,'default');
  assert.equal(unknown.reasoning,false);
  const offline = resolveMetadata(row,'custom');
  assert.equal(offline.contextWindowSource,'pi-sdk');
  assert.equal(offline.thinkingLevelMap.off,'none');
});

test('public lookup sends no credentials and cached limits survive restart without changing the request budget', async t => {
  const dir = await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'mw-catalog-'));
  t.after(()=>fs.rm(dir,{force:true,recursive:true}));
  const metadata = new ModelMetadata(dir);
  let calls=0;
  const getCatalog=async(url,options)=>{
    calls++; assert.equal(url,'https://models.dev/api.json'); assert.equal(options.credentials,'omit'); assert.equal(options.headers,undefined);
    return Response.json(catalog);
  };
  await metadata.enrich(settings,'qa-only',[row],getCatalog);
  await metadata.enrich(settings,'qa-only',[row],getCatalog);
  assert.equal(calls,1);
  const persisted=await fs.readFile(path.join(dir,'model-metadata.json'),'utf8');
  assert.ok(!persisted.includes('qa-only') && !persisted.includes('fixture.invalid'));
  const restart=new ModelMetadata(dir);
  const selected=restart.selected(settings,'qa-only');
  assert.deepEqual([selected.contextWindow,selected.maxTokens,selected.contextWindowSource],[1050000,128000,'models.dev']);
  assert.equal(restart.selected(settings,'other-account').contextWindowSource,'pi-sdk');
  const [stale]=await restart.enrich(settings,'qa-only',[row],async()=>{throw Error('offline')});
  assert.equal(stale.contextWindow,1050000);
  const service=new AiService({bridge:{invoke(){}},metadata:restart});
  const binding=service.bindModel(settings);
  assert.equal(binding.model.contextWindow,1050000);
  assert.equal(binding.model.maxTokens,128000);
  assert.equal(binding.model.thinkingLevelMap.off,'none');
  assert.equal(settings.model.maxTokens,96);
});
