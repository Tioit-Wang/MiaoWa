'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const execute = promisify(execFile);
const systemRoot = process.env.SystemRoot || 'C:\\Windows';

function powershell(args, timeout = 12000) {
  return execute(path.join(systemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args,
  ], { windowsHide: true, timeout, maxBuffer: 1024 * 1024 });
}

async function processes(mode, pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('invalid E2E process id');
  if (mode !== 'pid' && mode !== 'children') throw new Error('invalid E2E process lookup');
  const filter = (mode === 'pid' ? 'ProcessId' : 'ParentProcessId') + ' = ' + pid;
  const script = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); " +
    "ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter '" + filter + "' | ForEach-Object { " +
    "[ordered]@{ProcessId=$_.ProcessId;ParentProcessId=$_.ParentProcessId;ExecutablePath=$_.ExecutablePath;CommandLine=$_.CommandLine;CreationDate=$_.CreationDate.ToUniversalTime().ToString('o')} })";
  const { stdout } = await powershell(['-Command', script]);
  return JSON.parse(stdout);
}

function killTree(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('invalid E2E process id');
  return execute(path.join(systemRoot, 'System32/taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 10000 });
}

module.exports = { powershell, processes, killTree };
