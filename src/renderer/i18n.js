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

    dailyGoal: {
      today: '今日',
      loading: '正在统计今日字数…',
      unavailable: '今日字数统计暂不可用',
      progress: '每日字数目标',
    },

    settings: {
      title: '设置',
      subtitle: '偏好保存在本机，不上传。',
      nav: { appearance: '外观', language: '语言', model: '模型', network: '网络', skills: '技能', mcp: 'MCP 服务', book: '本书设置', data: '数据迁移', about: '关于' },
      book: { skills: '书本技能', hint: '勾选要在本书中使用的技能，点保存生效。新发现的技能默认关闭。', none: '打开一本书后，可在这里配置它的技能。', empty: '没有发现可用技能。', changed: '当前书本已变更，请重新打开设置。' },
      dailyGoal: {
        label: '每日字数目标（0 表示不启用目标）',
        save: '保存目标',
        invalid: '请输入 0–1,000,000 的整数。',
        saving: '正在保存…',
        saved: '已保存目标。',
        failed: '目标保存失败：{error}',
      },
      data: { discard: '导入成功后将放弃未保存的设置，继续吗？', desc: '使用妙蛙 ZIP 在同版本之间迁移，或从旧版本迁入新版本。', export: '导出 ZIP', import: '导入 ZIP', warning: 'ZIP 未加密，包含在架作品、历史版本、回收站稿件和每本书启用的技能名。请妥善保管。', include: '同时导出外观、语言和模型配置（不含密钥、代理、MCP 或本机技能路径）', clean: '只能导入到干净的书库：不能有作品、历史、回收站或书本技能记录。作品只新增；包内配置将覆盖本机的对应项目。导入成功将关闭设置，放弃尚未保存的草稿。', working: '等待操作完成…', canceled: '已取消，未修改数据。', imported: '导入完成，新增 {count} 本在架作品。', exported: '导出完成，共 {count} 本在架作品。' },
      save: '保存',
      cancel: '取消',
      saveHint: '外观自动保存；其他设置请点保存',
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
        showChapterNumbers: '显示章节编号',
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
        desc: '管理模型服务，以及写作助手使用的默认模型。',
        services: '服务商', defaults: '默认模型与生成参数', back: '返回服务商列表', providerType: '服务类型',
        chosen: '已选模型', searchAvailable: '搜索可用模型', searchChosen: '搜索已选模型', noMatches: '没有匹配的模型', modelCount: '{count} 个模型',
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

      capabilities: {
        manualOnly:'仅手动',
        skills:'技能', skillsHint:'这里只列出已安装的技能。打开一本书，在「本书设置」中启用后，AI 才会按任务读取说明；也可在输入框键入 / 主动选择。', directory:'固定技能目录', open:'打开目录', installed:'已安装技能', loading:'正在读取技能库…', skillsEmpty:'暂无可用技能。将带 SKILL.md 的技能文件夹放入此目录后，重新进入本页。',
        mcp:'MCP 服务', mcpHint:'管理写作助手可调用的外部工具。启用状态对所有书本有效；保存后供新会话使用。', configured:'我的服务', add:'添加服务', edit:'编辑服务', remove:'移除', removeQuestion:'移除此服务？', keep:'保留', enabled:'启用服务', search:'搜索服务名或说明', noMatches:'没有匹配的服务。', mcpEmpty:'尚未配置服务。可以添加本地进程或 HTTP 服务。',
        formHint:'先选择传输方式，再填写连接信息。可先应用到列表，或直接点窗口底部的「保存」。', stdio:'本地进程 · stdio', http:'HTTP 服务', name:'服务标识', description:'说明（可选）', timeout:'请求超时（秒，可选）', command:'启动命令', cwd:'工作目录（可选）', args:'启动参数 · 每项一个', argument:'参数', env:'环境变量', url:'服务地址', headers:'请求头', key:'名称', value:'值', addRow:'添加一项', removeRow:'移除此项', discard:'返回，不应用', apply:'应用到列表',
        trust:'本地命令以当前用户身份运行，仅添加可信服务。敏感值请引用环境变量，如 ${TOKEN}，不要填写明文密钥。', httpHint:'使用 Streamable HTTP。请求头中的凭据建议使用环境变量引用，如 Bearer ${TOKEN}。', badName:'服务标识只能包含字母、数字、下划线和短横线，且不能使用保留名。', duplicate:'服务标识或工具命名空间重复（短横线和下划线等价）。', badPair:'键名不能为空、重复或无效，请检查键值行。', badUrl:'请输入完整的 http:// 或 https:// 地址。', badCommand:'请填写本地服务的启动命令。', badTimeout:'超时必须是大于零的秒数。', bookCount:'已启用 {count} / {total}',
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
      modelChanged: '模型已切换至 {name}', thinkingChanged: '思考档位已切换至{level}',
      leveloff: '关闭', levellow: '低', levelmedium: '中', levelhigh: '高',
      switchCost: '下一轮生效，原有缓存可能失效，积分消耗可能增加。',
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

    dailyGoal: {
      today: 'Today',
      loading: 'Calculating today’s writing…',
      unavailable: 'Today’s word count is unavailable',
      progress: 'Daily writing goal',
    },

    settings: {
      title: 'Settings',
      subtitle: 'Preferences stay on this machine.',
      nav: { appearance: 'Appearance', language: 'Language', model: 'Model', network: 'Network', skills: 'Skills', mcp: 'MCP servers', book: 'Book settings', data: 'Data transfer', about: 'About' },
      book: { skills: 'Book skills', hint: 'Select skills for this book and click Save. Newly discovered skills are off by default.', none: 'Open a book to configure its skills.', empty: 'No skills found.', changed: 'The current book changed. Reopen settings.' },
      dailyGoal: {
        label: 'Daily writing goal (0 disables the target)',
        save: 'Save goal',
        invalid: 'Enter a whole number from 0 to 1,000,000.',
        saving: 'Saving…',
        saved: 'Goal saved.',
        failed: 'Could not save goal: {error}',
      },
      data: { discard: 'Discard unsaved settings if the import succeeds?', desc: 'Move a MiaoWa ZIP between matching versions or from an older version to a newer one.', export: 'Export ZIP', import: 'Import ZIP', warning: 'ZIPs are not encrypted. They include books, revision history, trashed manuscripts and enabled skill names.', include: 'Include appearance, language and model preferences (no keys, proxy, MCP or local skill paths)', clean: 'Import requires an empty library with no books, history, trash or book skill records. Books are added; included preferences replace their local counterparts. A successful import closes settings and discards unsaved drafts.', working: 'Waiting for operation…', canceled: 'Canceled. Nothing changed.', imported: 'Import complete: {count} books added to the shelf.', exported: 'Export complete: {count} books on the shelf.' },
      save: 'Save',
      cancel: 'Cancel',
      saveHint: 'Appearance saves automatically. Save other changes below.',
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
        showChapterNumbers: 'Show chapter numbers',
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
        desc: 'Manage model services and the default model used by the writing assistant.',
        services: 'Providers', defaults: 'Default model and generation', back: 'Back to providers', providerType: 'Service type',
        chosen: 'Selected models', searchAvailable: 'Search available models', searchChosen: 'Search selected models', noMatches: 'No matching models', modelCount: '{count} models',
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

      capabilities: {
        manualOnly:'Manual only',
        skills:'Skills', skillsHint:'Installed skills are listed here. Enable a skill under Book settings before the assistant can read it on demand, or select it explicitly by typing / in the composer.', directory:'Fixed skill folder', open:'Open folder', installed:'Installed skills', loading:'Reading skill library…', skillsEmpty:'No skills found. Place a folder containing SKILL.md here, then revisit this page.',
        mcp:'MCP servers', mcpHint:'Manage external tools available to the writing assistant. Enabled servers apply to all books in new sessions after saving.', configured:'My servers', add:'Add server', edit:'Edit server', remove:'Remove', removeQuestion:'Remove this server?', keep:'Keep', enabled:'Enable server', search:'Search name or description', noMatches:'No matching servers.', mcpEmpty:'No servers configured. Add a local process or HTTP server to get started.',
        formHint:'Choose a transport and fill in its connection details. Apply to the list, or use Save at the bottom of the window.', stdio:'Local process · stdio', http:'HTTP server', name:'Server ID', description:'Description (optional)', timeout:'Timeout (seconds, optional)', command:'Command', cwd:'Working directory (optional)', args:'Arguments · one per entry', argument:'Argument', env:'Environment variables', url:'Server URL', headers:'Request headers', key:'Key', value:'Value', addRow:'Add entry', removeRow:'Remove entry', discard:'Back without applying', apply:'Apply to list',
        trust:'Local commands run as your user. Only add trusted servers. Reference secrets with environment variables such as ${TOKEN} instead of pasting keys.', httpHint:'Use Streamable HTTP. Reference credentials in headers using environment variables, e.g. Bearer ${TOKEN}.', badName:'Use letters, digits, underscores or hyphens for the server ID. Reserved names are not allowed.', duplicate:'Duplicate ID or tool namespace (hyphens and underscores are equivalent).', badPair:'Check for missing, duplicate or invalid keys.', badUrl:'Enter a complete http:// or https:// URL.', badCommand:'Enter the command to start the local server.', badTimeout:'Timeout must be a positive number of seconds.', bookCount:'{count} of {total} enabled',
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
      modelChanged: 'Model switched to {name}', thinkingChanged: 'Thinking level switched to {level}',
      leveloff: 'off', levellow: 'low', levelmedium: 'medium', levelhigh: 'high',
      switchCost: 'Applies next turn. Cached context may be lost and more credits may be used.',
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
      const previous = api.locale;
      api.locale = DICT[next] ? next : 'zh-CN';
      try {
        document.documentElement.setAttribute('lang', api.locale);
      } catch {
        /* ignore */
      }
      if (api.locale !== previous) window.dispatchEvent(new Event('mw:localechange'));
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
