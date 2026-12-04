/* ============================================================
   妙蛙写作 · 设置持久化
   一个 settings.json，放在数据目录旁（userData/settings.json）。
   API Key 单独存到 secrets.json，不进设置文件、不发给渲染层明文。
   ============================================================ */
import fs from 'node:fs';
import path from 'node:path';
import { validateExtensions } from './ai/extensions.js';
import {profiles, choose, derive, legacyProfile, site} from './model-profiles.js';

export const PROVIDER_PRESETS = {
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    modelId: 'deepseek-chat',
    api: 'openai-completions',
    models: [
      { id: 'deepseek-chat', name: 'DeepSeek Chat', contextWindow: 128000, maxTokens: 8192, reasoning: false },
      { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', contextWindow: 128000, maxTokens: 8192, reasoning: true },
    ],
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    modelId: 'gpt-4o-mini',
    api: 'openai-completions',
    models: [
      { id: 'gpt-4o-mini', name: 'GPT-4o mini', contextWindow: 128000, maxTokens: 16384, reasoning: false },
      { id: 'gpt-4o', name: 'GPT-4o', contextWindow: 128000, maxTokens: 16384, reasoning: false },
    ],
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
    modelId: 'claude-sonnet-4-5',
    api: 'anthropic-messages',
    models: [
      { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', contextWindow: 200000, maxTokens: 8192, reasoning: true },
    ],
  },
  custom: {
    id: 'custom',
    label: '自定义（OpenAI 兼容）',
    baseUrl: '',
    modelId: '',
    api: 'openai-completions',
    models: [],
  },
};

const DEFAULT_RULES = [
  { id: 'r-cliche', name: '转折对照', kind: 'pair', pattern: '不是…而是', on: true },
  { id: 'r-action', name: '常见动作词', kind: 'word', pattern: '下意识', on: true },
];

export const DEFAULT_SETTINGS = {
  onboardingDone: false,
  theme: 'light',
  accent: 'cinnabar',
  fontSize: 17,
  lineHeight: 1.9,
  showChapterNumbers: false,
  locale: 'zh-CN',
  mcpServers: {},
  // 用语标记是全局设置：所有作品共用同一套规则
  writingRules: { show: true, rules: DEFAULT_RULES },
  model: {
    providerId: 'deepseek',
    apiStyle: 'openai-completions',
    baseUrl: 'https://api.deepseek.com',
    apiKey: '',
    modelId: 'deepseek-chat',
    temperature: 0.7,
    maxTokens: 4096,
    thinkingLevel: 'off',
  },
  network: {
    mode: 'system',
    proxyUrl: '',
  },
};

const clone = (v) => JSON.parse(JSON.stringify(v));

function num(v, def, min, max) {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}
function str(v, def, max = 400) {
  return typeof v === 'string' ? v.slice(0, max) : def;
}
function oneOf(v, list, def) {
  return list.includes(v) ? v : def;
}

/** 用语标记：全局规则，脏数据一律丢弃，规则数设上限 */
export function normalizeWritingRules(input, base = DEFAULT_SETTINGS.writingRules) {
  const s = input && typeof input === 'object' ? input : {};
  const fallback = base && Array.isArray(base.rules) ? base.rules : DEFAULT_RULES;
  const seen = new Set();
  const rules = (Array.isArray(s.rules) ? s.rules : fallback).slice(0, 40).flatMap((r, i) => {
    if (!r || typeof r !== 'object') return [];
    const name = typeof r.name === 'string' ? r.name.trim().slice(0, 30) : '';
    const pattern = typeof r.pattern === 'string' ? r.pattern.trim().slice(0, 120) : '';
    if (!name || !pattern) return [];
    const kind = r.kind === 'pair' ? 'pair' : 'word';
    if (kind === 'pair' && (pattern.split('…').length !== 2 || pattern.split('…').some(x => !x))) return [];
    const id = typeof r.id === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(r.id) && !seen.has(r.id)
      ? r.id
      : 'r' + i + '-' + Math.abs([...name + pattern].reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7)).toString(36);
    if (seen.has(id)) return [];
    seen.add(id);
    return [{ id, name, kind, pattern, on: r.on !== false }];
  });
  return { show: typeof s.show === 'boolean' ? s.show : base?.show !== false, rules };
}

/** 合并 + 校验：任何来自渲染层的值都要过一遍，避免脏数据落盘 */
export function normalizeSettings(input, base = DEFAULT_SETTINGS) {
  const s = input && typeof input === 'object' ? input : {};
  const baseModel = base.model || DEFAULT_SETTINGS.model;
  const baseNet = base.network || DEFAULT_SETTINGS.network;
  const m = s.model && typeof s.model === 'object' ? s.model : {};
  const n = s.network && typeof s.network === 'object' ? s.network : {};

  const providerId = oneOf(m.providerId, Object.keys(PROVIDER_PRESETS), baseModel.providerId);
  return {
    onboardingDone: typeof s.onboardingDone === 'boolean' ? s.onboardingDone : base.onboardingDone,
    theme: oneOf(s.theme, ['light', 'sepia', 'dark', 'system'], base.theme),
    accent: oneOf(s.accent, ['cinnabar', 'ink', 'moss'], base.accent),
    fontSize: num(s.fontSize, base.fontSize, 13, 24),
    lineHeight: num(s.lineHeight, base.lineHeight, 1.5, 2.4),
    showChapterNumbers: typeof s.showChapterNumbers === 'boolean' ? s.showChapterNumbers : base.showChapterNumbers === true,
    locale: oneOf(s.locale, ['zh-CN', 'en'], base.locale),
    writingRules: normalizeWritingRules(s.writingRules, base.writingRules),
    ...validateExtensions(s),
    model: {
      providerId,
      baseUrl: str(m.baseUrl, baseModel.baseUrl, 500).trim().replace(/\/+$/, ''),
      apiKey: '', // 明文 key 永不落这里
      modelId: str(m.modelId, baseModel.modelId, 200).trim(),
      // 线协议：决定用哪个适配器、以及 /models 探测地址怎么拼
      apiStyle: oneOf(
        m.apiStyle,
        ['openai-completions', 'openai-responses', 'anthropic-messages'],
        PROVIDER_PRESETS[providerId]?.api || 'openai-completions'
      ),
      temperature: num(m.temperature, baseModel.temperature, 0, 2),
      maxTokens: Math.round(num(m.maxTokens, baseModel.maxTokens, 256, 64000)),
      thinkingLevel: oneOf(m.thinkingLevel, ['off', 'low', 'medium', 'high'], baseModel.thinkingLevel),
    },
    network: {
      mode: oneOf(n.mode, ['system', 'none', 'manual'], baseNet.mode),
      proxyUrl: str(n.proxyUrl, baseNet.proxyUrl, 500),
    },
  };
}

/**
 * 设置 + 密钥落盘。
 * - settings.json 明文可读，不含 key
 * - secrets.json 只放 key，权限尽量收紧
 */
export class SettingsStore {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'settings.json');
    this.secretFile = path.join(dir, 'secrets.json');
    fs.mkdirSync(dir, { recursive: true });
    this.data = this.read();
    this.secret = this.readSecret();
    const oldModel=this.data.model;
    this.data.providers=profiles(this.data.providers ?? [legacyProfile(oldModel)],PROVIDER_PRESETS);
    this.data.activeModel=choose(this.data.providers,this.data.activeModel);
    // Older versions keyed secrets by provider only. Bind them once, before the URL can change.
    for (const [providerId, preset] of Object.entries(PROVIDER_PRESETS)) {
      if (!this.secret[providerId]) continue;
      const model = this.data.model.providerId === providerId ? this.data.model : { providerId, baseUrl: preset.baseUrl };
      const key = credentialSlot(model);
      if (!key) continue; // Unknown legacy custom endpoint: preserve the key but never send it.
      this.secret[key] ??= this.secret[providerId];
      delete this.secret[providerId];
      this.writeAtomic(this.secretFile, this.secret);
    }
    // A v1 provider@origin key belongs only to the migrated profile, not to a second account on that origin.
    const oldSlot=credentialSlot(oldModel), legacy=this.data.providers.find(p=>p.id==='legacy-active');
    if(legacy && oldSlot && this.secret[oldSlot]) {
      this.secret[profileSlot(legacy.id,legacy.baseUrl)] ??= this.secret[oldSlot]; delete this.secret[oldSlot]; this.writeAtomic(this.secretFile,this.secret);
    }
    this.data.model=derive(this.data);
  }

  read() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return {...normalizeSettings(raw),...(Array.isArray(raw.providers)?{providers:raw.providers,activeModel:raw.activeModel}:{})};
    } catch {
      return clone(DEFAULT_SETTINGS);
    }
  }

  readSecret() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.secretFile, 'utf8'));
      return raw && typeof raw === 'object' ? raw : {};
    } catch {
      return {};
    }
  }

  /** 原子写：tmp → rename，断电不会写出半个文件 */
  writeAtomic(file, obj) {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  /** 对外视图：带 apiKeySet 标志，不带明文 */
  snapshot() {
    const s=clone(this.data); for(const p of s.providers)p.apiKeySet=!!this.keyFor({...p,profileId:p.id});
    s.model.apiKeySet=!!this.keyFor(s.model);return s;
  }
  get(){return this.snapshot();}
  keyFor(m){return this.secret[profileSlot(m.profileId,m.baseUrl)] || envApiKey(m.providerId,m.baseUrl);}
  runtime(draft={}) {
    const s=clone(this.data),d=draft?.model||{};
    const p=s.providers.find(p=>p.id===(d.profileId??s.activeModel?.providerId));
    s.model={...s.model,...(p?{profileId:p.id,providerId:p.providerId,baseUrl:p.baseUrl,apiStyle:p.apiStyle}:{}),...d};
    // An explicitly changed preset is a distinct draft and cannot borrow another provider's key.
    s.model.apiKey=d.apiKey?.trim() || (p?.providerId===s.model.providerId ? this.keyFor(s.model) : envApiKey(s.model.providerId,s.model.baseUrl));
    s.network={...s.network,...draft?.network};return s;
  }
  update(patch={}) {
    const data=normalizeSettings({...this.data,...patch,model:{...this.data.model,...patch.model},network:{...this.data.network,...patch.network}},this.data);
    let ps=clone(this.data.providers), a=patch.activeModel??this.data.activeModel;
    const writes=[];
    if ('providers' in patch) {
      ps=profiles(patch.providers,PROVIDER_PRESETS);
      for(const [i,p] of ps.entries())if(patch.providers[i].apiKey?.trim())writes.push([p,patch.providers[i].apiKey.trim()]);
    } else if(patch.model && ['providerId','baseUrl','apiStyle','modelId','apiKey'].some(k=>Object.hasOwn(patch.model,k))){
      // Legacy onboarding and pre-profile clients update the active connection, never all connections.
      const prev=ps.find(x=>x.id===a?.providerId), m=data.model;
      const same=prev?.providerId===m.providerId && prev?.baseUrl===m.baseUrl;
      const p={...legacyProfile(m),id:prev?.id||'legacy-active',name:same?prev.name:PROVIDER_PRESETS[m.providerId].label,models:same?[...prev.models]:[]};
      if(m.modelId&&!p.models.some(x=>x.id===m.modelId))p.models.push({id:m.modelId});
      ps=profiles(prev?ps.map(x=>x===prev?p:x):[...ps,p],PROVIDER_PRESETS);a={providerId:p.id,modelId:m.modelId};
      if(patch.model.apiKey?.trim())writes.push([p,patch.model.apiKey.trim()]);
    }
    data.providers=ps;data.activeModel=choose(ps,a);
    if(patch.activeModel && !('providers' in patch) && (a.providerId!==data.activeModel?.providerId||a.modelId!==data.activeModel?.modelId))throw new Error('该模型未配置或服务商已禁用');
    data.model=derive(data);
    const secrets={...this.secret};
    for(const [p,key] of writes){if(!site(p.baseUrl))throw new Error('保存 Key 前请填写有效的接口地址');secrets[profileSlot(p.id,p.baseUrl)]=key;}
    for(const p of this.data.providers)if(!ps.some(x=>x.id===p.id))for(const k of Object.keys(secrets))if(k.startsWith('profile:'+p.id+'@'))delete secrets[k];
    if(JSON.stringify(secrets)!==JSON.stringify(this.secret))this.writeAtomic(this.secretFile,secrets);
    this.writeAtomic(this.file,data);this.data=data;this.secret=secrets;return this.snapshot();
  }
}

function profileSlot(id,url){return id && site(url) ? 'profile:'+id+'@'+site(url) : '';}

function origin(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && !u.username && !u.password && !u.search && !u.hash ? u.origin : '';
  } catch { return ''; }
}

function credentialSlot({ providerId, baseUrl }) {
  const site = origin(baseUrl);
  return site ? `${providerId}@${site}` : '';
}

// A draft pointing at a different site must never inherit another site's token.
export function envApiKey(providerId, baseUrl) {
  const endpoint = origin(baseUrl);
  if (!endpoint) return '';
  const providers = providerId === 'custom' ? ['MIAOWA', 'OPENAI'] : [providerId.toUpperCase()];
  for (const p of providers) {
    const trusted = process.env[`${p}_BASE_URL`] || PROVIDER_PRESETS[p.toLowerCase()]?.baseUrl;
    if (endpoint === origin(trusted) && process.env[`${p}_API_KEY`]?.trim()) return process.env[`${p}_API_KEY`].trim();
  }
  return '';
}
