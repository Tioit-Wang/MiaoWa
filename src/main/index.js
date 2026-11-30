import { app, BrowserWindow, ipcMain, dialog, shell } from 'electron';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SettingsStore, PROVIDER_PRESETS } from './settings.js';
import { AiService } from './ai/service.js';
import { testConnection, humanizeError, presetFor } from './ai/provider.js';
import { resolveProxy, systemProxyFor, applySessionProxy, testProxy } from './net.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isDev = !app.isPackaged;

/** 数据目录：默认放在 userData 下的 workspace，可用 --data-dir 覆盖（便携模式） */
function resolveDataDir() {
  const argv = process.argv.slice(2);
  const flag = argv.find((a) => a.startsWith('--data-dir='));
  if (flag) return flag.slice('--data-dir='.length);
  const argIdx = argv.indexOf('--data-dir');
  if (argIdx >= 0 && argv[argIdx + 1]) return argv[argIdx + 1];
  return path.join(app.getPath('userData'), 'workspace');
}

function resolveCoreBin() {
  const name = process.platform === 'win32' ? 'miaowa-core.exe' : 'miaowa-core';
  const candidates = isDev
    ? [path.join(__dirname, '../../crates/miaowa-core/target/release', name)]
    : [path.join(process.resourcesPath, 'bin', name)];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return null;
}

/** 与 Rust 核心的 JSON 行协议客户端 */
class CoreBridge {
  constructor(bin, dataDir) {
    this.bin = bin;
    this.dataDir = dataDir;
    this.seq = 0;
    this.pending = new Map();
    this.buffer = '';
    this.proc = null;
    this.startError = null;
    this.start();
  }

  start() {
    if (!this.bin) {
      this.startError = '未找到 miaowa-core 可执行文件，请先运行 pnpm run build:core';
      return;
    }
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.proc = spawn(this.bin, [`--data-dir=${this.dataDir}`], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => this.onData(chunk));
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk) => console.error('[core]', chunk.trim()));
    this.proc.on('error', (err) => {
      this.startError = '核心进程启动失败：' + err.message;
      for (const [, p] of this.pending) p.reject(new Error(this.startError));
      this.pending.clear();
    });
    this.proc.on('exit', (code) => {
      this.startError = `核心进程退出（code=${code}）`;
      for (const [, p] of this.pending) p.reject(new Error(this.startError));
      this.pending.clear();
    });
  }

  onData(chunk) {
    this.buffer += chunk;
    let idx;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      const waiter = this.pending.get(msg.id);
      if (!waiter) continue;
      this.pending.delete(msg.id);
      if (msg.ok) waiter.resolve(msg.data);
      else waiter.reject(new Error(msg.error || '核心返回失败'));
    }
  }

  invoke(cmd, args = {}) {
    if (this.startError) return Promise.reject(new Error(this.startError));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.proc.stdin.write(JSON.stringify({ id, cmd, args }) + '\n');
      } catch (e) {
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  dispose() {
    try {
      this.proc?.stdin.end();
      this.proc?.kill();
    } catch {
      /* ignore */
    }
  }
}

let core = null;
let ai = null;
let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1120,
    minHeight: 720,
    show: false,
    frame: false,
    backgroundColor: '#FFFFFF',
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 14, y: 12 },
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  if (process.argv.includes('--smoke')) {
    mainWindow.webContents.once('did-finish-load', async () => {
      await new Promise((r) => setTimeout(r, 2500));
      try {
        const out = await mainWindow.webContents.executeJavaScript(`(async () => {
          const r = {};
          r.cards = document.querySelectorAll('#grid .book').length;
          r.bookTitle = document.querySelector('.book-name')?.textContent || '';
          const ping = await window.miaowa.invoke('ping').catch((e) => ({ error: String(e) }));
          r.core = ping.version || ping.error;
          r.dataDir = ping.dataDir || '';
          document.querySelector('#grid .book')?.click();
          await new Promise((s) => setTimeout(s, 800));
          r.studio = !!document.querySelector('#studio.is-active');
          r.h1 = document.querySelector('#doc h1')?.textContent || '';
          r.chaps = document.querySelectorAll('#nav .chap').length;
          r.chars = document.getElementById('foot-chars')?.textContent || '';
          document.querySelector('.nav-tab[data-tab="roles"]')?.click();
          r.roles = document.querySelectorAll('#nav .nav-row').length;
          document.querySelector('#nav .nav-row')?.click();
          await new Promise((s) => setTimeout(s, 200));
          r.entity = !document.getElementById('entity-view')?.hidden;
          r.name = document.getElementById('ent-name')?.value || '';
          document.querySelector('.nav-tab[data-tab="lore"]')?.click();
          r.lore = document.querySelectorAll('#nav .nav-row').length;

          // ---- v0.1.0 新增：设置 / 引导 / AI ----
          r.settingsBtn = !!document.getElementById('btn-settings');
          r.locale = window.MW_I18N ? window.MW_I18N.locale : 'missing';
          r.tTitle = window.MW_I18N ? window.MW_I18N.t('settings.title') : 'missing';
          r.onboardingVisible = !!document.querySelector('.ob-dialog');

          // 跳过引导（首次启动会弹），确保主界面可交互
          const skip = document.querySelector('[data-ob="skip"]');
          if (skip) {
            skip.click();
            await new Promise((s) => setTimeout(s, 500));
          }
          const s1 = await window.miaowa.settings.get();
          r.onboardingDone = s1.onboardingDone === true;
          r.theme = s1.theme;
          r.providerId = s1.model.providerId;

          // 打开设置面板（直接调 API，排除按钮事件偶发干扰）
          let openErr = '';
          try {
            await window.MW_SETTINGS.open();
          } catch (e) {
            openErr = String(e && e.message ? e.message : e);
          }
          await new Promise((s) => setTimeout(s, 400));
          r.settingsOpen = !!document.querySelector('.st-dialog');
          r.settingsNav = document.querySelectorAll('#st-nav button').length;
          r.openErr = openErr;

          // 切到外观，点暗色主题，确认 DOM 立即跟着变
          document.querySelector('#st-nav button[data-sec="appearance"]')?.click();
          await new Promise((s) => setTimeout(s, 150));
          document.querySelector('[data-theme-pick="dark"]')?.click();
          await new Promise((s) => setTimeout(s, 150));
          r.liveTheme = document.documentElement.getAttribute('data-theme');

          // 取消：应回滚
          document.querySelector('.st-dialog [data-act="cancel"]')?.click();
          await new Promise((s) => setTimeout(s, 250));
          r.afterCancel = document.documentElement.getAttribute('data-theme');
          r.settingsClosed = !document.querySelector('.st-dialog');

          // 语言切换
          if (window.MW_I18N) {
            window.MW_I18N.setLocale('en');
            r.enTitle = window.MW_I18N.t('settings.title');
            window.MW_I18N.setLocale('zh-CN');
          }

          // AI 会话在缺 key 时应给出可读错误而不是崩
          const sess = await window.miaowa.ai.createSession({});
          r.aiSession = sess.ok ? 'ok' : String(sess.error || '').slice(0, 40);

          r.toolCount = (await window.miaowa.ai.catalog()).tools.length;
          return r;
        })()`);
        console.log('SMOKE ' + JSON.stringify(out));
      } catch (e) {
        console.log('SMOKE_FAIL ' + (e?.message || e));
      }
      app.quit();
    });
  }

  const emitMax = () =>
    mainWindow.webContents.send('win:maximized', mainWindow.isMaximized());
  mainWindow.on('maximize', emitMax);
  mainWindow.on('unmaximize', emitMax);
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(() => {
  const dataDir = resolveDataDir();
  core = new CoreBridge(resolveCoreBin(), dataDir);

  // 设置与 AI 运行时。settings.json 放在 userData 下（与 workspace 同级），
  // 这样 --data-dir 便携模式换稿子不会顺带把 key 弄丢。
  const settingsStore = new SettingsStore(path.join(app.getPath('userData')));
  ai = new AiService({
    bridge: core,
    onEvent: (payload) => {
      try {
        mainWindow?.webContents.send('ai:event', payload);
      } catch {
        /* 窗口没了 */
      }
    },
  });

  /** 每次设置变化都要重新算代理，并把它装到 Electron session 上 */
  const applyNetwork = async () => {
    const settings = settingsStore.runtime();
    const sysProxy = settings.network.mode === 'system' ? await systemProxyFor(mainWindow) : '';
    const proxyUrl = resolveProxy(settings, sysProxy);
    await applySessionProxy(mainWindow, proxyUrl);
    return { proxyUrl, settings };
  };

  /** 测试连接：用未保存的草稿也能测 */
  const settingsForTest = (draft) => {
    const merged = settingsStore.runtime();
    if (draft && typeof draft === 'object') {
      if (draft.model) merged.model = { ...merged.model, ...draft.model };
      if (draft.network) merged.network = { ...merged.network, ...draft.network };
      // 草稿里的 apiKey 是用户刚输入的明文
      if (!merged.model.apiKey && draft.model?.apiKey) merged.model.apiKey = draft.model.apiKey;
    }
    return merged;
  };

  ipcMain.handle('core:invoke', async (_e, { cmd, args }) => {
    try {
      const data = await core.invoke(cmd, args || {});
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  /* ---------------- 设置 ---------------- */
  ipcMain.handle('settings:get', async () => {
    try {
      const r = await applyNetwork();
      return { ...settingsStore.get(), effectiveProxy: r.proxyUrl };
    } catch (err) {
      console.error('[settings:get]', err);
      return settingsStore.get();
    }
  });

  ipcMain.handle('settings:set', async (_e, { patch }) => {
    const saved = settingsStore.update(patch || {});
    const r = await applyNetwork();
    return { ...saved, effectiveProxy: r.proxyUrl };
  });

  ipcMain.handle('settings:presets', async () => PROVIDER_PRESETS);

  /* ---------------- 模型 / 网络探活 ---------------- */
  ipcMain.handle('ai:test', async (_e, { settings: draft } = {}) => {
    try {
      const merged = settingsForTest(draft);
      const r = await applyNetwork();
      if (r.proxyUrl) {
        const res = await testConnection(merged, merged.model.apiKey || '', { timeoutMs: 25000 });
        return res;
      }
      // 有代理时走全局 dispatcher（applyNetwork 已经设好），这里复用同一路径
      return await testConnection(merged, merged.model.apiKey || '', { timeoutMs: 25000 });
    } catch (err) {
      return { ok: false, error: humanizeError(err?.message || String(err)) };
    }
  });

  ipcMain.handle('net:testProxy', async (_e, { settings: draft } = {}) => {
    try {
      const merged = settingsForTest(draft);
      const sysProxy = merged.network.mode === 'system' ? await systemProxyFor(mainWindow) : '';
      return await testProxy(merged, sysProxy);
    } catch (err) {
      return { ok: false, error: humanizeError(err?.message || String(err)) };
    }
  });

  /* ---------------- AI 会话 ---------------- */
  ipcMain.handle('ai:session:create', async (_e, { title, bookId } = {}) => {
    try {
      if (bookId) ai.setBook(bookId);
      const session = ai.createSession({ settings: settingsStore.runtime(), title });
      return { ok: true, session };
    } catch (err) {
      return { ok: false, error: humanizeError(err?.message || String(err)) };
    }
  });

  ipcMain.handle('ai:session:delete', async (_e, { sessionId } = {}) => ({ ok: ai.dispose(sessionId) }));

  ipcMain.handle('ai:session:history', async (_e, { sessionId } = {}) => ({
    ok: true,
    messages: ai.history(sessionId),
  }));

  ipcMain.handle('ai:session:setBook', async (_e, { bookId } = {}) => {
    ai.setBook(bookId);
    return { ok: true };
  });

  ipcMain.handle('ai:send', async (_e, { sessionId, text, context } = {}) => {
    try {
      await ai.send({ sessionId, text, context });
      return { ok: true };
    } catch (err) {
      const error = humanizeError(err?.message || String(err));
      return { ok: false, error };
    }
  });

  ipcMain.handle('ai:abort', async (_e, { sessionId } = {}) => ({ ok: await ai.abort(sessionId) }));

  ipcMain.handle('ai:catalog', async () => ({
    ok: true,
    tools: ai.tools.map((t) => ({ name: t.name, label: t.label, description: t.description })),
    presets: PROVIDER_PRESETS,
  }));

  ipcMain.handle('app:info', async () => ({
    name: '妙蛙写作',
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    dataDir: core?.dataDir ?? '',
    settingsDir: app.getPath('userData'),
    coreBin: core?.bin ?? null,
    github: 'https://github.com/Tioit-Wang/MiaoWa',
  }));

  ipcMain.handle('app:openDataDir', async () => {
    if (core?.dataDir) shell.openPath(core.dataDir);
    return true;
  });

  ipcMain.handle('win:minimize', () => mainWindow?.minimize());
  ipcMain.handle('win:toggle-max', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return mainWindow.isMaximized();
  });
  ipcMain.handle('win:close', () => mainWindow?.close());

  ipcMain.handle('dialog:confirm', async (_e, opts) => {
    // 兼容两种调用：confirm(title, message) 与 confirm({title,message})
    const o = typeof opts === 'string' ? { title: opts } : opts || {};
    const r = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['取消', '确定'],
      defaultId: 0,
      cancelId: 0,
      title: o.title || '确认',
      message: o.message || '',
    });
    return r.response === 1;
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  core?.dispose();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => core?.dispose());
