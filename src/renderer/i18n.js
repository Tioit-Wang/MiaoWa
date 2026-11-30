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
      nav: { appearance: '外观', language: '语言', model: '模型', network: '网络', extensions: '扩展', about: '关于' },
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
        desc: '可以接多个服务，每个服务挑几款模型；输入框里只列启用服务保存过的模型，切换后下一轮生效。',
        services: '服务',
        servicesHint: '同一个类型可以加多个服务（例如两个自定义网关），用名字区分。',
        addService: '添加服务',
        removeService: '删除',
        serviceName: '服务名',
        enabled: '启用',
        disabled: '已停用',
        activeModel: '默认活动模型',
        activeModelHint: '输入框与 AI 请求默认用这款。停用的服务里的模型会标「已停用」。',
        scalarsHint: '发散度对所有服务生效。',
        testActive: '测试当前模型',
        noActive: '还没有可用的模型',
        noServices: '还没有服务。点「添加服务」接入一个。',
        noModels: '这个服务还没保存任何模型',
        aliasPlaceholder: '别名（可选）',
        setActive: '设为默认',
        isActive: '当前默认',
        removeModel: '移除',
        manualPlaceholder: '手动填模型 ID',
        addManual: '加入',
        discoverPending: '即将拉取模型列表…',
        pickModel: '点一下勾选 / 取消',
        providerHint: '选「自定义」可接入任何 OpenAI 兼容网关。',
        baseUrl: '接口地址',
        baseUrlHint: '一般为 https://… ，以 /v1 结尾的服务商需写全。',
        apiStyle: '线协议',
        apiStyleHint: '决定用哪种协议发请求。网关大多兼容 Chat Completions。',
        apiStyleCompletions: 'Chat Completions',
        apiStyleResponses: 'Responses',
        apiStyleAnthropic: 'Anthropic Messages',
        recent: '最近使用',
        preset: '预设 / 当前',
        reasoning: '推理',
        apiKey: 'API Key',
        apiKeyHint: '存于本机 secrets.json，不会写进稿件，也不发给界面。',
        apiKeySet: '已保存 Key，留空则保持不变',
        apiKeyMissing: '还没填 Key，AI 功能不可用',
        modelId: '模型 ID',
        modelIdHint: '例如 deepseek-chat、gpt-4o-mini。也可以从下面的列表里挑。',
        discovered: '发现的模型',
        discoveredHint: '接口地址 / Key / 线协议改动后会自动重新拉取。',
        refresh: '重新拉取',
        discoverIdle: '点「重新拉取」从服务商读取真实模型列表',
        discoverLoading: '正在拉取模型列表…',
        discoverOk: '已发现 {count} 个模型',
        discoverCached: '已发现 {count} 个模型（缓存）',
        discoverFail: '拉取失败：{error}',
        discoverNeedKey: '先填 API Key 才能拉取模型列表',
        manualHint: '列表拉不到也没关系，直接手填模型 ID 即可。',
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

      extensions: {
        title: '扩展',
        desc: '本地技能与 MCP 服务。保存后对新会话生效。',
        skills: '技能目录',
        skillsHint:
          '这里的绝对路径只是发现目录，一行一个：会扫描其中带 SKILL.md 的技能，但不会因此对全书生效。要真正启用某个技能，到写作台右上角「本书」里勾选。模型只能按已发现的名字调用，拿不到任意文件权限。',
        skillsPlaceholder: 'D:\\写作\\skills 或 /Users/you/skills（绝对路径）',
        skillsEmpty: '还没有技能目录。留空则不给模型任何技能。',
        skillsInvalid: '第 {line} 行不是绝对路径：{value}',
        mcp: 'MCP 服务',
        mcpHint:
          'JSON 对象，键是服务名。stdio 用 command/args，HTTP 用 url/headers，enabled: false 可暂时禁用。只填可信配置，敏感值写成 ${ENV}，不要在这里贴明文密钥。',
        mcpPlaceholder: '{"filesystem": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]}}',
        mcpInvalid: 'MCP 配置不是合法 JSON：{error}',
        mcpNotObject: 'MCP 配置必须是以服务名为键的 JSON 对象',
        mcpEnvHint: '敏感值写 ${ENV}，由主进程从环境变量读取，不会写进设置文件。',
        summary: '{skills} 个技能目录 · {servers} 个 MCP 服务',
        enabled: '启用',
        disabled: '已禁用',
        saveHint: '保存后对新会话生效',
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
      nav: { appearance: 'Appearance', language: 'Language', model: 'Model', network: 'Network', extensions: 'Extensions', about: 'About' },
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
        desc: 'Connect as many services as you like, pick a few models per service. The composer only lists models saved on enabled services; a switch applies on the next turn.',
        services: 'Services',
        servicesHint: 'Add several services of the same kind (for example two custom gateways) and tell them apart by name.',
        addService: 'Add service',
        removeService: 'Delete',
        serviceName: 'Service name',
        enabled: 'Enabled',
        disabled: 'Disabled',
        activeModel: 'Default model',
        activeModelHint: 'Used by the composer and by AI requests. Models on disabled services are marked Disabled.',
        scalarsHint: 'Temperature applies to every service.',
        testActive: 'Test current model',
        noActive: 'No usable model yet',
        noServices: 'No services yet. Click Add service to connect one.',
        noModels: 'No models saved for this service yet',
        aliasPlaceholder: 'Alias (optional)',
        setActive: 'Make default',
        isActive: 'Default',
        removeModel: 'Remove',
        manualPlaceholder: 'Type a model ID',
        addManual: 'Add',
        discoverPending: 'Fetching the model list shortly…',
        pickModel: 'Click to select / deselect',
        providerHint: 'Choose Custom to point at any OpenAI-compatible gateway.',
        baseUrl: 'Base URL',
        baseUrlHint: 'Usually https://… — include /v1 when the provider requires it.',
        apiStyle: 'Wire protocol',
        apiStyleHint: 'Decides which protocol is used. Most gateways speak Chat Completions.',
        apiStyleCompletions: 'Chat Completions',
        apiStyleResponses: 'Responses',
        apiStyleAnthropic: 'Anthropic Messages',
        recent: 'Recent',
        preset: 'Preset / current',
        reasoning: 'reasoning',
        apiKey: 'API Key',
        apiKeyHint: 'Stored in local secrets.json. Never written into manuscripts nor sent to the UI.',
        apiKeySet: 'A key is saved — leave blank to keep it',
        apiKeyMissing: 'No key yet — AI features are unavailable',
        modelId: 'Model ID',
        modelIdHint: 'For example deepseek-chat or gpt-4o-mini. Or pick one from the list below.',
        discovered: 'Discovered models',
        discoveredHint: 'Reloads automatically when the URL, key or protocol changes.',
        refresh: 'Reload',
        discoverIdle: 'Click Reload to read the real model list from the provider',
        discoverLoading: 'Fetching model list…',
        discoverOk: '{count} models discovered',
        discoverCached: '{count} models discovered (cached)',
        discoverFail: 'Failed: {error}',
        discoverNeedKey: 'Fill in an API key first to list models',
        manualHint: 'If the list fails, just type the model ID by hand.',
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

      extensions: {
        title: 'Extensions',
        desc: 'Local skills and MCP servers. Applies to new sessions after saving.',
        skills: 'Skill folders',
        skillsHint:
          'These absolute paths are discovery folders only, one per line: SKILL.md files inside are indexed, which alone enables nothing for the book. To actually enable a skill, open 「本书」at the top right of the writing desk and tick it. The model can only call skills by discovered name and gets no general file access.',
        skillsPlaceholder: 'C:\\writing\\skills or /Users/you/skills (absolute path)',
        skillsEmpty: 'No skill folders yet. Left empty, the model gets no skills.',
        skillsInvalid: 'Line {line} is not an absolute path: {value}',
        mcp: 'MCP servers',
        mcpHint:
          'A JSON object keyed by server name. stdio uses command/args, HTTP uses url/headers, enabled: false disables an entry. Only add configurations you trust; write secrets as ${ENV}, never paste keys here.',
        mcpPlaceholder: '{"filesystem": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]}}',
        mcpInvalid: 'MCP config is not valid JSON: {error}',
        mcpNotObject: 'MCP config must be a JSON object keyed by server name',
        mcpEnvHint: 'Write secrets as ${ENV}. The main process reads them from the environment; they are never written to the settings file.',
        summary: '{skills} skill folders · {servers} MCP servers',
        enabled: 'Enabled',
        disabled: 'Disabled',
        saveHint: 'Applies to new sessions after saving',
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
