import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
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
