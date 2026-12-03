import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import path from 'node:path';

const chrome = [process.env.CHROME_BIN,
  process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
  process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'),
  '/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(p => p && existsSync(p));

for (const scenario of ['desktop', 'compact', 'pagination', 'errors', 'restore', 'published']) {
  test('chapter history in Chromium: ' + scenario, {skip: !chrome && 'Set CHROME_BIN to run'}, async t => {
    const profile = await mkdtemp(path.join(process.env.PI_SCRATCH_DIR || tmpdir(), 'mw-history-'));
    t.after(() => rm(profile, {recursive:true, force:true, maxRetries:5, retryDelay:100}));
    const url = new URL('./fixtures/chapter-history.html', import.meta.url);
    url.hash = scenario;
    const {stdout} = await promisify(execFile)(chrome, ['--headless', '--disable-gpu', '--disable-background-networking',
      ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), `--user-data-dir=${profile}`, '--virtual-time-budget=5000',
      scenario === 'compact' ? '--window-size=560,420' : '--window-size=1280,820', '--dump-dom', url.href,
    ], {timeout:25000});
    assert.equal(stdout.match(/<output id="result">([^<]*)<\/output>/)?.[1], 'PASS');
  });
}
