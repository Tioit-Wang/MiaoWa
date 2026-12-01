import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import path from 'node:path';

const chrome = [process.env.CHROME_BIN,
  process.env.ProgramFiles && path.join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe'),
  process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'],'Microsoft/Edge/Application/msedge.exe'),
  '/usr/bin/chromium','/usr/bin/google-chrome','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(p => p && existsSync(p));

for (const reduced of [false,true]) test(`sidebar: target-specific commands, persistence and keyboard focus (${reduced ? 'compact, reduced motion' : 'desktop'})`, {skip: !chrome && 'Set CHROME_BIN to run'}, async t => {
  const profile = await mkdtemp(path.join(process.env.PI_SCRATCH_DIR || tmpdir(),'mw-sidebar-'));
  t.after(() => rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const url = new URL('./fixtures/nav-context.html', import.meta.url); url.hash = reduced ? 'test-reduce' : 'test';
  const {stdout} = await promisify(execFile)(chrome, ['--headless','--disable-gpu','--disable-background-networking',
    ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), `--user-data-dir=${profile}`, '--virtual-time-budget=5000',
    ...(reduced ? ['--force-prefers-reduced-motion','--window-size=560,380'] : ['--window-size=1280,820']), '--dump-dom', url.href], {timeout:25000});
  assert.equal(stdout.match(/<output id="result">([^<]*)<\/output>/)?.[1],'PASS');
});
