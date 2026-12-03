/* Daily totals use only first/latest genuine saves returned by the core. */
(() => {
  const t = key => window.MW_I18N.t('dailyGoal.' + key);
  const todayLabel = document.getElementById('foot-goal')?.previousSibling;
  // The slash belongs to the optional target, including in the existing footer markup.
  const separator = document.getElementById('foot-goal-target')?.previousSibling;
  if (separator?.nodeType === 3) separator.textContent = separator.textContent.replace(/\/\s*$/, '');
  const workerUrl = new URL('./daily-word-worker.js', document.currentScript.src);
  const isoSeconds = date => date.toISOString().replace('.000Z', 'Z');
  const validGoal = goal => Number.isInteger(goal) && goal >= 0 && goal <= 1_000_000;
  const validCount = count => Number.isSafeInteger(count) && count >= 0;
  const template = document.createElement('template');
  let book = null, scope = null, midnightTimer;

  function localDay(now) {
    const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
    const from = new Date(y, m, d), to = new Date(y, m, d + 1);
    return {from: isoSeconds(from), to: isoSeconds(to), delay: to - now};
  }

  function render() {
    const holder = document.getElementById('daily-goal');
    if (!holder) return;
    holder.hidden = !book;
    holder.style.display = book ? '' : 'none';
    if (!book) return;

    const countEl = document.getElementById('foot-goal');
    const targetEl = document.getElementById('foot-goal-target');
    const bar = document.getElementById('goal-bar'), track = bar.parentElement;
    const goal = book.dailyWordGoal;
    const ready = scope?.count != null && scope.rev >= book.rev;
    const pending = !ready && !scope?.failed;
    const locale = window.MW_I18N?.locale;
    const fmt = value => value.toLocaleString(locale);
    if (todayLabel?.nodeType === Node.TEXT_NODE) todayLabel.textContent = t('today') + ' ';
    countEl.textContent = ready ? fmt(scope.count) : '—';
    targetEl.textContent = goal ? '/' + fmt(goal) : '';
    targetEl.hidden = !goal;
    holder.title = ready ? '' : t(pending ? 'loading' : 'unavailable');
    holder.setAttribute('aria-busy', String(pending));
    countEl.setAttribute('aria-label', holder.title || countEl.textContent);
    track.hidden = !goal || !ready;
    bar.style.width = goal && ready ? Math.min(100, scope.count / goal * 100) + '%' : '0%';
    if (goal && ready) {
      track.setAttribute('role', 'progressbar');
      track.setAttribute('aria-label', t('progress'));
      track.setAttribute('aria-valuemax', String(goal));
      track.setAttribute('aria-valuenow', String(Math.min(scope.count, goal)));
    }
  }

  function selectDay() {
    clearTimeout(midnightTimer);
    const day = book && localDay(new Date());
    if (!day || scope?.id !== book.id || scope.from !== day.from || scope.to !== day.to) {
      scope?.cancelWorker?.();
      scope?.worker?.terminate();
      scope = day && {id: book.id, from: day.from, to: day.to, rev: null, count: null, failed: false};
    }
    // Also detect changes to the system clock/timezone while the window stays open.
    if (scope) midnightTimer = setTimeout(wake, Math.min(60_000, Math.max(day.delay, 1)));
  }

  function live(requestScope) {
    if (requestScope !== scope) return false;
    // An IPC/Worker message may arrive before a throttled midnight timeout fires.
    const {from, to} = localDay(new Date());
    if (from !== scope.from || to !== scope.to) { wake(); return false; }
    return true;
  }

  function bodyText(html) {
    // The HTML template is inert: decode entities with the platform parser
    // without executing scripts, loading elements, or mounting user content.
    template.innerHTML = html;
    try {
      for (const el of template.content.querySelectorAll('script,style,noscript,title')) el.remove();
      return template.content.textContent;
    } finally {
      template.content.replaceChildren();
    }
  }

  async function preparePairs(s, pairs) {
    const texts = [], seen = new Set();
    let started = performance.now();
    for (const {chapterId, before, after} of pairs) {
      if (typeof chapterId !== 'string' || seen.has(chapterId) || typeof before !== 'string' || typeof after !== 'string') {
        throw new Error('Invalid daily chapter pair');
      }
      seen.add(chapterId);
      if (before !== after) {
        const a = bodyText(before), b = bodyText(after);
        if (a !== b) texts.push({chapterId, before: a, after: b});
      }
      // Yield between chapters when decoding a big batch of saved HTML.
      if (performance.now() - started >= 8) {
        await new Promise(resolve => setTimeout(resolve, 0));
        if (!live(s)) return null;
        started = performance.now();
      }
    }
    return texts;
  }

  function compute(s, texts) {
    return new Promise((resolve, reject) => {
      const worker = s.worker ??= new Worker(workerUrl);
      const finish = (error, count) => {
        clearTimeout(timer);
        worker.onmessage = worker.onerror = worker.onmessageerror = s.cancelWorker = null;
        if (error) { worker.terminate(); s.worker = null; reject(error); }
        else resolve(count);
      };
      const failed = () => finish(new Error('Daily word worker failed'));
      const timer = setTimeout(failed, 90_000);
      s.cancelWorker = failed;
      worker.onerror = worker.onmessageerror = failed;
      worker.onmessage = ({data}) => validCount(data?.count) ? finish(null, data.count) : failed();
      try { worker.postMessage(texts); } catch (error) { finish(error); }
    });
  }

  async function load(s, requestedRev) {
    try {
      if (!live(s)) return;
      const {id, from, to} = s;
      const result = await window.miaowa.invoke('read_daily_chapter_pairs', {id, from, to});
      if (!live(s)) return;
      if (!validCount(result?.rev) || !Array.isArray(result.pairs)) throw new Error('Invalid daily chapter response');
      if (result.rev < book.rev && book.rev !== requestedRev) return;
      if (result.rev < requestedRev) throw new Error('Outdated daily chapter response');
      const texts = await preparePairs(s, result.pairs);
      if (!live(s) || result.rev < book.rev) return;
      const count = texts.length ? await compute(s, texts) : 0;
      if (!live(s)) return;
      s.rev = result.rev;
      s.count = count;
    } catch {
      if (live(s) && book.rev <= requestedRev) s.failed = true;
    } finally {
      s.active = null;
      if (live(s)) {
        if (!s.failed && (s.count === null || s.rev < book.rev)) ensureCount();
        render();
      }
    }
  }

  function ensureCount() {
    if (scope.active || scope.count !== null && scope.rev >= book.rev) return;
    scope.failed = false;
    const s = scope, rev = book.rev;
    s.active = Promise.resolve().then(() => load(s, rev));
  }

  function refresh(nextBook) {
    book = nextBook?.id ? {
      id: nextBook.id,
      rev: validCount(nextBook.rev) ? nextBook.rev : 0,
      dailyWordGoal: validGoal(nextBook.dailyWordGoal) ? nextBook.dailyWordGoal : 0,
    } : null;
    selectDay();
    if (scope) ensureCount();
    render();
  }

  function wake() { if (book) refresh(book); }
  window.addEventListener('focus', wake);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
  window.addEventListener('mw:localechange', render);
  window.MW_DAILY_GOAL = {refresh};
  refresh(null);
})();
