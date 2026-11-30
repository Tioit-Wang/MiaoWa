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
let pendingSave = null;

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
async function flushSave(chapterId = null) {
  clearTimeout(saveTimer);
  while (pendingSave) if (!(await pendingSave)) return false;
  if (!BOOK || (!dirty && !chapterId)) return true;
  const target = BOOK;
  dirty = false;
  pendingSave = (async () => {
    try {
      const meta = await api.invoke('write_book', { book: target, expectedRev: target.rev ?? 0, ...(chapterId ? {chapterId} : {}) });
      target.rev = meta.rev;
      if (!dirty && BOOK === target) syncSaved();
      return true;
    } catch (e) {
      dirty = true; syncSaved('未保存');
      toast('保存失败，已保留编辑内容：' + e.message);
      return false;
    } finally { pendingSave = null; }
  })();
  return pendingSave;
}
function scheduleSave(delay) {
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

  $('#btn-import')?.addEventListener('click', () => toast('导入：v1.0 暂只支持 txt（后续版本）'), { once: true });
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

async function openBook(id) {
  try {
    BOOK = await api.invoke('read_book', { id });
  } catch (e) {
    toast('打开失败：' + e.message);
    return;
  }
  if (!BOOK.chapters || !BOOK.chapters.length) {
    BOOK.chapters = [{ id: 'c' + Date.now(), vol: '卷一', title: '第一章', state: 'draft', content: '', words: 0 }];
  }
  S.chapter = 0;
  S.entity = null;
  S.navTab = 'chapters';
  closeEntity();
  // 让 AI 工具知道该读写哪本书
  window.MW_CURRENT_BOOK_ID = BOOK.id;
  window.MW_EDITOR_TOOLS.clockBook(BOOK.id);
  window.MW_AI?.setBook(BOOK.id);
  api.ai.setBook(BOOK.id).catch(() => {});

  $('#shelf').classList.remove('is-active');
  $('#studio').classList.add('is-active');
  $('#tb-file').textContent = '《' + BOOK.title + '》';

  syncNavTabs();
  renderNav();
  loadChapter(0);
  syncSaved('已保存');
}

async function backToShelf() {
  if (!(await flushSave())) return;
  setFocus(false);
  closeEntity();
  window.MW_CURRENT_BOOK_ID = null;
  window.MW_AI?.setBook(null);
  window.MW_EDITOR_TOOLS.clockBook(null);
  BOOK = null;
  api?.ai?.setBook?.(null)?.catch?.(() => {});
  $('#studio').classList.remove('is-active');
  $('#shelf').classList.add('is-active');
  $('#tb-file').textContent = '书架';
  refreshLibrary();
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
  $('#btn-toggle-nav')?.addEventListener('click', () => toggleNav());
  $('#pill-catalog')?.addEventListener('click', () => toggleNav());
  $('#btn-new')?.addEventListener('click', createBook);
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
function syncNavTabs() {
  $$('#nav-tabs .nav-tab').forEach((b) =>
    b.classList.toggle('is-active', b.dataset.tab === S.navTab)
  );
}

function bindNavTabs() {
  $$('#nav-tabs .nav-tab').forEach((btn) => {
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

function renderNav() {
  const box = $('#nav');
  if (!box || !BOOK) return;

  if (S.navTab === 'roles') {
    box.innerHTML =
      (BOOK.roles || []).map((r, i) =>
        '<button class="nav-row' + (isEntity('role', i) ? ' is-active' : '') +
          '" data-kind="role" data-idx="' + i + '" data-name="' + esc(r.name) +
          '" draggable="true" title="点击编辑，可拖到输入框">' +
          '<span class="dot ' + (r.main ? 'final' : 'draft') + '"></span>' +
          '<span>' + esc(r.name) + '</span>' +
          '<span class="mt">' + esc(r.sub || '') + '</span>' +
        '</button>'
      ).join('') +
      '<button class="nav-add" id="btn-add-role">＋ 新建角色</button>';
    bindNavRows(box);
    $('#btn-add-role')?.addEventListener('click', addRole);
  } else if (S.navTab === 'lore') {
    box.innerHTML =
      (BOOK.lore || []).map((l, i) =>
        '<button class="nav-row' + (isEntity('lore', i) ? ' is-active' : '') +
          '" data-kind="lore" data-idx="' + i + '" data-name="' + esc(l.name) +
          '" draggable="true" title="点击编辑，可拖到输入框">' +
          '<span>' + esc(l.name) + '</span>' +
          '<span class="mt">' + esc(l.cat || '') + '</span>' +
        '</button>'
      ).join('') +
      '<button class="nav-add" id="btn-add-lore">＋ 新建设定</button>';
    bindNavRows(box);
    $('#btn-add-lore')?.addEventListener('click', addLore);
  } else {
    const chapters = BOOK.chapters || [];
    if (S.navMode === 'outline') {
      box.innerHTML = chapters.map((c, i) =>
        '<button class="chap' + (i === S.chapter ? ' is-active' : '') + '" data-i="' + i +
          '" draggable="true" style="display:block">' +
          '<span class="nm" style="font-family:var(--serif);font-size:12.5px;color:var(--ink)">' + esc(c.title) + '</span>' +
          '<span style="display:block;margin-top:3px;font-size:11px;color:var(--ink-4);white-space:normal;line-height:1.6">' +
            esc(outlineOf(c)) + '</span>' +
        '</button>'
      ).join('');
    } else {
      let html = '';
      let lastVol = null;
      chapters.forEach((c, i) => {
        if (c.vol !== lastVol) {
          lastVol = c.vol;
          const n = chapters.filter((x) => x.vol === c.vol).length;
          html += '<div class="vol"><span class="caret">▾</span><span>' + esc(c.vol) + '</span>' +
            '<span class="line"></span><span class="n">' + n + ' 章</span></div>';
        }
        html +=
          '<button class="chap' + (i === S.chapter ? ' is-active' : '') + '" data-i="' + i +
            '" draggable="true" title="可拖到输入框引用">' +
            '<span class="dot ' + (c.state || 'draft') + '"></span>' +
            '<span class="nm">' + esc(c.title) + '</span>' +
            '<span class="wc">' + (c.words ? c.words.toLocaleString() : '—') + '</span>' +
          '</button>';
      });
      box.innerHTML = html;
    }
    $$('.chap', box).forEach((btn) =>
      btn.addEventListener('click', () => switchChapter(Number(btn.dataset.i)))
    );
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
const STATE_NAME = { draft: '草稿', revise: '修订中', final: '已定稿' };

function currentChapter() {
  return BOOK?.chapters?.[S.chapter] || null;
}

function captureChapter() {
  const doc = $('#doc');
  const ch = currentChapter();
  if (!doc || !ch) return;
  const h1 = doc.querySelector('h1');
  if (h1) {
    const title = h1.textContent.trim();
    if (title) ch.title = title;
  }
  const clone = doc.cloneNode(true);
  clone.querySelector('h1')?.remove();
  ch.content = clone.innerHTML.trim() === '<br>' ? '' : clone.innerHTML;
  ch.words = textLen(clone.innerText);
}

function textLen(text) {
  return (text || '').replace(/\s/g, '').length;
}

function switchChapter(i) {
  if (i === S.chapter && !S.entity) return;
  captureChapter();
  closeEntity();
  loadChapter(i);
}

function loadChapter(i) {
  if (!BOOK) return;
  S.chapter = Math.max(0, Math.min(i, BOOK.chapters.length - 1));
  const ch = currentChapter();
  if (!ch) return;

  const doc = $('#doc');
  if (doc) {
    doc.innerHTML = '<h1>' + esc(ch.title) + '</h1>' + (ch.content || '<p><br></p>');
  }
  $('#crumb-vol').textContent = ch.vol || '卷一';
  $('#crumb-chapter').textContent = ch.title;
  const fs = $('#foot-state');
  if (fs) fs.textContent = STATE_NAME[ch.state || 'draft'];

  $('#ed-scroll').scrollTop = 0;
  speed.lastChars = textLen(doc?.innerText);
  speed.events = [];
  renderNav();
  updateCounts();
  syncSaved('已保存');
}

function updateCounts() {
  const doc = $('#doc');
  if (!doc) return;
  const h1 = doc.querySelector('h1');
  const clone = doc.cloneNode(true);
  clone.querySelector('h1')?.remove();
  const n = textLen(clone.innerText);
  const ch = currentChapter();
  if (ch) ch.words = n;
  const total = (BOOK?.chapters || []).reduce((a, c) => a + (c.words || 0), 0);
  const fc = $('#foot-chars');
  if (fc) fc.textContent = n.toLocaleString();
  const w = $('#nav-words');
  if (w) w.textContent = total.toLocaleString();
  const row = $$('#nav .chap')[S.chapter];
  const wc = row?.querySelector('.wc');
  if (wc) wc.textContent = n ? n.toLocaleString() : '—';
  void h1;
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
    window.MW_EDITOR_TOOLS.input();
    const n = textLen(doc.innerText);
    const delta = n - speed.lastChars;
    if (delta > 0) speed.events.push({ t: Date.now(), d: delta });
    speed.lastChars = n;
    captureChapter();
    updateCounts();
    scheduleSave();
  });
}

/* 章节新增 / 重命名 */
function addChapter() {
  if (!BOOK) return;
  captureChapter();
  const chapters = BOOK.chapters;
  const last = chapters[chapters.length - 1];
  chapters.push({
    id: 'c' + Date.now(),
    vol: last?.vol || '卷一',
    title: '新章节 ' + (chapters.length + 1),
    state: 'draft',
    content: '',
    words: 0,
  });
  loadChapter(chapters.length - 1);
  scheduleSave(0);
  toast('已新建章节');
}

/* ============================================================
   布局开关：左侧栏收缩 / AI 面板 / 专注
   ============================================================ */
let aiWidth = 384;

function applyAiWidth() {
  const grid = document.querySelector('.studio-grid');
  if (!grid) return;
  grid.style.setProperty('--ai-w', body.classList.contains('ai-off') ? '0px' : aiWidth + 'px');
}

function toggleNav(force) {
  const collapsed =
    typeof force === 'boolean' ? force : !body.classList.contains('nav-off');
  body.classList.toggle('nav-off', collapsed);
  $('#btn-toggle-nav')?.classList.toggle('is-off', collapsed);
  $('#pill-catalog')?.classList.toggle('is-off', collapsed);
}

function toggleAi() {
  body.classList.toggle('ai-off');
  applyAiWidth();
  syncPanelBtns();
}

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
        '<span class="nm">' + esc(c.title) + '</span>' +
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
  $('#btn-add-chap')?.addEventListener('click', addChapter);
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
      aiWidth = Math.min(620, Math.max(300, Math.round(startW - (e.clientX - startX))));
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

function openEntity(kind, idx) {
  if (!entityItem(kind, idx)) return;
  captureChapter();
  S.entity = { kind, idx };
  S.entityTab = 'info';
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
  const fs = $('#foot-state');
  if (fs) fs.textContent = isRole ? '角色卡' : '设定卡';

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
      if (id === 'ent-name') item.name = el.value;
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

  $('#ent-del', root)?.addEventListener('click', async () => {
    const ok = await api.confirm('删除确认', '删除「' + item.name + '」？此操作不可撤销。');
    if (!ok) return;
    const list = entityList(S.entity.kind);
    const i = list.indexOf(item);
    if (i >= 0) list.splice(i, 1);
    closeEntity();
    scheduleSave(0);
    renderNav();
    toast('已删除');
  });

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
  if (!BOOK) return;
  BOOK.roles = BOOK.roles || [];
  BOOK.roles.push({
    id: 'r' + Date.now(),
    name: '新角色',
    sub: '配角',
    intro: '',
    personality: '',
    states: [],
    main: false,
  });
  scheduleSave(0);
  renderNav();
  openEntity('role', BOOK.roles.length - 1);
  setTimeout(() => {
    const el = $('#ent-name');
    if (el) {
      el.focus();
      el.select();
    }
  }, 30);
}

function addLore() {
  if (!BOOK) return;
  BOOK.lore = BOOK.lore || [];
  BOOK.lore.push({ id: 'l' + Date.now(), name: '新设定', cat: LORE_CATS[0], desc: '' });
  scheduleSave(0);
  renderNav();
  openEntity('lore', BOOK.lore.length - 1);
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
   拖到输入框
   ============================================================ */
function bindDragToComposer() {
  const nav = $('#nav');
  const shell = $('#composer-shell');
  if (!nav || !shell) return;

  nav.addEventListener('dragstart', (e) => {
    const row = e.target.closest('.chap, .nav-row');
    if (!row) return;
    const ref = row.classList.contains('chap') ? bookRef('chapter', BOOK?.chapters[Number(row.dataset.i)])
      : bookRef(row.dataset.kind, entityItem(row.dataset.kind, Number(row.dataset.idx)));
    setDragRef(e.dataTransfer, ref);
    row.classList.add('is-dragging');
  });
  nav.addEventListener('dragend', (e) => {
    e.target.closest('.chap, .nav-row')?.classList.remove('is-dragging');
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
        captureChapter();
        flushSave(S.entity ? null : currentChapter()?.id).then(ok => { if (ok) toast('已保存'); });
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
  $('#btn-chapter-history').onclick=()=>{if (!S.entity && currentChapter()) window.MW_EDITOR_TOOLS.history(BOOK.id,currentChapter().id,currentChapter().title);};
  $('#btn-project-settings').onclick=()=>window.MW_EDITOR_TOOLS.project(BOOK?.id);
  bindStudioChrome();
  bindAiPanel();
  bindDragToComposer();
  bindKeys();
  buildSpeedBars();
  applyAiWidth();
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
  window.MW_CURRENT_BOOK_ID = null;
  window.MW_FLUSH_BOOK = flushSave;
  window.MW_PREPARE_WRITE = async id => { if (id && id !== BOOK?.id) return true; while (dirty || pendingSave) { if (!(await flushSave())) return false; } return true; };
  window.MW_REFRESH_LIBRARY = async () => {
    await refreshLibrary();
    if (BOOK && !LIB.some(b => b.id === BOOK.id)) {
      clearTimeout(saveTimer); dirty = false; BOOK = null;
      await backToShelf();
    }
  };

  // Per-turn pointers only. Content is read by the session's book-scoped tools.
  window.MW_AI_CONTEXT = () => BOOK ? { book: { id: BOOK.id }, chapter: { id: currentChapter()?.id } } : null;

  // AI 工具改了稿子之后重读，避免界面与磁盘打架
  window.MW_RELOAD_BOOK = async () => {
    const id = BOOK?.id;
    if (!id) return;
    const fresh = await api.invoke('read_book', { id }).catch(() => null);
    if (!fresh || BOOK?.id !== id || (fresh.rev ?? 0) < (BOOK.rev ?? 0)) return;
    if (dirty || pendingSave) { toast('作品已被 AI 修改，已保留你尚未保存的编辑。'); return; }
    const chapterId = currentChapter()?.id;
    const entityId = S.entity && entityItem(S.entity.kind, S.entity.idx)?.id;
    BOOK = fresh;
    $('#tb-file').textContent = '《' + BOOK.title + '》';
    loadChapter(Math.max(0, BOOK.chapters.findIndex(c => c.id === chapterId)));
    if (!BOOK.chapters.length) $('#doc').textContent = '';
    if (S.entity) {
      const list = S.entity.kind === 'role' ? BOOK.roles : BOOK.lore;
      const idx = list.findIndex(x => x.id === entityId);
      if (idx < 0) closeEntity(); else { S.entity.idx = idx; renderEntity(); }
    }
    renderNav(); updateNavStats(); syncSaved('已同步 AI 修改');
  };

  // 设置落盘后生效
  window.MW_APPLY_SETTINGS = () => {
    // settings.js 已经处理了主题/字号/语言，这里只做应用层需要跟着变的事
    applyAiWidth();
    window.MW_MODEL_PICKER?.sync();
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
  window.MW_SETTINGS?.mount();
  window.MW_AI?.mount();
  window.MW_MODEL_PICKER?.mount();

  if (!settings || settings.onboardingDone !== true) {
    window.MW_ONBOARDING?.maybeShow();
  }
}

boot();
