const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('miaowa', {
  /** 调用 Rust 核心：invoke('read_book', { id }) -> Promise<data> */
  invoke: async (cmd, args) => {
    const res = await ipcRenderer.invoke('core:invoke', { cmd, args });
    if (!res || res.ok !== true) throw new Error((res && res.error) || '核心调用失败');
    return res.data;
  },
  info: () => ipcRenderer.invoke('app:info'),
  openDataDir: () => ipcRenderer.invoke('app:openDataDir'),
  confirm: (title, message) => ipcRenderer.invoke('dialog:confirm', { title, message }),
  win: {
    minimize: () => ipcRenderer.invoke('win:minimize'),
    toggleMax: () => ipcRenderer.invoke('win:toggle-max'),
    close: () => ipcRenderer.invoke('win:close'),
    onMaximized: (cb) => {
      const handler = (_e, value) => cb(value);
      ipcRenderer.on('win:maximized', handler);
      return () => ipcRenderer.removeListener('win:maximized', handler);
    },
  },
});
