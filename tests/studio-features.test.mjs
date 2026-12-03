import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SettingsStore } from '../src/main/settings.js';

async function temp(t, prefix) {
  const dir = await mkdtemp(path.join(process.env.PI_SCRATCH_DIR || tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

test('chapter numbering setting is boolean, off by default, and survives restart', async t => {
  const dir = await temp(t, 'mw-studio-settings-');
  const settings = new SettingsStore(dir);
  assert.equal(settings.get().showChapterNumbers, false);
  settings.update({ showChapterNumbers: 'true' });
  assert.equal(settings.get().showChapterNumbers, false);
  settings.update({ showChapterNumbers: true });
  const reopened = new SettingsStore(dir);
  assert.equal(reopened.get().showChapterNumbers, true);
  reopened.update({ showChapterNumbers: 0 });
  assert.equal(reopened.get().showChapterNumbers, true);
  reopened.update({ showChapterNumbers: false });
  assert.equal(new SettingsStore(dir).get().showChapterNumbers, false);
});

const chrome = [process.env.CHROME_BIN,
  process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
  process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'),
  '/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(p => p && existsSync(p));

test('studio: numbering, both drag modes, publishing, and book mutation queue', { skip: !chrome && 'Set CHROME_BIN to run' }, async t => {
  const profile = await temp(t, 'mw-studio-browser-');
  const url = new URL('./fixtures/studio-features.html', import.meta.url);
  const { stdout } = await promisify(execFile)(chrome, ['--headless', '--disable-gpu', '--disable-background-networking',
    ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), '--allow-file-access-from-files',
    `--user-data-dir=${profile}`, '--virtual-time-budget=5000', '--window-size=1280,820', '--dump-dom', url.href], { timeout: 25000 });
  assert.equal(stdout.match(/<output id="result">([^<]*)/)?.[1], 'PASS');
});
