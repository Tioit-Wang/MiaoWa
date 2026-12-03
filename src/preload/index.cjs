const { contextBridge, ipcRenderer } = require('electron');

/* ============================================================
   妙蛙写作 · 预加载桥
   只暴露一层窄接口，主进程之外的代码拿不到 node 能力。
   ============================================================ */
contextBridge.exposeInMainWorld('miaowa', {
  /* 核心（Rust sidecar）命令：read_book / write_book / list_books ... */
  invoke: async (cmd, args) => {
    const res = await ipcRenderer.invoke('core:invoke', { cmd, args });
    if (!res || res.ok !== true) throw new Error((res && res.error) || '核心调用失败');
    return res.data;
  },

  /* 应用信息与数据目录 */
  info: () => ipcRenderer.invoke('app:info'),
  openDataDir: () => ipcRenderer.invoke('app:openDataDir'),
  confirm: (opts) => ipcRenderer.invoke('dialog:confirm', opts),

  // 文件路径和覆盖确认只在主进程的原生对话框中处理。
  backup: {
    exportZip: (options = {}) => ipcRenderer.invoke('backup:export', {includeSettings: options.includeSettings === true}),
    importZip: () => ipcRenderer.invoke('backup:import'),
  },

  /* 设置 */
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (patch) => ipcRenderer.invoke('settings:set', { patch }),
    presets: () => ipcRenderer.invoke('settings:presets'),
  },

  projectSkills: {
    list: (bookId) => ipcRenderer.invoke('project-skills:list', {bookId}),
    set: (bookId,names) => ipcRenderer.invoke('project-skills:set', {bookId,names}),
    openDirectory: () => ipcRenderer.invoke('project-skills:openDirectory'),
  },

  /* AI */
  ai: {
    test: (settings) => ipcRenderer.invoke('ai:test', { settings }),
    testProxy: (settings) => ipcRenderer.invoke('net:testProxy', { settings }),
    createSession: (payload) => ipcRenderer.invoke('ai:session:create', payload || {}),
    deleteSession: (sessionId) => ipcRenderer.invoke('ai:session:delete', { sessionId }),
    history: (sessionId) => ipcRenderer.invoke('ai:session:history', { sessionId }),
    list: (bookId, options) => ipcRenderer.invoke('ai:session:list', options ? { bookId, cursor: options.cursor ?? null } : { bookId }),
    restore: (sessionId, bookId) => ipcRenderer.invoke('ai:session:restore', { sessionId, bookId }),
    update: (sessionId, bookId, patch) => ipcRenderer.invoke('ai:session:update',{sessionId,bookId,patch}),
    forget: (sessionId, bookId) => ipcRenderer.invoke('ai:session:forget', { sessionId, bookId }),
    closeBook: (bookId) => ipcRenderer.invoke('ai:session:close-book', { bookId }),
    setBook: (bookId) => ipcRenderer.invoke('ai:session:setBook', { bookId }),
    send: (payload) => ipcRenderer.invoke('ai:send', payload),
    abort: (sessionId) => ipcRenderer.invoke('ai:abort', { sessionId }),
    catalog: () => ipcRenderer.invoke('ai:catalog'),
    /** 主动拉取服务商的模型列表（优先命中 10 分钟缓存） */
    listModels: (settings, opts) =>
      ipcRenderer.invoke('ai:models:list', { settings, force: !!(opts && opts.force) }),
    /** 订阅流式事件；返回取消订阅函数 */
    onEvent: (fn) => {
      const handler = (_e, payload) => fn(payload);
      ipcRenderer.on('ai:event', handler);
      return () => ipcRenderer.removeListener('ai:event', handler);
    },
  },

  /* 窗口控制 */
  win: {
    minimize: () => ipcRenderer.invoke('win:minimize'),
    toggleMax: () => ipcRenderer.invoke('win:toggle-max'),
    close: () => ipcRenderer.invoke('win:close'),
    onMaximized: (fn) => {
      const handler = (_e, v) => fn(v);
      ipcRenderer.on('win:maximized', handler);
      return () => ipcRenderer.removeListener('win:maximized', handler);
    },
  },
});
