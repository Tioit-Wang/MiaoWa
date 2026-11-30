/* ============================================================
   妙蛙写作 · 设置持久化
   一个 settings.json，放在数据目录旁（userData/settings.json）。
   API Key 单独存到 secrets.json，不进设置文件、不发给渲染层明文。
   ============================================================ */
import fs from 'node:fs';
import path from 'node:path';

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

export const DEFAULT_SETTINGS = {
  onboardingDone: false,
  theme: 'light',
  accent: 'cinnabar',
  fontSize: 17,
  lineHeight: 1.9,
  locale: 'zh-CN',
  model: {
    providerId: 'deepseek',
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
    locale: oneOf(s.locale, ['zh-CN', 'en'], base.locale),
    model: {
      providerId,
      baseUrl: str(m.baseUrl, baseModel.baseUrl, 500),
      apiKey: '', // 明文 key 永不落这里
      modelId: str(m.modelId, baseModel.modelId, 200),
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
  }

  read() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return normalizeSettings(raw);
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
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  }

  /** 对外视图：带 apiKeySet 标志，不带明文 */
  snapshot() {
    const model = this.data.model;
    const key = this.secret[model.providerId] || '';
    return {
      ...clone(this.data),
      model: { ...model, apiKeySet: !!key, apiKey: '' },
    };
  }

  get() {
    return this.snapshot();
  }

  /** 真正发给运行时的配置（含明文 key，只在主进程内存里） */
  runtime() {
    const s = clone(this.data);
    s.model.apiKey = this.secret[s.model.providerId] || '';
    return s;
  }

  update(patch) {
    const merged = normalizeSettings({ ...this.data, ...(patch || {}) }, this.data);
    // model / network 是嵌套对象，单独合并，避免半覆盖
    if (patch?.model) merged.model = normalizeSettings({ ...this.data, model: { ...this.data.model, ...patch.model } }, this.data).model;
    if (patch?.network)
      merged.network = normalizeSettings({ ...this.data, network: { ...this.data.network, ...patch.network } }, this.data).network;

    this.data = merged;
    this.writeAtomic(this.file, this.data);

    // apiKey 单独处理
    const incoming = patch?.model?.apiKey;
    if (typeof incoming === 'string' && incoming.trim()) {
      this.secret[merged.model.providerId] = incoming.trim();
      this.writeAtomic(this.secretFile, this.secret);
    }
    return this.snapshot();
  }
}

/** 环境变量里的 key 优先级低于用户填的，但用户没填时可用，方便开发 */
export function envApiKey(providerId) {
  const map = {
    deepseek: ['DEEPSEEK_API_KEY'],
    openai: ['OPENAI_API_KEY'],
    anthropic: ['ANTHROPIC_API_KEY'],
    custom: ['MIAOWA_API_KEY', 'OPENAI_API_KEY'],
  };
  for (const name of map[providerId] || []) {
    const v = process.env[name];
    if (v && v.trim()) return v.trim();
  }
  return '';
}
