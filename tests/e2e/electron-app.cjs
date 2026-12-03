'use strict';

const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHarness } = require('./harness.cjs');

const configPath = process.argv[2];
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const { paths, id, phase, suiteFile, bootMs, uiMs } = config;
const reportPath = path.join(paths.artifactDir, 'result.json');
assert(Number.isSafeInteger(bootMs) && bootMs > 0 && Number.isSafeInteger(uiMs) && uiMs > 0, 'invalid phase deadlines');
assert.equal(path.dirname(path.resolve(configPath)), paths.artifactDir);
for (const name of ['dataDir', 'profile', 'artifactDir']) {
  const relative = path.relative(paths.root, paths[name]);
  assert(relative && !relative.startsWith('..') && !path.isAbsolute(relative), `unsafe ${name}`);
}
for (const directory of ['crash-dumps', 'chromium-logs']) fs.mkdirSync(path.join(paths.root, directory), { recursive: true });
app.setPath('userData', paths.profile);
app.setPath('sessionData', paths.profile);
app.setPath('crashDumps', path.join(paths.root, 'crash-dumps'));
app.setPath('logs', path.join(paths.root, 'chromium-logs'));
app.setPath('temp', process.env.TEMP);
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('no-proxy-server');
// Chromium matches bare resolver hosts; HTTP URLs still use brackets around ::1.
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE ::1');
process.argv.push('--data-dir=' + paths.dataDir);

const h = createHarness(config, () => armWatchdog(uiMs, false));
const errorOf = error => ({ message: String(error?.message || error), stack: error?.stack, code: error?.code });
let ending = false;
function saveResult(status, error) {
  const result = { id, phase, status, pid: process.pid, launched: Boolean(h.win), proof: h.proof ?? null, lastStep: h.lastStep, ...(error && { error: errorOf(error) }) };
  fs.writeFileSync(reportPath, JSON.stringify(result, null, 2));
  h.log(status, result);
}
async function stop(status, error) {
  if (ending) return;
  ending = true;
  try {
    if (error) await Promise.race([h.captureFailure(), h.delay(2500)]);
    saveResult(status, error);
  } catch (captureError) {
    console.error(captureError);
    try { saveResult(status, error); } catch {}
  }
  if (status === 'PASS') {
    // The product's before-quit handler flushes the editor, shuts down AI and disposes the core.
    app.quit();
  } else {
    // Give the owned sidecar a bounded chance to exit. Node supervises hung phases.
    await Promise.race([h.stopOwnedCore().catch(e => console.error(e)), h.delay(3000)]);
    app.exit(status === 'BLOCK_ENV' ? 2 : 1);
  }
}
const fail = error => void stop(error?.code === 'E2E_BLOCK_ENV' ? 'BLOCK_ENV' : 'FAIL', error);
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
let watchdog;
function armWatchdog(ms, boot) {
  clearTimeout(watchdog);
  watchdog = setTimeout(() => {
    const status = boot ? 'BLOCK_ENV' : 'FAIL';
    void stop(status, new Error((boot ? 'formal app bootstrap' : 'UI phase') + ' deadline exceeded (' + ms + ' ms)'));
  }, ms);
  watchdog.unref();
}
armWatchdog(bootMs, true);

// No top-level await: Electron must enter its ready lifecycle before importing the product.
app.whenReady().then(async () => {
  h.log('phase started', { phase, pid: process.pid, electron: process.versions.electron, paths });
  const run = require(suiteFile).cases[id].phases[phase - 1];
  await run(h);
  assert(h.proof, 'phase did not launch and verify the formal Electron app and Rust sidecar');
  await stop('PASS');
}).catch(fail);
