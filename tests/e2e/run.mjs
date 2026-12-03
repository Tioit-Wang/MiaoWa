import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { killTree, processes } from './windows.cjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const driver = path.join(here, 'electron-app.cjs');
const electron = path.join(repo, 'node_modules/electron/dist/electron.exe');
const coreBin = path.join(repo, 'crates/miaowa-core/target/release/miaowa-core.exe');
const debug = path.join(repo, 'crates/miaowa-core/target/debug/miaowa-core.exe');
const require = createRequire(import.meta.url);
const BOOT_MS = 180_000;
const UI_MS = 90_000;
const suites = {
  studio: { prefix: 'ST', count: 8, p1: [8] },
  data: { prefix: 'DATA', count: 15, p1: [2, 10, 11, 14, 15] },
  ai: { prefix: 'AI', count: 9, p1: [8, 9] },
};
const matrix = Object.entries(suites).flatMap(([suite, { prefix, count, p1 }]) =>
  Array.from({ length: count }, (_, i) => ({ suite, id: `E2E-${prefix}-${String(i + 1).padStart(2, '0')}`, priority: p1.includes(i + 1) ? 'P1' : 'P0' })));
const samePath = (a, b) => a && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const errorText = error => error?.stack || String(error);
const usage = 'pnpm test:e2e [--suite studio|data|ai] [--case E2E-XX-01] [--priority P0|P1] [--keep] [--list]';

function parameters(args) {
  const filters = { suite: new Set(), case: new Set(), priority: new Set() };
  const options = { filters, keep: false, list: false, help: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (['--keep', '--list', '--help'].includes(arg)) { options[arg.slice(2)] = true; continue; }
    const [flag, inline] = arg.split('=', 2);
    const key = flag.slice(2);
    if (!flag.startsWith('--') || !Object.hasOwn(filters, key)) throw new Error('未知参数：' + arg);
    const value = inline ?? args[++i];
    if (!value || value.startsWith('--')) throw new Error('缺少参数值：' + flag);
    for (const part of value.split(',')) filters[key].add(key === 'suite' ? part.toLowerCase() : part.toUpperCase());
  }
  for (const name of filters.suite) if (!Object.hasOwn(suites, name)) throw new Error('未知套件：' + name);
  for (const id of filters.case) if (!matrix.some(row => row.id === id)) throw new Error('未知用例：' + id);
  for (const priority of filters.priority) if (!['P0', 'P1'].includes(priority)) throw new Error('未知优先级：' + priority);
  const selected = matrix.filter(row => (!filters.suite.size || filters.suite.has(row.suite)) &&
    (!filters.case.size || filters.case.has(row.id)) && (!filters.priority.size || filters.priority.has(row.priority)));
  if (selected.length === 0) throw new Error('没有用例匹配此筛选');
  return { ...options, selected };
}

function loadSuite(suite) {
  const file = path.join(here, suite + '.cjs');
  if (!fs.existsSync(file)) return { missing: '套件文件还未交付：' + file };
  try {
    const cases = require(file).cases;
    assert(cases && typeof cases === 'object' && !Array.isArray(cases), 'suite must export { cases: {...} }');
    for (const id of Object.keys(cases)) {
      assert(matrix.some(row => row.suite === suite && row.id === id), 'suite registered an unexpected case: ' + id);
    }
    return { file, cases };
  } catch (error) { return { error }; }
}

function caseEnvironment(paths) {
  const readEnv = key => Object.entries(process.env).find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1];
  // Do not inherit model credentials, proxy, preload/debug flags, runtime shims or SDK config.
  const env = {};
  for (const key of ['SystemRoot', 'SystemDrive', 'WINDIR', 'COMSPEC', 'PATHEXT', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'OS', 'SESSIONNAME']) {
    const value = readEnv(key);
    if (value) env[key] = value;
  }
  const systemRoot = env.SystemRoot || 'C:\\Windows';
  const home = path.join(paths.root, 'home');
  const temp = path.join(paths.root, 'tmp');
  const roaming = path.join(home, 'AppData/Roaming');
  const local = path.join(home, 'AppData/Local');
  const sdk = path.join(home, 'sdk');
  for (const folder of [home, temp, roaming, local, sdk]) fs.mkdirSync(folder, { recursive: true });
  const drive = path.parse(home).root.replace(/[\\/]$/, '');
  return {
    ...env,
    Path: [path.join(systemRoot, 'System32'), systemRoot, path.join(systemRoot, 'System32/WindowsPowerShell/v1.0')].join(';'),
    HOME: home, USERPROFILE: home, HOMEDRIVE: drive, HOMEPATH: home.slice(drive.length),
    APPDATA: roaming, LOCALAPPDATA: local, TEMP: temp, TMP: temp, PI_SCRATCH_DIR: paths.root,
    PI_CODING_AGENT_DIR: sdk, XDG_CONFIG_HOME: path.join(home, 'config'), XDG_CACHE_HOME: path.join(home, 'cache'),
  };
}

async function platformBlock() {
  if (process.platform !== 'win32') return '需要 Windows 上的正式 Electron 和交互会话';
  if (Number(process.versions.node.split('.')[0]) !== 24) return '请用 Node.js v24 运行，现在是 ' + process.version;
  if (!fs.existsSync(electron)) return '缺少仓库安装的 Electron；请先运行 pnpm install';
  if (!fs.existsSync(coreBin)) return '缺少标准 release 侧车；请先运行 pnpm run build:core';
  if (fs.existsSync(debug) && fs.statSync(debug).mtimeMs >= fs.statSync(coreBin).mtimeMs) {
    return 'debug 侧车不早于 release，正式应用可能选 debug；请刷新标准 release（必要时 cargo clean 后重新构建）';
  }
  try { assert((await processes('pid', process.pid)).some(row => row.ProcessId === process.pid)); }
  catch (error) { return '当前 Windows 会话无法核验进程归属：' + error.message; }
  return null;
}

let signal = null;
const interrupts = new AbortController();
for (const name of ['SIGINT', 'SIGBREAK', 'SIGTERM']) process.on(name, () => { signal = name; interrupts.abort(); });

async function killOwnedElectron(pid, configFile) {
  const [row] = await processes('pid', pid);
  if (!row) return;
  assert(row.ParentProcessId === process.pid && samePath(row.ExecutablePath, electron) &&
    String(row.CommandLine).toLowerCase().includes(configFile.toLowerCase()), 'refusing to terminate an unverified PID ' + pid);
  try { await killTree(pid); }
  catch (error) { if ((await processes('pid', pid)).length) throw error; }
}

async function runPhase(row, suiteFile, phase, paths, env) {
  const configFile = path.join(paths.artifactDir, 'phase.json');
  json(configFile, { repo, coreBin, id: row.id, phase, suiteFile, paths, bootMs: BOOT_MS, uiMs: UI_MS });
  const begin = Date.now();
  const stdout = fs.openSync(path.join(paths.artifactDir, 'stdout.log'), 'wx');
  const stderr = fs.openSync(path.join(paths.artifactDir, 'stderr.log'), 'wx');
  let child;
  try {
    child = spawn(electron, [driver, configFile], { cwd: repo, env, stdio: ['ignore', stdout, stderr], windowsHide: true });
  } finally { fs.closeSync(stdout); fs.closeSync(stderr); }
  const exited = new Promise(resolve => {
    child.once('error', error => resolve({ error }));
    child.once('exit', (code, bySignal) => resolve({ code, bySignal }));
  });
  console.log(`  phase ${phase} PID ${child.pid ?? '?'} → ${paths.artifactDir}`);
  let exit = await Promise.race([
    exited,
    delay(BOOT_MS + UI_MS + 18000, { timeout: true }, { signal: interrupts.signal, ref: false }).catch(() => ({ interrupted: signal })),
  ]);
  if ((exit.timeout || exit.interrupted) && child.pid) {
    try {
      await killOwnedElectron(child.pid, configFile);
      const outcome = await Promise.race([exited, delay(5000, { unconfirmedExit: true }, { ref: false })]);
      exit = { ...exit, ...outcome };
    } catch (error) { exit = { ...exit, cleanupError: errorText(error) }; }
    if (exit.cleanupError || exit.unconfirmedExit) child.unref();
  }
  let result;
  try { result = read(path.join(paths.artifactDir, 'result.json')); } catch {}
  let proof = result?.proof;
  if (!proof) { try { proof = read(path.join(paths.artifactDir, 'process.json')); } catch {} }
  let sidecarCleanup = null;
  if (proof?.corePid && proof.pid === child.pid) {
    try {
      let [core] = await processes('pid', proof.corePid);
      const isOwned = format => format?.ParentProcessId === child.pid && format.CreationDate === proof.coreCreated && samePath(format.ExecutablePath, coreBin);
      if (isOwned(core)) {
        await delay(250);
        [core] = await processes('pid', proof.corePid);
      }
      if (isOwned(core)) {
        sidecarCleanup = '正式 Electron 退出后，本次侧车未自行退出，已执行独立清理';
        await killTree(proof.corePid);
        if ((await processes('pid', proof.corePid)).some(isOwned)) sidecarCleanup += '；侧车仍存在';
      }
    } catch (error) { sidecarCleanup = '无法验证/清理正式侧车：' + error.message; }
  }
  const resultValid = result && result.id === row.id && result.phase === phase && result.pid === child.pid;
  let status = 'FAIL', reason;
  if (exit.timeout) reason = '阶段或应用退出超时';
  else if (exit.interrupted) reason = '运行被中断：' + exit.interrupted;
  else if (exit.error) { status = 'BLOCK_ENV'; reason = errorText(exit.error); }
  else if (sidecarCleanup) reason = sidecarCleanup;
  else if (resultValid && result.status === 'PASS' && proof?.corePid && exit.code === 0) status = 'PASS';
  else if (resultValid && result.status === 'BLOCK_ENV' && exit.code === 2) { status = 'BLOCK_ENV'; reason = result.error?.message; }
  else reason = resultValid && result.error?.message || `没有成功完成正式阶段（Electron exit=${exit.code ?? exit.bySignal ?? '?'})`;
  if (exit.cleanupError) reason = `${reason}；${exit.cleanupError}`;
  const summary = { phase, status, reason, code: exit.code, signal: exit.bySignal, elapsedMs: Date.now() - begin,
    pid: child.pid, corePid: proof?.corePid ?? null, coreCreated: proof?.coreCreated ?? null, lastStep: result?.lastStep, artifactDir: paths.artifactDir };
  json(path.join(paths.artifactDir, 'supervisor.json'), summary);
  return summary;
}

async function runCase(row, suite, runRoot, keep) {
  if (suite.error) return { ...row, status: 'FAIL', reason: errorText(suite.error) };
  const entry = suite.cases?.[row.id];
  if (!entry) return { ...row, status: 'BLOCK_ENV', reason: suite.missing || '预期用例未注册' };
  if (entry.priority !== row.priority || !Array.isArray(entry.phases) || entry.phases.length === 0 || entry.phases.some(fn => typeof fn !== 'function')) {
    return { ...row, status: 'FAIL', reason: '用例优先级或 phases 与共享契约不符' };
  }
  const root = fs.mkdtempSync(path.join(runRoot, row.id + '-'));
  const dataDir = path.join(root, 'library');
  const profile = path.join(root, 'profile');
  const artifacts = path.join(root, 'artifacts');
  for (const folder of [dataDir, profile, artifacts]) fs.mkdirSync(folder);
  json(path.join(profile, 'settings.json'), { onboardingDone: true, locale: 'zh-CN', network: { mode: 'none' } });
  const env = caseEnvironment({ root });
  const phases = [];
  let outcome;
  for (let phase = 1; phase <= entry.phases.length; phase++) {
    const artifactDir = path.join(artifacts, 'phase-' + phase);
    fs.mkdirSync(artifactDir);
    try { outcome = await runPhase(row, suite.file, phase, { root, dataDir, profile, artifactDir }, env); }
    catch (error) { outcome = { phase, status: 'FAIL', reason: errorText(error), artifactDir }; }
    if (outcome.status === 'PASS' && phases.some(old => old.pid === outcome.pid || (old.corePid === outcome.corePid && old.coreCreated === outcome.coreCreated))) {
      outcome = { ...outcome, status: 'FAIL', reason: '跨阶段没有获得新 Electron/Rust 进程' };
    }
    if (signal && phase < entry.phases.length && outcome.status === 'PASS') {
      outcome = { ...outcome, status: 'FAIL', reason: '跨阶段运行被中断：' + signal };
    }
    phases.push(outcome);
    if (outcome.status !== 'PASS' || signal) break;
  }
  const { status, reason } = outcome;
  const saved = status !== 'PASS' || keep;
  if (saved) json(path.join(artifacts, 'case.json'), { ...row, status, reason, phases });
  else fs.rmSync(root, { force: true, recursive: true, maxRetries: 6, retryDelay: 150 });
  return { ...row, status, reason, phases, ...(saved && { artifactDir: artifacts }) };
}

async function main() {
  const options = parameters(process.argv.slice(2));
  if (options.help) { console.log(usage); return; }
  if (options.list) { for (const row of options.selected) console.log(row.id, row.priority, row.suite); return; }
  const block = await platformBlock();
  const cache = Object.fromEntries([...new Set(options.selected.map(r => r.suite))].map(name => [name, loadSuite(name)]));
  const scratch = path.resolve(process.env.PI_SCRATCH_DIR || os.tmpdir());
  const runRoot = fs.mkdtempSync(path.join(scratch, 'miaowa-e2e-'));
  const run = { repo, node: process.version, platform: process.platform, startedAt: new Date().toISOString(),
    release: block ? null : { path: coreBin, sha256: digest(coreBin) }, electron, selected: options.selected, results: [] };
  console.log(`E2E ${options.selected.length}/${matrix.length} cases · ${runRoot}`);
  for (const row of options.selected) {
    const reason = block || (signal ? '未运行：运行被中断 ' + signal : null);
    let result;
    try { result = reason ? { ...row, status: 'BLOCK_ENV', reason } : await runCase(row, cache[row.suite], runRoot, options.keep); }
    catch (error) { result = { ...row, status: 'FAIL', reason: errorText(error) }; }
    run.results.push(result);
    console.log(`${result.id} ${result.priority} ${result.status}${result.reason ? ' — ' + result.reason.split('\n')[0] : ''}${result.artifactDir ? ' · ' + result.artifactDir : ''}`);
    json(path.join(runRoot, 'run.json'), run);
  }
  const totals = Object.fromEntries(['PASS', 'FAIL', 'BLOCK_ENV'].map(status => [status, run.results.filter(r => r.status === status).length]));
  console.log(`PASS ${totals.PASS} · FAIL ${totals.FAIL} · BLOCK_ENV ${totals.BLOCK_ENV} · ${matrix.length - options.selected.length} not selected`);
  console.log(`结果：${path.join(runRoot, 'run.json')}`);
  if (signal || totals.FAIL || totals.BLOCK_ENV) process.exitCode = 1;
}

main().catch(error => { console.error(errorText(error)); console.error(usage); process.exitCode = 1; });
