const styles = ['openai-completions','openai-responses','anthropic-messages'];
const string = v => typeof v === 'string' ? v.trim() : '';
export function profiles(input,presets) {
  if (!Array.isArray(input)) throw new Error('服务商配置必须是列表');
  const seen=new Set();return input.map(p=>{
    const id=string(p?.id), kind=p?.providerId;
    if(!/^[a-zA-Z0-9_-]{1,80}$/.test(id)||seen.has(id)||!Object.hasOwn(presets,kind))throw new Error('服务商标识无效或重复');seen.add(id);
    const ids=new Set();if(!Array.isArray(p.models))throw new Error('模型配置必须是列表');
    const models=p.models.map(m=>{const id=string(m?.id);if(!id||id.length>200||ids.has(id))throw new Error('模型 ID 为空、过长或重复');ids.add(id);const name=string(m.name);return name?{id,name}:{id};});
    const baseUrl=string(p.baseUrl).replace(/\/+$/,'');if(baseUrl && !site(baseUrl))throw new Error('Base URL 必须是有效的 HTTP(S) 地址');
    if(!styles.includes(p.apiStyle))throw new Error('不支持的模型协议');
    return {id,name:string(p.name)||presets[kind].label,providerId:kind,baseUrl,apiStyle:p.apiStyle,enabled:p.enabled!==false,models};
  });
}
export function site(url){try{const u=new URL(url);return /^https?:$/.test(u.protocol)&&!u.username&&!u.password&&!u.search&&!u.hash?u.origin:''}catch{return ''}}
export function legacyProfile(m){return {id:'legacy-active',providerId:m.providerId,baseUrl:m.baseUrl,apiStyle:m.apiStyle,name:'',enabled:true,models:m.modelId?[{id:m.modelId}]:[]};}
export function choose(ps,a){if(ps.some(p=>p.enabled&&p.id===a?.providerId&&p.models.some(m=>m.id===a.modelId)))return {providerId:a.providerId,modelId:a.modelId};const p=ps.find(p=>p.enabled&&p.models.length);return p?{providerId:p.id,modelId:p.models[0].id}:null;}
export function derive(data){const a=data.activeModel,p=data.providers.find(p=>p.id===a?.providerId);return {...data.model,profileId:p?.id||'',providerId:p?.providerId||'custom',baseUrl:p?.baseUrl||'',apiStyle:p?.apiStyle||'openai-completions',modelId:a?.modelId||'',apiKey:''};}
