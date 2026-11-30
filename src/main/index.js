import { app, BrowserWindow, ipcMain, dialog, shell } from 'electron';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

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

  ipcMain.handle('core:invoke', async (_e, { cmd, args }) => {
    try {
      const data = await core.invoke(cmd, args || {});
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('app:info', async () => ({
    name: '妙蛙写作',
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    dataDir: core?.dataDir ?? '',
    coreBin: core?.bin ?? null,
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

  ipcMain.handle('dialog:confirm', async (_e, { title, message }) => {
    const r = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['取消', '确定'],
      defaultId: 0,
      cancelId: 0,
      title: title || '确认',
      message: message || '',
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
