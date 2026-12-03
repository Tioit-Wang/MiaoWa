'use strict';

const { BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const { powershell, processes } = require('./windows.cjs');

const samePath = (a, b) => typeof a === 'string' && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const encoded = value => JSON.stringify(value) ?? 'undefined';
function localNetwork(url) {
  try {
    const u = new URL(url);
    return ['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol) && ['127.0.0.1', '[::1]'].includes(u.hostname);
  } catch { return false; }
}

function keyOf(key) {
  if (/^[a-z]$/i.test(key)) return { key, code: 'Key' + key.toUpperCase(), windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) };
  if (/^[0-9]$/.test(key)) return { key, code: 'Digit' + key, windowsVirtualKeyCode: key.charCodeAt(0) };
  if (key === 'Backslash' || key === '\\') return { key: '\\', code: 'Backslash', windowsVirtualKeyCode: 220 };
  const known = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46, Home: 36, End: 35, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, PageUp: 33, PageDown: 34, ' ': 32, F5: 116 };
  assert(Object.hasOwn(known, key), 'unsupported CDP key: ' + key);
  return { key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: known[key] };
}

function createHarness({ paths, phase, repo, coreBin, id }, onBoot) {
  const h = { paths: Object.freeze(paths), phase, pid: process.pid, corePid: null, proof: null, win: null, lastStep: 'bootstrap', delay };
  const network = [];
  const renderer = [];
  let launched = false;
  h.log = (label, value = undefined) => {
    h.lastStep = label;
    console.log('MW_E2E ' + JSON.stringify({ id, phase, at: new Date().toISOString(), label, value }));
  };
  h.block = reason => { throw Object.assign(new Error(reason), { code: 'E2E_BLOCK_ENV' }); };
  h.until = async (label, probe, timeoutMs = 8000) => {
    h.log('wait: ' + label);
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const remaining = Math.max(1, end - Date.now());
      let timer;
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out: ' + label)), remaining); });
      try {
        const result = await Promise.race([Promise.resolve().then(probe), timeout]);
        if (result) return result;
      } finally { clearTimeout(timer); }
      if (Date.now() < end) await delay(Math.min(50, end - Date.now()));
    }
    throw new Error('timed out: ' + label);
  };

  function contents() {
    assert(h.win && !h.win.isDestroyed(), 'the formal product window is unavailable');
    return h.win.webContents;
  }
  h.eval = (fn, ...args) => {
    assert.equal(typeof fn, 'function', 'h.eval requires a serializable function');
    return contents().executeJavaScript('(' + fn.toString() + ')(' + args.map(encoded).join(',') + ')');
  };
  h.cdp = (method, params = {}) => contents().debugger.sendCommand(method, params);
  h.launch = async () => {
    assert(!launched, 'launch may only be called once per phase');
    launched = true;
    const main = path.join(repo, 'src/main/index.js');
    const preload = path.join(repo, 'src/preload/index.cjs');
    const url = pathToFileURL(path.join(repo, 'src/renderer/index.html')).href;
    const guardSession = ses => ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (details, callback) => {
      const allowed = localNetwork(details.url);
      const entry = { type: details.resourceType, allowed, url: new URL(details.url).origin };
      if (network.length < 300) network.push(entry);
      if (!allowed) console.warn('MW_E2E_NETWORK_BLOCK ' + JSON.stringify(entry));
      callback({ cancel: !allowed });
    });
    require('electron').app.on('session-created', guardSession);
    guardSession(session.defaultSession);
    // Most model/API traffic uses Electron session.fetch. Also block unexpected Node fetches
    // (redirects are inspected at each hop; a redirect cannot escape loopback).
    const nativeFetch = globalThis.fetch;
    globalThis.fetch = (resource, options) => {
      const target = resource instanceof Request ? resource.url : String(resource);
      if (!localNetwork(target)) return Promise.reject(new Error('E2E network blocked non-loopback fetch'));
      return nativeFetch(resource, { ...options, redirect: 'error' });
    };
    h.log('import product main', main);
    await import(pathToFileURL(main).href);
    h.win = await h.until('formal product window', () => BrowserWindow.getAllWindows()[0], 45000);
    const wc = contents();
    wc.on('console-message', (_event, details) => {
      if (renderer.length < 500) renderer.push({ level: details.level, sourceId: details.sourceId, lineNumber: details.lineNumber, message: details.message });
      if (['warning', 'error'].includes(details.level)) console.error('MW_E2E_RENDERER ' + JSON.stringify(renderer.at(-1)));
    });
    wc.on('render-process-gone', (_event, details) => console.error('MW_E2E_RENDER_PROCESS_GONE ' + JSON.stringify(details)));
    await h.until('formal renderer and preload loaded', () => wc.getURL() === url && !wc.isLoadingMainFrame(), 35000);
    const preferences = wc.getLastWebPreferences();
    assert(preferences.contextIsolation && !preferences.nodeIntegration, 'formal renderer isolation must be active');
    wc.debugger.attach('1.3');
    const scripts = new Set();
    const scriptListener = (_event, method, data) => {
      if (method !== 'Debugger.scriptParsed' || !data.url) return;
      try { scripts.add(data.url.startsWith('file:') ? fileURLToPath(data.url) : data.url); } catch {}
    };
    wc.debugger.on('message', scriptListener);
    try { await h.cdp('Debugger.enable'); }
    finally {
      await h.cdp('Debugger.disable');
      wc.debugger.off('message', scriptListener);
    }
    const preloadProof = { preferences: preferences.preload ?? null,
      script: [...scripts].find(script => samePath(script, preload)) ?? null };
    h.log('formal preload evidence', preloadProof);
    if (preferences.preload) assert(samePath(preferences.preload, preload), 'unexpected preload path: ' + preferences.preload);
    assert(preloadProof.script || samePath(preloadProof.preferences, preload), 'formal preload path was not observed');
    const handshake = await h.until('formal preload info and real sidecar ping', async () => h.eval(async () => {
      if (!window.miaowa?.info) return false;
      const info = await window.miaowa.info();
      const ping = await window.miaowa.invoke('ping');
      const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content;
      return { info, ping, csp };
    }), 12000);
    assert(samePath(handshake.info.dataDir, paths.dataDir) && samePath(handshake.ping.dataDir, paths.dataDir), 'real app and sidecar must use the case library');
    assert(samePath(handshake.info.settingsDir, paths.profile), 'real app must use the case profile');
    if (!samePath(handshake.info.coreBin, coreBin)) h.block('正式应用未选标准 release 侧车；请先运行 pnpm run build:core');
    assert.match(handshake.csp, /default-src 'self'/, 'formal renderer CSP must be enabled');
    let found;
    try { found = await processes('children', process.pid); }
    catch (error) { h.block('无法核对测试 Electron 的 Rust 子进程：' + error.message); }
    const cores = found.filter(row => samePath(row.ExecutablePath, coreBin));
    assert.equal(cores.length, 1, 'expected exactly one standard Rust child process');
    assert(String(cores[0].CommandLine).toLowerCase().includes(('--data-dir=' + paths.dataDir).toLowerCase()), 'Rust command line must include isolated --data-dir');
    h.corePid = cores[0].ProcessId;
    h.proof = { pid: h.pid, corePid: h.corePid, coreCreated: cores[0].CreationDate, rendererPid: wc.getOSProcessId(), main, preload, preloadProof, url, ...handshake };
    fs.writeFileSync(path.join(paths.artifactDir, 'process.json'), JSON.stringify(h.proof, null, 2));
    h.log('formal app proved', h.proof);
    onBoot();
    return h.win;
  };

  h.click = async (selector, index = 0) => {
    h.log('click', { selector, index });
    const point = await h.eval((sel, i) => {
      const node = document.querySelectorAll(sel)[i];
      if (!node) return { error: 'element not found' };
      node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      const r = node.getBoundingClientRect();
      const left = Math.max(0, r.left), top = Math.max(0, r.top);
      const right = Math.min(innerWidth, r.right), bottom = Math.min(innerHeight, r.bottom);
      if (left >= right || top >= bottom) return { error: 'element is not visible', rect: r.toJSON() };
      const x = (left + right) / 2, y = (top + bottom) / 2;
      const hit = document.elementFromPoint(x, y);
      return node === hit || node.contains(hit) ? { x, y } : { error: 'element is obscured', hit: hit?.outerHTML?.slice(0, 180) };
    }, selector, index);
    assert(!point.error, selector + '[' + index + ']: ' + JSON.stringify(point));
    const position = { x: point.x, y: point.y };
    await h.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...position });
    await h.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...position, button: 'left', buttons: 1, clickCount: 1 });
    await h.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...position, button: 'left', buttons: 0, clickCount: 1 });
  };
  h.key = async (key, modifiers = 0) => {
    h.log('key', { key, modifiers });
    const spec = { ...keyOf(key), modifiers };
    const text = key === 'Enter' ? '\r' : spec.key.length === 1 ? spec.key : '';
    if (text && !(modifiers & 7)) {
      await h.cdp('Input.dispatchKeyEvent', { ...spec, type: 'keyDown', text, unmodifiedText: text });
    } else {
      await h.cdp('Input.dispatchKeyEvent', { ...spec, type: 'rawKeyDown' });
    }
    await h.cdp('Input.dispatchKeyEvent', { ...spec, type: 'keyUp' });
  };
  h.text = text => { h.log('type text', { chars: String(text).length }); return h.cdp('Input.insertText', { text }); };
  h.wheel = (x, y, deltaX, deltaY) => h.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY });
  h.close = async () => {
    if (!h.win || h.win.isDestroyed()) return;
    h.log('close product window');
    h.win.close();
    await h.until('product close after editor flush', () => h.win.isDestroyed(), 16000);
  };
  h.confirmRestore = async (version, accept) => {
    assert(h.win && !h.win.isDestroyed() && h.proof, 'native dialog requires verified app');
    assert(Number.isSafeInteger(version) && version > 0 && typeof accept === 'boolean', 'invalid native confirmation arguments');
    const action = accept ? 'confirm' : 'cancel';
    h.log('wait native restore ' + action, { version, electronPid: h.pid });
    try {
      const { stdout } = await powershell(['-File', path.join(__dirname, 'confirm-restore.ps1'), '-ElectronPid', String(h.pid), '-Version', String(version), '-Action', action], 25000);
      const result = stdout.trim();
      assert.match(result, /WIN32_RESTORE_INVOKED/);
      h.log('native restore ' + action, result);
      return result;
    } catch (error) {
      console.error('MW_E2E_NATIVE ' + JSON.stringify({ error: error.message, stdout: error.stdout, stderr: error.stderr }));
      if (/E2E_NO_INTERACTIVE_DESKTOP/.test(String(error.stderr))) h.block('当前会话无法访问交互式 Windows 桌面');
      throw error;
    }
  };
  h.captureFailure = async () => {
    fs.writeFileSync(path.join(paths.artifactDir, 'renderer.json'), JSON.stringify({ renderer, network }, null, 2));
    if (!h.win || h.win.isDestroyed()) return;
    await Promise.allSettled([
      contents().capturePage().then(image => fs.writeFileSync(path.join(paths.artifactDir, 'window.png'), image.toPNG())),
      h.eval(() => ({ title: document.title, url: location.href, dom: document.body.innerText.slice(0, 20000) })).then(view => fs.writeFileSync(path.join(paths.artifactDir, 'window.json'), JSON.stringify(view, null, 2))),
    ]);
  };
  h.stopOwnedCore = async () => {
    if (!h.corePid) return;
    const [row] = await processes('pid', h.corePid);
    if (row?.ParentProcessId === h.pid && row.CreationDate === h.proof?.coreCreated && samePath(row.ExecutablePath, coreBin)) process.kill(h.corePid);
  };
  return h;
}

module.exports = { createHarness };
