/* Inert fake IPC only; the renderer, HTML parser and Worker are production code. */
const WallDate = Date;
let currentTime = '2025-01-01T12:00:00Z';
window.Date = class extends WallDate {
  constructor(...args) { super(...(args.length ? args : [currentTime])); }
};
let requests = [], invoke = null, requestCount = 0;
window.miaowa = {invoke: (...args) => {
  requestCount++;
  if (invoke) return invoke(...args);
  return new Promise((resolve, reject) => requests.push({args, resolve, reject}));
}};
const setLocale = locale => { MW_I18N.setLocale(locale); MW_I18N.apply(document); };
const holder = document.querySelector('#daily-goal'), words = document.querySelector('#foot-goal');
const target = document.querySelector('#foot-goal-target'), bar = document.querySelector('#goal-bar');
const panel = document.querySelector('[data-book-daily-goal]');
const refresh = (id, dailyWordGoal = 10, rev = 1) => MW_DAILY_GOAL.refresh(id ? {id, dailyWordGoal, rev} : null);
const pair = (before, after, chapterId = 'a') => ({chapterId, before, after});
const reply = (req, pairs, rev = 1) => req.resolve({rev, pairs});
const pause = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));
const value = () => Number(words.textContent.replaceAll(',', ''));
const equal = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw Error(JSON.stringify({actual: a, expected: b})); };
async function until(pred) {
  const start = performance.now();
  while (!pred()) {
    if (performance.now() - start > 3500) throw Error('timed out: ' + holder.textContent + ' ' + holder.title);
    await pause(5);
  }
}
const nextRequest = async () => { await until(() => requests.length); return requests.shift(); };
const count = async (pairs, expected, goal = 10, rev = 1, id = 'book') => {
  refresh(id, goal, rev);
  reply(await nextRequest(), pairs, rev);
  await until(() => value() === expected);
};
async function check(rows, name, fn) {
  refresh(null); requests = []; invoke = null; currentTime = '2025-01-01T12:00:00Z';
  requestCount = 0; setLocale('zh-CN');
  try { await fn(); rows.push({name}); }
  catch (error) { rows.push({name, error: error.stack}); }
  finally { refresh(null); }
}

window.runDateChecks = async cases => {
  const rows = [];
  for (const [name, now, from, to] of cases) await check(rows, name, async () => {
    currentTime = now;
    refresh('date');
    const req = await nextRequest();
    equal(req.args, ['read_daily_chapter_pairs', {id: 'date', from, to}]);
    reply(req, []);
    await until(() => value() === 0);
  });
  return rows;
};

window.runFrontendChecks = async () => {
  const rows = [];
  for (const [name, pairs, expected] of [
    ['empty backend selection (including single genuine saves) is zero', [], 0],
    ['first blank saved version then written', [pair('', '<p>甲乙</p>')], 2],
    ['first saved content is not counted', [pair('<p>旧作</p>', '<p>旧作新稿</p>')], 2],
    ['identical endpoints after interim changes were withdrawn', [pair('旧正文', '旧正文')], 0],
    ['pure deletion including boundaries', [pair('甲旧正文乙', '旧正文')], 0],
    ['replacement with no size increase', [pair('甲旧🌳丁', '甲新🌊丁')], 2],
    ['shorter result with a new supplement', [pair('甲乙丙丁', '甲𠀀')], 1],
    ['Unicode code points, not code units or graphemes', [pair('', '𠀀 👩‍💻 é')], 6],
    ['Unicode whitespace is ignored', [pair('甲乙', '<p>甲	&nbsp;&#x3000;<br>乙</p>')], 0],
    ['HTML attributes, comments, inert content and formatting are ignored', [pair('甲乙', '<div><!--comment--><span title="3 > 1">甲</span><script>ignored</script><style>ignored</style><template>ignored</template><p>乙</p></div>')], 0],
    ['HTML numeric and named entities and multi-code-point named entity', [pair('', '&amp;&#38;&#x20000;&eacute;&NotEqualTilde;')], 6],
    ['entities decode once; escaped tags remain literal prose', [pair('<b>甲</b>', '&lt;b&gt;甲&lt;/b&gt;')], 7],
    ['repeat and reordering use optimal alignment', [pair('甲甲乙乙甲', '乙乙甲甲乙')], 2],
    ['sum per chapter, not by aggregate book length', [pair('始', '始&copy;🌊', 'one'), pair('甲乙丙丁', '甲壹', 'two'), pair('丙丁', '丙', 'three')], 3],
  ]) await check(rows, name, () => count(pairs, expected));
  await check(rows, 'goal zero keeps the real numerator without slash or progress', async () => {
    await count([pair('', '五')], 1, 0);
    equal(holder.textContent, '今日 1');
    equal([target.hidden, bar.parentElement.hidden], [true, true]);
  });
  await check(rows, 'progress renders 0%, partial and capped over-goal', async () => {
    await count([], 0, 4);
    equal([target.textContent, bar.style.width, bar.parentElement.hidden], ['/4', '0%', false]);
    await count([pair('', '甲乙')], 2, 4, 2);
    equal(bar.style.width, '50%');
    await count([pair('', '甲乙丙丁戊')], 5, 4, 3);
    equal([value(), bar.style.width, bar.parentElement.getAttribute('aria-valuenow')], [5, '100%', '4']);
  });
  await check(rows, 'goal-only refresh reuses count and duplicate requests coalesce', async () => {
    refresh('book', 10); refresh('book', 20);
    reply(await nextRequest(), [pair('', '章章章章')]);
    await until(() => value() === 4);
    refresh('book', 5); await pause(20);
    equal([requests.length, value(), bar.style.width], [0, 4, '80%']);
  });
  await check(rows, 'slow first book IPC response cannot overwrite the second', async () => {
    refresh('old'); const old = await nextRequest();
    await count([pair('', '乙乙')], 2, 4, 1, 'new');
    reply(old, [pair('', '甲'.repeat(8))]); await pause(25);
    equal([value(), target.textContent, bar.style.width], [2, '/4', '50%']);
  });
  await check(rows, 'switching while a worker is busy terminates the old worker', async () => {
    const RealWorker = window.Worker, instances = [];
    window.Worker = class extends RealWorker {
      constructor(...args) { super(...args); instances.push(this); }
      postMessage(data) { this.posted = true; if (instances.length > 1) super.postMessage(data); }
      terminate() { this.terminated = true; super.terminate(); }
    };
    try {
      refresh('old'); reply(await nextRequest(), [pair('', '旧')]);
      await until(() => instances[0]?.posted);
      await count([pair('', '新作')], 2, 10, 1, 'new');
      equal([instances.length, instances[0].terminated, value()], [2, true, 2]);
    } finally { window.Worker = RealWorker; }
  });
  await check(rows, 'an obsolete revision response queues only the latest save', async () => {
    refresh('book'); const old = await nextRequest();
    refresh('book', 10, 2); refresh('book', 10, 3);
    reply(old, [pair('', '不应呈现')]); const latest = await nextRequest();
    equal(words.textContent, '—');
    reply(latest, [pair('', '成稿')], 3); await until(() => value() === 2);
    equal(requests.length, 0);
  });
  await check(rows, 'returning to the shelf invalidates a pending result and reopening reads again', async () => {
    refresh('book'); const old = await nextRequest();
    refresh(null); reply(old, [pair('', '旧')]); await pause(10);
    equal([holder.hidden, holder.style.display], [true, 'none']);
    await count([pair('', '再次')], 2);
  });
  await check(rows, 'focus after local midnight replaces an in-flight prior-day request', async () => {
    currentTime = '2025-01-01T23:59:58Z';
    refresh('book'); const old = await nextRequest();
    currentTime = '2025-01-02T00:00:00Z'; window.dispatchEvent(new Event('focus'));
    const latest = await nextRequest();
    equal(latest.args[1].from, '2025-01-02T00:00:00Z');
    reply(latest, []); await until(() => value() === 0);
    reply(old, [pair('', '过时')]); await pause(12); equal(value(), 0);
  });
  await check(rows, 'midnight timer refreshes even without focus', async () => {
    currentTime = '2025-01-01T23:59:59.850Z';
    refresh('book'); reply(await nextRequest(), []); await until(() => value() === 0);
    currentTime = '2025-01-02T00:00:00Z';
    const next = await nextRequest(); equal(next.args[1].from, '2025-01-02T00:00:00Z');
    reply(next, []); await until(() => value() === 0);
  });
  await check(rows, 'failed IPC is not zero and visibility recovery retries', async () => {
    invoke = () => { throw new Error('sidecar unavailable'); };
    refresh('book'); await until(() => holder.title.includes('不可用'));
    equal([words.textContent, holder.getAttribute('aria-busy'), bar.parentElement.hidden], ['—', 'false', true]);
    invoke = null;
    Object.defineProperty(document, 'hidden', {value: false, configurable: true});
    try { document.dispatchEvent(new Event('visibilitychange')); }
    finally { delete document.hidden; }
    reply(await nextRequest(), []); await until(() => value() === 0);
  });
  await check(rows, 'malformed backend data is not counted as zero', async () => {
    refresh('book'); reply(await nextRequest(), [pair('a', null)]);
    await until(() => holder.title.includes('不可用')); equal(words.textContent, '—');
  });
  await check(rows, 'worker startup failure is not counted as zero', async () => {
    const RealWorker = window.Worker;
    window.Worker = class { constructor() { throw Error('disabled'); } };
    try {
      refresh('book'); reply(await nextRequest(), [pair('', '甲')]);
      await until(() => holder.title.includes('不可用')); equal(words.textContent, '—');
    } finally { window.Worker = RealWorker; }
  });
  await check(rows, 'switching language translates pending and ready footer without another request', async () => {
    refresh('book', 4); const req = await nextRequest();
    equal([holder.title, words.getAttribute('aria-label')], ['正在统计今日字数…', '正在统计今日字数…']);
    setLocale('en'); await pause(15);
    equal(document.querySelector('[data-i18n="common.loading"]').textContent, 'Loading…');
    equal([holder.title, words.getAttribute('aria-label'), requestCount],
      ['Calculating today’s writing…', 'Calculating today’s writing…', 1]);
    reply(req, [pair('', '甲乙')]); await until(() => value() === 2);
    const track = bar.parentElement;
    equal([holder.textContent, track.getAttribute('aria-label'), bar.style.width], ['Today 2/4', 'Daily writing goal', '50%']);
    setLocale('zh-CN'); await pause(15);
    equal([holder.textContent, track.getAttribute('aria-label'), bar.style.width, requestCount], ['今日 2/4', '每日字数目标', '50%', 1]);
  });
  await check(rows, 'language switch translates an unavailable total without retrying', async () => {
    refresh('book'); (await nextRequest()).reject(Error('offline'));
    await until(() => holder.getAttribute('aria-busy') === 'false');
    equal([holder.title, words.getAttribute('aria-label')], ['今日字数统计暂不可用', '今日字数统计暂不可用']);
    setLocale('en'); await pause(15);
    equal([holder.title, words.getAttribute('aria-label'), words.textContent, requestCount],
      ['Today’s word count is unavailable', 'Today’s word count is unavailable', '—', 1]);
  });
  const bind = (save, dailyWordGoal = 17) => {
    window.MW_SET_DAILY_GOAL = save;
    MW_LIBRARY_SETTINGS.bindDailyGoal(panel, {id: 'book', title: '标题', dailyWordGoal});
    return [panel.querySelector('input'), panel.querySelector('button'), panel.querySelector('[role=status]')];
  };
  await check(rows, 'settings preloads and saves both integer range endpoints', async () => {
    const calls = [], [input, save, status] = bind(async (...args) => { calls.push(args); });
    equal(input.value, '17');
    for (const goal of [0, 1_000_000]) {
      input.value = String(goal); save.click(); await until(() => status.textContent === '已保存目标。');
    }
    equal(calls, [['book', 0], ['book', 1_000_000]]);
  });
  await check(rows, 'settings rejects empty, negative, fractional, scientific and above-range values', async () => {
    const calls = [], [input, save] = bind((...args) => calls.push(args));
    for (const bad of ['', '-1', '2.2', '1e3', '1000001']) {
      input.value = bad; save.click(); equal(input.getAttribute('aria-invalid'), 'true');
    }
    equal(calls.length, 0);
  });
  await check(rows, 'settings disables double submission and reports a failed save', async () => {
    let reject, calls = 0;
    const [input, save, status] = bind(() => { calls++; return new Promise((_, fail) => { reject = fail; }); });
    input.value = '42'; save.click(); save.click();
    equal([calls, input.disabled, save.disabled], [1, true, true]);
    reject(Error('磁盘写入失败'));
    await until(() => !save.disabled);
    equal([input.value, status.textContent], ['42', '目标保存失败：磁盘写入失败']);
  });
  await check(rows, 'settings retranslate existing labels and statuses without replacing the draft', async () => {
    let resolve, calls = 0;
    const [input, save, status] = bind(() => { calls++; return new Promise(done => { resolve = done; }); });
    input.value = '0042'; input.focus(); input.setSelectionRange(1, 3);
    equal([panel.querySelector('label').textContent, save.textContent], ['每日字数目标（0 表示不启用目标）', '保存目标']);
    setLocale('en');
    equal([panel.querySelector('label').textContent, save.textContent, input.value], ['Daily writing goal (0 disables the target)', 'Save goal', '0042']);
    equal([panel.querySelector('input') === input, document.activeElement === input, input.selectionStart, input.selectionEnd], [true, true, 1, 3]);
    save.click(); equal(status.textContent, 'Saving…');
    setLocale('zh-CN'); equal([status.textContent, input.disabled], ['正在保存…', true]);
    resolve(); await until(() => !input.disabled);
    equal([status.textContent, input.value], ['已保存目标。', '42']);
    setLocale('en'); equal(status.textContent, 'Goal saved.');
    input.value = '-1'; save.click();
    equal(status.textContent, 'Enter a whole number from 0 to 1,000,000.');
    setLocale('zh-CN'); await pause(15);
    equal([status.textContent, input.value, calls, requestCount], ['请输入 0–1,000,000 的整数。', '-1', 1, 0]);
  });
  return rows;
};

window.beginRestartCheck = async (book, now) => {
  currentTime = now;
  window.MW_DAILY_GOAL.refresh(book);
  window.restartRequest = await nextRequest();
  return window.restartRequest.args;
};

window.finishRestartCheck = async result => {
  window.restartRequest.resolve(result);
  await until(() => value() === 3);
  return [words.textContent + target.textContent, bar.style.width];
};
