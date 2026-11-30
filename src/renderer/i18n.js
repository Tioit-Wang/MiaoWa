/* ============================================================
   妙蛙写作 · 国际化
   双语文案。默认简体中文，键缺了回退中文，再回退键名本身。
   ============================================================ */
(function () {
  'use strict';

  const ZH = {
    app: { name: '妙蛙写作', tagline: '本地优先的小说工作台' },

    common: {
      on: '开',
      off: '关',
      auto: '自动',
      yes: '是',
      no: '否',
      close: '关闭',
      done: '完成',
      later: '稍后',
      copy: '复制',
      copied: '已复制',
      testing: '测试中…',
      loading: '载入中…',
    },

    settings: {
      title: '设置',
      subtitle: '偏好保存在本机，不上传。',
      nav: { appearance: '外观', language: '语言', model: '模型', network: '网络', about: '关于' },
      save: '保存',
      cancel: '取消',
      saveHint: '修改后点保存生效',
      saved: '设置已保存',

      appearance: {
        title: '外观',
        desc: '干净的纸面，减少视觉噪音。',
        theme: '主题',
        themeHint: '跟随系统会随操作系统切换明暗。',
        themeLight: '明亮',
        themeSepia: '米黄',
        themeDark: '暗色',
        themeSystem: '跟随系统',
        accent: '强调色',
        accentHint: '界面里唯一的彩色，用来标记选中与动作。',
        accentCinnabar: '朱砂',
        accentInk: '墨蓝',
        accentMoss: '苔绿',
        fontSize: '正文字号',
        fontSizeHint: '只影响正文编辑区。',
        lineHeight: '行距',
      },

      language: {
        title: '语言',
        desc: '界面语言。稿子内容不受影响。',
        uiLabel: '界面语言',
        zhCN: '简体中文',
        en: 'English',
      },

      model: {
        title: '模型',
        desc: 'AI 编辑用这个模型。Key 存在本机，只在请求时使用。',
        provider: '服务商',
        providerHint: '选「自定义」可接入任何 OpenAI 兼容网关。',
        baseUrl: '接口地址',
        baseUrlHint: '一般为 https://… ，以 /v1 结尾的服务商需写全。',
        apiKey: 'API Key',
        apiKeyHint: '存于本机 secrets.json，不会写进稿件，也不发给界面。',
        apiKeySet: '已保存 Key，留空则保持不变',
        apiKeyMissing: '还没填 Key，AI 功能不可用',
        modelId: '模型 ID',
        modelIdHint: '例如 deepseek-chat、gpt-4o-mini。',
        temperature: '发散度',
        maxTokens: '单次上限',
        thinkingLevel: '思考档位',
        thinkingOff: '关',
        test: '测试连接',
        testOk: '连接正常',
        testFail: '连接失败',
        showKey: '显示',
        hideKey: '隐藏',
      },

      network: {
        title: '网络',
        desc: 'AI 请求如何出网。国内网络通常需要代理。',
        mode: '出网方式',
        modeSystem: '跟随系统',
        modeNone: '直连',
        modeManual: '手动代理',
        modeHint:
          '跟随系统会读取操作系统的代理设置；手动代理支持 http:// 与 socks5://。',
        proxyUrl: '代理地址',
        proxyUrlPlaceholder: 'http://127.0.0.1:7890',
        test: '测试代理',
        testOk: '代理可用',
        testFail: '代理不可用',
        effective: '当前生效',
        direct: '直连',
      },

      about: {
        title: '关于',
        version: '版本',
        electron: 'Electron',
        chrome: 'Chromium',
        node: 'Node',
        dataDir: '数据目录',
        openDataDir: '打开数据目录',
        repo: '项目仓库',
        license: 'MIT License',
      },
    },

    onboarding: {
      welcomeTitle: '欢迎使用妙蛙写作',
      welcomeDesc: '三步把工作台调顺手。之后随时可在设置里改。',
      progress: '第 {current} 步 / 共 {total} 步',
      next: '下一步',
      back: '上一步',
      skip: '跳过',
      finish: '开始写作',
      themeTitle: '选一个读起来舒服的纸面',
      themeDesc: '写长篇时，配色比什么都重要。',
      languageTitle: '界面语言',
      languageDesc: '稿子用中文写，界面也可以换英文。',
      modelTitle: '接一个模型',
      modelDesc: '接上模型后，AI 能直接读你的章节、角色与设定，并帮你写进正文。',
      modelSkipHint: '暂时不接也可以。没有模型时，写作与资料管理一切照常。',
    },

    ai: {
      placeholder: '描述你想要的改动，@ 引用设定，/ 使用命令',
      send: '发送',
      stop: '停止',
      thinking: '思考中',
      stopped: '已停止',
      newSession: '新会话',
      noKey: '请先在设置 → 模型里配置 API Key',
      emptyThread: '把章节、角色或设定拖进来，或者直接说要改什么。',
      toolRunning: '运行中',
      toolDone: '完成',
      toolFailed: '失败',
    },
  };

  const EN = {
    app: { name: 'MiaoWa', tagline: 'A local-first writing desk for novels' },

    common: {
      on: 'On',
      off: 'Off',
      auto: 'Auto',
      yes: 'Yes',
      no: 'No',
      close: 'Close',
      done: 'Done',
      later: 'Later',
      copy: 'Copy',
      copied: 'Copied',
      testing: 'Testing…',
      loading: 'Loading…',
    },

    settings: {
      title: 'Settings',
      subtitle: 'Preferences stay on this machine.',
      nav: { appearance: 'Appearance', language: 'Language', model: 'Model', network: 'Network', about: 'About' },
      save: 'Save',
      cancel: 'Cancel',
      saveHint: 'Changes apply after saving',
      saved: 'Settings saved',

      appearance: {
        title: 'Appearance',
        desc: 'A quiet page. Less visual noise.',
        theme: 'Theme',
        themeHint: 'System follows your OS light/dark setting.',
        themeLight: 'Light',
        themeSepia: 'Sepia',
        themeDark: 'Dark',
        themeSystem: 'Follow system',
        accent: 'Accent',
        accentHint: 'The only colour in the interface. Marks selection and actions.',
        accentCinnabar: 'Cinnabar',
        accentInk: 'Ink blue',
        accentMoss: 'Moss',
        fontSize: 'Body size',
        fontSizeHint: 'Affects the editor only.',
        lineHeight: 'Line height',
      },

      language: {
        title: 'Language',
        desc: 'Interface language. Your manuscript is untouched.',
        uiLabel: 'Interface language',
        zhCN: '简体中文',
        en: 'English',
      },

      model: {
        title: 'Model',
        desc: 'The AI editor uses this model. The key stays local and is used per request.',
        provider: 'Provider',
        providerHint: 'Choose Custom to point at any OpenAI-compatible gateway.',
        baseUrl: 'Base URL',
        baseUrlHint: 'Usually https://… — include /v1 when the provider requires it.',
        apiKey: 'API Key',
        apiKeyHint: 'Stored in local secrets.json. Never written into manuscripts nor sent to the UI.',
        apiKeySet: 'A key is saved — leave blank to keep it',
        apiKeyMissing: 'No key yet — AI features are unavailable',
        modelId: 'Model ID',
        modelIdHint: 'For example deepseek-chat or gpt-4o-mini.',
        temperature: 'Temperature',
        maxTokens: 'Max tokens',
        thinkingLevel: 'Thinking',
        thinkingOff: 'Off',
        test: 'Test connection',
        testOk: 'Connected',
        testFail: 'Connection failed',
        showKey: 'Show',
        hideKey: 'Hide',
      },

      network: {
        title: 'Network',
        desc: 'How AI requests leave this machine.',
        mode: 'Outbound',
        modeSystem: 'Follow system',
        modeNone: 'Direct',
        modeManual: 'Manual proxy',
        modeHint: 'Follow system reads the OS proxy. Manual supports http:// and socks5://.',
        proxyUrl: 'Proxy URL',
        proxyUrlPlaceholder: 'http://127.0.0.1:7890',
        test: 'Test proxy',
        testOk: 'Proxy works',
        testFail: 'Proxy failed',
        effective: 'Effective',
        direct: 'Direct',
      },

      about: {
        title: 'About',
        version: 'Version',
        electron: 'Electron',
        chrome: 'Chromium',
        node: 'Node',
        dataDir: 'Data folder',
        openDataDir: 'Open data folder',
        repo: 'Repository',
        license: 'MIT License',
      },
    },

    onboarding: {
      welcomeTitle: 'Welcome to MiaoWa',
      welcomeDesc: 'Three steps to set up your desk. Everything can change later.',
      progress: 'Step {current} of {total}',
      next: 'Next',
      back: 'Back',
      skip: 'Skip',
      finish: 'Start writing',
      themeTitle: 'Pick a page that reads well',
      themeDesc: 'For long-form writing, colour matters more than anything.',
      languageTitle: 'Interface language',
      languageDesc: 'Write in Chinese, or use an English interface.',
      modelTitle: 'Connect a model',
      modelDesc: 'With a model attached, the AI can read your chapters, characters and lore — and write back.',
      modelSkipHint: 'You can skip this. Writing and reference work fine without a model.',
    },

    ai: {
      placeholder: 'Describe the change you want, @ to reference lore, / for commands',
      send: 'Send',
      stop: 'Stop',
      thinking: 'Thinking',
      stopped: 'Stopped',
      newSession: 'New session',
      noKey: 'Configure an API key in Settings → Model first',
      emptyThread: 'Drag a chapter, character or lore entry in, or just say what to change.',
      toolRunning: 'Running',
      toolDone: 'Done',
      toolFailed: 'Failed',
    },
  };

  const DICT = { 'zh-CN': ZH, en: EN };

  function lookup(locale, key) {
    const parts = String(key).split('.');
    let node = DICT[locale];
    for (const p of parts) {
      if (!node || typeof node !== 'object') return undefined;
      node = node[p];
    }
    return typeof node === 'string' ? node : undefined;
  }

  const api = {
    locale: 'zh-CN',
    locales: [
      { id: 'zh-CN', label: '简体中文' },
      { id: 'en', label: 'English' },
    ],
    setLocale(next) {
      api.locale = DICT[next] ? next : 'zh-CN';
      try {
        document.documentElement.setAttribute('lang', api.locale);
      } catch {
        /* ignore */
      }
      return api.locale;
    },
    t(key, vars) {
      let text = lookup(api.locale, key);
      if (text === undefined) text = lookup('zh-CN', key);
      if (text === undefined) return key;
      if (vars && typeof vars === 'object') {
        text = text.replace(/\{(\w+)\}/g, (m, name) => (vars[name] !== undefined ? String(vars[name]) : m));
      }
      return text;
    },
    apply(root) {
      const scope = root || document;
      scope.querySelectorAll('[data-i18n]').forEach((el) => {
        el.textContent = api.t(el.getAttribute('data-i18n'));
      });
      scope.querySelectorAll('[data-i18n-ph]').forEach((el) => {
        el.setAttribute('placeholder', api.t(el.getAttribute('data-i18n-ph')));
      });
      scope.querySelectorAll('[data-i18n-title]').forEach((el) => {
        el.setAttribute('title', api.t(el.getAttribute('data-i18n-title')));
      });
    },
  };

  window.MW_I18N = api;
})();
