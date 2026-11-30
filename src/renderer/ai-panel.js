/* ============================================================
   妙蛙写作 · AI 面板渲染层
   一个会话 tab 一条流。事件全部来自 window.miaowa.ai.onEvent()。
   工具行复用 PI-Desktop 的样式语言：图标 + 名称 + 摘要 + 状态。
   ============================================================ */
(function () {
  'use strict';

  const T = (k, v) => (window.MW_I18N ? window.MW_I18N.t(k, v) : k);
  const api = window.miaowa;
  const HQ = (s, r) => (r || document).querySelector(s);
  const esc = (s) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  /** tab 状态：id → { id, title, running, el, bodyEl } */
  const tabs = new Map();
  let activeId = null;
  let root = null;
  let unsubscribe = null;

  const TOOL_ICON = {
    novel_outline: '<path d="M3 2.6h7.4L13 5.2v8.2H3z"/><path d="M10.2 2.6v2.8H13"/>',
    chapter_read: '<rect x="4.4" y="1.9" width="7" height="9" rx="1.1"/><path d="M2.7 4.3v7.1a1 1 0 0 0 1 1h5.6"/>',
    chapter_read_many: '<rect x="4.4" y="1.9" width="7" height="9" rx="1.1"/><path d="M2.7 4.3v7.1a1 1 0 0 0 1 1h5.6"/>',
    chapter_write: '<path d="M3.2 10.2 9.6 3.8l1.4 1.4-6.4 6.4-2 .6z"/>',
    chapter_append: '<path d="M3.5 7h7M7 3.5v7"/>',
    chapter_create: '<path d="M3.5 7h7M7 3.5v7"/>',
    chapter_update: '<path d="M3.2 10.2 9.6 3.8l1.4 1.4-6.4 6.4-2 .6z"/>',
    chapter_delete: '<path d="M3.4 4h7.2M5.6 4V2.8h2.8V4M4.4 4l.5 7.2h4.2L9.6 4"/>',
    role_list: '<circle cx="7" cy="5" r="2.3"/><path d="M2.9 12c.4-2.2 2.1-3.4 4.1-3.4s3.7 1.2 4.1 3.4"/>',
    role_read: '<circle cx="7" cy="5" r="2.3"/><path d="M2.9 12c.4-2.2 2.1-3.4 4.1-3.4s3.7 1.2 4.1 3.4"/>',
    role_create: '<circle cx="5.6" cy="5" r="2.1"/><path d="M2 12c.4-2 1.9-3.1 3.6-3.1 1.1 0 2.1.4 2.8 1.2M10.6 7.6v3.6M8.8 9.4h3.6"/>',
    role_update: '<circle cx="7" cy="5" r="2.3"/><path d="M2.9 12c.4-2.2 2.1-3.4 4.1-3.4"/>',
    role_state_add: '<path d="M3.5 7h7M7 3.5v7"/><circle cx="7" cy="7" r="5.4"/>',
    role_delete: '<circle cx="7" cy="5" r="2.3"/><path d="M2.9 12c.4-2.2 2.1-3.4 4.1-3.4M9.4 9.4l2.4 2.4M11.8 9.4l-2.4 2.4"/>',
    lore_list: '<path d="M3.4 3.2h7.2v7.6H3.4z"/><path d="M5 5.2h4M5 7h4M5 8.8h2.4"/>',
    lore_create: '<path d="M3.4 3.2h7.2v7.6H3.4z"/><path d="M7 5v3.6M5.2 6.8h3.6"/>',
    lore_update: '<path d="M3.4 3.2h7.2v7.6H3.4z"/><path d="M5 6.8h4"/>',
    lore_delete: '<path d="M3.4 3.2h7.2v7.6H3.4z"/><path d="M5.4 5.4l3.2 3.2M8.6 5.4 5.4 8.6"/>',
  };

  function toolIcon(name) {
    const d = TOOL_ICON[name] || '<circle cx="7" cy="7" r="4.4"/>';
    return (
      '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.2" ' +
      'stroke-linecap="round" stroke-linejoin="round">' + d + '</svg>'
    );
  }

  function scrollToEnd(tab) {
    const box = tab.bodyEl;
    if (box) box.scrollTop = box.scrollHeight;
  }

  function ensureTab(id, title) {
    if (tabs.has(id)) return tabs.get(id);
    const tab = { id, title: title || T('ai.newSession'), running: false, el: null, bodyEl: null, bubble: null };
    tabs.set(id, tab);
    return tab;
  }

  /** 一条 assistant 气泡（含其 tools 块） */
  function newAssistantBubble(tab) {
    const wrap = document.createElement('div');
    wrap.className = 'msg ai';
    wrap.innerHTML =
      '<div class="role">AI</div>' +
      '<div class="body">' +
      '<div class="ai-tools"></div>' +
      '<div class="ai-text"></div>' +
      '</div>';
    tab.bodyEl.appendChild(wrap);
    tab.bubble = { wrap, tools: HQ('.ai-tools', wrap), text: HQ('.ai-text', wrap) };
    scrollToEnd(tab);
    return tab.bubble;
  }

  function addToolRow(tab, ev) {
    if (!tab.bubble) newAssistantBubble(tab);
    const row = document.createElement('div');
    row.className = 'tool-row is-running';
    row.dataset.toolId = ev.toolCallId;
    row.innerHTML =
      '<button class="tool-row-header" aria-expanded="false">' +
        '<span class="tool-row-icon" aria-hidden>' + toolIcon(ev.name) + '</span>' +
        '<span class="tool-row-name">' + esc(ev.label || ev.name) + '</span>' +
        '<span class="tool-row-summary"></span>' +
        '<span class="tool-row-state is-running"><span class="tool-row-state-dot" aria-hidden></span></span>' +
        '<span class="tool-row-caret" aria-hidden>' +
          '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3">' +
          '<path d="M4.4 2.6 8 6l-3.6 3.4"/></svg>' +
        '</span>' +
      '</button>' +
      '<div class="tool-row-body" hidden><pre class="tool-args"></pre></div>';

    const pre = HQ('.tool-args', row);
    try {
      pre.textContent = JSON.stringify(ev.args || {}, null, 2);
    } catch {
      pre.textContent = String(ev.args);
    }
    const header = HQ('.tool-row-header', row);
    header.addEventListener('click', () => {
      const body = HQ('.tool-row-body', row);
      const open = body.hidden;
      body.hidden = !open;
      header.setAttribute('aria-expanded', open ? 'true' : 'false');
      row.classList.toggle('is-open', open);
    });

    tab.bubble.tools.appendChild(row);
    scrollToEnd(tab);
    return row;
  }

  function completeToolRow(tab, ev) {
    const row = tab.bubble && HQ('[data-tool-id="' + ev.toolCallId + '"]', tab.bubble.tools);
    if (!row) return;
    row.classList.remove('is-running');
    row.classList.toggle('is-error', !!ev.isError);
    const state = HQ('.tool-row-state', row);
    if (state) {
      state.className = 'tool-row-state ' + (ev.isError ? 'is-error' : 'is-done');
      state.innerHTML = ev.isError
        ? '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 3l6 6M9 3l-6 6"/></svg>'
        : '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2.6 6.4 4.8 8.6 9.4 3.6"/></svg>';
    }
    const summary = HQ('.tool-row-summary', row);
    if (summary) {
      const dur = ev.durationMs ? ' · ' + (ev.durationMs / 1000).toFixed(1) + 's' : '';
      summary.textContent = (ev.summary || '') + dur;
    }
    scrollToEnd(tab);
  }

  /* ---------------- 事件分发 ---------------- */

  function onEvent(ev) {
    if (!ev || !ev.sessionId) return;
    const tab = tabs.get(ev.sessionId);
    if (!tab) return;

    switch (ev.type) {
      case 'user':
        tab.bubble = null;
        {
          const div = document.createElement('div');
          div.className = 'msg user';
          div.innerHTML =
            '<div class="role">你</div><div class="body">' +
            (ev.text ? '<div>' + esc(ev.text) + '</div>' : '') +
            '</div>';
          tab.bodyEl.appendChild(div);
          scrollToEnd(tab);
        }
        break;

      case 'run:start':
        tab.running = true;
        setRunning(tab, true);
        break;

      case 'assistant:start':
        newAssistantBubble(tab);
        break;

      case 'assistant:delta':
        if (!tab.bubble) newAssistantBubble(tab);
        tab.bubble.text.textContent += ev.text;
        scrollToEnd(tab);
        break;

      case 'assistant:thinking':
        if (!tab.bubble) newAssistantBubble(tab);
        tab.bubble.text.classList.add('is-thinking');
        tab.bubble.text.textContent += ev.text;
        scrollToEnd(tab);
        break;

      case 'assistant:end':
        if (tab.bubble) tab.bubble.text.classList.remove('is-thinking');
        break;

      case 'assistant:error': {
        if (!tab.bubble) newAssistantBubble(tab);
        tab.bubble.text.classList.remove('is-thinking');
        const err = document.createElement('div');
        err.className = 'ai-error';
        err.textContent = ev.error || '未知错误';
        tab.bubble.wrap.appendChild(err);
        scrollToEnd(tab);
        break;
      }

      case 'tool:start':
        addToolRow(tab, ev);
        break;

      case 'tool:end':
        completeToolRow(tab, ev);
        break;

      case 'run:end':
      case 'run:settled':
        tab.running = false;
        setRunning(tab, false);
        break;

      case 'book:changed':
        // 工具改了稿子：让外面重读
        window.MW_RELOAD_BOOK?.();
        break;

      default:
        break;
    }
  }

  function setRunning(tab, running) {
    const send = HQ('#btn-send');
    if (tab.id === activeId) {
      if (send) {
        send.disabled = false;
        send.setAttribute('data-mode', running ? 'stop' : 'send');
        send.title = running ? T('ai.stop') : T('ai.send');
        send.classList.toggle('is-stop', running);
      }
    }
  }

  /* ---------------- 发送 ---------------- */

  function currentDocumentContext() {
    const getter = window.MW_AI_CONTEXT;
    if (typeof getter === 'function') {
      try {
        return getter() || null;
      } catch {
        return null;
      }
    }
    return null;
  }

  function collectChips() {
    const chips = Array.from(document.querySelectorAll('#draft-chips .composer-chip'));
    return chips.map((c) => c.dataset.text || c.textContent || '').filter(Boolean);
  }

  async function ensureSession() {
    if (activeId) return activeId;
    const r = await api.ai.createSession({ bookId: window.MW_CURRENT_BOOK_ID || null });
    if (!r || !r.ok) throw new Error((r && r.error) || '创建会话失败');
    const tab = ensureTab(r.session.id, r.session.title);
    if (!tab.bodyEl && root) attachTab(tab);
    activeId = tab.id;
    selectTab(tab.id);
    return tab.id;
  }

  async function send(text) {
    const askEl = HQ('#ask');
    const chips = collectChips();
    const body = (text !== undefined ? text : askEl?.value || '').trim();
    if (!body && !chips.length) return;

    // 正在跑就先停
    const tab = tabs.get(activeId);
    if (tab && tab.running) {
      await api.ai.abort(activeId);
      return;
    }

    let id;
    try {
      id = await ensureSession();
    } catch (err) {
      toast(err.message || String(err));
      window.MW_SETTINGS?.open('model');
      return;
    }

    const ctx = currentDocumentContext();
    if (ctx) {
      ctx.refs = chips;
    } else if (chips.length) {
      // 没有书的时候至少把 chip 文本带上
    }

    if (askEl) {
      askEl.value = '';
      askEl.style.height = 'auto';
    }
    const drafts = HQ('#draft-chips');
    if (drafts) drafts.innerHTML = '';

    const r = await api.ai.send({ sessionId: id, text: body, context: ctx });
    if (!r || !r.ok) {
      toast(r?.error || '发送失败');
      const t = tabs.get(id);
      if (t) {
        t.running = false;
        setRunning(t, false);
      }
    }
  }

  /* ---------------- tabs ---------------- */

  function attachTab(tab) {
    const list = HQ('#ai-messages') || HQ('#thread');
    if (!list) return;
    const pane = document.createElement('div');
    pane.className = 'ai-pane';
    pane.dataset.session = tab.id;
    pane.innerHTML =
      '<div class="ai-empty">' + esc(T('ai.emptyThread')) + '</div>' +
      '<div class="ai-body" id="thread-' + esc(tab.id) + '"></div>';
    list.appendChild(pane);
    tab.el = pane;
    tab.bodyEl = HQ('.ai-body', pane);
  }

  function hideEmpty(tab) {
    const empty = tab.el && HQ('.ai-empty', tab.el);
    if (empty) empty.remove();
  }

  function selectTab(id) {
    activeId = id;
    for (const [tid, tab] of tabs) {
      if (tab.el) tab.el.classList.toggle('is-active', tid === id);
    }
    renderTabBar();
    setRunning(tabs.get(id) || { id }, !!(tabs.get(id) && tabs.get(id).running));
  }

  function renderTabBar() {
    const bar = HQ('#ai-tabs');
    if (!bar) return;
    const list = Array.from(tabs.values());
    bar.innerHTML =
      list
        .map(
          (t) =>
            '<button class="ai-tab' + (t.id === activeId ? ' is-active' : '') + '" data-session="' + esc(t.id) + '">' +
              '<span class="ai-tab-name">' + esc(t.title || T('ai.newSession')) + '</span>' +
              (list.length > 1 ? '<span class="ai-tab-x" data-close="' + esc(t.id) + '" title="关闭">×</span>' : '') +
            '</button>'
        )
        .join('') +
      '<button class="ai-tab ai-tab-add" id="ai-tab-add" title="' + esc(T('ai.newSession')) + '">＋</button>';

    bar.querySelectorAll('[data-session]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        if (e.target.dataset.close) return;
        selectTab(btn.dataset.session);
      });
    });
    bar.querySelectorAll('[data-close]').forEach((x) => {
      x.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = x.dataset.close;
        await api.ai.deleteSession(id);
        const tab = tabs.get(id);
        if (tab && tab.el) tab.el.remove();
        tabs.delete(id);
        if (activeId === id) {
          const next = tabs.keys().next();
          activeId = next.done ? null : next.value;
        }
        renderTabBar();
        if (activeId) selectTab(activeId);
      });
    });
    const add = HQ('#ai-tab-add', bar);
    if (add) add.addEventListener('click', () => newSession());
  }

  function newSession() {
    if (activeId) {
      const t = tabs.get(activeId);
      if (t) t.title = t.title || T('ai.newSession');
    }
    return ensureSession()
      .then(() => {
        // 强制开一个新的
        activeId = null;
        return ensureSession();
      })
      .catch((err) => toast(err.message || String(err)));
  }

  function toast(msg) {
    if (window.MW_TOAST) window.MW_TOAST(msg);
    else console.warn('[ai]', msg);
  }

  /* ---------------- 初始化 ---------------- */

  function mount() {
    root = HQ('#panel-ai') || HQ('.panel-ai') || document.body;

    // 会话 tabs 栏：插在 AI 面板头部之下
    const head = HQ('.ai-head', root);
    if (head && !HQ('#ai-tabs')) {
      const bar = document.createElement('div');
      bar.className = 'ai-tabs';
      bar.id = 'ai-tabs';
      head.parentElement.insertBefore(bar, head.nextSibling);
    }

    // 会话内容容器
    if (!HQ('#ai-messages')) {
      const box = document.createElement('div');
      box.id = 'ai-messages';
      box.className = 'ai-messages';
      const composer = HQ('.composer', root);
      if (composer && composer.parentElement) composer.parentElement.insertBefore(box, composer);
      else root.appendChild(box);
    }

    // 让渲染层接管发送
    const sendBtn = HQ('#btn-send');
    if (sendBtn) {
      sendBtn.addEventListener(
        'click',
        (e) => {
          e.preventDefault();
          e.stopPropagation();
          send();
        },
        true
      );
    }
    const askEl = HQ('#ask');
    if (askEl) {
      askEl.addEventListener(
        'keydown',
        (e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            e.stopPropagation();
            send();
          }
        },
        true
      );
    }

    unsubscribe = api.ai.onEvent(onEvent);
    renderTabBar();
  }

  window.MW_AI = {
    mount,
    send,
    newSession,
    onEvent,
    hasKey: () => true,
  };
})();
