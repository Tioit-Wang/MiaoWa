/* ============================================================
   妙蛙写作 · 多服务模型档案（纯函数）
   一处定义存储形状与派生规则，设置面板和输入框选模共用：

   settings.providers = [{
     id,            // 稳定唯一的档案 id
     name,          // 用户起的名字（可空，空则回退预设名）
     providerId,    // 预设类型：deepseek / openai / anthropic / custom
     baseUrl, apiStyle, enabled,
     models: [{ id, name? }],   // 明确保存的模型，name 是别名
     apiKeySet,     // 只读标志：本机是否已存 Key
     apiKey,        // 只写：用户新填的明文，留空表示保持不变
   }]
   settings.activeModel = { providerId: 档案 id, modelId: wire id }
   settings.model       = 活动档案派生出来的运行配置（temperature / maxTokens /
                          thinkingLevel 三个公用参数留在同一对象里）

   老版本只有单条 settings.model：这里合成一个档案，升级不丢地址、Key 与模型。
   ============================================================ */
(function () {
  'use strict';

  const PRESETS = [
    { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', modelId: 'deepseek-chat', api: 'openai-completions' },
    { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-4o-mini', api: 'openai-completions' },
    { id: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com', modelId: 'claude-sonnet-4-5', api: 'anthropic-messages' },
    { id: 'custom', label: '自定义 / Custom', baseUrl: '', modelId: '', api: 'openai-completions' },
  ];
  const PRESET_IDS = PRESETS.map((p) => p.id);
  /** 线协议：顺序即 UI 顺序 */
  const API_STYLES = ['openai-completions', 'openai-responses', 'anthropic-messages'];
  const THINKING_LEVELS = ['off', 'low', 'medium', 'high'];
  /** 公用参数默认值，与主进程 normalizeSettings 保持一致 */
  const SCALARS = { temperature: 0.7, maxTokens: 4096, thinkingLevel: 'off' };
  /** 老单条配置合成档案时用的固定 id（同一份老配置每次合成都一样） */
  const LEGACY_ID = 'legacy-active';

  const presetOf = (id) => PRESETS.find((p) => p.id === id) || PRESETS[PRESETS.length - 1];
  const presetLabel = (id) => presetOf(id).label;

  function text(value, max) {
    if (typeof value !== 'string') return '';
    return max ? value.slice(0, max) : value;
  }

  function num(value, fallback, min, max) {
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  let seq = 0;
  /** 新的档案 id：稳定、唯一、只由创建时决定，不随后续编辑变化 */
  function newId() {
    seq += 1;
    return 'p_' + Date.now().toString(36) + seq.toString(36) + Math.random().toString(36).slice(2, 4);
  }

  function profileLabel(profile) {
    const name = profile && typeof profile.name === 'string' ? profile.name.trim() : '';
    return name || presetLabel(profile && profile.providerId);
  }

  /** @returns {{id:string,name:string,providerId:string,baseUrl:string,apiStyle:string,enabled:boolean,models:{id:string,name?:string}[],apiKeySet:boolean,apiKey:string}|null} */
  function normalizeProfile(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = text(raw.id, 80).trim();
    if (!id) return null;
    const providerId = PRESET_IDS.includes(raw.providerId) ? raw.providerId : 'custom';
    const preset = presetOf(providerId);
    const models = [];
    const items = Array.isArray(raw.models) ? raw.models : [];
    for (const item of items) {
      const modelId = typeof item === 'string' ? item.trim() : text(item && item.id, 200).trim();
      if (!modelId) continue;
      if (models.some((m) => m.id === modelId)) continue;
      const alias = item && typeof item === 'object' ? text(item.name, 120).trim() : '';
      models.push(alias ? { id: modelId, name: alias } : { id: modelId });
    }
    return {
      id,
      name: text(raw.name, 120).trim(),
      providerId,
      baseUrl: text(raw.baseUrl, 500).trim(),
      apiStyle: API_STYLES.includes(raw.apiStyle) ? raw.apiStyle : preset.api,
      enabled: raw.enabled !== false,
      models,
      apiKeySet: !!raw.apiKeySet,
      apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '',
    };
  }

  function normalizeProviders(raw) {
    const out = [];
    for (const item of Array.isArray(raw) ? raw : []) {
      const profile = normalizeProfile(item);
      if (!profile) continue;
      if (out.some((p) => p.id === profile.id)) continue;
      out.push(profile);
    }
    return out;
  }

  /** 老版本单条 settings.model → 一个档案 */
  function legacyProfile(model) {
    const m = model && typeof model === 'object' ? model : {};
    const providerId = PRESET_IDS.includes(m.providerId) ? m.providerId : 'custom';
    const preset = presetOf(providerId);
    const modelId = text(m.modelId, 200).trim();
    return normalizeProfile({
      id: LEGACY_ID,
      name: '',
      providerId,
      baseUrl: text(m.baseUrl, 500).trim() || preset.baseUrl,
      apiStyle: m.apiStyle || preset.api,
      enabled: true,
      models: modelId ? [{ id: modelId }] : [],
      apiKeySet: !!m.apiKeySet,
    });
  }

  /** 活动档案 → 真正发请求用的配置（providerId 是预设类型，profileId 是档案 id） */
  function derivedModel(providers, activeModel) {
    const pid = activeModel && activeModel.providerId;
    const profile = (providers || []).find((p) => p.id === pid) || null;
    return {
      profileId: profile ? profile.id : '',
      providerId: profile ? profile.providerId : '',
      baseUrl: profile ? profile.baseUrl : '',
      apiStyle: profile ? profile.apiStyle : 'openai-completions',
      modelId: (activeModel && activeModel.modelId) || '',
      apiKeySet: !!(profile && profile.apiKeySet),
    };
  }

  /**
   * 任意设置对象 → { providers, activeModel, model }。
   * - providers 只要是数组（含空数组）就以它为准，不再猜
   * - 没有 providers 字段（老配置 / 后端还没升级）就从 model 合成一个档案
   */
  function normalizeState(src) {
    const s = src && typeof src === 'object' ? src : {};
    const legacy = s.model && typeof s.model === 'object' ? s.model : {};
    const providers = Array.isArray(s.providers)
      ? normalizeProviders(s.providers)
      : [legacyProfile(legacy)].filter(Boolean);
    const rawActive = s.activeModel && typeof s.activeModel === 'object' ? s.activeModel : null;
    const activeModel = rawActive
      ? { providerId: text(rawActive.providerId, 80), modelId: text(rawActive.modelId, 200) }
      : {
          providerId: providers.length ? providers[0].id : '',
          modelId: text(legacy.modelId, 200).trim(),
        };
    const scalars = {
      temperature: num(legacy.temperature, SCALARS.temperature, 0, 2),
      maxTokens: Math.round(num(legacy.maxTokens, SCALARS.maxTokens, 256, 64000)),
      thinkingLevel: THINKING_LEVELS.includes(legacy.thinkingLevel) ? legacy.thinkingLevel : SCALARS.thinkingLevel,
    };
    return { providers, activeModel, model: { ...scalars, ...derivedModel(providers, activeModel) } };
  }

  /** 启用服务里明确保存过的模型，扁平成一列（输入框只需要这一列） */
  function choices(state, opts) {
    const enabledOnly = !opts || opts.enabledOnly !== false;
    const out = [];
    for (const profile of (state && state.providers) || []) {
      if (enabledOnly && !profile.enabled) continue;
      for (const model of profile.models || []) {
        out.push({
          profileId: profile.id,
          profileName: profileLabel(profile),
          providerId: profile.providerId,
          modelId: model.id,
          alias: model.name || '',
        });
      }
    }
    return out;
  }

  /** 当前 activeModel 是否还指向可用模型；不是就退到第一个（先启用服务，再全部） */
  function effectiveActive(state) {
    const current = (state && state.activeModel) || {};
    const all = (state && state.providers) || [];
    const enabled = all.filter((p) => p.enabled !== false);
    const ordered = enabled.length ? enabled : all;
    const hit = ordered.find((p) => p.id === current.providerId && (p.models || []).some((m) => m.id === current.modelId));
    if (hit) return { providerId: hit.id, modelId: current.modelId };
    for (const p of ordered) {
      const m = (p.models || [])[0];
      if (m) return { providerId: p.id, modelId: m.id };
    }
    return { providerId: '', modelId: '' };
  }

  /**
   * 要提交给主进程的模型部分：{ providers, activeModel, model }
   * - providers 里的明文 Key 只写：用户没重新填就整字段不出现，主进程保持已存的钥匙
   * - model 是活动档案派生出来的运行配置 + 三个公用参数，老版本后端也还能直接跑
   */
  function buildModelPayload(src) {
    const state = normalizeState(src);
    const active = effectiveActive(state);
    const providers = state.providers.map((profile) => {
      const entry = {
        id: profile.id,
        name: profile.name,
        providerId: profile.providerId,
        baseUrl: profile.baseUrl,
        apiStyle: profile.apiStyle,
        enabled: !!profile.enabled,
        models: profile.models.map((m) => (m.name ? { id: m.id, name: m.name } : { id: m.id })),
        // 只写不读：本机是否已有钥匙（明文 apiKey 单独处理，留空表示保持不变）
        apiKeySet: !!(profile.apiKeySet || profile.apiKey),
      };
      if (profile.apiKey) entry.apiKey = profile.apiKey;
      return entry;
    });
    const model = {
      temperature: state.model.temperature,
      maxTokens: state.model.maxTokens,
      thinkingLevel: state.model.thinkingLevel,
      ...derivedModel(state.providers, active),
    };
    const activeProfile = state.providers.find((p) => p.id === active.providerId);
    if (activeProfile && activeProfile.apiKey) model.apiKey = activeProfile.apiKey;
    return {
      providers,
      activeModel: { providerId: active.providerId, modelId: active.modelId },
      model,
    };
  }

  window.MW_MODEL_PROFILES = {
    PRESETS,
    PRESET_IDS,
    API_STYLES,
    THINKING_LEVELS,
    SCALARS,
    LEGACY_ID,
    presetOf,
    presetLabel,
    profileLabel,
    newId,
    normalizeProfile,
    normalizeProviders,
    normalizeState,
    derivedModel,
    choices,
    effectiveActive,
    buildModelPayload,
  };
})();
