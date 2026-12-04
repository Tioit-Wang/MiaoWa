import { app, BrowserWindow, ipcMain, dialog, session, shell } from 'electron';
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
import {exportZip, importZip} from './backup.js';
import { AiSessionStore } from './ai/session-store.js';
import { createTextRunner } from './ai/text-runner.js';
import { sanitizeRound, sanitizeBookId } from './writing/rounds.js';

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
    if (this.backupLocked && cmd !== 'backup_check_clean' && cmd !== 'ping') return Promise.reject(new Error('书库备份中，请稍后再试'));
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

          // 取消不回滚已自动保存的外观。
          document.querySelector('.st-dialog [data-act="cancel"]')?.click();
          await new Promise((s) => setTimeout(s, 250));
          r.afterCancel = document.documentElement.getAttribute('data-theme');
          r.themePersisted = (await window.miaowa.settings.get()).theme === r.afterCancel;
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
  const dataDir = path.resolve(resolveDataDir());
  core = new CoreBridge(resolveCoreBin(), dataDir);

  // 设置与 AI 运行时。settings.json 放在 userData 下（与 workspace 同级），
  // 这样 --data-dir 便携模式换稿子不会顺带把 key 弄丢。
  const settingsStore = new SettingsStore(path.join(app.getPath('userData')));
  const metadata = new ModelMetadata(app.getPath('userData'));
  const projectSkills = new ProjectSkills(dataDir);
  const sessionStore = new AiSessionStore(path.join(app.getPath('userData'), 'agent-history'));
  ai = new AiService({
    bridge: core,
    projectSkills, sessionStore, beforeMutate: flushEditor,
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
  let networkReady = applyNetworkSettings(liveNetwork, settingsStore.get().network).then(() => null, e => e);
  const probeNetwork = session.fromPartition('miaowa-settings-probe');
  /** 纯文本流（划词改进 / 灵感会）：单轮、无工具，不进会话历史 */
  const textRunner = createTextRunner({
    metadata,
    settingsFor: model => settingsStore.runtime(model ? { model } : undefined),
    fetchFor: () => liveNetwork.fetch.bind(liveNetwork),
  });

  const fetchForDraft = async settings => {
    await applyNetworkSettings(probeNetwork, settings.network);
    return probeNetwork.fetch.bind(probeNetwork);
  };

  let backupBusy = false;
  const canceled = {ok:false,canceled:true};
  const filters = [{name:'妙蛙写作 ZIP',extensions:['zip']}];
  const warn = async (message,detail,button) => (await dialog.showMessageBox(mainWindow,{
    type:'warning',message,detail,buttons:['取消',button],defaultId:0,cancelId:0,
  })).response === 1;
  function backupHandler(channel, run) {
    ipcMain.handle(channel,async (event,options) => {
      if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame || backupBusy) return {ok:false,error:'备份不可用或正在进行中'};
      backupBusy = true;
      try { return await run(options); }
      catch (err) { return {ok:false,error:err?.message || '备份失败'}; }
      finally { core.backupLocked = false; backupBusy = false; }
    });
  }
  async function lockLibrary() {
    await flushEditor();
    core.backupLocked = true;
    await core.invoke('ping'); // sidecar processes lines sequentially: drain earlier writes
  }
  const backupArgs = {dataDir,store:settingsStore,appVersion:app.getVersion()};
  backupHandler('backup:export',async ({includeSettings = false} = {}) => {
    if (includeSettings && !await warn('导出含配置的未加密 ZIP？','包含模型接口地址和模型名，以及历史和回收站稿件。不含 API Key、代理、MCP 或本机技能文件。请妥善保存。','继续导出')) return canceled;
    const picked = await dialog.showSaveDialog(mainWindow,{filters,defaultPath:'MiaoWa-library.zip'});
    if (picked.canceled || !picked.filePath) return canceled;
    await lockLibrary();
    return exportZip({...backupArgs,file:picked.filePath,includeSettings});
  });
  backupHandler('backup:import',async () => {
    const checkClean = () => core.invoke('backup_check_clean');
    await checkClean();
    const picked = await dialog.showOpenDialog(mainWindow,{filters,properties:['openFile']});
    if (picked.canceled || !picked.filePaths.length) return canceled;
    await lockLibrary();
    const result = await importZip({...backupArgs,file:picked.filePaths[0],checkClean,confirm: async info => {
      const detail = `来源版本 ${info.appVersion}；将新增 ${info.bookCount} 本在架作品，并恢复历史、回收站和按书启用的技能名。只导入可信文件。` +
        (info.includeSettings ? '将覆盖本机外观、模型服务商与当前模型；本机密钥、代理、MCP 与已安装的技能文件保留。' : '本机配置不会改变。');
      return warn('导入书库备份？',detail,'确认导入');
    }});
    // Never discard an in-memory conversation on a canceled/failed import.
    if (result.ok) await ai.disposeAll().catch(()=>console.warn('导入后清理 AI 会话失败'));
    return result;
  });

  ipcMain.handle('core:invoke', async (event, { cmd, args }) => {
    try {
      if (cmd === 'set_chapter_state' || cmd === 'restore_chapter_version') {
        if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
          throw new Error('只能在主窗口切换章节状态或恢复版本');
        }
      }
      const payload = cmd === 'write_book' || cmd === 'create_book' ? { ...args, source: 'human' } : (args || {});
      const data = await core.invoke(cmd, payload);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  /* ---------------- 设置 ---------------- */
  ipcMain.handle('settings:get', () => settingsStore.get());
  ipcMain.handle('project-skills:list', (_e, {bookId}) => projectSkills.list(bookId));
  ipcMain.handle('project-skills:openDirectory', async (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('无法打开技能目录');
    const error = await shell.openPath(projectSkills.ensureLocal());
    if (error) throw new Error(`无法打开技能目录：${error}`);
  });
  ipcMain.handle('project-skills:set', async (_e, {bookId,names}) => {
    await core.invoke('read_book', {id:bookId});
    if (core.backupLocked) throw new Error('书库备份中，请稍后再试');
    const result = projectSkills.set(bookId, names);
    ai.invalidateProject(bookId);
    return result;
  });

  ipcMain.handle('settings:set', async (_e, { patch }) => {
    // Validate the network draft before persisting it, so an invalid URL cannot break next startup.
    if (patch?.network) await fetchForDraft(settingsStore.runtime(patch));
    if (core.backupLocked) throw new Error('书库备份中，请稍后再试');
    const saved = settingsStore.update(patch || {});
    if (patch?.network) {
      networkReady = applyNetworkSettings(liveNetwork, saved.network).then(() => null, e => e);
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
      if (core.backupLocked) throw new Error('书库备份中，请稍后再试');
      const session = await ai.createSession({ settings: settingsStore.runtime(), title, bookId });
      return { ok: true, session };
    } catch (err) {
      return { ok: false, error: humanizeError(err?.message || String(err)) };
    }
  });

  const agentSender = e => e.sender===mainWindow?.webContents && e.senderFrame===e.sender.mainFrame;
  ipcMain.handle('ai:session:list',async(e,{bookId,cursor}={})=>{
    if(!agentSender(e)||typeof bookId!=='string'||!bookId)throw new Error('请先打开本书。');
    return cursor === undefined ? {ok:true,sessions:ai.listSessions(bookId)} : {ok:true,...ai.listSessionPage(bookId,cursor)};
  });
  ipcMain.handle('ai:session:restore',async(e,{sessionId,bookId}={})=>{
    try{
      if(!agentSender(e)||typeof bookId!=='string'||!bookId)throw new Error('请先打开本书。');
      const session=await ai.resumeSession(sessionId,{settings:settingsStore.runtime(),bookId});
      return {ok:true,session};
    }catch(err){return {ok:false,error:humanizeError(err?.message||String(err))};}
  });
  ipcMain.handle('ai:session:forget',async(e,{sessionId,bookId}={})=>{
    if(!agentSender(e))throw new Error('不允许的 Agent 历史操作。');
    return {ok:await ai.forgetSession(sessionId,bookId)};
  });
  ipcMain.handle('ai:session:close-book',async(e,{bookId}={})=>{
    if(!agentSender(e))throw new Error('不允许的 Agent 会话操作。');
    await ai.closeBookSessions(bookId);return {ok:true};
  });
  ipcMain.handle('ai:session:update',async(e,{sessionId,bookId,patch}={})=>{
    if(!agentSender(e)||typeof sessionId!=='string'||typeof bookId!=='string')throw new Error('不允许的 Agent 历史更新。');
    return {ok:ai.sessionStore.update(sessionId,bookId,patch||{})};
  });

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
      const error = humanizeError(err?.message || String(err));
      return { ok: false, error };
    }
  });

  ipcMain.handle('ai:abort', async (_e, { sessionId } = {}) => ({ ok: await ai.abort(sessionId) }));

  /* ---------------- 纯文本流（划词改进 / 灵感会） ---------------- */
  const textRuns = new Map();
  ipcMain.handle('ai:stream', async (e, payload = {}) => {
    try {
      if (!agentSender(e)) throw new Error('不允许的调用来源');
      const error = await networkReady;
      if (error) throw error;
      const id = payload?.id;
      if (typeof id !== 'string' || !/^t\d{1,16}$/.test(id)) throw new Error('生成请求无效');
      const sender = e.sender;
      const key = sender.id + ':' + id;
      if (textRuns.has(key)) throw new Error('生成请求已存在');
      const handle = textRunner({
        kind: payload.kind,
        model: String(payload.model || ''),
        profileId: typeof payload.profileId === 'string' ? payload.profileId : '',
        prompt: String(payload.prompt || '').slice(0, 20000),
      });
      textRuns.set(key, handle);
      handle.on((ev) => {
        if (ev.type !== 'delta') textRuns.delete(key);
        try { sender.send('ai:text', { id, ...ev }); } catch { /* 窗口没了 */ }
      });
      return { ok: true, id };
    } catch (err) {
      return { ok: false, error: humanizeError(err?.message || String(err)) };
    }
  });
  ipcMain.handle('ai:stream:abort', async (e, { id } = {}) => {
    if (!agentSender(e)) throw new Error('不允许的调用来源');
    const key = e.sender.id + ':' + id;
    const handle = textRuns.get(key);
    if (handle) { handle.abort(); textRuns.delete(key); }
    return { ok: true };
  });

  /* ---------------- 灵感会：按作品留档 ---------------- */
  ipcMain.handle('writing:rounds:list', async (e, { id } = {}) => {
    if (!agentSender(e) || typeof id !== 'string' || !id) throw new Error('请先打开本书。');
    const file = path.join(dataDir, 'rounds', sanitizeBookId(id) + '.json');
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { ok: true, items: Array.isArray(raw?.items) ? raw.items : [] };
    } catch {
      return { ok: true, items: [] };
    }
  });
  ipcMain.handle('writing:rounds:save', async (e, { id, round } = {}) => {
    if (!agentSender(e) || typeof id !== 'string' || !id) throw new Error('请先打开本书。');
    const clean = sanitizeRound(round);
    if (!clean) throw new Error('这一轮内容无效。');
    const dir = path.join(dataDir, 'rounds');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, sanitizeBookId(id) + '.json');
    let items = [];
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'))?.items;
      if (Array.isArray(raw)) items = raw.filter(r => r && typeof r.id === 'string');
    } catch { /* 无历史轮次 */ }
    const index = items.findIndex(r => r.id === clean.id);
    if (index < 0) items.unshift(clean);
    else items[index] = clean;
    items = items.slice(0, 100);
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ items }, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return { ok: true };
  });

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
  save.then(async()=>{await ai?.shutdown();core?.dispose();app.quit()}).catch(err=>{
    closing=false; if(mainWindow && !mainWindow.isDestroyed())void dialog.showMessageBox(mainWindow,{type:'warning',message:err.message});
  });
});
