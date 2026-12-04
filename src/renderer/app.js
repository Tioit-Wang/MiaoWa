/* ============================================================
   妙蛙写作 v1.0 · 渲染层
   数据全部经 window.miaowa.invoke() 走 Rust 核心，本地文件存储。
   ============================================================ */

const api = window.miaowa;
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const body = document.body;

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const pad2 = (n) => String(n).padStart(2, '0');
const nowHM = () => {
  const d = new Date();
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
};
const fmtW = (n) =>
  n >= 10000 ? (n / 10000).toFixed(1).replace('.0', '') + ' 万' : String(n);

/* ---------- 全局状态 ---------- */
let LIB = [];          // 书架元信息
let BOOK = null;       // 当前整本书（章节 + 角色 + 设定）
const S = {
  chapter: 0,
  navMode: 'tree',
  navTab: 'chapters',
  entity: null,        // { kind:'role'|'lore', idx }
  entityTab: 'info',
  cat: null,
  addOpen: false,
};

const ROLE_STATE_CATS = ['年龄', '位置', '装备', '秘密', '关系'];
const LORE_CATS = ['地址', '物品', '规则', '组织', '事件'];
const BOOK_COLORS = ['#2F4356', '#7A4B33', '#3B4B3F', '#4E4457', '#37585C', '#5A4632'];

/* ---------- 通用 ---------- */
let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1900);
}

/* ---------- 保存 ---------- */
let saveTimer = null;
let dirty = false;
let bookJobs = Promise.resolve();
let bookSession = 0;
let bookWriteLocked = false;
// Keep the revision floor even if the user leaves the studio before recovery.
const committedBookReads = new Map();
const pendingBookRead = () => committedBookReads.get(BOOK?.id);

function markDirty() {
  $('#save-dot')?.classList.add('saving');
  const t = $('#save-text');
  if (t) t.textContent = '保存中…';
}
function syncSaved(text) {
  $('#save-dot')?.classList.remove('saving');
  const t = $('#save-text');
  if (t) t.textContent = text || '已保存 ' + nowHM();
}
function queueBookJob(run) {
  const job = bookJobs.then(run);
  bookJobs = job.catch(() => {});
  return job;
}

function refreshDailyGoal(book = BOOK) {
  window.MW_DAILY_GOAL?.refresh(book && { id: book.id, dailyWordGoal: book.dailyWordGoal, rev: book.rev });
}

async function saveBook(chapterId = null) {
  clearTimeout(saveTimer);
  if (!BOOK) return true;
  if (pendingBookRead()) return false;
  // Manual snapshots are only for editable chapters. An ordinary book save
  // may still carry edits to other chapters or the directory.
  if (!BOOK.chapters.some(ch => ch.id === chapterId && ch.state !== 'published')) chapterId = null;
  if (!dirty && !chapterId) return true;
  const target = BOOK;
  dirty = false;
  try {
    const meta = await api.invoke('write_book', { book: target, expectedRev: target.rev ?? 0, ...(chapterId ? { chapterId } : {}) });
    target.rev = meta.rev;
    if (!dirty) syncSaved();
    refreshDailyGoal();
    return true;
  } catch (e) {
    dirty = true; syncSaved('未保存');
    toast('保存失败，已保留编辑内容：' + e.message);
    return false;
  }
}

function flushSave(chapterId = null) {
  const session = bookSession;
  return queueBookJob(async () => {
    if (session !== bookSession) return true;
    if (!(await saveBook(chapterId))) return false;
    while (dirty) if (!(await saveBook())) return false;
    return true;
  });
}

function setBookWriteLocked(inProgress) {
  const pending = pendingBookRead();
  bookWriteLocked = inProgress || Boolean(pending);
  syncChapterState();
  const entity = $('#entity-body');
  if (entity) entity.inert = bookWriteLocked;
  const retry = $('#retry-book-read');
  if (retry) {
    retry.hidden = !pending;
    retry.disabled = inProgress;
  }
}

async function readBookSnapshot(id, minRev = 0) {
  const book = await api.invoke('read_book', { id });
  if (!book || book.id !== id || (book.rev ?? 0) < minRev) throw Error('未读取到已保存的版本。');
  return book;
}

function rememberPendingSelection() {
  const pending = pendingBookRead();
  if (pending) pending.chapterId = currentChapter()?.id;
}

async function readCommittedBook() {
  const id = BOOK.id, { rev } = pendingBookRead();
  try {
    syncBookFromDisk(await readBookSnapshot(id, rev));
  } catch (e) {
    syncSaved('已保存 · 待回读');
    toast('修改已保存，读取失败：' + e.message);
    return false;
  }
  committedBookReads.delete(id);
  syncSaved();
  return true;
}

async function retryCommittedBookRead() {
  if (!pendingBookRead()) return;
  setBookWriteLocked(true);
  try { return await readCommittedBook(); }
  finally { setBookWriteLocked(false); }
}

function retryBookRead() {
  const session = bookSession;
  return queueBookJob(() => {
    if (session === bookSession) return retryCommittedBookRead();
  });
}

function runBookMutation(bookId, write) {
  const session = bookSession;
  return queueBookJob(async () => {
    if (!BOOK || BOOK.id !== bookId || session !== bookSession) throw Error('当前作品已切换。');
    if (pendingBookRead()) throw Error('作品已保存，等待重新读取后才能继续修改。');
    if (captureChapter()) scheduleSave();
    setBookWriteLocked(true);
    try {
      if (!(await saveBook())) throw Error('请先解决当前的保存冲突。');
      const meta = await write(structuredClone(BOOK));
      committedBookReads.set(bookId, { rev: meta.rev, chapterId: currentChapter()?.id });
      await readCommittedBook();
      return meta;
    } finally {
      setBookWriteLocked(false);
    }
  });
}

async function setDailyGoal(bookId, goal) {
  if (!Number.isInteger(goal) || goal < 0 || goal > 1000000) throw Error('每日目标必须是 0 到 1,000,000 之间的整数。');
  return runBookMutation(bookId, book => api.invoke('write_book', {
    book: { ...book, dailyWordGoal: goal }, expectedRev: book.rev ?? 0,
  }));
}
function scheduleSave(delay) {
  if (pendingBookRead()) return;
  dirty = true;
  markDirty();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, delay ?? 650);
}

/* ============================================================
   书架
   ============================================================ */
function bookCard(b) {
  const color = b.color || '#2F4356';
  const updated = (b.updatedAt || '').slice(0, 10);
  return (
    '<div class="book" data-id="' + esc(b.id) + '">' +
      '<div class="cover" style="--cover:' + esc(color) + '">' +
        '<div class="cover-spine"></div>' +
        '<div class="cover-frame"></div>' +
        '<div class="cover-badge">' + esc(b.status || '草稿') + '</div>' +
        '<div class="cover-type"><span class="cover-title">' + esc(b.title) + '</span></div>' +
        '<div class="cover-genre">' + esc(b.genre || '未分类') + '</div>' +
        '<div class="cover-go"><span>继续写 · ' + esc(b.place || '卷一') + '</span><span>→</span></div>' +
      '</div>' +
      '<div class="book-meta">' +
        '<div class="book-name">' + esc(b.title) + '</div>' +
        '<div class="book-stats">' +
          '<span>' + fmtW(b.words || 0) + '字</span><span class="sep"></span>' +
          '<span>' + (b.chapters || 0) + ' 章</span>' +
          '<span class="sep"></span><span>' + (b.roles || 0) + ' 角</span>' +
        '</div>' +
        '<div class="book-updated">' + (updated || '—') + ' 最后修改</div>' +
      '</div>' +
    '</div>'
  );
}

function renderShelf() {
  const grid = $('#grid');
  if (!grid) return;
  grid.innerHTML =
    LIB.map(bookCard).join('') +
    '<div class="book new" id="card-new"><div class="cover"><div class="inner"><div>＋ 新建作品</div></div></div></div>';

  const sub = $('#shelf-sub');
  if (sub) sub.textContent = LIB.length + ' 部作品';
  const count = $('#shelf-count');
  if (count) count.textContent = '共 ' + LIB.length + ' 部';

  $$('.book', grid).forEach((el) => {
    el.addEventListener('click', () => {
      if (el.dataset.id) openBook(el.dataset.id);
      else createBook();
    });
  });

}

async function refreshLibrary() {
  try {
    LIB = await api.invoke('list_books');
    renderShelf();
  } catch (e) {
    toast('读取书架失败：' + e.message);
  }
}

async function createBook() {
  const title = prompt('新作品名字', '未命名作品');
  if (title === null) return;
  const genre = prompt('类型（可留空）', '悬疑 · 志怪');
  try {
    const book = await api.invoke('create_book', {
      title: (title || '未命名作品').trim() || '未命名作品',
      genre: (genre || '未分类').trim() || '未分类',
      color: BOOK_COLORS[LIB.length % BOOK_COLORS.length],
    });
    await refreshLibrary();
    await openBook(book.id);
  } catch (e) {
    toast('新建失败：' + e.message);
  }
}

function openBook(id) {
  return queueBookJob(async () => {
    if (BOOK?.id === id && pendingBookRead()) return retryCommittedBookRead();
    if (captureChapter()) scheduleSave();
    setBookWriteLocked(true);
    try {
      if (pendingBookRead() || await saveBook()) await loadBook(id);
    } finally { setBookWriteLocked(false); }
  });
}

async function loadBook(id) {
  const pending = committedBookReads.get(id);
  let book;
  try {
    book = await readBookSnapshot(id, pending?.rev);
  } catch (e) {
    toast('打开失败：' + e.message);
    return;
  }
  rememberPendingSelection();
  committedBookReads.delete(id);
  bookSession++;
  BOOK = book;
  if (!BOOK.chapters || !BOOK.chapters.length) {
    BOOK.chapters = [{ id: 'c' + Date.now(), vol: '卷一', title: '第一章', state: 'draft', content: '', words: 0 }];
  }
  S.chapter = 0;
  closeEntity();
  S.navTab = 'chapters';
  // 让 AI 工具知道该读写哪本书
  window.MW_CURRENT_BOOK_ID = BOOK.id;
  window.MW_EDITOR_TOOLS.clockBook(BOOK.id);
  void window.MW_AI?.setBook(BOOK.id).catch(e => toast('恢复对话历史失败：' + e.message));
  window.MW_WRITING_TOOLS?.onBookOpen?.();

  $('#shelf').classList.remove('is-active');
  $('#studio').classList.add('is-active');
  $('#tb-file').textContent = '《' + BOOK.title + '》';

  syncNavTabs();
  loadChapter(BOOK.chapters.findIndex(ch => ch.id === pending?.chapterId));
  syncSaved('已保存');
  refreshDailyGoal();
}

function backToShelf() {
  return queueBookJob(async () => {
    navMenu?.close();
    if (captureChapter()) scheduleSave();
    setBookWriteLocked(true);
    try {
      if (!pendingBookRead() && !(await saveBook())) return;
      showShelf();
    } finally { setBookWriteLocked(false); }
  });
}

function showShelf() {
  bookSession++;
  rememberPendingSelection();
  setFocus(false);
  clearNavDrag();
  closeEntity();
  BOOK = null;
  window.MW_CURRENT_BOOK_ID = null;
  window.MW_WRITING_TOOLS?.onChapterLoad();
  window.MW_EDITOR_TOOLS.clockBook(null);
  refreshDailyGoal(null);
  $('#studio').classList.remove('is-active');
  $('#shelf').classList.add('is-active');
  $('#tb-file').textContent = '书架';
  void window.MW_AI?.setBook(null).catch(e => toast('切换对话失败：' + e.message));
  void refreshLibrary();
}

/* ============================================================
   窗口外壳
   ============================================================ */
function bindChrome() {
  $('#win-min')?.addEventListener('click', () => api.win.minimize());
  $('#win-max')?.addEventListener('click', () => api.win.toggleMax());
  $('#win-close')?.addEventListener('click', () => api.win.close());
  api.win.onMaximized?.((max) => {
    const btn = $('#win-max');
    if (!btn) return;
    btn.title = max ? '还原' : '最大化';
  });

  $('#btn-home')?.addEventListener('click', backToShelf);
  $('#pill-catalog')?.addEventListener('click', () => toggleNav());
  $('#btn-new')?.addEventListener('click', createBook);
  $('#btn-import').onclick = () => window.MW_SETTINGS.open('data');
  $('#q')?.addEventListener('input', (e) => renderShelfQuery(e.target.value.trim()));
}

function renderShelfQuery(q) {
  if (!q) return renderShelf();
  const grid = $('#grid');
  if (!grid) return;
  const hits = LIB.filter((b) => (b.title + b.genre).includes(q));
  grid.innerHTML = hits.map(bookCard).join('');
  $$('.book', grid).forEach((el) =>
    el.addEventListener('click', () => openBook(el.dataset.id))
  );
}

/* ============================================================
   左侧栏：章节 / 角色 / 设定
   ============================================================ */
const NAV_LABEL = {chapters:'目录', roles:'角色', lore:'设定'};
const NAV_ICON = {chapters:'chapter', roles:'role', lore:'lore'};
const navIcon = key => window.MW_NAV_CONTEXT.icon(key);
let navMenu;
function syncNavTabs() {
  $$('#nav-tabs .nav-tab').forEach(b => {
    const selected = b.dataset.tab === S.navTab;
    b.classList.toggle('is-active', selected);
    b.setAttribute('aria-pressed', String(selected));
  });
  const title = $('.nav-title');
  if (title) title.textContent = NAV_LABEL[S.navTab] + '列表';
  $('#nav').setAttribute('aria-label', NAV_LABEL[S.navTab] + '列表');
  const add = $('#btn-add-chap');
  if (add) add.title = '新建' + (S.navTab === 'chapters' ? '章节' : NAV_LABEL[S.navTab]);
  $$('.nav-tools [data-mode]').forEach(b => { b.hidden = S.navTab !== 'chapters'; });
}

function bindNavTabs() {
  const box = $('#nav');
  box.tabIndex = 0; box.setAttribute('role','region'); box.setAttribute('aria-haspopup','menu');
  navMenu = window.MW_NAV_CONTEXT.mount({root:box, describe:navContextFor, onError:e => toast('操作失败：' + e.message)});
  $$('#nav-tabs .nav-tab').forEach((btn) => {
    const tab = btn.dataset.tab;
    btn.innerHTML = navIcon(NAV_ICON[tab]) + '<span>' + NAV_LABEL[tab] + '</span>';
    btn.setAttribute('aria-haspopup','menu');
    btn.addEventListener('click', () => {
      S.navTab = btn.dataset.tab;
      syncNavTabs();
      renderNav();
    });
  });
}

function isEntity(kind, idx) {
  return !!(S.entity && S.entity.kind === kind && S.entity.idx === Number(idx));
}

// A menu captures the book and row object, not the editor selection. A reload
// invalidates both; never apply an old dialog result to a replacement book.
function navContextFor(row) {
  const book = BOOK;
  if (!book) return null;
  const action = (icon, label, run, options) => ({icon, label, run, ...options});
  const volOf = ch => ch.vol || '卷一';
  const taken = name => book.chapters.some(ch => volOf(ch) === name) && '已有同名分卷。';
  const tab = row.dataset.tab || S.navTab;
  if (row.id === 'nav' || row.dataset.tab) {
    const items = tab === 'chapters' ? [
      action('addChapter','新建章节', () => addChapter()),
      action('addVolume','新建分卷及首章…', async () => {
        const name = await window.MW_NAV_CONTEXT.askName('新建分卷及首章', '', taken);
        if (name && book === BOOK && !taken(name)) addChapter({vol:name});
      }),
    ] : [action('add','新建' + NAV_LABEL[tab], () => {
      S.navTab = tab; syncNavTabs(); tab === 'roles' ? addRole() : addLore();
    })];
    return {icon:NAV_ICON[tab], type:'导航', title:NAV_LABEL[tab], items};
  }
  if (row.hasAttribute('data-volume')) {
    const vol = row.dataset.volume;
    const hasPublished = () => book.chapters.some(ch => volOf(ch) === vol && ch.state === 'published');
    return {icon:'volume', type:'分卷', title:vol, items:[
      action('addChapter','在卷末新建章节', () => {
        const i = book.chapters.findLastIndex(ch => volOf(ch) === vol);
        if (i >= 0) addChapter({vol, at:i+1});
      }),
      action('edit','重命名分卷…', async () => {
        const name = await window.MW_NAV_CONTEXT.askName('重命名分卷', vol, n => n !== vol && taken(n));
        if (!name || name === vol || book !== BOOK || bookWriteLocked || hasPublished() || taken(name)) return;
        for (const ch of book.chapters) if (volOf(ch) === vol) ch.vol = name;
        if (!S.entity) $('#crumb-vol').textContent = volOf(currentChapter());
        renderNav(); scheduleSave(0);
      }, {reason:hasPublished() && '此卷有已发布章节，请先切换章节状态。'}),
    ]};
  }
  const kind = row.dataset.kind || 'chapter';
  const list = kind === 'chapter' ? book.chapters : entityList(kind);
  const item = list[Number(row.dataset.idx ?? row.dataset.i)];
  if (!item) return null;
  const type = REF_KIND[kind], title = item.title || item.name || ('未命名' + type);
  const items = kind === 'chapter' ? [
    action('chapter','打开章节', () => { switchChapter(list.indexOf(item)); $('#doc').focus(); }),
    action('edit','重命名章节…', async () => {
      const old = item.title;
      const name = await window.MW_NAV_CONTEXT.askName('重命名章节', old,
        n => n !== old && list.some(ch => ch !== item && ch.title === n) && '已有同名章节，请使用不同名称。');
      if (!name || name === old || book !== BOOK || bookWriteLocked || item.state === 'published' || !list.includes(item)) return;
      // Role state records in this format link by title, not by chapter ID.
      if (list.filter(c => c.title === old).length === 1) {
        for (const role of book.roles || []) for (const s of role.states || []) if (s.ch === old) s.ch = name;
      }
      item.title = name;
      if (item === currentChapter()) {
        const heading = $('#doc h1'); if (heading) heading.textContent = name;
        editorMarkup = $('#doc').innerHTML;
        if (!S.entity) $('#crumb-chapter').textContent = name;
      }
      refreshAfterNavChange(); scheduleSave(0);
    }, {reason:(item.state === 'published' || bookWriteLocked) && '章节当前只读。'}),
    action('addChapter','在此章后新建', () => addChapter({vol:volOf(item), at:list.indexOf(item)+1})),
    action('history','查看版本历史', () => window.MW_EDITOR_TOOLS.history(book.id, item.id, item.title, item.state), {divider:true}),
  ] : [
    action('edit','编辑' + type, () => { openEntity(kind, list.indexOf(item)); $('#ent-name')?.focus(); }),
    ...(kind === 'role' ? [action('state','查看角色近况', () => openEntity(kind, list.indexOf(item), 'state'))] : []),
  ];
  items.push(action('reference','引用到 AI 输入框', () => {
    if (body.classList.contains('ai-off')) toggleAi();
    addChip(bookRef(kind, item));
  }, {reason:!item.id && '此条目没有可引用的 ID。'}));
  items.push(action('remove','删除' + type + '…', () => deleteNavItem(book, kind, item),
    {divider:true, danger:true, reason:kind === 'chapter' && list.length <= 1 && '至少需要保留一章。'}));
  return {icon:kind, type, title, items};
}

function refreshAfterNavChange() {
  if (!S.entity) return renderNav();
  // Changing a different row must not discard an unsubmitted role-state note.
  const draft = $('#state-input')?.value, linkedChapter = $('#state-ch')?.value;
  const category = S.cat;
  renderEntity();
  if (draft != null && $('#state-input')) {
    $('#state-input').value = draft;
    const select = $('#state-ch');
    if (Array.from(select.options).some(o => o.value === linkedChapter)) select.value = linkedChapter;
    if (category) $$('#state-cats .cat-chip').forEach(b => b.classList.toggle('is-active', b.dataset.cat === category));
  }
}

async function deleteNavItem(book, kind, item) {
  const chapter = kind === 'chapter', type = REF_KIND[kind];
  const list = chapter ? book.chapters : entityList(kind);
  const valid = () => book === BOOK && !bookWriteLocked && list.includes(item) && (!chapter || list.length > 1);
  if (!valid()) return;
  const name = item.title || item.name || '未命名';
  const ok = await api.confirm({title:'删除' + type, message:'确定删除' + type + '「' + name + '」？此操作不可撤销。'});
  if (!ok || !valid()) return;
  const activeChapter = currentChapter();
  const activeEntity = S.entity && entityItem(S.entity.kind, S.entity.idx);
  const index = list.indexOf(item);
  list.splice(index, 1);
  if (chapter) {
    if (activeChapter === item) {
      loadChapter(Math.min(index, list.length - 1));
    } else S.chapter = list.indexOf(activeChapter);
    syncChapterNumber();
  } else if (activeEntity === item) {
    closeEntity(); loadChapter(S.chapter);
  } else if (S.entity?.kind === kind) S.entity.idx = list.indexOf(activeEntity);
  refreshAfterNavChange();
  scheduleSave(0); toast('已删除' + type);
}

function renderNav() {
  navMenu?.close();
  const box = $('#nav');
  if (!box || !BOOK) return;

  clearNavDrag();
  if (S.navTab === 'roles') {
    box.innerHTML =
      (BOOK.roles || []).map((r, i) =>
        '<button class="nav-row' + (isEntity('role', i) ? ' is-active' : '') +
          '" data-kind="role" data-idx="' + i + '" data-name="' + esc(r.name) +
          '" draggable="true" title="点击编辑，可拖到输入框">' +
          '<span class="' + (r.main ? 'nav-main-role' : '') + '">' + navIcon('role') + '</span><span class="row-name">' + esc(r.name || '未命名角色') + '</span>' +
          '<span class="mt">' + esc(r.sub || '') + '</span>' +
        '</button>'
      ).join('') +
      '<button class="nav-add" id="btn-add-role">' + navIcon('add') + '新建角色</button>';
    bindNavRows(box);
    $('#btn-add-role')?.addEventListener('click', addRole);
  } else if (S.navTab === 'lore') {
    box.innerHTML =
      (BOOK.lore || []).map((l, i) =>
        '<button class="nav-row' + (isEntity('lore', i) ? ' is-active' : '') +
          '" data-kind="lore" data-idx="' + i + '" data-name="' + esc(l.name) +
          '" draggable="true" title="点击编辑，可拖到输入框">' +
          navIcon('lore') + '<span class="row-name">' + esc(l.name || '未命名设定') + '</span>' +
          '<span class="mt">' + esc(l.cat || '') + '</span>' +
        '</button>'
      ).join('') +
      '<button class="nav-add" id="btn-add-lore">' + navIcon('add') + '新建设定</button>';
    bindNavRows(box);
    $('#btn-add-lore')?.addEventListener('click', addLore);
  } else {
    const chapters = BOOK.chapters || [];
    if (S.navMode === 'outline') {
      box.innerHTML = chapters.map((c, i) =>
        '<button class="chap outline' + (i === S.chapter && !S.entity ? ' is-active' : '') + '" data-i="' + i + '" data-chapter-id="' + esc(c.id) + '" draggable="true">' +
          navIcon('chapter') + chapterNumberLabel(i) + '<span class="nm">' + esc(c.title) + '</span>' +
          '<span class="nav-excerpt">' + esc(outlineOf(c)) + '</span>' +
        '</button>'
      ).join('');
    } else {
      let html = '';
      let lastVol = null;
      chapters.forEach((c, i) => {
        const vol = c.vol || '卷一';
        if (vol !== lastVol) {
          lastVol = vol;
          const n = chapters.filter(x => (x.vol || '卷一') === vol).length;
          html += '<button class="vol" type="button" data-volume="' + esc(vol) + '" title="分卷操作" aria-haspopup="menu">' +
            navIcon('volume') + '<span class="row-name">' + esc(vol) + '</span><span class="line"></span><span class="n">' + n + ' 章</span></button>';
        }
        html +=
          '<button class="chap' + (i === S.chapter && !S.entity ? ' is-active' : '') + '" data-i="' + i +
            '" data-chapter-id="' + esc(c.id) + '" draggable="true" title="' + (STATE_NAME[c.state] || '草稿') + ' · 可在卷内排序或拖到输入框引用">' +
            '<span class="nav-ch-icon state-' + esc(c.state || 'draft') + '">' + navIcon('chapter') + '</span>' +
            chapterNumberLabel(i) + '<span class="nm">' + esc(c.title) + '</span>' +
            '<span class="wc">' + (c.words ? c.words.toLocaleString() : '—') + '</span>' +
          '</button>';
      });
      box.innerHTML = html;
    }
    $$('.chap', box).forEach((btn) =>
      btn.addEventListener('click', () => switchChapter(Number(btn.dataset.i)))
    );
  }
  for (const row of $$('.chap, .nav-row', box)) {
    row.setAttribute('aria-haspopup','menu');
    if (row.classList.contains('is-active')) row.setAttribute('aria-current','true');
  }
  updateNavStats();
}

function bindNavRows(box) {
  $$('.nav-row', box).forEach((row) => {
    row.addEventListener('click', () => openEntity(row.dataset.kind, Number(row.dataset.idx)));
  });
}

function outlineOf(c) {
  const tmp = document.createElement('div');
  tmp.innerHTML = c.content || '';
  const txt = (tmp.innerText || '').replace(/\s+/g, ' ').trim();
  return txt ? (txt.length > 40 ? txt.slice(0, 40) + '…' : txt) : '（空白章）';
}

function updateNavStats() {
  if (!BOOK) return;
  const total = (BOOK.chapters || []).reduce((a, c) => a + (c.words || 0), 0);
  const w = $('#nav-words');
  const c = $('#nav-chaps');
  if (w) w.textContent = total ? total.toLocaleString() : '—';
  if (c) c.textContent = (BOOK.chapters || []).length;
}

/* ============================================================
   编辑器
   ============================================================ */
const STATE_NAME = { draft: '草稿', revise: '修订中', final: '定稿', published: '发布' };
const EDITABLE_STATES = new Set(['draft', 'final', 'published']);
let editorMarkup = '';

const chapterNumber = i => '第' + (i + 1) + '章';
const chapterNumberLabel = i => '<span class="chapter-number">' + chapterNumber(i) + '</span>';

function syncChapterNumber() {
  const doc = $('#doc');
  if (currentChapter()) doc.style.setProperty('--chapter-number', '"' + chapterNumber(S.chapter) + '"');
  else doc.style.removeProperty('--chapter-number');
}

function canEditChapter() {
  const ch = currentChapter();
  return ch && !S.entity && !bookWriteLocked && ch.state !== 'published';
}

function syncChapterState() {
  const ch = currentChapter();
  const doc = $('#doc'), select = $('#chapter-state'), label = $('#foot-state-label');
  if (doc) {
    const editable = String(Boolean(canEditChapter()));
    if (doc.contentEditable !== editable) doc.contentEditable = editable;
  }
  if (!select) {
    const foot = $('#foot-state');
    if (foot) foot.textContent = S.entity ? (S.entity.kind === 'role' ? '角色卡' : '设定卡') : (STATE_NAME[ch?.state] || '草稿');
    return;
  }
  label.textContent = S.entity ? (S.entity.kind === 'role' ? '角色卡' : '设定卡') : '';
  label.hidden = !S.entity;
  select.hidden = Boolean(S.entity) || !ch;
  select.disabled = !ch || Boolean(S.entity) || bookWriteLocked;
  if (select.disabled && bookWriteLocked) select.setAttribute('aria-busy', 'true');
  else select.removeAttribute('aria-busy');
  const state = ch?.state || 'draft';
  select.value = EDITABLE_STATES.has(state) ? state : '';
}

async function changeChapterState(state) {
  const ch = currentChapter(), bookId = BOOK?.id;
  syncChapterState(); // The control reflects the stored state until the write succeeds.
  if (!bookId || !ch || S.entity || !EDITABLE_STATES.has(state) || ch.state === state) return;
  try {
    await runBookMutation(bookId, book => {
      const chapter = book.chapters.find(c => c.id === ch.id);
      if (!chapter) throw Error('章节已不存在。');
      if (chapter.state === state) return { rev: book.rev ?? 0 };
      return api.invoke('set_chapter_state', { id: bookId, chapterId: ch.id, state, expectedRev: book.rev ?? 0 });
    });
  } catch (e) { toast('修改章节状态失败：' + e.message); }
}

function currentChapter() {
  return BOOK?.chapters?.[S.chapter] || null;
}
window.MW_CURRENT_CHAPTER_ID = () => currentChapter()?.id ?? null;

function editorSnapshot(doc) {
  const clone = doc.cloneNode(true);
  clone.querySelector(':scope > .wt-cand')?.remove();
  return clone;
}

function captureChapter() {
  const doc = $('#doc');
  if (!doc || !canEditChapter()) return false;
  const clone = editorSnapshot(doc), markup = clone.innerHTML;
  if (markup === editorMarkup) return false;
  const ch = currentChapter(), h1 = clone.querySelector('h1');
  const title = h1?.textContent;
  if (title && title !== ch.title && title.trim()) {
    ch.title = title.trim();
    const label = $('#nav .chap[data-i="' + S.chapter + '"] .nm');
    if (label) label.textContent = ch.title;
    $('#crumb-chapter').textContent = ch.title;
  }
  clone.querySelector('h1')?.remove();
  ch.content = clone.innerHTML.trim() === '<br>' ? '' : clone.innerHTML;
  ch.words = textLen(clone.textContent);
  editorMarkup = markup;
  return true;
}

function textLen(text) {
  return (text || '').replace(/\s/g, '').length;
}

function switchChapter(i) {
  if (i === S.chapter && !S.entity) return;
  if (captureChapter()) scheduleSave();
  closeEntity();
  loadChapter(i);
}

function loadChapter(i, render = true) {
  if (!BOOK) return;
  window.MW_WRITING_TOOLS?.onChapterLoad();
  S.chapter = Math.max(0, Math.min(i, BOOK.chapters.length - 1));
  const ch = currentChapter(), doc = $('#doc');
  doc.innerHTML = ch ? '<h1>' + esc(ch.title) + '</h1>' + (ch.content || '<p><br></p>') : '';
  editorMarkup = doc.innerHTML;
  syncChapterEditor();
  $('#ed-scroll').scrollTop = 0;
  speed.lastChars = textLen(doc.innerText);
  speed.events = [];
  if (render) renderNav();
  updateCounts();
}

function syncChapterEditor() {
  const ch = currentChapter();
  if (!S.entity) {
    $('#crumb-vol').textContent = ch ? ch.vol || '卷一' : '';
    $('#crumb-chapter').textContent = ch?.title || '';
  }
  syncChapterNumber();
  syncChapterState();
}

function syncBookFromDisk(fresh) {
  const previous = currentChapter();
  const entityId = S.entity && entityItem(S.entity.kind, S.entity.idx)?.id;
  BOOK = fresh;
  $('#tb-file').textContent = '《' + BOOK.title + '》';
  const scroll = $('#ed-scroll'), top = scroll.scrollTop;
  const nextIndex = BOOK.chapters.findIndex(ch => ch.id === previous?.id);
  if (S.entity) {
    const idx = entityList(S.entity.kind).findIndex(x => x.id === entityId);
    if (idx < 0) closeEntity();
    else S.entity.idx = idx;
  }
  const next = BOOK.chapters[nextIndex];
  if (next && next.title === previous.title && next.content === previous.content && editorSnapshot($('#doc')).innerHTML === editorMarkup) {
    S.chapter = nextIndex;
    syncChapterEditor();
  } else {
    loadChapter(nextIndex, false);
    if (next) scroll.scrollTop = top;
  }
  if (S.entity) refreshAfterNavChange();
  else { renderNav(); updateCounts(); }
  refreshDailyGoal();
}

function updateCounts() {
  if (S.entity) return;
  const doc = $('#doc'), ch = currentChapter();
  const clone = editorSnapshot(doc);
  clone.querySelector('h1')?.remove();
  const n = ch?.state === 'published' ? ch.words ?? 0 : textLen(clone.textContent);
  const fc = $('#foot-chars');
  if (fc) fc.textContent = n.toLocaleString();
  const wc = $('#nav .chap[data-i="' + S.chapter + '"] .wc');
  if (wc) wc.textContent = n ? n.toLocaleString() : '—';
  updateNavStats();
}

/* 编辑速度 */
const speed = { events: [], lastChars: 0 };

function buildSpeedBars() {
  const bar = $('#speed-bar');
  if (!bar) return;
  bar.innerHTML = '<i></i>'.repeat(8);
  renderSpeedBars(0);
}
function renderSpeedBars(v) {
  const bars = $$('#speed-bar i');
  const level = Math.max(0, Math.min(bars.length, Math.round(v / 8)));
  bars.forEach((b, i) => {
    b.classList.toggle('on', i < level);
    b.style.height = 3 + i * 0.9 + 'px';
  });
}
setInterval(() => {
  const now = Date.now();
  speed.events = speed.events.filter((e) => now - e.t < 60000);
  const active = window.MW_EDITOR_TOOLS.clockTick(now);
  const sum = speed.events.reduce((a, e) => a + e.d, 0);
  const v = active ? sum : 0;
  const el = $('#foot-speed');
  if (el) el.textContent = v;
  renderSpeedBars(v);
}, 1000);

function bindEditor() {
  const doc = $('#doc');
  if (!doc) return;
  doc.addEventListener('input', () => {
    if (!canEditChapter()) return;
    window.MW_EDITOR_TOOLS.input();
    const n = textLen(editorSnapshot(doc).textContent);
    const delta = n - speed.lastChars;
    if (delta > 0) speed.events.push({ t: Date.now(), d: delta });
    speed.lastChars = n;
    if (captureChapter()) {
      updateCounts();
      scheduleSave();
    }
  });
  $('#chapter-state')?.addEventListener('change', e => { void changeChapterState(e.target.value); });
  $('#retry-book-read')?.addEventListener('click', () => { void retryBookRead(); });
}

// 工具（标点整理 / 划词替换 / 撤销）直接改了正文：重新计数、标记未保存、触发自动保存
window.MW_WRITING_TOOLS_AFTER_EDIT = () => {
  if (!canEditChapter()) return;
  if (captureChapter()) { updateCounts(); scheduleSave(); }
};

/* 章节新增 / 重命名 */
function addChapter({vol, at} = {}) {
  if (!BOOK || bookWriteLocked) return;
  if (!S.entity) captureChapter();
  closeEntity();
  const chapters = BOOK.chapters;
  at ??= chapters.length;
  chapters.splice(at, 0, {
    id: 'c' + crypto.randomUUID(), vol: vol || chapters.at(-1)?.vol || '卷一',
    title: '新章节 ' + (chapters.length + 1), state: 'draft', content: '', words: 0,
  });
  S.navTab = 'chapters'; syncNavTabs();
  loadChapter(at);
  scheduleSave(0); toast('已新建章节');
}

/* ============================================================
   布局开关：左侧栏收缩 / AI 面板 / 专注
   ============================================================ */
let aiWidth = 384;
/* 中心编辑区最小可读宽度；AI 面板最大宽度 = 视口 - 左导航 - 该宽度 */
const CENTER_MIN = 560;
const AI_MIN = 300;

function navWidth() {
  if (body.classList.contains('nav-off')) return 0;
  const nav = document.querySelector('.col-nav');
  /* 读实际渲染宽度，CSS 的 --nav-w 含边框，硬编码会差几像素 */
  return nav ? Math.round(nav.getBoundingClientRect().width) : 264;
}

function maxAiWidth() {
  const grid = document.querySelector('.studio-grid');
  if (!grid) return AI_MIN;
  /* 用 offsetWidth 而非 clientWidth：clientWidth 会被已存在的横向裁切影响 */
  const view = grid.offsetWidth || window.innerWidth || 0;
  return Math.max(AI_MIN, view - navWidth() - CENTER_MIN);
}

/* 展开左导航等场景：只收窄 AI 面板，绝不压缩中间编辑器 */
function clampAiWidth() {
  const next = Math.min(Math.max(AI_MIN, aiWidth), maxAiWidth());
  const changed = next !== aiWidth;
  aiWidth = next;
  return changed;
}

function applyAiWidth() {
  const grid = document.querySelector('.studio-grid');
  if (!grid) return;
  clampAiWidth();
  grid.style.setProperty('--ai-w', body.classList.contains('ai-off') ? '0px' : aiWidth + 'px');
}

function toggleNav(force) {
  navMenu?.close();
  const collapsed =
    typeof force === 'boolean' ? force : !body.classList.contains('nav-off');
  body.classList.toggle('nav-off', collapsed);
  if (collapsed) clearNavDrag();
  $('#pill-catalog')?.classList.toggle('is-off', collapsed);
  /* 展开导航占掉的宽度从 AI 面板里让出来 */
  applyAiWidth();
}
function toggleAi() {
  body.classList.toggle('ai-off');
  applyAiWidth();
  syncPanelBtns();
}

window.MW_OPEN_AI = () => {
  if (body.classList.contains('focus-mode')) setFocus(false);
  else if (body.classList.contains('ai-off')) toggleAi();
};

function setFocus(on) {
  body.classList.toggle('focus-mode', on);
  body.classList.toggle('nav-off', on);
  body.classList.toggle('ai-off', on);
  applyAiWidth();
  syncPanelBtns();
}

function syncPanelBtns() {
  const f = $('#btn-focus');
  if (f) f.classList.toggle('is-on', body.classList.contains('focus-mode'));
  const t = $('#btn-ai-toggle');
  if (t) t.classList.toggle('is-off', body.classList.contains('ai-off'));
}

/* 章节气泡 */
function renderChapBubble() {
  const box = $('#chap-bubble');
  if (!box || !BOOK) return;
  let html = '';
  let lastVol = null;
  (BOOK.chapters || []).forEach((c, i) => {
    if (c.vol !== lastVol) {
      lastVol = c.vol;
      html += '<div class="vol"><span>' + esc(c.vol) + '</span><span class="line"></span></div>';
    }
    html +=
      '<button class="chap' + (i === S.chapter ? ' is-active' : '') + '" data-i="' + i + '">' +
        '<span class="dot ' + (c.state || 'draft') + '"></span>' +
        chapterNumberLabel(i) + '<span class="nm">' + esc(c.title) + '</span>' +
        '<span class="wc">' + (c.words ? c.words.toLocaleString() : '—') + '</span>' +
      '</button>';
  });
  html += '<div class="foot"><button id="bub-add">＋ 新建章节</button><button id="bub-close">收起</button></div>';
  box.innerHTML = html;

  $$('.chap', box).forEach((b) =>
    b.addEventListener('click', () => {
      switchChapter(Number(b.dataset.i));
      closeChapBubble();
    })
  );
  $('#bub-add', box)?.addEventListener('click', () => {
    addChapter();
    closeChapBubble();
  });
  $('#bub-close', box)?.addEventListener('click', closeChapBubble);
}

function openChapBubble() {
  renderChapBubble();
  const box = $('#chap-bubble');
  if (!box) return;
  box.hidden = false;
  $('#pill-chap-picker')?.classList.add('is-open');
  const svg = $('#pill-chap-picker svg');
  if (svg) svg.style.transform = 'rotate(180deg)';
}
function closeChapBubble() {
  const box = $('#chap-bubble');
  if (!box) return;
  box.hidden = true;
  $('#pill-chap-picker')?.classList.remove('is-open');
  const svg = $('#pill-chap-picker svg');
  if (svg) svg.style.transform = '';
}

function bindStudioChrome() {
  $('#pill-chap-picker')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const box = $('#chap-bubble');
    if (!box) return;
    if (box.hidden) openChapBubble();
    else closeChapBubble();
  });
  document.addEventListener('click', (e) => {
    const box = $('#chap-bubble');
    if (!box || box.hidden) return;
    if (e.target.closest('#chap-bubble') || e.target.closest('#pill-chap-picker')) return;
    closeChapBubble();
  });
  $('#btn-add-chap')?.addEventListener('click', () => {
    if (S.navTab === 'roles') addRole(); else if (S.navTab === 'lore') addLore(); else addChapter();
  });
  $('#btn-focus')?.addEventListener('click', () =>
    setFocus(!body.classList.contains('focus-mode'))
  );
  $('#btn-ai-toggle')?.addEventListener('click', toggleAi);
  $('#btn-review')?.addEventListener('click', () => {
    if (body.classList.contains('ai-off')) toggleAi();
    toast('AI 审核：v1.0 本地版暂未接入模型');
  });
  $$('.nav-tools button[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('.nav-tools button[data-mode]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
      btn.setAttribute('aria-pressed', 'true');
      S.navMode = btn.dataset.mode;
      S.navTab = 'chapters';
      syncNavTabs();
      renderNav();
    });
  });

  /* AI 面板拖拽调宽 */
  const handle = $('#ai-resizer');
  if (handle) {
    let dragging = false;
    let startX = 0;
    let startW = 0;
    handle.addEventListener('pointerdown', (e) => {
      if (body.classList.contains('ai-off')) return;
      dragging = true;
      startX = e.clientX;
      startW = $('.col-ai').getBoundingClientRect().width;
      handle.classList.add('is-active');
      body.classList.add('dragging');
      handle.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    });
    handle.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      aiWidth = Math.min(maxAiWidth(), Math.max(AI_MIN, Math.round(startW - (e.clientX - startX))));
      applyAiWidth();
    });
    const stop = () => {
      if (!dragging) return;
      dragging = false;
      handle.classList.remove('is-active');
      body.classList.remove('dragging');
    };
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  }
}

/* ============================================================
   角色 / 设定 编辑页（v9 书页式）
   ============================================================ */
function entityList(kind) {
  return kind === 'role' ? BOOK?.roles || [] : BOOK?.lore || [];
}
function entityItem(kind, idx) {
  return entityList(kind)[idx] || null;
}
function firstChar(name) {
  const s = String(name || '').trim();
  return s ? s.slice(0, 1) : '·';
}

function openEntity(kind, idx, tab = 'info') {
  if (!entityItem(kind, idx)) return;
  if (captureChapter()) scheduleSave();
  S.entity = { kind, idx };
  S.entityTab = tab;
  S.addOpen = false;
  S.cat = null;
  body.classList.add('entity-mode');
  const view = $('#entity-view');
  if (view) view.hidden = false;
  const sc = $('.entity-scroll');
  if (sc) sc.scrollTop = 0;
  renderEntity();
}

function closeEntity() {
  if (!S.entity) return false;
  S.entity = null;
  body.classList.remove('entity-mode');
  const view = $('#entity-view');
  if (view) view.hidden = true;
  return true;
}

function renderEntity() {
  if (!S.entity || !BOOK) return;
  const { kind, idx } = S.entity;
  const item = entityItem(kind, idx);
  if (!item) return;
  const isRole = kind === 'role';

  $('#crumb-vol').textContent = isRole ? '角色' : '设定';
  $('#crumb-chapter').textContent = item.name || '未命名';
  syncChapterState();

  let meta = '';
  if (isRole) {
    meta =
      '<span>' + esc(item.sub || '角色') + '</span><span class="dotsep"></span>' +
      '<span class="count">近况 ' + (item.states || []).length + ' 条</span>';
  } else {
    meta =
      '<div class="ent-kinds" id="ent-kinds">' +
      LORE_CATS.map(
        (c) => '<button class="kind-btn' + (c === item.cat ? ' is-active' : '') + '" data-cat="' + c + '">' + c + '</button>'
      ).join('') +
      '</div>';
  }

  const hero =
    '<div class="ent-hero">' +
      '<div class="ent-avatar">' + esc(firstChar(item.name)) + '</div>' +
      '<div class="ent-hero-main">' +
        '<input class="ent-name" id="ent-name" draggable="true" value="' + esc(item.name) + '" spellcheck="false">' +
        '<div class="ent-meta">' + meta + '</div>' +
      '</div>' +
      '<div class="ent-actions">' +
        '<button id="ent-ref">引用</button>' +
        '<button id="ent-del">删除</button>' +
      '</div>' +
    '</div>';

  let bodyHtml = '';
  if (isRole) {
    bodyHtml +=
      '<div class="ent-tabbar" role="tablist">' +
        '<button class="ent-tab' + (S.entityTab === 'info' ? ' is-active' : '') + '" data-tab="info">角色信息</button>' +
        '<button class="ent-tab' + (S.entityTab === 'state' ? ' is-active' : '') + '" data-tab="state">角色近况' +
          '<span class="n">' + (item.states || []).length + '</span></button>' +
      '</div>';
    bodyHtml += S.entityTab === 'info' ? roleInfoHtml(item) : roleStateHtml(item);
  } else {
    bodyHtml += '<label class="ent-lead"><textarea id="ent-desc" placeholder="它是什么，怎么起作用。">' +
      esc(item.desc) + '</textarea></label>';
  }

  $('#entity-body').innerHTML = hero + bodyHtml;
  renderNav();
  bindEntity();
  if (isRole && S.entityTab === 'state') renderStateList(item);
  growAll();
  updateEntityFoot();
}

function roleInfoHtml(item) {
  const others = (BOOK.roles || []).filter((r) => r !== item).map((r) =>
    '<button class="rel-chip" data-kind="role" data-name="' + esc(r.name) + '">' + esc(r.name) + '</button>'
  ).join('');
  const lores = (BOOK.lore || []).map((l) =>
    '<button class="rel-chip" data-kind="lore" data-name="' + esc(l.name) + '">' + esc(l.name) + '</button>'
  ).join('');
  return (
    '<label class="ent-lead"><textarea id="ent-intro" placeholder="这个人是谁——一句话立住。">' +
      esc(item.intro) + '</textarea></label>' +
    '<label class="ent-aside"><span>性格 · 非必填</span>' +
      '<textarea id="ent-persona" placeholder="说话方式、习惯、软肋">' + esc(item.personality) + '</textarea></label>' +
    '<div class="ent-rel"><span class="lb">关联</span>' + others + lores + '</div>'
  );
}

function roleStateHtml(item) {
  const cur = currentChapter()?.title || '';
  const chOpts = (BOOK.chapters || []).map((c) =>
    '<option' + (c.title === cur ? ' selected' : '') + '>' + esc(c.title) + '</option>'
  ).join('');
  return (
    '<div class="tl-head"><span>按章节累积</span>' +
      '<button class="tl-add" id="state-open">＋ 记一条</button></div>' +
    '<div class="state-add' + (S.addOpen ? '' : ' is-closed') + '" id="state-add-box">' +
      '<div class="cat-chips" id="state-cats">' +
        ROLE_STATE_CATS.map((c, i) =>
          '<button class="cat-chip' + (i === 0 ? ' is-active' : '') + '" data-cat="' + c + '">' + c + '</button>'
        ).join('') +
      '</div>' +
      '<div class="state-row">' +
        '<select class="state-ch" id="state-ch">' + chOpts + '</select>' +
        '<input class="state-input" id="state-input" placeholder="这一刻的近况">' +
        '<button class="state-add-btn" id="state-add">添加</button>' +
      '</div>' +
    '</div>' +
    '<div class="tl" id="state-timeline"></div>'
  );
}

function renderStateList(item) {
  const box = $('#state-timeline');
  if (!box) return;
  const list = item.states || [];
  if (!list.length) {
    box.innerHTML = '<div class="tl-empty">还没有近况。点「＋ 记一条」，挂到某一章上。</div>';
    return;
  }
  const order = (BOOK.chapters || []).map((c) => c.title);
  const groups = new Map();
  list.forEach((s, i) => {
    const key = s.ch || '未归章';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ s, i });
  });
  const keys = order.filter((k) => groups.has(k)).concat([...groups.keys()].filter((k) => !order.includes(k)));
  const nowKey = currentChapter()?.title;

  box.innerHTML = keys.map((k) => {
    const items = groups.get(k);
    return '<div class="tl-row' + (k === nowKey ? ' is-now' : '') + '" data-ch="' + esc(k) + '">' +
      '<div class="tl-ch">' + esc(k) + '<span class="n">' + items.length + '</span></div>' +
      items.map((o) =>
        '<div class="tl-item">' +
          '<span class="spill" data-cat="' + esc(o.s.cat) + '">' + esc(o.s.cat) + '</span>' +
          '<span class="tx">' + esc(o.s.text) + '</span>' +
          '<button class="x" data-si="' + o.i + '" title="删除">×</button>' +
        '</div>'
      ).join('') +
    '</div>';
  }).join('');

  $$('.tl-item .x', box).forEach((btn) =>
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      (item.states || []).splice(Number(btn.dataset.si), 1);
      scheduleSave();
      renderEntity();
    })
  );
  $$('.tl-row', box).forEach((row) =>
    row.addEventListener('click', (e) => {
      if (e.target.closest('.x')) return;
      const i = BOOK.chapters.findIndex((c) => c.title === row.dataset.ch);
      if (i >= 0) {
        closeEntity();
        loadChapter(i);
      }
    })
  );
}

function growAll() {
  $$('#entity-body .ent-lead textarea, #entity-body .ent-aside textarea').forEach((el) => {
    el.style.height = 'auto';
    el.style.height = Math.max(el.scrollHeight, 30) + 'px';
  });
}

function bindEntity() {
  const root = $('#entity-body');
  if (!root) return;
  const item = entityItem(S.entity.kind, S.entity.idx);
  if (!item) return;

  $$('input, textarea, select', root).forEach((el) => {
    el.addEventListener('input', () => {
      const id = el.id;
      if (id === 'ent-name') {
        item.name = el.value;
        $('#crumb-chapter').textContent = item.name || '未命名';
        renderNav();
      }
      else if (id === 'ent-intro') item.intro = el.value;
      else if (id === 'ent-persona') item.personality = el.value;
      else if (id === 'ent-desc') item.desc = el.value;
      growAll();
      updateEntityFoot();
      scheduleSave();
    });
  });

  $$('.ent-tab', root).forEach((btn) =>
    btn.addEventListener('click', () => {
      S.entityTab = btn.dataset.tab;
      renderEntity();
    })
  );

  $$('.kind-btn', root).forEach((btn) =>
    btn.addEventListener('click', () => {
      item.cat = btn.dataset.cat;
      scheduleSave();
      renderEntity();
    })
  );

  $$('.rel-chip', root).forEach((chip) =>
    chip.addEventListener('click', () => {
      const kind = chip.dataset.kind;
      const i = entityList(kind).findIndex((x) => x.name === chip.dataset.name);
      if (i >= 0) openEntity(kind, i);
    })
  );

  $('#state-open', root)?.addEventListener('click', () => {
    S.addOpen = !S.addOpen;
    $('#state-add-box')?.classList.toggle('is-closed', !S.addOpen);
    if (S.addOpen) $('#state-input')?.focus();
  });

  $$('#state-cats .cat-chip', root).forEach((chip) =>
    chip.addEventListener('click', () => {
      $$('#state-cats .cat-chip', root).forEach((c) => c.classList.remove('is-active'));
      chip.classList.add('is-active');
      S.cat = chip.dataset.cat;
    })
  );

  $('#state-add', root)?.addEventListener('click', () => {
    const input = $('#state-input');
    const text = (input.value || '').trim();
    if (!text) return input.focus();
    item.states = item.states || [];
    item.states.push({
      cat: S.cat || ROLE_STATE_CATS[0],
      ch: $('#state-ch')?.value || currentChapter()?.title || '',
      text,
    });
    input.value = '';
    S.cat = null;
    scheduleSave();
    renderEntity();
    toast('已记下一条近况');
  });

  $('#ent-ref', root)?.addEventListener('click', () => {
    addChip(bookRef(S.entity.kind, item));
    toast('已引用到输入框');
  });

  const kind = S.entity.kind, book = BOOK;
  $('#ent-del', root)?.addEventListener('click', () => deleteNavItem(book, kind, item).catch(e => toast('删除失败：' + e.message)));

  const title = $('#ent-name', root);
  if (title) {
    title.addEventListener('dragstart', (e) => {
      setDragRef(e.dataTransfer, bookRef(S.entity.kind, item));
      title.classList.add('is-dragging');
    });
    title.addEventListener('dragend', () => title.classList.remove('is-dragging'));
  }
}

function updateEntityFoot() {
  const root = $('#entity-body');
  if (!root) return;
  let len = 0;
  $$('input, textarea', root).forEach((el) => {
    len += (el.value || '').replace(/\s/g, '').length;
  });
  if (S.entity?.kind === 'role') {
    const item = entityItem('role', S.entity.idx);
    (item?.states || []).forEach((s) => {
      len += (s.text || '').replace(/\s/g, '').length;
    });
  }
  const fc = $('#foot-chars');
  if (fc) fc.textContent = len.toLocaleString();
}

function addRole() {
  if (!BOOK || bookWriteLocked) return;
  BOOK.roles = BOOK.roles || [];
  BOOK.roles.push({
    id: 'r' + crypto.randomUUID(),
    name: '新角色',
    sub: '配角',
    intro: '',
    personality: '',
    states: [],
    main: false,
  });
  scheduleSave(0);
  // Rendering the entity also refreshes the navigation rows.
  openEntity('role', BOOK.roles.length - 1);
  $('#ent-name')?.select();
}

function addLore() {
  if (!BOOK || bookWriteLocked) return;
  BOOK.lore = BOOK.lore || [];
  BOOK.lore.push({ id: 'l' + crypto.randomUUID(), name: '新设定', cat: LORE_CATS[0], desc: '' });
  scheduleSave(0);

  openEntity('lore', BOOK.lore.length - 1);
  $('#ent-name')?.select();
}

/* ============================================================
   输入框：文本与引用共享一个可编辑区。
   ============================================================ */
function bindAiPanel() {
  window.MW_COMPOSER.mount({
    refs: () => !BOOK ? [] : [...BOOK.roles.map(r=>bookRef('role',r)), ...BOOK.lore.map(l=>bookRef('lore',l)), ...BOOK.chapters.map(c=>bookRef('chapter',c))],
    skills: async () => { const id=BOOK?.id; if (!id) return []; const s=await api.projectSkills.list(id); return BOOK?.id!==id ? [] : s.skills.filter(x=>x.enabled).map(x=>({kind:'skill',id:x.name,bookId:id,label:x.name,hint:x.description})); },
    send: sendAi,
  });
  $('#btn-send').addEventListener('click', sendAi);
}

const REF_MIME = 'application/x-miaowa-reference';
const REF_KIND = { chapter: '章节', role: '角色', lore: '设定' };

function bookRef(kind, item) {
  if (!BOOK || !item?.id) return null;
  return { kind, id: item.id, bookId: BOOK.id, label: item.title || item.name || '未命名' };
}
function refText(ref) { return (REF_KIND[ref.kind] ? REF_KIND[ref.kind] + ' · ' : '') + ref.label; }
function setDragRef(transfer, ref) {
  if (!ref) return;
  transfer.effectAllowed = 'copy';
  transfer.setData(REF_MIME, JSON.stringify(ref));
  transfer.setData('text/plain', refText(ref));
}
function addChip(ref) { if (ref && (!ref.bookId || ref.bookId === BOOK?.id)) window.MW_COMPOSER.insert(ref); }

/* AI 发送：交给 ai-panel.js 处理（真实模型 + 工具调用） */
function sendAi() {
  if (window.MW_AI && typeof window.MW_AI.send === 'function') {
    window.MW_AI.send();
    return;
  }
  toast('AI 面板未就绪');
}


/* ============================================================
   目录排序 / 拖到输入框引用
   ============================================================ */
let navDrag = null;
let navDropHint = null;

function showNavDropHint(target) {
  if (target && navDropHint?.row === target.row && navDropHint.side === target.side) return;
  navDropHint?.row.classList.remove(navDropHint.side);
  navDropHint = target;
  if (target) target.row.classList.add(target.side);
}

function clearNavDrag() {
  showNavDropHint(null);
  navDrag?.row.classList.remove('is-dragging');
  navDrag = null;
}

function chapterDropTarget(e) {
  if (!navDrag?.chapterId || navDrag.book !== BOOK || bookWriteLocked) return null;
  const row = e.target.closest('.chap');
  if (!row?.dataset.chapterId || row.dataset.chapterId === navDrag.chapterId) return null;
  const chapters = BOOK.chapters;
  const source = chapters.find(ch => ch.id === navDrag.chapterId);
  const target = chapters.find(ch => ch.id === row.dataset.chapterId);
  const vol = ch => ch.vol || '卷一';
  if (!source || !target || vol(source) !== vol(target)) return null;
  const volume = chapters.filter(ch => vol(ch) === vol(source));
  const from = volume.indexOf(source);
  const rect = row.getBoundingClientRect();
  const after = e.clientY >= rect.top + rect.height / 2;
  let to = volume.indexOf(target) + Number(after);
  if (to > from) to--;
  if (to === from) return null;
  return { row, side: after ? 'drop-after' : 'drop-before', volume, from, to };
}

function bindDragToComposer() {
  const nav = $('#nav');
  const shell = $('#composer-shell');
  if (!nav || !shell) return;

  nav.addEventListener('dragstart', (e) => {
    const row = e.target.closest('.chap, .nav-row');
    if (!row || !e.dataTransfer) return;
    clearNavDrag();
    const chapterId = row.dataset.chapterId;
    const ref = chapterId ? bookRef('chapter', BOOK?.chapters.find(ch => ch.id === chapterId))
      : bookRef(row.dataset.kind, entityItem(row.dataset.kind, Number(row.dataset.idx)));
    if (!ref) return;
    setDragRef(e.dataTransfer, ref);
    if (chapterId) e.dataTransfer.effectAllowed = 'copyMove';
    navDrag = { book: BOOK, row, chapterId };
    row.classList.add('is-dragging');
  });
  document.addEventListener('dragend', () => {
    clearNavDrag();
    shell.classList.remove('is-drop');
  });
  // Do not let the browser paste the reference's text into another editor.
  document.addEventListener('drop', e => {
    if (navDrag && !nav.contains(e.target) && !shell.contains(e.target)) e.preventDefault();
  }, true);
  nav.addEventListener('dragover', e => {
    const target = chapterDropTarget(e);
    showNavDropHint(target);
    if (!target) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  });
  nav.addEventListener('dragleave', e => {
    if (!navDropHint?.row.contains(e.relatedTarget)) showNavDropHint(null);
  });
  nav.addEventListener('drop', e => {
    const target = chapterDropTarget(e);
    clearNavDrag();
    if (!target) return;
    e.preventDefault();
    const {volume, from, to} = target;
    const slots = volume.map(ch => BOOK.chapters.indexOf(ch));
    const activeId = currentChapter()?.id;
    volume.splice(to, 0, volume.splice(from, 1)[0]);
    slots.forEach((index, i) => { BOOK.chapters[index] = volume[i]; });
    S.chapter = BOOK.chapters.findIndex(ch => ch.id === activeId);
    syncChapterNumber();
    const scrollTop = nav.scrollTop;
    renderNav();
    nav.scrollTop = scrollTop;
    const bubble = $('#chap-bubble');
    if (bubble && !bubble.hidden) renderChapBubble();
    scheduleSave(0);
  });

  shell.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    shell.classList.add('is-drop');
  });
  shell.addEventListener('dragleave', (e) => {
    if (!shell.contains(e.relatedTarget)) shell.classList.remove('is-drop');
  });
  shell.addEventListener('drop', (e) => {
    e.preventDefault();
    shell.classList.remove('is-drop');
    clearNavDrag();
    const data = e.dataTransfer.getData(REF_MIME);
    let ref = { kind: 'text', label: e.dataTransfer.getData('text/plain') };
    if (data) {
      try { ref = JSON.parse(data); } catch { return; }
      if (!ref || !Object.hasOwn(REF_KIND, ref.kind) || typeof ref.id !== 'string' || ref.bookId !== BOOK?.id) return;
    }
    if (!ref.label || typeof ref.label !== 'string') return;
    if (body.classList.contains('ai-off')) toggleAi();
    window.MW_COMPOSER.drop(ref, e.clientX, e.clientY);
    $('#ask')?.focus();
    toast('已引用：' + refText(ref));
  });
}

/* ============================================================
   快捷键
   ============================================================ */
function bindKeys() {
  document.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    const inStudio = $('#studio').classList.contains('is-active');
    if (e.key === 'Escape') {
      const bubble = $('#chap-bubble');
      if (bubble && !bubble.hidden) return closeChapBubble();
      if (body.classList.contains('focus-mode')) return setFocus(false);
      if (inStudio) return backToShelf();
    }
    if ((e.ctrlKey || e.metaKey) && k === 's') {
      e.preventDefault();
      if (inStudio) {
        if (captureChapter()) scheduleSave();
        flushSave(canEditChapter() ? currentChapter().id : null).then(ok => { if (ok) toast('已保存'); });
      }
    }
    if ((e.ctrlKey || e.metaKey) && k === '\\') {
      e.preventDefault();
      if (inStudio) toggleNav();
    }
    if ((e.ctrlKey || e.metaKey) && k === 'k' && !inStudio) {
      e.preventDefault();
      $('#q')?.focus();
    }
  });
  window.addEventListener('beforeunload', () => window.MW_EDITOR_TOOLS.clockBook(null));
}

/* ============================================================
   启动
   ============================================================ */
async function boot() {
  bindChrome();
  bindNavTabs();
  bindEditor();
  $('#btn-chapter-history').onclick = () => {
    const ch = currentChapter();
    if (!S.entity && ch) window.MW_EDITOR_TOOLS.history(BOOK.id, ch.id, ch.title, ch.state);
  };
  bindStudioChrome();
  bindAiPanel();
  bindDragToComposer();
  bindKeys();
  buildSpeedBars();
  applyAiWidth();
  window.addEventListener('resize', applyAiWidth);
  syncPanelBtns();

  try {
    const info = await api.info();
    document.title = '妙蛙写作 ' + info.version;
    window.MW_EDITOR_TOOLS.setScope(info.dataDir);
    $('#btn-home')?.setAttribute('title', '书架 · 数据目录：' + info.dataDir);
  } catch {
    /* 忽略 */
  }
  await refreshLibrary();
  await bootShell();
}

/* ============================================================
   外壳：设置 / 引导 / AI 面板
   这些模块在独立的经典脚本里，app.js 只负责给出它们要的钩子。
   ============================================================ */
async function bootShell() {
  // 让其它模块能 toast、能拿到当前书与上下文
  window.MW_TOAST = (msg) => toast(msg);
  window.MW_CURRENT_BOOK_ID = BOOK?.id ?? null;
  window.MW_BOOK_SETTINGS_CONTEXT = () => BOOK ? { id: BOOK.id, title: BOOK.title, dailyWordGoal: BOOK.dailyWordGoal ?? 0 } : null;
  window.MW_FLUSH_BOOK = flushSave;
  window.MW_RUN_BOOK_MUTATION = runBookMutation;
  window.MW_SET_DAILY_GOAL = setDailyGoal;
  window.MW_PREPARE_WRITE = async id => {
    if (id && id !== BOOK?.id) return true;
    if (captureChapter()) scheduleSave();
    return flushSave();
  };
  window.MW_REFRESH_LIBRARY = async () => {
    await refreshLibrary();
    const id = BOOK?.id, session = bookSession;
    if (!id || LIB.some(b => b.id === id)) return;
    await queueBookJob(() => {
      if (session !== bookSession || LIB.some(b => b.id === id)) return;
      clearTimeout(saveTimer);
      dirty = false;
      showShelf();
      setBookWriteLocked(false);
    });
  };

  // Per-turn pointers only. Content is read by the session's book-scoped tools.
  window.MW_AI_CONTEXT = () => BOOK ? { book: { id: BOOK.id }, chapter: { id: currentChapter()?.id } } : null;

  // AI 工具改了稿子之后重读，避免界面与磁盘打架
  window.MW_RELOAD_BOOK = () => {
    const id = BOOK?.id, session = bookSession;
    if (!id) return;
    return queueBookJob(async () => {
      if (session !== bookSession) return;
      if (pendingBookRead()) return retryCommittedBookRead();
      const fresh = await api.invoke('read_book', { id }).catch(() => null);
      if (!fresh || fresh.id !== id || (fresh.rev ?? 0) < (BOOK?.rev ?? 0)) return;
      if (dirty) { toast('作品已被 AI 修改，已保留你尚未保存的编辑。'); return; }
      syncBookFromDisk(fresh);
      syncSaved('已同步 AI 修改');
    });
  };

  // 设置落盘后生效
  window.MW_APPLY_SETTINGS = (next) => {
    // settings.js 已经处理了主题/字号/语言，这里只做应用层需要跟着变的事
    applyAiWidth();
    window.MW_MODEL_PICKER?.sync();
    window.MW_WRITING_TOOLS?.onSettings?.(next || window.MW_SETTINGS?.getSaved?.() || null);
  };

  // 加载设置：先应用，再决定要不要弹引导
  let settings = null;
  try {
    settings = await api.settings.get();
  } catch {
    settings = null;
  }
  if (settings) {
    window.MW_SETTINGS?.setSaved(settings);
    window.MW_SETTINGS?.apply(settings);
    if (settings.locale && window.MW_I18N) window.MW_I18N.setLocale(settings.locale);
  }
  for (const step of [
    () => window.MW_SETTINGS?.mount(),
    () => window.MW_AI?.mount(),
    () => window.MW_MODEL_PICKER?.mount(),
    () => window.MW_WRITING_TOOLS?.mount(),
  ]) {
    // 各模块互不阻塞：一个面板挂不上，不该拖垮整个工作台
    try { step(); } catch (e) { console.error(e); toast('面板初始化失败：' + (e?.message || e)); }
  }
  try { window.MW_WRITING_TOOLS?.onSettings?.(settings); } catch (e) { console.error(e); }

  if (!settings || settings.onboardingDone !== true) {
    window.MW_ONBOARDING?.maybeShow();
  }
}

boot();
