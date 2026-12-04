const { contextBridge, ipcRenderer } = require('electron');
let textSeq = 0;
const textStreams = new Map();
let textListening = false;
function listenForText() {
  if (textListening) return;
  ipcRenderer.on('ai:text', (_event, msg) => textStreams.get(msg.id)?.(msg));
  textListening = true;
}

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

  writing: {
    listRounds: id => ipcRenderer.invoke('writing:rounds:list', { id }),
    saveRound: (id, round) => ipcRenderer.invoke('writing:rounds:save', { id, round }),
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
    /** 纯文本流：单轮、无工具，不进会话历史。返回 { on(fn), abort() } */
    stream: (payload) => {
      listenForText();
      const id = 't' + (++textSeq);
      const listeners = new Set();
      const emit = (msg) => {
        if (!textStreams.has(id)) return;
        if (msg.type !== 'delta') textStreams.delete(id);
        for (const fn of listeners) { try { fn(msg); } catch {} }
        if (msg.type !== 'delta') listeners.clear();
      };
      textStreams.set(id, emit);
      const start = ipcRenderer.invoke('ai:stream', { id, kind: payload?.kind, model: payload?.model, profileId: payload?.profileId, prompt: payload?.prompt });
      void start.then(
        reply => { if (!reply?.ok) emit({ type: 'error', error: reply?.error || '无法开始生成' }); },
        err => emit({ type: 'error', error: err?.message || String(err) }),
      );
      return {
        on(fn) {
          if (textStreams.has(id)) listeners.add(fn);
          return () => listeners.delete(fn);
        },
        abort() {
          if (!textStreams.has(id)) return;
          emit({ type: 'aborted' });
          void start.then(reply => reply?.ok && ipcRenderer.invoke('ai:stream:abort', { id })).catch(() => {});
        },
      };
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
