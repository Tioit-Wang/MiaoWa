import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {execFile, spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import path from 'node:path';

// Run the same fixture in an interactive browser when inspecting the panel manually.
const chrome = [process.env.CHROME_BIN,
  process.env.ProgramFiles && path.join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe'),
  process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'],'Microsoft/Edge/Application/msedge.exe'),
  '/usr/bin/chromium','/usr/bin/google-chrome','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(p => p && existsSync(p));

for (const [fixture, scenario] of [
  ['ai-panel-stream', 'thinking and tool rows follow streamed lifecycle events'],
  ['ai-panel-history-pages', 'AI history pagination opens the 31st and oldest record without mixing pages'],
  ['library-settings', 'appearance, book skills, transfers and history share the correct state'],
  ['model-settings', 'provider overview, responsive model lists and draft edits'],
  ['chat-switch-notice', 'switch notices are immediate, session-scoped and confirmed'],
  ['extension-settings', 'fixed skill inventory, per-book switches and graphical MCP editor'],
]) test('browser: ' + scenario, {skip: !chrome && 'Set CHROME_BIN to run the DOM test'}, async t => {
  const profile = await mkdtemp(path.join(process.env.PI_SCRATCH_DIR || tmpdir(),'mw-stream-ui-'));
  t.after(() => rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const {stdout} = await promisify(execFile)(chrome, ['--headless','--disable-gpu','--disable-background-networking',
    ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), `--user-data-dir=${profile}`, '--dump-dom',
    new URL(`./fixtures/${fixture}.html`, import.meta.url).href], {timeout:20000});
  assert.equal(stdout.match(/<output id="result">([^<]*)<\/output>/)?.[1],'PASS');
});

test('browser: AI tabs close by keyboard, scroll independently, and restore live sessions',
  {skip: !chrome && 'Set CHROME_BIN to run the DOM test', timeout:30000}, async t => {
    const profile = await mkdtemp(path.join(process.env.PI_SCRATCH_DIR || tmpdir(),'mw-tab-ui-'));
    const url = new URL('./fixtures/ai-panel-tabs.html?keyboard', import.meta.url).href;
    const browser = spawn(chrome, ['--headless','--disable-gpu','--disable-background-networking',
      ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), '--user-data-dir='+profile, '--remote-debugging-port=0', url], {stdio:'ignore'});
    const exited = new Promise(resolve => { browser.once('exit',resolve); browser.once('error',resolve); });
    let ws;
    t.after(async () => {
      ws?.close(); browser.kill(); await exited;
      await rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:100});
    });
    async function until(fn) {
      for (let i=0;i<200;i++) {
        const value = await fn();
        if (value) return value;
        await new Promise(r=>setTimeout(r,50));
      }
      assert.fail('Chrome did not reach the expected test state');
    }
    const port = await until(async () => (await readFile(path.join(profile,'DevToolsActivePort'),'utf8').catch(()=>'' )).split(/\r?\n/)[0]);
    const page = await until(async () => {
      const pages = await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
      return pages.find(p => p.url === url);
    });
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve,reject) => {
      ws.addEventListener('open',resolve,{once:true}); ws.addEventListener('error',reject,{once:true});
    });
    const pending = new Map(); let nextId = 0;
    ws.addEventListener('message',e => {
      const {id, result, error} = JSON.parse(e.data);
      const call = pending.get(id);
      if (call) { pending.delete(id); error ? call.reject(Error(error.message)) : call.resolve(result); }
    });
    const command = (method, params) => {
      const id=++nextId, call=Promise.withResolvers();
      pending.set(id,call); ws.send(JSON.stringify({id,method,params})); return call.promise;
    };
    const evaluate = async expression => (await command('Runtime.evaluate',{expression,returnByValue:true})).result.value;
    await until(() => evaluate('document.documentElement.dataset.keyboardReady'));
    assert.equal(await evaluate('document.activeElement.className'),'ai-tab-x');
    const enter = {key:'Enter', code:'Enter', windowsVirtualKeyCode:13};
    await command('Input.dispatchKeyEvent',{...enter,type:'keyDown',text:'\r'});
    await command('Input.dispatchKeyEvent',{...enter,type:'keyUp'});
    const result = await until(async () => {
      const value = await evaluate('document.querySelector("#result").textContent');
      return value !== 'PENDING' && value;
    });
    assert.equal(result,'PASS');
  });
