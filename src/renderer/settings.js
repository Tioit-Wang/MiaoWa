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

  const SECTIONS = ['appearance', 'language', 'model', 'network', 'about'];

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

  const PROVIDERS = [
    { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', modelId: 'deepseek-chat' },
    { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-4o-mini' },
    { id: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com', modelId: 'claude-sonnet-4-5' },
    { id: 'custom', label: '自定义 / Custom', baseUrl: '', modelId: '' },
  ];

  const DEFAULTS = {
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
      apiKeySet: false,
    },
    network: { mode: 'system', proxyUrl: '' },
  };

  const clone = (v) => JSON.parse(JSON.stringify(v));
  const merge = (base, patch) => {
    const out = clone(base);
    for (const k of Object.keys(patch || {})) {
      const pv = patch[k];
      if (pv && typeof pv === 'object' && !Array.isArray(pv) && out[k] && typeof out[k] === 'object') {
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
  let testState = { model: null, proxy: null };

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

  function sectionModel(s) {
    const m = s.model;
    const providerOpts = PROVIDERS.map(
      (p) =>
        '<option value="' + p.id + '"' + (m.providerId === p.id ? ' selected' : '') + '>' + esc(p.label) + '</option>'
    ).join('');

    const keyHint = m.apiKeySet && !m.apiKey
      ? '<span class="st-pill muted">' + esc(T('settings.model.apiKeySet')) + '</span>'
      : m.apiKeySet || m.apiKey
        ? '<span class="st-pill ok">' + esc(T('settings.model.apiKeySet')) + '</span>'
        : '<span class="st-pill muted">' + esc(T('settings.model.apiKeyMissing')) + '</span>';

    return (
      '<h3 class="st-section-title">' + esc(T('settings.model.title')) + '</h3>' +
      '<p class="st-section-desc">' + esc(T('settings.model.desc')) + '</p>' +
      row(
        T('settings.model.provider'),
        '<select class="st-select" data-field="model.providerId">' + providerOpts + '</select>',
        esc(T('settings.model.providerHint'))
      ) +
      row(
        T('settings.model.baseUrl'),
        '<input class="st-input" type="text" spellcheck="false" data-field="model.baseUrl" value="' + esc(m.baseUrl) + '">',
        esc(T('settings.model.baseUrlHint'))
      ) +
      row(
        T('settings.model.apiKey'),
        '<div class="st-input-row">' +
          '<input class="st-input" type="' + (keyVisible ? 'text' : 'password') + '" spellcheck="false" autocomplete="off" ' +
            'data-field="model.apiKey" placeholder="sk-…" value="' + esc(m.apiKey) + '">' +
          '<button type="button" class="st-btn sm" data-act="toggle-key">' +
            esc(keyVisible ? T('settings.model.hideKey') : T('settings.model.showKey')) + '</button>' +
        '</div>' + keyHint,
        esc(T('settings.model.apiKeyHint'))
      ) +
      row(
        T('settings.model.modelId'),
        '<input class="st-input" type="text" spellcheck="false" data-field="model.modelId" value="' + esc(m.modelId) + '">',
        esc(T('settings.model.modelIdHint'))
      ) +
      row(
        T('settings.model.temperature'),
        '<div class="st-range-row"><input class="st-range" type="range" min="0" max="2" step="0.1" data-range="model.temperature" value="' +
          m.temperature + '"><span class="st-range-val">' + Number(m.temperature).toFixed(1) + '</span></div>',
        ''
      ) +
      row(
        T('settings.model.maxTokens'),
        '<div class="st-range-row"><input class="st-range" type="range" min="256" max="16384" step="256" data-range="model.maxTokens" value="' +
          m.maxTokens + '"><span class="st-range-val">' + m.maxTokens + '</span></div>',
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
          m.thinkingLevel
        ),
        ''
      ) +
      row(
        '',
        '<div class="st-input-row" style="align-items:center;gap:10px">' +
          '<button type="button" class="st-btn" data-act="test-model">' + esc(T('settings.model.test')) + '</button>' +
          '<span id="st-test-model"></span>' +
        '</div>',
        ''
      )
    );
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
    about: () => sectionAbout(),
  };

  /** 供引导弹窗复用单个分区 */
  function renderSection(section, rootEl, settings, onChange) {
    const render = RENDERERS[section];
    if (!rootEl || !render) return;
    rootEl.innerHTML = render(settings);
    // 让引导弹窗里的控件也走同一套事件
    bindPane(rootEl, {
      getDraft: () => settings,
      patch: (p) => {
        Object.assign(settings, p);
        if (p.model) settings.model = { ...settings.model, ...p.model };
        if (p.network) settings.network = { ...settings.network, ...p.network };
        onChange && onChange(settings);
      },
      rerender: () => renderSection(section, rootEl, settings, onChange),
    });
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
    pane.innerHTML = RENDERERS[active](draft);
    bindPane(pane, { getDraft: () => draft, patch: (p) => patchDraft(p), rerender: rerenderPane });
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

        // 换服务商时自动填预设的 baseUrl / modelId
        if (name === 'model.providerId') {
          const preset = PROVIDERS.find((x) => x.id === value);
          const cur = getDraft().model;
          const curPreset = PROVIDERS.find((x) => x.id === cur.providerId);
          if (preset) {
            p.model = {
              providerId: value,
              // 只有当前值还是旧预设的默认值时才覆盖，避免抹掉用户手填的
              baseUrl: !cur.baseUrl || cur.baseUrl === curPreset?.baseUrl ? preset.baseUrl : cur.baseUrl,
              modelId: !cur.modelId || cur.modelId === curPreset?.modelId ? preset.modelId : cur.modelId,
            };
          }
        }
        if (name === 'network.mode') {
          // 切到手动代理才启用输入框
          setTimeout(rerender, 0);
        }
        const applyNow = name === 'locale';
        if (name === 'locale') p.locale = value;
        patch(p);
        if (applyNow) applySettings(getDraft());
        rerender();
      });
    });

    pane.querySelectorAll('[data-field]').forEach((el) => {
      const handler = () => {
        const name = el.getAttribute('data-field');
        const p = {};
        setPath(p, name, el.value);
        patch(p);
        // 手动代理模式下，地址变了要刷新「当前生效」
        if (name === 'network.proxyUrl') {
          const help = el.closest('.st-row')?.querySelector('.st-help span');
          if (help) help.textContent = T('settings.network.effective') + '：' + resolveProxyLabel(getDraft().network);
        }
      };
      el.addEventListener('input', handler);
      el.addEventListener('change', handler);
    });

    pane.querySelectorAll('[data-range]').forEach((el) => {
      el.addEventListener('input', () => {
        const name = el.getAttribute('data-range');
        const raw = el.value;
        const value = name === 'lineHeight' || name.includes('temperature') ? Number(raw) : Number(raw);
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
        patchDraft({ theme: btn.getAttribute('data-theme-pick') }, { applyNow: true });
        rerender();
      });
    });

    pane.querySelectorAll('[data-accent-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        patchDraft({ accent: btn.getAttribute('data-accent-pick') }, { applyNow: true });
        rerender();
      });
    });

    pane.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.getAttribute('data-act');
        if (act === 'toggle-key') {
          keyVisible = !keyVisible;
          rerender();
        } else if (act === 'test-model') {
          runModelTest();
        } else if (act === 'test-proxy') {
          runProxyTest();
        } else if (act === 'open-data-dir') {
          api?.openDataDir?.();
        }
      });
    });
  }

  function pill(host, ok, text) {
    if (!host) return;
    host.className = 'st-pill ' + (ok ? 'ok' : 'err');
    host.textContent = text;
  }

  async function runModelTest() {
    const host = HQ('#st-test-model');
    if (host) {
      host.className = 'st-pill muted';
      host.textContent = T('common.testing');
    }
    try {
      const r = await api.ai.test(draft);
      if (r && r.ok) pill(host, true, T('settings.model.testOk') + ' · ' + (r.model || ''));
      else pill(host, false, T('settings.model.testFail') + ' · ' + ((r && r.error) || '未知错误'));
    } catch (err) {
      pill(host, false, T('settings.model.testFail') + ' · ' + (err.message || err));
    }
  }

  async function runProxyTest() {
    const host = HQ('#st-test-proxy');
    if (host) {
      host.className = 'st-pill muted';
      host.textContent = T('common.testing');
    }
    try {
      const r = await api.ai.testProxy(draft);
      if (r && r.ok) pill(host, true, T('settings.network.testOk') + ' · ' + (r.proxy || ''));
      else pill(host, false, T('settings.network.testFail') + ' · ' + ((r && r.error) || '未知错误'));
    } catch (err) {
      pill(host, false, T('settings.network.testFail') + ' · ' + (err.message || err));
    }
  }

  /* ---------------- 打开 / 关闭 ---------------- */

  function selectSection(name) {
    active = SECTIONS.includes(name) ? name : 'appearance';
    $$('#st-nav button').forEach((b) => b.setAttribute('aria-current', b.getAttribute('data-sec') === active ? 'true' : 'false'));
    rerenderPane();
  }

  async function loadSaved() {
    if (!api || !api.settings) return clone(DEFAULTS);
    try {
      const s = await api.settings.get();
      return merge(DEFAULTS, s || {});
    } catch {
      return clone(DEFAULTS);
    }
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

  async function save() {
    const payload = clone(draft);
    // apiKey 只有用户真填了才提交，留空表示保持不变
    if (!payload.model.apiKey) delete payload.model.apiKey;
    try {
      const saved = await api.settings.set(payload);
      SAVED = merge(DEFAULTS, saved || payload);
      draft = clone(SAVED);
      applySettings(SAVED);
      window.MW_APPLY_SETTINGS?.(clone(SAVED));
      teardown();
      if (window.MW_TOAST) window.MW_TOAST(T('settings.saved'));
    } catch (err) {
      if (window.MW_TOAST) window.MW_TOAST('保存失败：' + (err.message || err));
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
      SAVED = merge(DEFAULTS, s || {});
      draft = clone(SAVED);
    },
    onChange(fn) {
      if (typeof fn === 'function') changeListeners.push(fn);
    },
    patchDraft: (p) => patchDraft(p),
    DEFAULTS,
    PROVIDERS,
  };

  window.MW_SETTINGS = MW;
})();
