import { app, BrowserWindow, ipcMain, dialog, session, shell } from 'electron';
import { createDiagnostics, errorCode } from './diagnostics.js';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SettingsStore, PROVIDER_PRESETS } from './settings.js';
import { AiService } from './ai/service.js';
import { ProjectSkills } from './ai/project-skills.js';
import { testConnection, humanizeError } from './ai/provider.js';
import { applyNetworkSettings, testProxy } from './net.js';
import { discoverModels } from './ai/discovery.js';
import { ModelMetadata } from './ai/model-metadata.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const log = createDiagnostics(path.join(app.getPath('userData'), 'logs'));
app.once('ready', () => log('app.ready', { version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome }));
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
    ? ['release','debug'].map(mode=>path.join(__dirname,'../../crates/miaowa-core/target',mode,name)).filter(c=>fs.existsSync(c)).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs)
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
      log('core.missing');
      this.startError = '未找到 miaowa-core 可执行文件，请先运行 pnpm run build:core';
      return;
    }
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.proc = spawn(this.bin, [`--data-dir=${this.dataDir}`], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc.once('spawn', () => log('core.spawn', { corePid: this.proc.pid }));
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => this.onData(chunk));
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk) => console.error('[core]', chunk.trim()));
    this.proc.on('error', (err) => {
      log('core.error', { code: errorCode(err) });
      this.startError = '核心进程启动失败：' + err.message;
      for (const [, p] of this.pending) p.reject(new Error(this.startError));
      this.pending.clear();
    });
    this.proc.on('exit', (code) => {
      log('core.exit', { code, pending: this.pending.size });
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
      log('core.reply', { id: msg.id, cmd: waiter.cmd, ok: !!msg.ok, durationMs: Math.round(performance.now() - waiter.start) });
      if (msg.ok) waiter.resolve(msg.data);
      else waiter.reject(new Error(msg.error || '核心返回失败'));
    }
  }

  invoke(cmd, args = {}) {
    if (this.startError) return Promise.reject(new Error(this.startError));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, start: performance.now(), cmd: /^[a-z_]{1,48}$/.test(cmd) ? cmd : 'unknown' });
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

// Await the currently open editor, not a stale renderer snapshot captured at send time.
async function flushEditor(bookId = null) {
  const wc = mainWindow?.webContents;
  if (!wc || wc.isDestroyed()) throw new Error('编辑窗口不可用，未执行写入。');
  let timer;
  try {
    const check = 'window.MW_PREPARE_WRITE ? window.MW_PREPARE_WRITE(' + JSON.stringify(bookId) + ') : false';
    const ok = await Promise.race([wc.executeJavaScript(check), new Promise(resolve => {timer=setTimeout(()=>resolve(false),10000)})]);
    if (!ok) throw new Error('编辑器未能保存当前修改，已取消本次写入。');
  } finally { clearTimeout(timer); }
}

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

  const win=mainWindow; let closingWindow=false, flushed=false;
  win.on('close', e=>{
    if(flushed || closing || win.webContents.isDestroyed() || win.webContents.isCrashed()) return;
    e.preventDefault(); if(closingWindow)return; closingWindow=true;
    flushEditor().then(()=>{flushed=true;win.close()}).catch(err=>{closingWindow=false;void dialog.showMessageBox(win,{type:'warning',message:err.message});});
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

          // 测量 AI 面板实际布局：滚动容器高度、是否溢出、消息区是否可滚
          const geo = (sel) => {
            const el = document.querySelector(sel);
            if (!el) return null;
            const b = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            return {
              h: Math.round(b.height),
              scrollH: el.scrollHeight,
              clientH: el.clientHeight,
              canScroll: el.scrollHeight > el.clientHeight + 2,
              overflowY: cs.overflowY,
              flex: cs.flex,
              minH: cs.minHeight,
            };
          };
          r.geoColAi = geo('#panel-ai');
          r.geoOldThread = geo('#thread');
          r.geoAiMessages = geo('#ai-messages');
          r.geoComposer = geo('.composer');
          r.oldThreadPresent = !!document.querySelector('#thread');
          r.aiMessagesPresent = !!document.querySelector('#ai-messages');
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
  mainWindow.webContents.on('will-navigate', e => e.preventDefault());
  mainWindow.webContents.on('will-attach-webview', e => e.preventDefault());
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
  const metadata = new ModelMetadata(app.getPath('userData'));
  const projectSkills = new ProjectSkills(dataDir);
  ai = new AiService({
    log, bridge: core,
    projectSkills, beforeMutate: flushEditor,
    metadata,
    confirmDelete: async message => mainWindow && !mainWindow.isDestroyed() && (await dialog.showMessageBox(mainWindow, {
      type: 'warning', title: '确认 AI 删除', message, buttons: ['取消', '删除'], defaultId: 0, cancelId: 0,
    })).response === 1,
    onEvent: (payload) => {
      try {
        mainWindow?.webContents.send('ai:event', payload);
      } catch {
        /* 窗口没了 */
      }
    },
  });

  const liveNetwork = session.defaultSession;
  ai.setProxy(liveNetwork.fetch.bind(liveNetwork));
  async function configureLive(network) {
    try { await applyNetworkSettings(liveNetwork, network); log('network.configured', { mode: network.mode }); return null; }
    catch (err) { log('network.error', { mode: network.mode, code: errorCode(err) }); return err; }
  }
  let networkReady = configureLive(settingsStore.get().network);
  const probeNetwork = session.fromPartition('miaowa-settings-probe');
  const fetchForDraft = async settings => {
    await applyNetworkSettings(probeNetwork, settings.network);
    return probeNetwork.fetch.bind(probeNetwork);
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
  ipcMain.handle('settings:get', () => settingsStore.get());
  ipcMain.handle('project-skills:list', async (_e, {bookId}) => projectSkills.list(bookId, settingsStore.get().skills));
  ipcMain.handle('project-skills:set', async (_e, {bookId,names}) => {
    await core.invoke('read_book', {id:bookId});
    const result = await projectSkills.set(bookId, names, settingsStore.get().skills);
    ai.invalidateProject(bookId);
    return result;
  });

  ipcMain.handle('settings:set', async (_e, { patch }) => {
    // Validate the network draft before persisting it, so an invalid URL cannot break next startup.
    if (patch?.network) await fetchForDraft(settingsStore.runtime(patch));
    const saved = settingsStore.update(patch || {});
    if (patch?.network) {
      networkReady = configureLive(saved.network);
      const error = await networkReady;
      if (error) throw error;
    }
    return saved;
  });

  ipcMain.handle('settings:presets', async () => PROVIDER_PRESETS);

  /* ---------------- 模型 / 网络探活 ---------------- */
  ipcMain.handle('ai:test', async (_e, { settings: draft } = {}) => {
    try {
      const merged = settingsStore.runtime(draft);
      merged.modelMetadata = metadata.selected(merged, merged.model.apiKey);
      return await testConnection(merged, merged.model.apiKey, { fetchImpl: await fetchForDraft(merged) });
    } catch (err) {
      return { ok: false, error: humanizeError(err?.message || String(err)) };
    }
  });

  ipcMain.handle('net:testProxy', async (_e, { settings: draft } = {}) => {
    try {
      const merged = settingsStore.runtime(draft);
      return await testProxy(merged, await fetchForDraft(merged));
    } catch (err) {
      return { ok: false, error: humanizeError(err?.message || String(err)) };
    }
  });

  /* ---------------- 模型列表（主动发现） ---------------- */
  ipcMain.handle('ai:models:list', async (_e, { settings: draft, force } = {}) => {
    try {
      const merged = settingsStore.runtime(draft);
      const fetchImpl = await fetchForDraft(merged);
      return await discoverModels(merged, merged.model.apiKey, { force: !!force, fetchImpl, metadata, catalogFetch: fetchImpl });
    } catch (err) {
      return { ok: false, error: humanizeError(err?.message || String(err)) };
    }
  });

  /* ---------------- AI 会话 ---------------- */
  ipcMain.handle('ai:session:create', async (_e, { title, bookId } = {}) => {
    try {
      const error = await networkReady;
      if (error) throw error;
      const session = await ai.createSession({ settings: settingsStore.runtime(), title, bookId });
      return { ok: true, session };
    } catch (err) {
      return { ok: false, error: humanizeError(err?.message || String(err)) };
    }
  });

  ipcMain.handle('ai:session:delete', async (_e, { sessionId } = {}) => ({ ok: await ai.dispose(sessionId) }));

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
      await ai.send({ sessionId, text, context, settings: settingsStore.runtime() });
      return { ok: true };
    } catch (err) {
      log('agent.send.rejected', { code: errorCode(err) });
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

  app.on('render-process-gone', (_event, _wc, details) => log('renderer.gone', { reason: details.reason, exitCode: details.exitCode }));
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
  else void ai?.disposeAll();
});

let closing = false;
app.on('before-quit', event => {
  if (closing) return;
  event.preventDefault();
  closing = true;
  const save = mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isCrashed() ? flushEditor() : Promise.resolve();
  save.then(async()=>{await ai?.disposeAll();core?.dispose();log?.('app.quit');await log?.flush();app.quit()}).catch(err=>{
    closing=false; if(mainWindow && !mainWindow.isDestroyed())void dialog.showMessageBox(mainWindow,{type:'warning',message:err.message});
  });
});
