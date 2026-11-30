/* ============================================================
   妙蛙写作 · 设置面板
   模态窗 + 五个分区。所有改动先落在 draft 上，点保存才落盘。
   主题与语言即时预览，取消则回滚。
   ============================================================ */
(function () {
  'use strict';

  const T = (k, v) => (window.MW_I18N ? window.MW_I18N.t(k, v) : k);
  const api = window.miaowa;
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const HQ = (s, r) => (r || document)?.querySelector(s);

  const esc = (s) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const SECTIONS = ['appearance', 'language', 'model', 'network', 'extensions', 'about'];

  const THEMES = [
    { id: 'light', labelKey: 'settings.appearance.themeLight', paper: '#ffffff', ink: '#1d1d1f' },
    { id: 'sepia', labelKey: 'settings.appearance.themeSepia', paper: '#f7f3ea', ink: '#4a443b' },
    { id: 'dark', labelKey: 'settings.appearance.themeDark', paper: '#17181a', ink: '#d8d9db' },
    { id: 'system', labelKey: 'settings.appearance.themeSystem', paper: 'linear-gradient(110deg,#ffffff 0 50%,#17181a 50% 100%)', ink: '#8b8f93' },
  ];

  const ACCENTS = [
    { id: 'cinnabar', color: '#c4472e', labelKey: 'settings.appearance.accentCinnabar' },
    { id: 'ink', color: '#2f4a63', labelKey: 'settings.appearance.accentInk' },
    { id: 'moss', color: '#3f5a44', labelKey: 'settings.appearance.accentMoss' },
  ];

  /** 多服务模型档案的纯函数：形状、派生规则、保存载荷都在 model-profiles-ui.js */
  const MP = window.MW_MODEL_PROFILES;
  if (!MP) {
    // 脚本顺序：i18n.js → model-profiles-ui.js → settings.js
    console.error('[settings] 缺少 model-profiles-ui.js，多服务模型设置不可用');
    return;
  }
  const PROVIDERS = MP.PRESETS;
  /** 线协议：顺序即 UI 顺序 */
  const API_STYLES = MP.API_STYLES;
  const THINKING_LEVELS = MP.THINKING_LEVELS;

  /** 出厂默认：一个 DeepSeek 服务，一个已保存的模型 */
  const DEFAULT_PROFILE_ID = 'default-deepseek';
  const DEFAULT_PROVIDERS = [
    {
      id: DEFAULT_PROFILE_ID,
      name: '',
      providerId: 'deepseek',
      baseUrl: 'https://api.deepseek.com',
      apiStyle: 'openai-completions',
      enabled: true,
      models: [{ id: 'deepseek-chat' }],
      apiKeySet: false,
      apiKey: '',
    },
  ];

  const DEFAULTS = {
    onboardingDone: false,
    theme: 'light',
    accent: 'cinnabar',
    fontSize: 17,
    lineHeight: 1.9,
    locale: 'zh-CN',
    skills: [],
    mcpServers: {},
    providers: DEFAULT_PROVIDERS,
    activeModel: { providerId: DEFAULT_PROFILE_ID, modelId: 'deepseek-chat' },
    model: {
      providerId: 'deepseek',
      apiStyle: 'openai-completions',
      baseUrl: 'https://api.deepseek.com',
      apiKey: '',
      modelId: 'deepseek-chat',
      temperature: 0.7,
      maxTokens: 4096,
      thinkingLevel: 'off',
      apiKeySet: false,
    },
    network: { mode: 'system', proxyUrl: '' },
  };

  const clone = (v) => JSON.parse(JSON.stringify(v));
  /** 顶层字段浅合并；对象字段默认再深一层。skills / mcpServers 整体替换（删条目要生效）。 */
  const REPLACE_KEYS = new Set(['skills', 'mcpServers']);
  const merge = (base, patch) => {
    const out = clone(base);
    for (const k of Object.keys(patch || {})) {
      const pv = patch[k];
      if (REPLACE_KEYS.has(k)) {
        if (pv !== undefined) out[k] = clone(pv);
      } else if (pv && typeof pv === 'object' && !Array.isArray(pv) && out[k] && typeof out[k] === 'object') {
        out[k] = { ...out[k], ...pv };
      } else if (pv !== undefined) {
        out[k] = pv;
      }
    }
    return out;
  };

  let SAVED = clone(DEFAULTS);
  let draft = clone(DEFAULTS);
  let active = 'appearance';
  let backdrop = null;
  let dialogEl = null;
  let opener = null;
  let keyVisible = false;
  const changeListeners = [];

  /** 每个分区记住自己的滚动位置，切页回来不跳顶 */
  const paneScroll = Object.create(null);
  /** 当前挂着的草稿宿主（设置面板 / 引导弹窗都用同一个发现逻辑） */
  let host = null;
  /** 扩展分区的原始文本：解析失败时不能丢用户输入，也不能拿脏值覆盖 draft */
  let extText = { skills: '', mcp: '' };
  let extError = { skills: '', mcp: '' };

  /* ---------------- 主题 / 语言应用 ---------------- */

  function resolveTheme(theme) {
    if (theme !== 'system') return theme;
    try {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  }

  /** 真正把设置落到 DOM 上。app.js 也会在 boot 时调一次。 */
  function applySettings(s) {
    const root = document.documentElement;
    const theme = resolveTheme(s.theme);
    root.setAttribute('data-theme', theme);
    root.setAttribute('data-theme-choice', s.theme);
    root.setAttribute('data-accent', s.accent);
    root.style.setProperty('--doc-font-size', s.fontSize + 'px');
    root.style.setProperty('--doc-line-height', String(s.lineHeight));
    if (window.MW_I18N) {
      window.MW_I18N.setLocale(s.locale);
      window.MW_I18N.apply(document);
    }
  }

  function resolveProxyLabel(net) {
    if (net.mode === 'none') return T('settings.network.direct');
    if (net.mode === 'manual') return net.proxyUrl || T('settings.network.direct');
    return T('settings.network.modeSystem');
  }

  /* ---------------- 分区渲染 ---------------- */

  function row(label, controlHtml, helpHtml) {
    return (
      '<div class="st-row">' +
      '<div class="st-row-label">' + esc(label) + '</div>' +
      '<div class="st-row-ctl">' + controlHtml + (helpHtml ? '<div class="st-help">' + helpHtml + '</div>' : '') + '</div>' +
      '</div>'
    );
  }

  function seg(name, options, value) {
    return (
      '<div class="st-seg" data-seg="' + esc(name) + '">' +
      options
        .map(
          (o) =>
            '<button type="button" data-value="' + esc(o.value) + '" aria-pressed="' +
            (o.value === value ? 'true' : 'false') + '">' + esc(o.label) + '</button>'
        )
        .join('') +
      '</div>'
    );
  }

  function sectionAppearance(s) {
    const themeCards = THEMES.map(
      (t) =>
        '<button type="button" class="st-theme-card" data-theme-pick="' + t.id + '" aria-pressed="' +
        (s.theme === t.id ? 'true' : 'false') + '">' +
        '<span class="st-theme-swatch" style="background:' + t.paper + ';color:' + t.ink + '"><i></i><i></i><i></i></span>' +
        '<span class="st-theme-name">' + esc(T(t.labelKey)) + '</span>' +
        '</button>'
    ).join('');

    const dots = ACCENTS.map(
      (a) =>
        '<button type="button" class="st-dot" data-accent-pick="' + a.id + '" title="' + esc(T(a.labelKey)) +
        '" aria-pressed="' + (s.accent === a.id ? 'true' : 'false') + '" style="background:' + a.color + '"></button>'
    ).join('');

    return (
      '<h3 class="st-section-title">' + esc(T('settings.appearance.title')) + '</h3>' +
      '<p class="st-section-desc">' + esc(T('settings.appearance.desc')) + '</p>' +
      row(T('settings.appearance.theme'), '<div class="st-themes">' + themeCards + '</div>', esc(T('settings.appearance.themeHint'))) +
      row(T('settings.appearance.accent'), '<div class="st-dots">' + dots + '</div>', esc(T('settings.appearance.accentHint'))) +
      row(
        T('settings.appearance.fontSize'),
        '<div class="st-range-row"><input class="st-range" type="range" min="14" max="22" step="1" data-range="fontSize" value="' +
          s.fontSize + '"><span class="st-range-val">' + s.fontSize + 'px</span></div>',
        esc(T('settings.appearance.fontSizeHint'))
      ) +
      row(
        T('settings.appearance.lineHeight'),
        '<div class="st-range-row"><input class="st-range" type="range" min="1.6" max="2.2" step="0.05" data-range="lineHeight" value="' +
          s.lineHeight + '"><span class="st-range-val">' + Number(s.lineHeight).toFixed(2) + '</span></div>',
        ''
      )
    );
  }

  function sectionLanguage(s) {
    const options = (window.MW_I18N ? window.MW_I18N.locales : [{ id: 'zh-CN', label: '简体中文' }, { id: 'en', label: 'English' }]).map(
      (l) => ({ value: l.id, label: l.label })
    );
    return (
      '<h3 class="st-section-title">' + esc(T('settings.language.title')) + '</h3>' +
      '<p class="st-section-desc">' + esc(T('settings.language.desc')) + '</p>' +
      row(T('settings.language.uiLabel'), seg('locale', options, s.locale), '')
    );
  }

  /* ============================================================
     多服务 / 多模型
     providers = [{ id, name, providerId, baseUrl, apiStyle, enabled,
                    models: [{id, name?}], apiKeySet, apiKey(仅写) }]
     activeModel = { providerId: 档案 id, modelId: wire id }
     model       = 活动档案派生出来的运行配置（temperature/maxTokens/thinkingLevel 公用）
     ============================================================ */

  const profileById = (state, id) => ((state && state.providers) || []).find((p) => p.id === id) || null;

  /**
   * 设置快照 → 面板内部形状。
   * 主进程已经真正持久化 providers / activeModel，所以数组以服务端为准：
   * 服务端回空数组就是「用户删光了」，绝不拿默认值或旧数据把它复活。
   * 只有完全没有 providers 字段（更老的数据 / 其它入口传进来的半张设置）才从 model 合成一个档案。
   */
  function hydrate(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const merged = merge(DEFAULTS, src);
    const state = MP.normalizeState(src);
    // 名字留空时回退成预设名，输入框选模的分组标题因此不会是空串
    merged.providers = state.providers.map((p) => ({ ...p, name: p.name || MP.presetLabel(p.providerId) }));
    // 服务端给了 providers 数组就以它 + activeModel 为准；没这个字段才用合成结果
    merged.activeModel = Array.isArray(src.providers)
      ? resolveActive({ providers: merged.providers, activeModel: src.activeModel || {} })
      : { ...state.activeModel };
    // 主进程按服务回 apiKeySet；model 上那份是活动模型的，同步过来做兜底
    if (src.model && src.model.apiKeySet) {
      const hit = merged.providers.find((p) => p.id === merged.activeModel.providerId);
      if (hit) hit.apiKeySet = true;
    }
    merged.model = { ...merged.model, ...MP.derivedModel(merged.providers, merged.activeModel) };
    return merged;
  }

  /**
   * 活动模型还能用就保持，否则退到第一个可用模型。
   * 优先在启用的服务里挑；一个都没启用时才退回全部服务，避免界面变成「无模型」。
   */
  function resolveActive(state) {
    const cur = (state && state.activeModel) || {};
    const all = (state && state.providers) || [];
    const enabled = all.filter((p) => p.enabled !== false);
    const ordered = enabled.length ? enabled : all;
    const hit = ordered.find((p) => p.id === cur.providerId && (p.models || []).some((m) => m.id === cur.modelId));
    if (hit) return { providerId: hit.id, modelId: cur.modelId };
    for (const p of ordered) {
      const m = (p.models || [])[0];
      if (m) return { providerId: p.id, modelId: m.id };
    }
    return { providerId: '', modelId: '' };
  }

  function applyPatch(patch) {
    if (host) host.patch(patch);
    else patchDraft(patch);
  }

  function rerenderCurrent() {
    if (host && typeof host.rerender === 'function') host.rerender();
    else rerenderPane();
  }

  /** 所有服务 / 模型改动都走这里：克隆 → 改 → 重算 activeModel 与派生 model */
  function commitProviders(mutator) {
    const cur = currentDraft();
    const providers = ((cur && cur.providers) || []).map((p) => ({
      ...p,
      models: (p.models || []).map((m) => ({ ...m })),
    }));
    mutator(providers);
    const activeModel = resolveActive({ providers, activeModel: cur.activeModel });
    const model = { ...MP.derivedModel(providers, activeModel) };
    applyPatch({ providers, activeModel, model });
    return { providers, activeModel };
  }

  /* ---------------- 每服务一份发现状态 ---------------- */
  const discoverAll = Object.create(null);
  const DISCOVER_DEBOUNCE_MS = 600;

  function discoverState(profileId) {
    let st = discoverAll[profileId];
    if (!st) {
      st = discoverAll[profileId] = {
        gen: 0,
        sig: '',
        timer: null,
        loading: false,
        source: 'idle', // idle | pending | loading | ok | error
        error: '',
        cached: false,
        models: [],
      };
    }
    return st;
  }

  function resetDiscover(profileId) {
    if (profileId) {
      const st = discoverState(profileId);
      st.gen += 1;
      clearTimeout(st.timer);
      st.sig = '';
      st.timer = null;
      st.loading = false;
      st.source = 'idle';
      st.error = '';
      st.cached = false;
      st.models = [];
      return;
    }
    Object.keys(discoverAll).forEach((id) => resetDiscover(id));
  }

  /** 影响模型列表结果的三件事：地址、线协议、Key */
  function discoverSignature(p) {
    return JSON.stringify([p.providerId, p.baseUrl, p.apiStyle, p.apiKey, p.apiKeySet]);
  }

  function discoverStatusText(st) {
    if (st.loading) return T('settings.model.discoverLoading');
    if (st.source === 'error') return T('settings.model.discoverFail', { error: st.error || '—' });
    if (st.source === 'ok') {
      const key = st.cached ? 'settings.model.discoverCached' : 'settings.model.discoverOk';
      return T(key, { count: st.models.length });
    }
    if (st.source === 'pending') return T('settings.model.discoverPending');
    return T('settings.model.discoverIdle');
  }

  function discoverStatusClass(st) {
    if (st.source === 'error') return 'st-pill err';
    if (st.loading) return 'st-pill muted';
    if (st.source === 'ok') return 'st-pill ok';
    return 'st-pill muted';
  }

  /** 拉一次某个服务的模型列表（给主进程传 profileId + 预设类型 + 地址 + 协议 + 明文 Key） */
  async function runDiscover(profileId, opts = {}) {
    const cur = currentDraft();
    const profile = profileById(cur, profileId);
    if (!profile) return;
    const st = discoverState(profileId);
    const gen = ++st.gen;
    st.sig = discoverSignature(profile);
    st.error = '';
    st.cached = false;
    st.models = [];

    if (!profile.baseUrl) {
      st.loading = false;
      st.source = 'idle';
      renderDiscoverInto(profileId);
      return;
    }
    if (!api?.ai?.listModels) {
      st.loading = false;
      st.source = 'error';
      st.error = '主进程未提供模型列表接口';
      renderDiscoverInto(profileId);
      return;
    }

    st.loading = true;
    if (!opts.silent) st.source = 'loading';
    renderDiscoverInto(profileId);

    try {
      const r = await api.ai.listModels(
        {
          model: {
            profileId: profile.id,
            providerId: profile.providerId,
            baseUrl: profile.baseUrl,
            apiStyle: profile.apiStyle,
            modelId: (profile.models[0] && profile.models[0].id) || '',
            apiKey: profile.apiKey || '',
          },
          network: cur.network,
        },
        { force: !!opts.force }
      );
      if (gen !== st.gen) return; // 过期结果，丢掉
      if (r && r.ok) {
        st.models = Array.isArray(r.models) ? r.models : [];
        st.source = 'ok';
        st.cached = !!r.cached;
        st.error = '';
      } else {
        st.models = [];
        st.source = 'error';
        st.error = (r && r.error) || '未知错误';
      }
    } catch (err) {
      if (gen !== st.gen) return;
      st.models = [];
      st.source = 'error';
      st.error = err?.message || String(err);
    } finally {
      if (gen === st.gen) {
        st.loading = false;
        renderDiscoverInto(profileId);
      }
    }
  }

  /** 地址 / Key / 协议变动后防抖自动发现 */
  function scheduleDiscover(profileId) {
    const p = profileById(currentDraft(), profileId);
    if (!p) return;
    const st = discoverState(profileId);
    // 同一份配置已经拉过（成功或失败）就不再自动重试，避免每次重画都打服务商
    if (sig === st.sig && st.source !== 'idle' && !st.timer) return;
    clearTimeout(st.timer);
    st.gen += 1;
    st.sig = sig;
    st.source = p.baseUrl ? 'pending' : 'idle';
    st.models = [];
    st.error = '';
    st.loading = false;
    renderDiscoverInto(profileId);
    if (!p.baseUrl) return;
    st.timer = setTimeout(() => {
      st.timer = null;
      runDiscover(profileId, {});
    }, DISCOVER_DEBOUNCE_MS);
  }

  /* ---------------- 服务 / 模型：动作 ---------------- */

  function addProfile() {
    const id = MP.newId();
    const preset = MP.presetOf('custom');
    commitProviders((list) => {
      list.push({
        id,
        name: '',
        providerId: 'custom',
        baseUrl: '',
        apiStyle: preset.api,
        enabled: true,
        models: [],
        apiKeySet: false,
        apiKey: '',
      });
    });
    rerenderCurrent();
    setTimeout(() => HQ('[data-field="provider.name"][data-profile-id="' + id + '"]')?.focus(), 20);
  }

  function removeProfile(profileId) {
    resetDiscover(profileId);
    delete discoverAll[profileId];
    commitProviders((list) => {
      const at = list.findIndex((p) => p.id === profileId);
      if (at >= 0) list.splice(at, 1);
    });
    rerenderCurrent();
  }

  function toggleProfile(profileId, enabled) {
    commitProviders((list) => {
      const p = list.find((x) => x.id === profileId);
      if (p) p.enabled = !!enabled;
    });
    if (!enabled) resetDiscover(profileId);
    rerenderCurrent();
  }

  function setApiStyle(profileId, value) {
    if (!API_STYLES.includes(value)) return;
    commitProviders((list) => {
      const p = list.find((x) => x.id === profileId);
      if (p) p.apiStyle = value;
    });
    resetDiscover(profileId);
    rerenderCurrent();
    scheduleDiscover(profileId);
  }

  /** 显式把某个模型设为默认活动模型；服务被停用时顺手启用（否则它进不了输入框） */
  function setActive(profileId, modelId) {
    const profile = profileById(currentDraft(), profileId);
    if (!profile || !(profile.models || []).some((m) => m.id === modelId)) return;
    if (profile.enabled === false) {
      commitProviders((list) => {
        const p = list.find((x) => x.id === profileId);
        if (p) p.enabled = true;
      });
    }
    const now = currentDraft();
    const activeModel = { providerId: profileId, modelId };
    applyPatch({ activeModel, model: { ...(now.model || {}), ...MP.derivedModel(now.providers || [], activeModel) } });
    rerenderCurrent();
  }

  /** 发现列表里勾选 / 取消：写入或移出该服务明确保存的模型 */
  function toggleSavedModel(profileId, modelId) {
    const id = String(modelId || '').trim();
    if (!id) return;
    commitProviders((list) => {
      const p = list.find((x) => x.id === profileId);
      if (!p) return;
      const at = p.models.findIndex((m) => m.id === id);
      if (at >= 0) p.models.splice(at, 1);
      else p.models.push({ id });
    });
    rerenderCurrent();
  }

  /** 手动填模型 ID（发现列表拉不到时的兜底） */
  function addManualModel(profileId) {
    const input = HQ('[data-manual-for="' + profileId + '"]');
    const id = String((input && input.value) || '').trim();
    if (!id) return;
    commitProviders((list) => {
      const p = list.find((x) => x.id === profileId);
      if (!p) return;
      if (!p.models.some((m) => m.id === id)) p.models.push({ id });
    });
    rerenderCurrent();
  }

  function removeModel(profileId, modelId) {
    commitProviders((list) => {
      const p = list.find((x) => x.id === profileId);
      if (!p) return;
      const at = p.models.findIndex((m) => m.id === modelId);
      if (at >= 0) p.models.splice(at, 1);
    });
    rerenderCurrent();
  }

  /** 别名只改显示名，wire id 保持不变 */
  function setAlias(profileId, modelId, alias) {
    const value = String(alias || '').trim();
    commitProviders((list) => {
      const p = list.find((x) => x.id === profileId);
      const m = p && p.models.find((x) => x.id === modelId);
      if (!m) return;
      if (value) m.name = value.slice(0, 120);
      else delete m.name;
    });
  }

  /** 服务卡片里的文本 / 下拉字段 */
  function onProfileField(el, field) {
    const profileId = el.getAttribute('data-profile-id');
    const value = el.value;
    if (field === 'providerId') {
      const preset = MP.presetOf(value);
      commitProviders((list) => {
        const p = list.find((x) => x.id === profileId);
        if (!p) return;
        p.providerId = preset.id;
        p.apiStyle = preset.api;
        if (!p.baseUrl && preset.baseUrl) p.baseUrl = preset.baseUrl;
      });
      resetDiscover(profileId);
      rerenderCurrent();
      scheduleDiscover(profileId);
      return;
    }
    commitProviders((list) => {
      const p = list.find((x) => x.id === profileId);
      if (!p) return;
      if (field === 'name') p.name = String(value || '').slice(0, 120);
      else if (field === 'baseUrl') p.baseUrl = String(value || '').slice(0, 500);
      else if (field === 'apiKey') p.apiKey = String(value || '');
    });
    if (field === 'name') {
      // 名字进下拉与输入框标签，其它地方重画一次就够
      const select = HQ('#st-active-model');
      const cur = currentDraft();
      if (select) select.innerHTML = activeOptionsHtml(cur, resolveActive(cur));
    }
    if (field === 'baseUrl' || field === 'apiKey') scheduleDiscover(profileId);
  }

  /* ---------------- 分区：模型 ---------------- */

  function apiStyleLabel(style) {
    if (style === 'openai-responses') return T('settings.model.apiStyleResponses');
    if (style === 'anthropic-messages') return T('settings.model.apiStyleAnthropic');
    return T('settings.model.apiStyleCompletions');
  }

  function sectionModel(s) {
    const state = { providers: s.providers || [], activeModel: s.activeModel || {} };
    const active = resolveActive(state);
    const cards = state.providers.length
      ? state.providers.map((p) => profileCardHtml(p, active)).join('')
      : '<div class="st-svc-empty">' + esc(T('settings.model.noServices')) + '</div>';
    const scalars = s.model || {};
    const temperature = Number(scalars.temperature ?? 0.7);
    const maxTokens = Number(scalars.maxTokens ?? 4096);
    const activeProfile = profileById(state, active.providerId);

    return (
      '<h3 class="st-section-title">' + esc(T('settings.model.title')) + '</h3>' +
      '<p class="st-section-desc">' + esc(T('settings.model.desc')) + '</p>' +
      '<div class="st-svc-head">' +
        '<span class="st-help">' + esc(T('settings.model.servicesHint')) + '</span>' +
        '<button type="button" class="st-btn sm" data-act="add-profile">+ ' + esc(T('settings.model.addService')) + '</button>' +
      '</div>' +
      '<div class="st-svc-list" id="st-svc-list">' + cards + '</div>' +
      row(
        T('settings.model.activeModel'),
        '<select class="st-select" id="st-active-model">' + activeOptionsHtml(state, active) + '</select>',
        esc(T('settings.model.activeModelHint'))
      ) +
      row(
        T('settings.model.temperature'),
        '<div class="st-range-row"><input class="st-range" type="range" min="0" max="2" step="0.1" data-range="model.temperature" value="' +
          temperature + '"><span class="st-range-val">' + temperature.toFixed(1) + '</span></div>',
        esc(T('settings.model.scalarsHint'))
      ) +
      row(
        T('settings.model.maxTokens'),
        '<div class="st-range-row"><input class="st-range" type="range" min="256" max="16384" step="256" data-range="model.maxTokens" value="' +
          maxTokens + '"><span class="st-range-val">' + maxTokens + '</span></div>',
        ''
      ) +
      row(
        T('settings.model.thinkingLevel'),
        seg(
          'model.thinkingLevel',
          [
            { value: 'off', label: T('settings.model.thinkingOff') },
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
          ],
          scalars.thinkingLevel || 'off'
        ),
        ''
      ) +
      row(
        '',
        '<div class="st-input-row" style="align-items:center;gap:10px">' +
          '<button type="button" class="st-btn" data-act="test-active-model"' + (activeProfile ? '' : ' disabled') + '>' +
            esc(T('settings.model.testActive')) + '</button>' +
          '<span id="st-test-model" class="st-pill muted"' + (activeProfile ? ' hidden' : '') + '>' +
            esc(activeProfile ? '' : T('settings.model.noActive')) + '</span>' +
        '</div>',
        ''
      )
    );
  }

  /** 默认活动模型下拉：按服务分组，别名优先显示，相同 wire id 靠服务名区分 */
  function activeOptionsHtml(state, active) {
    const value = active.providerId + '::' + active.modelId;
    const groups = ((state && state.providers) || [])
      .map((p) => {
        const models = p.models || [];
        if (!models.length) return '';
        const off = p.enabled === false;
        const label = MP.profileLabel(p) + (off ? ' · ' + T('settings.model.disabled') : '');
        return (
          '<optgroup label="' + esc(label) + '">' +
          models
            .map((m) => {
              const v = p.id + '::' + m.id;
              const text = m.name ? m.name + ' · ' + m.id : m.id;
              return '<option value="' + esc(v) + '"' + (v === value ? ' selected' : '') + '>' + esc(text) + '</option>';
            })
            .join('') +
          '</optgroup>'
        );
      })
      .join('');
    return groups || '<option value="">' + esc(T('settings.model.noModels')) + '</option>';
  }

  function profileCardHtml(p, active) {
    const presetOpts = PROVIDERS.map(
      (x) =>
        '<option value="' + esc(x.id) + '"' + (p.providerId === x.id ? ' selected' : '') + '>' + esc(x.label) + '</option>'
    ).join('');
    const styleBtns = API_STYLES.map(
      (v) =>
        '<button type="button" class="st-api' + (p.apiStyle === v ? ' is-on' : '') + '" data-act="set-api-style" data-profile-id="' +
        esc(p.id) + '" data-value="' + esc(v) + '" aria-pressed="' + (p.apiStyle === v ? 'true' : 'false') + '">' +
        esc(apiStyleLabel(v)) + '</button>'
    ).join('');
    const hasKey = p.apiKeySet || p.apiKey;
    const disc = discoverState(p.id);

    return (
      '<section class="st-svc' + (p.enabled === false ? ' is-off' : '') + '" data-profile="' + esc(p.id) + '">' +
        '<header class="st-svc-top">' +
          '<label class="st-svc-enable"><input type="checkbox" data-act="toggle-profile" data-profile-id="' + esc(p.id) + '"' +
            (p.enabled === false ? '' : ' checked') + '><span>' + esc(T('settings.model.enabled')) + '</span></label>' +
          '<input class="st-input st-svc-title" type="text" spellcheck="false" autocomplete="off" ' +
            'data-field="provider.name" data-profile-id="' + esc(p.id) + '" value="' + esc(p.name || '') + '" ' +
            'placeholder="' + esc(MP.presetLabel(p.providerId)) + '" title="' + esc(T('settings.model.serviceName')) + '">' +
          '<select class="st-select st-svc-preset" data-field="provider.providerId" data-profile-id="' + esc(p.id) + '">' +
            presetOpts + '</select>' +
          '<span class="' + (hasKey ? 'st-pill ok' : 'st-pill muted') + '" id="st-key-' + esc(p.id) + '">' +
            esc(hasKey ? T('settings.model.apiKeySet') : T('settings.model.apiKeyMissing')) + '</span>' +
          '<button type="button" class="st-btn sm" data-act="test-model" data-profile-id="' + esc(p.id) + '">' +
            esc(T('settings.model.test')) + '</button>' +
          '<button type="button" class="st-btn sm ghost" data-act="remove-profile" data-profile-id="' + esc(p.id) + '">' +
            esc(T('settings.model.removeService')) + '</button>' +
        '</header>' +
        '<div class="st-svc-grid">' +
          '<label class="st-svc-field"><span>' + esc(T('settings.model.baseUrl')) + '</span>' +
            '<input class="st-input" type="text" spellcheck="false" autocomplete="off" data-field="provider.baseUrl" ' +
              'data-profile-id="' + esc(p.id) + '" value="' + esc(p.baseUrl || '') + '" placeholder="https://…"></label>' +
          '<div class="st-svc-field"><span>' + esc(T('settings.model.apiKey')) + '</span>' +
            '<div class="st-input-row">' +
              '<input class="st-input" type="' + (keyVisible ? 'text' : 'password') + '" spellcheck="false" autocomplete="off" ' +
                'data-field="provider.apiKey" data-profile-id="' + esc(p.id) + '" placeholder="sk-…" value="' +
                esc(p.apiKey || '') + '">' +
              '<button type="button" class="st-btn sm" data-act="toggle-key">' +
                esc(keyVisible ? T('settings.model.hideKey') : T('settings.model.showKey')) + '</button>' +
            '</div></div>' +
          '<div class="st-svc-field"><span>' + esc(T('settings.model.apiStyle')) + '</span>' +
            '<div class="st-api-group">' + styleBtns + '</div></div>' +
        '</div>' +
        '<div class="st-svc-models">' +
          '<div class="st-model-bar">' +
            '<span id="st-disc-status-' + esc(p.id) + '" class="' + discoverStatusClass(disc) + '">' +
              esc(discoverStatusText(disc)) + '</span>' +
            '<button type="button" class="st-btn sm" data-act="refresh-models" data-profile-id="' + esc(p.id) + '"' +
              (disc.loading ? ' disabled' : '') + '>' + esc(T('settings.model.refresh')) + '</button>' +
          '</div>' +
          '<div class="st-model-list" id="st-disc-list-' + esc(p.id) + '">' + discoveryListHtml(p) + '</div>' +
          '<div class="st-picked" id="st-picked-' + esc(p.id) + '">' + pickedListHtml(p, active) + '</div>' +
          '<div class="st-manual">' +
            '<input class="st-input" type="text" spellcheck="false" autocomplete="off" data-manual-for="' + esc(p.id) + '" ' +
              'placeholder="' + esc(T('settings.model.manualPlaceholder')) + '">' +
            '<button type="button" class="st-btn sm" data-act="add-manual" data-profile-id="' + esc(p.id) + '">' +
              esc(T('settings.model.addManual')) + '</button>' +
            '<span id="st-test-model-' + esc(p.id) + '" class="st-pill muted" hidden></span>' +
          '</div>' +
        '</div>' +
      '</section>'
    );
  }

  /** 发现列表：点一下=勾选保存，再点=取消；元信息（CTX / OUT / 推理）照旧展示 */
  function discoveryListHtml(p) {
    const disc = discoverState(p.id);
    const saved = new Set((p.models || []).map((m) => m.id));
    const parts = [];
    for (const row of disc.models) {
      const id = row.modelId;
      if (!id) continue;
      const on = saved.has(id);
      const bits = [];
      if (row.contextWindow) {
        bits.push('CTX ' + Number(row.contextWindow).toLocaleString() + ' · ' + (row.contextWindowSource || 'provider'));
      }
      if (row.maxTokens) {
        bits.push('OUT ' + Number(row.maxTokens).toLocaleString() + ' · ' + (row.maxTokensSource || 'provider'));
      }
      if (row.reasoning) bits.push(T('settings.model.reasoning'));
      parts.push(
        '<button type="button" class="st-model-row' + (on ? ' is-active' : '') + '" role="checkbox" aria-checked="' +
          (on ? 'true' : 'false') + '" data-disc-toggle data-profile-id="' + esc(p.id) + '" data-model-id="' + esc(id) + '">' +
          '<span class="st-model-check">' + (on ? '✓' : '') + '</span>' +
          '<span class="st-model-name">' + esc(row.displayName || id) +
            (row.displayName && row.displayName !== id ? '<i class="st-model-id">' + esc(id) + '</i>' : '') +
          '</span>' +
          (bits.length ? '<span class="st-model-meta">' + esc(bits.join(' · ')) + '</span>' : '') +
        '</button>'
      );
    }
    if (!parts.length) {
      const text = disc.loading
        ? T('settings.model.discoverLoading')
        : T('settings.model.discoverIdle');
      parts.push('<div class="st-model-empty">' + esc(text) + '</div>');
    }
    return parts.join('');
  }

  /** 已保存模型：别名、设为默认、移除 */
  function pickedListHtml(p, active) {
    const models = p.models || [];
    if (!models.length) return '<div class="st-model-empty">' + esc(T('settings.model.noModels')) + '</div>';
    return models
      .map((m) => {
        const isActive = active.providerId === p.id && active.modelId === m.id;
        return (
          '<div class="st-picked-row' + (isActive ? ' is-active' : '') + '" data-picked-model data-profile-id="' +
            esc(p.id) + '" data-model-id="' + esc(m.id) + '">' +
            '<span class="st-picked-main"><b>' + esc(m.name || m.id) + '</b>' +
              (m.name ? '<i class="st-model-id">' + esc(m.id) + '</i>' : '') + '</span>' +
            '<input class="st-input st-picked-alias" type="text" spellcheck="false" autocomplete="off" ' +
              'placeholder="' + esc(T('settings.model.aliasPlaceholder')) + '" value="' + esc(m.name || '') + '" ' +
              'data-alias data-profile-id="' + esc(p.id) + '" data-model-id="' + esc(m.id) + '">' +
            '<button type="button" class="st-btn sm' + (isActive ? ' primary' : '') + '" data-act="activate-model" ' +
              'data-profile-id="' + esc(p.id) + '" data-model-id="' + esc(m.id) + '" aria-pressed="' +
              (isActive ? 'true' : 'false') + '">' +
              esc(isActive ? T('settings.model.isActive') : T('settings.model.setActive')) + '</button>' +
            '<button type="button" class="st-btn sm ghost" data-act="remove-model" data-profile-id="' + esc(p.id) +
              '" data-model-id="' + esc(m.id) + '" title="' + esc(T('settings.model.removeModel')) + '">✕</button>' +
          '</div>'
        );
      })
      .join('');
  }

  /** 只重画某个服务的状态行 / 发现列表，不重画输入框（否则焦点与光标会丢） */
  function renderDiscoverInto(profileId) {
    const cur = currentDraft();
    const p = profileById(cur, profileId);
    const st = discoverState(profileId);
    const statusEl = HQ('#st-disc-status-' + profileId);
    if (statusEl) {
      statusEl.className = discoverStatusClass(st);
      statusEl.textContent = discoverStatusText(st);
    }
    const listEl = HQ('#st-disc-list-' + profileId);
    if (listEl && p) listEl.innerHTML = discoveryListHtml(p);
    const refreshBtn = HQ('[data-act="refresh-models"][data-profile-id="' + profileId + '"]');
    if (refreshBtn) refreshBtn.disabled = !!st.loading;
  }

  /** 模型分区事件：发现列表勾选、别名输入走委托，重画后仍然有效 */
  function bindModelSection(pane) {
    if (!pane) return;
    if (!pane.dataset.modelBound) {
      pane.dataset.modelBound = '1';
      pane.addEventListener('click', (e) => {
        const disc = e.target.closest('[data-disc-toggle]');
        if (!disc) return;
        e.preventDefault();
        toggleSavedModel(disc.getAttribute('data-profile-id'), disc.getAttribute('data-model-id'));
      });
      pane.addEventListener('change', (e) => {
        const el = e.target;
        if (!el || el.id !== 'st-active-model') return;
        const raw = String(el.value || '');
        const at = raw.indexOf('::');
        if (at <= 0) return;
        setActive(raw.slice(0, at), raw.slice(at + 2));
      });
      pane.addEventListener('input', (e) => {
        const alias = e.target.closest('[data-alias]');
        if (!alias) return;
        const profileId = alias.getAttribute('data-profile-id');
        const modelId = alias.getAttribute('data-model-id');
        setAlias(profileId, modelId, alias.value);
        const cur = currentDraft();
        const select = HQ('#st-active-model');
        if (select) select.innerHTML = activeOptionsHtml(cur, resolveActive(cur));
        const main = alias.closest('.st-picked-row')?.querySelector('.st-picked-main b');
        if (main) main.textContent = String(alias.value || '').trim() || modelId;
      });
    }
    // 进入分区时把已有地址的服务各拉一次（命中 10 分钟缓存，不打服务商）
    ((currentDraft() && currentDraft().providers) || []).forEach((p) => {
      if (p.enabled !== false && p.baseUrl) scheduleDiscover(p.id);
    });
  }

  function sectionNetwork(s) {
    const n = s.network;
    return (
      '<h3 class="st-section-title">' + esc(T('settings.network.title')) + '</h3>' +
      '<p class="st-section-desc">' + esc(T('settings.network.desc')) + '</p>' +
      row(
        T('settings.network.mode'),
        seg(
          'network.mode',
          [
            { value: 'system', label: T('settings.network.modeSystem') },
            { value: 'none', label: T('settings.network.modeNone') },
            { value: 'manual', label: T('settings.network.modeManual') },
          ],
          n.mode
        ),
        esc(T('settings.network.modeHint'))
      ) +
      row(
        T('settings.network.proxyUrl'),
        '<input class="st-input" type="text" spellcheck="false" data-field="network.proxyUrl" placeholder="' +
          esc(T('settings.network.proxyUrlPlaceholder')) + '" value="' + esc(n.proxyUrl) + '"' +
          (n.mode === 'manual' ? '' : ' disabled') + '>',
        ''
      ) +
      row(
        '',
        '<div class="st-input-row" style="align-items:center;gap:10px">' +
          '<button type="button" class="st-btn" data-act="test-proxy">' + esc(T('settings.network.test')) + '</button>' +
          '<span id="st-test-proxy"></span>' +
        '</div>',
        '<span>' + esc(T('settings.network.effective')) + '：' + esc(resolveProxyLabel(n)) + '</span>'
      )
    );
  }

  /* ---------------- 分区：扩展（技能 / MCP） ---------------- */

  const ABS_PATH = /^(?:[a-zA-Z]:[\\/]|\\\\[^\\/]|\/)/;

  function skillsToText(list) {
    return (Array.isArray(list) ? list : []).join('\n');
  }

  /** @returns {{ok:true, value:string[]}|{ok:false, error:string}} */
  function parseSkills(text) {
    const value = [];
    const lines = String(text || '').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const raw = lines[i].trim();
      if (!raw) continue;
      if (!ABS_PATH.test(raw)) {
        return { ok: false, error: T('settings.extensions.skillsInvalid', { line: i + 1, value: raw }) };
      }
      // Windows 路径大小写不敏感，去重时统一一下
      if (!value.some((v) => v.toLowerCase() === raw.toLowerCase())) value.push(raw);
    }
    return { ok: true, value };
  }

  function serversToText(obj) {
    if (!obj || typeof obj !== 'object') return '';
    return Object.keys(obj).length ? JSON.stringify(obj, null, 2) : '';
  }

  /** @returns {{ok:true, value:Record<string,unknown>}|{ok:false, error:string}} */
  function parseServers(text) {
    const raw = String(text || '').trim();
    if (!raw) return { ok: true, value: {} };
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return { ok: false, error: T('settings.extensions.mcpInvalid', { error: err.message || String(err) }) };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: T('settings.extensions.mcpNotObject') };
    }
    return { ok: true, value: parsed };
  }

  function serverSummary(obj) {
    const names = Object.keys(obj || {});
    const off = names.filter((n) => obj[n] && obj[n].enabled === false).length;
    return { total: names.length, off };
  }

  function serverChips(obj) {
    const names = Object.keys(obj || {});
    if (!names.length) return '<span class="st-pill muted">' + esc(T('settings.extensions.disabled')) + '</span>';
    return names
      .map((name) => {
        const entry = obj[name] || {};
        const off = entry.enabled === false;
        const kind = typeof entry.command === 'string' ? 'stdio' : typeof entry.url === 'string' ? 'http' : '?';
        return (
          '<span class="st-chip' + (off ? ' is-off' : '') + '">' +
            esc(name) + '<i>' + esc(kind) + '</i>' +
          '</span>'
        );
      })
      .join('');
  }

  function sectionExtensions(s) {
    const skillsText = extError.skills ? extText.skills : skillsToText(s.skills);
    const mcpText = extError.mcp ? extText.mcp : serversToText(s.mcpServers);
    const sum = serverSummary(s.mcpServers);
    const skillCount = (Array.isArray(s.skills) ? s.skills : []).length;

    return (
      '<h3 class="st-section-title">' + esc(T('settings.extensions.title')) + '</h3>' +
      '<p class="st-section-desc">' + esc(T('settings.extensions.desc')) + '</p>' +
      row(
        T('settings.extensions.skills'),
        '<textarea class="st-input st-textarea" rows="4" spellcheck="false" data-ext="skills" ' +
          'placeholder="' + esc(T('settings.extensions.skillsPlaceholder')) + '">' + esc(skillsText) + '</textarea>' +
        '<div id="st-ext-skills-error" class="st-help err">' + esc(extError.skills) + '</div>',
        esc(T('settings.extensions.skillsHint'))
      ) +
      row(
        T('settings.extensions.mcp'),
        '<div class="st-ext-bar">' +
          '<span class="st-chip-row" id="st-ext-servers">' + serverChips(s.mcpServers) + '</span>' +
          '<span class="st-pill muted" id="st-ext-summary">' +
            esc(T('settings.extensions.summary', { skills: skillCount, servers: sum.total })) +
          '</span>' +
        '</div>' +
        '<textarea class="st-input st-textarea mono" rows="8" spellcheck="false" data-ext="mcp" ' +
          'placeholder="' + esc(T('settings.extensions.mcpPlaceholder')) + '">' + esc(mcpText) + '</textarea>' +
        '<div id="st-ext-mcp-error" class="st-help err">' + esc(extError.mcp) + '</div>',
        esc(T('settings.extensions.mcpHint')) + '<br>' + esc(T('settings.extensions.mcpEnvHint'))
      ) +
      row('', '<span class="st-help">' + esc(T('settings.extensions.saveHint')) + '</span>', '')
    );
  }

  /** 扩展分区的文本框：每次按键先解析，合法才写进 draft，非法只提示不回写 */
  function bindExtensions(pane, ctx) {
    const { getDraft, patch } = ctx;
    pane.querySelectorAll('[data-ext]').forEach((el) => {
      const kind = el.getAttribute('data-ext');
      const errEl = HQ(kind === 'skills' ? '#st-ext-skills-error' : '#st-ext-mcp-error', pane);
      const apply = () => {
        const text = el.value;
        extText[kind] = text;
        const parsed = kind === 'skills' ? parseSkills(text) : parseServers(text);
        if (parsed.ok) {
          extError[kind] = '';
          if (errEl) errEl.textContent = '';
          patch(kind === 'skills' ? { skills: parsed.value } : { mcpServers: parsed.value });
          if (kind === 'mcp') {
            const chips = HQ('#st-ext-servers', pane);
            if (chips) chips.innerHTML = serverChips(parsed.value);
            const summary = HQ('#st-ext-summary', pane);
            if (summary) {
              const skills = (getDraft().skills || []).length;
              summary.textContent = T('settings.extensions.summary', {
                skills,
                servers: Object.keys(parsed.value).length,
              });
            }
          }
        } else {
          extError[kind] = parsed.error;
          if (errEl) errEl.textContent = parsed.error;
        }
      };
      el.addEventListener('input', apply);
      el.addEventListener('change', apply);
    });
  }

  /** 保存前挡一下：扩展配置有错就别落盘，否则用户以为存上了 */
  function extensionError() {
    if (extError.skills) return extError.skills;
    if (extError.mcp) return extError.mcp;
    const skills = parseSkills(skillsToText(draft.skills));
    if (!skills.ok) return skills.error;
    const servers = parseServers(serversToText(draft.mcpServers));
    if (!servers.ok) return servers.error;
    return '';
  }

  function sectionAbout() {
    return (
      '<h3 class="st-section-title">' + esc(T('settings.about.title')) + '</h3>' +
      '<p class="st-section-desc">' + esc(T('app.tagline')) + '</p>' +
      '<dl class="st-kv" id="st-about-kv">' +
        '<dt>' + esc(T('settings.about.version')) + '</dt><dd id="st-ab-version">—</dd>' +
        '<dt>' + esc(T('settings.about.electron')) + '</dt><dd id="st-ab-electron">—</dd>' +
        '<dt>' + esc(T('settings.about.chrome')) + '</dt><dd id="st-ab-chrome">—</dd>' +
        '<dt>' + esc(T('settings.about.node')) + '</dt><dd id="st-ab-node">—</dd>' +
        '<dt>' + esc(T('settings.about.dataDir')) + '</dt><dd id="st-ab-datadir">—</dd>' +
        '<dt>' + esc(T('settings.about.repo')) + '</dt><dd id="st-ab-repo">—</dd>' +
        '<dt>' + esc(T('settings.about.license')) + '</dt><dd>MIT</dd>' +
      '</dl>' +
      '<div style="margin-top:16px"><button type="button" class="st-btn" data-act="open-data-dir">' +
        esc(T('settings.about.openDataDir')) + '</button></div>'
    );
  }

  const RENDERERS = {
    appearance: sectionAppearance,
    language: sectionLanguage,
    model: sectionModel,
    network: sectionNetwork,
    extensions: sectionExtensions,
    about: () => sectionAbout(),
  };

  /** 供引导弹窗复用单个分区 */
  function renderSection(section, rootEl, settings, onChange) {
    const render = RENDERERS[section];
    if (!rootEl || !render) return;
    rootEl.innerHTML = render(settings);
    // 让引导弹窗里的控件也走同一套事件
    const ctx = {
      getDraft: () => settings,
      patch: (p) => {
        Object.assign(settings, merge(settings, p));
        onChange && onChange(settings);
      },
      rerender: () => renderSection(section, rootEl, settings, onChange),
    };
    host = ctx;
    bindPane(rootEl, ctx);
    if (section === 'extensions') bindExtensions(rootEl, ctx);
    if (section === 'model') bindModelSection(rootEl);
  }

  /* ---------------- 草稿变更 ---------------- */

  function setPath(obj, path, value) {
    const parts = path.split('.');
    let node = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      node = node[parts[i]] = node[parts[i]] || {};
    }
    node[parts[parts.length - 1]] = value;
  }

  function patchDraft(patch, opts) {
    draft = merge(draft, patch);
    if (opts && opts.applyNow) applySettings(draft);
    changeListeners.forEach((fn) => {
      try {
        fn(clone(draft));
      } catch {
        /* ignore */
      }
    });
  }

  function rerenderPane() {
    const pane = HQ('#st-pane');
    if (!pane) return;
    // 切走之前记住当前分区的滚动位置，回来时还原
    if (pane.dataset.section) paneScroll[pane.dataset.section] = pane.scrollTop;
    pane.dataset.section = active;
    pane.innerHTML = RENDERERS[active](draft);
    const ctx = { getDraft: () => draft, patch: (p) => patchDraft(p), rerender: rerenderPane };
    host = ctx;
    bindPane(pane, ctx);
    if (active === 'extensions') bindExtensions(pane, ctx);
    if (active === 'model') bindModelSection(pane);
    const remembered = paneScroll[active] || 0;
    pane.scrollTop = remembered;
    if (active === 'about') fillAbout();
  }

  async function fillAbout() {
    if (!api || !api.info) return;
    try {
      const info = await api.info();
      const set = (id, v) => {
        const el = HQ('#' + id);
        if (el) el.textContent = v ?? '—';
      };
      set('st-ab-version', info.version);
      set('st-ab-electron', info.electron);
      set('st-ab-chrome', info.chrome);
      set('st-ab-node', info.node);
      set('st-ab-datadir', info.dataDir);
      const repo = HQ('#st-ab-repo');
      if (repo) repo.innerHTML = '<code>' + esc(info.github || 'https://github.com/Tioit-Wang/MiaoWa') + '</code>';
    } catch {
      /* 拿不到就显示 — */
    }
  }

  /* ---------------- 控件事件 ---------------- */

  function bindPane(pane, ctx) {
    const { getDraft, patch, rerender } = ctx;

    pane.querySelectorAll('[data-seg]').forEach((group) => {
      group.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-value]');
        if (!btn) return;
        const name = group.getAttribute('data-seg');
        const value = btn.getAttribute('data-value');
        const p = {};
        setPath(p, name, value);
        patch(p);
        if (name === 'locale') applySettings(getDraft());
        // 观察者的其它写入走主进程往返，价格低、行为可预期
        rerender();
      });
    });

    pane.querySelectorAll('[data-field]').forEach((el) => {
      const name = el.getAttribute('data-field');
      const handler = () => {
        // 服务卡片字段：provider.name / provider.baseUrl / provider.apiKey / provider.providerId
        if (name.startsWith('provider.')) {
          onProfileField(el, name.slice('provider.'.length));
          return;
        }
        const p = {};
        setPath(p, name, el.value);
        patch(p);
        // 手动代理模式下，地址变了要刷新「当前生效」
        if (name === 'network.proxyUrl') {
          const help = el.closest('.st-row')?.querySelector('.st-help span');
          if (help) help.textContent = T('settings.network.effective') + '：' + resolveProxyLabel(getDraft().network);
        }
      };
      el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', handler);
    });

    pane.querySelectorAll('[data-range]').forEach((el) => {
      el.addEventListener('input', () => {
        const name = el.getAttribute('data-range');
        const value = Number(el.value);
        const p = {};
        setPath(p, name, value);
        patch(p);
        const val = el.parentElement.querySelector('.st-range-val');
        if (val) {
          val.textContent =
            name === 'lineHeight' ? Number(value).toFixed(2) : name.includes('temperature') ? Number(value).toFixed(1) : value + 'px';
        }
        if (name === 'fontSize' || name === 'lineHeight') applySettings(getDraft());
      });
    });

    pane.querySelectorAll('[data-theme-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        patch({ theme: btn.getAttribute('data-theme-pick') });
        applySettings(getDraft());
        rerender();
      });
    });

    pane.querySelectorAll('[data-accent-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        patch({ accent: btn.getAttribute('data-accent-pick') });
        applySettings(getDraft());
        rerender();
      });
    });

    pane.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.getAttribute('data-act');
        const profileId = btn.getAttribute('data-profile-id');
        if (act === 'toggle-key') {
          keyVisible = !keyVisible;
          rerender();
        } else if (act === 'add-profile') {
          addProfile();
        } else if (act === 'remove-profile') {
          removeProfile(profileId);
        } else if (act === 'set-api-style') {
          setApiStyle(profileId, btn.getAttribute('data-value'));
        } else if (act === 'refresh-models') {
          runDiscover(profileId, { force: true });
        } else if (act === 'add-manual') {
          addManualModel(profileId);
        } else if (act === 'activate-model') {
          setActive(profileId, btn.getAttribute('data-model-id'));
        } else if (act === 'remove-model') {
          removeModel(profileId, btn.getAttribute('data-model-id'));
        } else if (act === 'test-model') {
          runModelTest(profileId);
        } else if (act === 'test-active-model') {
          runModelTest('');
        } else if (act === 'test-proxy') {
          runProxyTest();
        } else if (act === 'open-data-dir') {
          api?.openDataDir?.();
        }
      });
    });

    // 启停服务的复选框不进 [data-act] 按钮流
    pane.querySelectorAll('input[data-act="toggle-profile"]').forEach((box) => {
      box.addEventListener('change', () => toggleProfile(box.getAttribute('data-profile-id'), box.checked));
    });
  }

  /** 不重画整块时，手动同步分段控件的选中态 */
  function refreshSegState(pane, name, value) {
    pane.querySelectorAll('[data-seg="' + name + '"] button').forEach((b) => {
      b.setAttribute('aria-pressed', b.getAttribute('data-value') === value ? 'true' : 'false');
    });
  }

  /** 当前真正在编辑的草稿（设置面板用 draft，引导弹窗用它自己的 working） */
  function currentDraft() {
    if (host) {
      try {
        const d = host.getDraft();
        if (d && typeof d === 'object') return d;
      } catch {
        /* 宿主没了就用本地 draft */
      }
    }
    return draft;
  }

  function pill(hostEl, ok, text) {
    if (!hostEl) return;
    hostEl.className = 'st-pill ' + (ok ? 'ok' : 'err');
    hostEl.textContent = text;
  }

  /** 探活：profileId 为空时测「默认活动模型」，否则测该服务卡片上的模型 */
  async function runModelTest(profileId) {
    const cur = currentDraft();
    const active = resolveActive(cur);
    const targetId = profileId || active.providerId;
    const target = profileById(cur, targetId);
    const statusEl = profileId
      ? HQ('#st-test-model-' + profileId)
      : HQ('#st-test-model');
    if (statusEl) {
      statusEl.hidden = false;
      statusEl.className = 'st-pill muted';
      statusEl.textContent = T('common.testing');
    }
    if (!target) {
      pill(statusEl, false, T('settings.model.noActive'));
      return;
    }
    // 草稿里带上这个服务的地址 / 协议 / 模型和用户刚填的 Key（明文只写不读）
    const model = {
      profileId: target.id,
      providerId: target.providerId,
      baseUrl: target.baseUrl,
      apiStyle: target.apiStyle,
      modelId: profileId
        ? (target.models[0] && target.models[0].id) || ''
        : active.modelId,
      apiKey: target.apiKey || '',
    };
    try {
      const r = await api.ai.test({ model, network: cur.network });
      if (r && r.ok) pill(statusEl, true, T('settings.model.testOk') + ' · ' + (r.model || ''));
      else pill(statusEl, false, T('settings.model.testFail') + ' · ' + ((r && r.error) || '未知错误'));
    } catch (err) {
      pill(statusEl, false, T('settings.model.testFail') + ' · ' + (err.message || err));
    }
  }

  async function runProxyTest() {
    const hostEl = HQ('#st-test-proxy') || HQ('#ob-test-proxy');
    if (hostEl) {
      hostEl.className = 'st-pill muted';
      hostEl.textContent = T('common.testing');
    }
    try {
      const r = await api.ai.testProxy(currentDraft());
      if (r && r.ok) pill(hostEl, true, T('settings.network.testOk') + ' · ' + (r.proxy || ''));
      else pill(hostEl, false, T('settings.network.testFail') + ' · ' + ((r && r.error) || '未知错误'));
    } catch (err) {
      pill(hostEl, false, T('settings.network.testFail') + ' · ' + (err.message || err));
    }
  }

  /* ---------------- 打开 / 关闭 ---------------- */

  function selectSection(name) {
    active = SECTIONS.includes(name) ? name : 'appearance';
    $$('#st-nav button').forEach((b) => b.setAttribute('aria-current', b.getAttribute('data-sec') === active ? 'true' : 'false'));
    rerenderPane();
  }

  async function loadSaved() {
    let raw = null;
    if (api && api.settings) {
      try {
        raw = await api.settings.get();
      } catch {
        raw = null;
      }
    }
    return hydrate(raw || {});
  }

  async function open(tab) {
    if (dialogEl) {
      selectSection(tab || active);
      return;
    }
    opener = document.activeElement;
    SAVED = await loadSaved();
    draft = clone(SAVED);
    keyVisible = false;
    active = SECTIONS.includes(tab) ? tab : 'appearance';
    // 每次打开都是一次新的编辑会话：发现状态与扩展文本都重置
    resetDiscover();
    extText = { skills: '', mcp: '' };
    extError = { skills: '', mcp: '' };
    Object.keys(paneScroll).forEach((k) => delete paneScroll[k]);

    backdrop = document.createElement('div');
    backdrop.className = 'st-backdrop';
    backdrop.setAttribute('role', 'presentation');
    backdrop.innerHTML =
      '<div class="st-dialog" role="dialog" aria-modal="true" aria-labelledby="st-title">' +
        '<div class="st-head">' +
          '<h2 id="st-title">' + esc(T('settings.title')) + '</h2>' +
          '<span class="st-sub">' + esc(T('settings.subtitle')) + '</span>' +
          '<button type="button" class="st-close" data-act="close" aria-label="' + esc(T('common.close')) + '">' +
            '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4">' +
            '<path d="M2.6 2.6l6.8 6.8M9.4 2.6l-6.8 6.8"/></svg>' +
          '</button>' +
        '</div>' +
        '<div class="st-body">' +
          '<div class="st-nav" id="st-nav" role="tablist">' +
            SECTIONS.map(
              (s) =>
                '<button type="button" role="tab" data-sec="' + s + '" aria-current="' +
                (s === active ? 'true' : 'false') + '">' + esc(T('settings.nav.' + s)) + '</button>'
            ).join('') +
          '</div>' +
          '<div class="st-pane" id="st-pane"></div>' +
        '</div>' +
        '<div class="st-foot">' +
          '<span class="st-hint">' + esc(T('settings.saveHint')) + '</span>' +
          '<button type="button" class="st-btn" data-act="cancel">' + esc(T('settings.cancel')) + '</button>' +
          '<button type="button" class="st-btn primary" data-act="save">' + esc(T('settings.save')) + '</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(backdrop);
    dialogEl = HQ('.st-dialog', backdrop);

    HQ('#st-nav', backdrop).addEventListener('click', (e) => {
      const b = e.target.closest('button[data-sec]');
      if (b) selectSection(b.getAttribute('data-sec'));
    });

    backdrop.addEventListener('mousedown', (e) => {
      if (e.target === backdrop) cancel();
    });
    backdrop.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.getAttribute('data-act');
      if (act === 'close' || act === 'cancel') cancel();
      else if (act === 'save') save();
    });

    // Esc 关闭，并阻止冒泡到 app.js 的全局 Esc
    document.addEventListener('keydown', onKeydown, true);
    rerenderPane();
    setTimeout(() => HQ('#st-pane input, #st-pane button, .st-nav button', backdrop)?.focus(), 30);
  }

  function onKeydown(e) {
    if (!dialogEl) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      cancel();
      return;
    }
    if (e.key === 'Tab') {
      const focusables = $$(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        dialogEl
      ).filter((el) => !el.disabled && el.offsetParent !== null);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      }
    }
  }

  function teardown() {
    document.removeEventListener('keydown', onKeydown, true);
    // 面板没了，任何还在飞的发现请求都要作废
    resetDiscover();
    host = null;
    if (backdrop) backdrop.remove();
    backdrop = null;
    dialogEl = null;
    if (opener && opener.focus) {
      try {
        opener.focus();
      } catch {
        /* ignore */
      }
    }
    opener = null;
  }

  function cancel() {
    // 回滚即时预览
    draft = clone(SAVED);
    applySettings(SAVED);
    teardown();
  }

  /** 保存失败时把原因写回面板底部，别只弹一个转瞬即逝的 toast */
  function setSaveError(msg) {
    const hint = HQ('.st-foot .st-hint');
    if (!hint) return;
    hint.textContent = msg;
    hint.classList.add('err');
    clearTimeout(setSaveError.timer);
    setSaveError.timer = setTimeout(() => {
      hint.textContent = T('settings.saveHint');
      hint.classList.remove('err');
    }, 8000);
  }

  async function save() {
    // 扩展配置有语法错就不要落盘：用户以为存上了比报错更糟
    const extErr = extensionError();
    if (extErr) {
      setSaveError(extErr);
      if (window.MW_TOAST) window.MW_TOAST(extErr);
      if (active !== 'extensions') selectSection('extensions');
      return;
    }
    if (!api?.settings?.set) {
      setSaveError('设置接口不可用');
      return;
    }

    // providers / activeModel / model 一起提交（主进程校验 providers 并回快照）
    const payload = clone(draft);
    const built = MP.buildModelPayload({ ...payload, activeModel: resolveActive(payload) });
    payload.providers = built.providers;
    payload.activeModel = built.activeModel;
    payload.model = built.model;
    // skills / mcpServers 一定是整理过的形状
    payload.skills = parseSkills(skillsToText(payload.skills)).value || [];
    payload.mcpServers = parseServers(serversToText(payload.mcpServers)).value || {};

    const saveBtn = HQ('.st-foot [data-act="save"]');
    if (saveBtn) saveBtn.disabled = true;
    try {
      const saved = await api.settings.set(payload);
      SAVED = hydrate(saved || payload);
      draft = clone(SAVED);
      applySettings(SAVED);
      window.MW_APPLY_SETTINGS?.(clone(SAVED));
      teardown();
      if (window.MW_TOAST) window.MW_TOAST(T('settings.saved'));
    } catch (err) {
      const msg = '保存失败：' + (err?.message || err);
      setSaveError(msg);
      if (window.MW_TOAST) window.MW_TOAST(msg);
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  }

  /* ---------------- 顶部栏入口 ---------------- */

  const GEAR_SVG =
    '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">' +
    '<circle cx="8" cy="8" r="2.1"/>' +
    '<path d="M8 1.9v1.5M8 12.6v1.5M12.3 3.7l-1.06 1.06M4.76 11.24 3.7 12.3M14.1 8h-1.5M3.4 8H1.9M12.3 12.3l-1.06-1.06M4.76 4.76 3.7 3.7"/>' +
    '</svg>';

  function injectButton() {
    if (document.getElementById('btn-settings')) return true;
    const group = HQ('.titlebar .tb-group');
    const anchor = document.getElementById('btn-toggle-nav');
    if (!group) return false;
    const btn = document.createElement('button');
    btn.className = 'tb-btn';
    btn.id = 'btn-settings';
    btn.type = 'button';
    btn.title = T('settings.title') + '（Ctrl+,）';
    btn.innerHTML = GEAR_SVG;
    btn.addEventListener('click', () => open());
    if (anchor && anchor.parentElement === group) group.insertBefore(btn, anchor);
    else group.appendChild(btn);
    return true;
  }

  /** 输入框选模用：启用服务里明确保存过的模型，按服务分组 */
  function choiceGroups(state) {
    const src = state || SAVED;
    const groups = [];
    for (const p of (src && src.providers) || []) {
      if (p.enabled === false) continue;
      const models = (p.models || []).map((m) => ({ modelId: m.id, alias: m.name || '' }));
      if (models.length) groups.push({ profileId: p.id, label: MP.profileLabel(p), providerId: p.providerId, models });
    }
    return groups;
  }

  const MW = {
    mount() {
      if (!injectButton()) {
        document.addEventListener('DOMContentLoaded', injectButton, { once: true });
      }
      document.addEventListener(
        'keydown',
        (e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === ',') {
            e.preventDefault();
            open();
          }
        },
        true
      );
      // 跟随系统主题时，系统切换要重算
      try {
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
          if (draft.theme === 'system' || SAVED.theme === 'system') applySettings(dialogEl ? draft : SAVED);
        });
      } catch {
        /* 老内核 */
      }
    },
    open,
    close: cancel,
    renderSection,
    apply: applySettings,
    getDraft: () => clone(draft),
    getSaved: () => clone(SAVED),
    setSaved(s) {
      SAVED = hydrate(s || {});
      draft = clone(SAVED);
      // 设置整体换了（引导 / 外部保存），扩展文本与发现状态跟着重置
      extText = { skills: '', mcp: '' };
      extError = { skills: '', mcp: '' };
    },
    onChange(fn) {
      if (typeof fn === 'function') changeListeners.push(fn);
    },
    patchDraft: (p) => patchDraft(p),
    DEFAULTS,
    PROVIDERS,
    API_STYLES,
    /** 输入框换模型 / 档位后由 model-picker 调用：主进程已回新快照时直接 setSaved 即可，这两个是兜底 */
    adoptActiveModel(activeModel) {
      if (!activeModel || typeof activeModel !== 'object') return;
      const next = { providerId: String(activeModel.providerId || ''), modelId: String(activeModel.modelId || '') };
      if (!profileById(SAVED, next.providerId)) return;
      SAVED = { ...SAVED, activeModel: next, model: { ...SAVED.model, ...MP.derivedModel(SAVED.providers, next) } };
      draft = clone(SAVED);
    },
    setThinkingLevel(level) {
      if (!THINKING_LEVELS.includes(level)) return;
      SAVED = { ...SAVED, model: { ...SAVED.model, thinkingLevel: level } };
      draft = clone(SAVED);
    },
    /** 输入框选模的数据源：只列启用服务里明确保存过的模型 */
    choiceGroups,
    /** 让模型选择器 / 引导复用同一套发现逻辑 */
    requestModels: (force, profileId) =>
      runDiscover(profileId || resolveActive(currentDraft()).providerId, { force: !!force }),
  };

  window.MW_SETTINGS = MW;
})();
