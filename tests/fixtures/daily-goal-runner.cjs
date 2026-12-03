/* Runs the daily-goal frontend fixture in real Chromium and a real Web Worker. */
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function core(cmd, args) {
  const {MW_DAILY_TEST_CORE: exe, MW_DAILY_TEST_DB: db} = process.env;
  const output = execFileSync(exe, ['--data-dir=' + db], {
    input: JSON.stringify({id: 1, cmd, args}) + '\n', encoding: 'utf8', timeout: 10000, windowsHide: true,
  });
  const reply = output.trim().split(/\r?\n/).map(line => JSON.parse(line)).find(row => row.id === 1);
  if (!reply?.ok) throw Error(reply?.error || output);
  return reply.data;
}

app.setPath('userData', process.env.MW_DAILY_TEST_PROFILE);
app.commandLine.appendSwitch('disable-gpu');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, backgroundThrottling: false } });
  await win.loadFile(path.join(__dirname, 'daily-goal.html'));
  win.webContents.debugger.attach('1.3');
  if (process.env.MW_DAILY_TEST_CORE) {
    await win.webContents.debugger.sendCommand('Emulation.setTimezoneOverride', { timezoneId: 'UTC' });
    const book = core('read_book', {id: 'restart'});
    const input = JSON.stringify([book, process.env.MW_DAILY_TEST_NOW]);
    const [cmd, args] = await win.webContents.executeJavaScript('beginRestartCheck(...' + input + ')');
    const result = core(cmd, args);
    const view = await win.webContents.executeJavaScript('finishRestartCheck(' + JSON.stringify(result) + ')');
    console.log('MW_DAILY_TEST ' + JSON.stringify({goal: book.dailyWordGoal, request: [cmd, args], view}));
    app.exit(0);
    return;
  }
  const rows = [];
  for (const [zone, dates] of [
    ['Asia/Shanghai', [
      ['Shanghai previous local day before 16:00Z', '2025-01-01T15:59:59Z', '2024-12-31T16:00:00Z', '2025-01-01T16:00:00Z'],
      ['Shanghai next local day at 16:00Z', '2025-01-01T16:00:00Z', '2025-01-01T16:00:00Z', '2025-01-02T16:00:00Z'],
    ]],
    ['America/Los_Angeles', [
      ['same UTC instant is still Jan 1 in LA', '2025-01-01T16:00:00Z', '2025-01-01T08:00:00Z', '2025-01-02T08:00:00Z'],
    ]],
    ['America/New_York', [
      ['spring forward spans 23h', '2025-03-09T16:00:00Z', '2025-03-09T05:00:00Z', '2025-03-10T04:00:00Z'],
      ['fall back first 01:30 spans 25h', '2025-11-02T05:30:00Z', '2025-11-02T04:00:00Z', '2025-11-03T05:00:00Z'],
      ['fall back second 01:30 uses same range', '2025-11-02T06:30:00Z', '2025-11-02T04:00:00Z', '2025-11-03T05:00:00Z'],
    ]],
    ['America/Sao_Paulo', [
      ['DST jump at midnight starts at first local instant', '2018-11-04T16:00:00Z', '2018-11-04T03:00:00Z', '2018-11-05T02:00:00Z'],
    ]],
    ['UTC', []],
  ]) {
    await win.webContents.debugger.sendCommand('Emulation.setTimezoneOverride', { timezoneId: zone });
    rows.push(...await win.webContents.executeJavaScript(`runDateChecks(${JSON.stringify(dates)})`));
  }
  rows.push(...await win.webContents.executeJavaScript('runFrontendChecks()'));
  console.log('MW_DAILY_TEST ' + JSON.stringify(rows));
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
