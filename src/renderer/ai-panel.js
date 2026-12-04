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

  const MAX_TABS = 6;
  const tabs = new Map();
  const restores = new Map(), bookClosures = new Map();
  let activeId = null;
  let root = null;
  let bookId = null, creating = false;
  let bookEpoch = 0, historyDialog = null;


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
    if (!box || !tab.follow || tab.frame || tab.id !== activeId) return;
    tab.frame = requestAnimationFrame(() => {
      tab.frame = 0;
      if (tab.follow && tab.id === activeId) box.scrollTop = box.scrollHeight;
    });
  }

  function openTab(session) {
    const tab = { id: session.id, title: session.title || T('ai.newSession'), bookId,
      running: !!session.running, eventSeq: session.eventSeq || 0, follow: true, named: !!session.turns?.length };
    tabs.set(tab.id, tab);
    attachTab(tab);
    const turns = session.turns || [];
    for (const [i, turn] of turns.entries()) restoreTurn(tab, turn, tab.running && i === turns.length - 1, session.waiting);
    return tab;
  }

  const node=(tag,cls,text)=>Object.assign(document.createElement(tag),{className:cls,textContent:text??''});
  function waiting(tab,on){const load=tab.turn?.loading;if(load)load.hidden=!on;}
  function appendTurn(tab, text, segments, refs) {
    hideEmpty(tab);
    const wrap = node('section', 'chat-turn'), user = node('div', 'msg user'), userBody = node('div', 'body');
    const bits = segments?.length ? segments : [{ text }, ...(refs || []).map(ref => ({ ref }))];
    for (const { ref, text } of bits) {
      if (!ref) { userBody.append(document.createTextNode(text || '')); continue; }
      const label = node('span', 'sent-ref', (ref.kind === 'skill' ? '/' : '@') + (ref.label || ref.id || ref));
      label.dataset.refId = ref.id || '';
      label.title = [ref.kind, ref.id].filter(Boolean).join(' · ');
      userBody.append(label);
    }
    user.append(node('div', 'role', '你'), userBody);
    const ai = node('div', 'msg ai'), body = node('div', 'body'), loading = node('div', 'reply-loading', '等待回复');
    loading.setAttribute('role', 'status');
    ai.append(node('div', 'role', '妙蛙'), body, loading);
    wrap.append(user, ai);
    tab.bodyEl.append(wrap);
    return { body, loading };
  }

  function beginTurn(tab, ev) {
    const { segments, refs } = ev.context || {};
    tab.turn = appendTurn(tab, ev.text, segments, refs);
    if (!tab.named) {
      tab.named = true;
      tab.title = (ev.text || refs?.[0]?.label || '新会话').slice(0, 60);
      renderTab(tab);
    }
    scrollToEnd(tab);
  }
  function finishSegment(tab) {
    const turn = tab.turn;
    if (turn?.segment) { turn.segment.flush(); turn.segment = null; }
  }
  function closeThought(block, label = '思考过程') {
    if (!block?.active) return; // leave manually reopened history alone
    block.active = false; block.details.open = false; block.summary.textContent = label;
    block.content.flush();
  }
  function closeThoughts(tab, label) {
    for (const block of tab.turn?.liveThoughts?.values() || []) closeThought(block, label);
  }
  function renderThinking(tab, ev) {
    const t = tab.turn; if (!t) return;
    t.liveThoughts ||= new Map();
    let block = t.liveThoughts.get(ev.index);
    if (!block) {
      closeThoughts(tab); finishSegment(tab);
      const details = node('details', 'ai-thought'), summary = node('summary', 'thought-label', '正在思考');
      const body = node('div', 'ai-thinking ai-markdown');
      const content = window.MW_CHAT_MARKDOWN.stream(body, () => scrollToEnd(tab));
      details.append(summary, body); t.body.append(details);
      block = {details, summary, content, active:true}; t.liveThoughts.set(ev.index, block); details.open = true;
    }
    if (ev.type === 'assistant:thinking:end') {
      if (typeof ev.text === 'string') block.content.update(ev.text, true);
      block.content.flush();
      closeThought(block);
    } else {
      if (!block.active) { block.active = true; block.details.open = true; block.summary.textContent = '正在思考'; }
      if (ev.text) block.content.update(ev.text);
    }
    scrollToEnd(tab);
  }
  function restoreTurn(tab, saved, live, showWaiting) {
    const turn = appendTurn(tab, saved.userText, saved.segments, saved.refs);
    tab.turn = turn;
    appendChunk(tab, saved.reply);
    for (const tool of saved.tools || []) {
      const type = tool.state === 'running' ? 'tool:start' : ['input', 'ready'].includes(tool.state) ? 'tool:input' : 'tool:end';
      updateTool(tab, { ...tool, type, streamKey: tool.key, ready: tool.state === 'ready',
        cancelled: tool.state === 'stopped', isError: tool.state === 'error' });
    }
    if (!live) stopPending(tab, saved.status === 'failed');
    waiting(tab, !!live && showWaiting !== false);
    if (saved.status === 'failed') turn.body.append(node('div', 'ai-error', saved.error));
    if (saved.status === 'aborted') turn.body.append(node('div', 'ai-stopped', '已停止生成'));
    if (!live) tab.turn = null;
  }
  function showSessionMenu(tab,anchor){
    document.getElementById('ai-history-menu')?.remove();const menu=document.createElement('div');menu.id='ai-history-menu';menu.className='ai-history-menu';menu.setAttribute('role','menu');
    const epoch = bookEpoch;
    const remove=node('button','ai-history-delete','删除对话历史…');remove.type='button';remove.setAttribute('role','menuitem');remove.onclick=async()=>{
      menu.remove();if(!await api.confirm({title:'删除对话历史',message:'永久删除这个会话的本机历史？此操作无法撤销。'}))return;
      await forgetSession(tab, epoch);
    };
    menu.append(remove);document.body.append(menu);const r=anchor.getBoundingClientRect();menu.style.left=Math.max(8,Math.min(r.left,innerWidth-menu.offsetWidth-8))+'px';menu.style.top=Math.max(8,Math.min(r.bottom,innerHeight-menu.offsetHeight-8))+'px';
    const close=e=>{if(!menu.contains(e.target)){menu.remove();document.removeEventListener('pointerdown',close,true);}};setTimeout(()=>document.addEventListener('pointerdown',close,true),0);menu.onkeydown=e=>{if(e.key==='Escape'){menu.remove();document.removeEventListener('pointerdown',close,true);anchor.focus();}};remove.focus();
  }
  function appendChunk(tab, text) {
    const t = tab.turn; if (!t || !text) return;
    closeThoughts(tab); waiting(tab,false);
    if (!t.segment) {
      const el = node('div', 'ai-text ai-markdown'); t.body.append(el);
      t.segment = window.MW_CHAT_MARKDOWN.stream(el, () => scrollToEnd(tab));
    }
    t.segment.update(text);
  }

  function updateTool(tab, ev) {
    const t = tab.turn; if (!t) return;
    const key = ev.streamKey ?? ev.toolCallId;
    t.liveTools ||= new Map();
    let entry = t.liveTools.get(key);
    if (!entry) {
      closeThoughts(tab); finishSegment(tab);
      let list = t.body.lastElementChild;
      if (!list?.classList.contains('turn-tools')) { list = node('div', 'turn-tools'); t.body.append(list); }
      const row = node('div', 'tool-event'), line = node('div', 'tool-line'), icon = node('span', 'tool-icon');
      const name = node('span', 'tool-name'), duration = node('time', 'tool-elapsed'), status = node('span', 'tool-status');
      const target = node('div', 'tool-target'), excerpt = node('pre', 'tool-excerpt');
      target.hidden = excerpt.hidden = true;
      line.append(icon, name, duration, status); row.append(line, target, excerpt); list.append(row);
      entry = {row, line, icon, name, duration, status, target, excerpt}; t.liveTools.set(key, entry);
    }
    const {row, line, icon, name, duration, status, target, excerpt} = entry;
    if (!icon.firstChild || entry.toolName !== ev.name) { icon.innerHTML = toolIcon(ev.name); entry.toolName = ev.name; }
    name.textContent = ev.label || ev.name || '工具调用';
    if (ev.toolCallId) row.dataset.toolId = ev.toolCallId;
    if (ev.preview) {
      const p = ev.preview;
      target.textContent = [p.target, p.area, p.lines != null ? `新文本 +${p.lines} 行` : ''].filter(Boolean).join(' · ');
      target.hidden = !target.textContent; target.title = target.textContent;
      excerpt.textContent = p.excerpt || '';
    }
    if (ev.type === 'tool:end') {
      if (ev.durationMs != null) {
        const ms = Math.max(0, ev.durationMs); duration.textContent = ms < 1000 ? Math.round(ms)+' ms' : (ms/1000).toFixed(1)+' s';
      }
      row.dataset.state = ev.cancelled ? 'stopped' : ev.isError ? 'error' : 'success';
      status.textContent = ev.cancelled ? '已取消' : ev.isError ? '失败 ▸' : '成功';
      if (ev.isError && !ev.cancelled) {
        const details = node('details', 'tool-failure'), summary = node('summary', 'tool-line');
        summary.append(...line.childNodes); details.append(summary, node('pre','tool-error', ev.error || '未提供错误详情')); line.replaceWith(details);
      }
      excerpt.hidden = true;
    } else {
      const executing = ev.type === 'tool:start';
      row.dataset.state = executing ? 'running' : ev.ready ? 'ready' : 'input';
      status.textContent = executing ? '执行中' : ev.ready ? '等待执行' : '接收参数';
      excerpt.hidden = !excerpt.textContent;
    }
    const pending = [...(t.liveTools?.values() || [])].some(toolPending);
    t.loading.textContent = pending ? '正在调用工具' : '等待回复'; waiting(tab, true); scrollToEnd(tab);
  }
  const toolPending = ({row}) => ['input', 'ready', 'running'].includes(row.dataset.state);
  function stopPending(tab, failed) {
    finishSegment(tab);
    closeThoughts(tab, failed ? '思考中断' : '思考过程');
    for (const entry of tab.turn?.liveTools?.values() || []) if (toolPending(entry)) {
      entry.row.dataset.state = failed ? 'error' : 'stopped'; entry.status.textContent = failed ? '已中断' : '已停止'; entry.excerpt.hidden = true;
    }
  }
  function onEvent(ev){
    if(ev?.type==='library:changed'){void window.MW_REFRESH_LIBRARY?.();if(ev.bookId===bookId)void window.MW_RELOAD_BOOK?.();return;}
    if(ev?.type==='book:changed'){if(ev.bookId===bookId)void window.MW_RELOAD_BOOK?.();return;}
    if (ev?.type === 'session:save-error') {
      if (ev.bookId === bookId || tabs.has(ev.sessionId)) toast('会话保存失败：' + ev.error);
      return;
    }
    const tab = tabs.get(ev?.sessionId);
    if (!tab) {
      const restore = restores.get(ev?.sessionId);
      if (restore?.epoch === bookEpoch) restore.events.push(ev);
      return;
    }
    if (Number.isSafeInteger(ev.eventSeq)) {
      if (ev.eventSeq <= tab.eventSeq) return;
      tab.eventSeq = ev.eventSeq;
    }
    switch(ev.type){
      case 'user':beginTurn(tab,ev);break;
      case 'run:start':tab.running=true;setRunning(tab,true);waiting(tab,true);break;
      case 'assistant:start':if(tab.turn){closeThoughts(tab);finishSegment(tab);tab.turn.liveThoughts?.clear();tab.turn.loading.textContent='等待回复';waiting(tab,true)}break;
      case 'assistant:thinking:start':case 'assistant:thinking':case 'assistant:thinking:end':renderThinking(tab,ev);break;
      case 'assistant:delta':appendChunk(tab,ev.text);break;
      case 'assistant:end':closeThoughts(tab);finishSegment(tab);break;
      case 'tool:input':case 'tool:start':case 'tool:end':updateTool(tab,ev);break;
      case 'assistant:error':stopPending(tab,!ev.aborted);waiting(tab,false);tab.turn?.body.append(node('div',ev.aborted?'ai-stopped':'ai-error',ev.aborted?'已停止生成':ev.error));scrollToEnd(tab);break;
      case 'run:end':case 'run:settled':
        stopPending(tab,false);waiting(tab,false);break;
      case 'idle':
        stopPending(tab,false);waiting(tab,false);tab.running=false;setRunning(tab,false);break;
    }
  }
  function setRunning(tab, running) {
    const b = HQ('#btn-send');
    if (!b || tab?.id !== (activeId ?? undefined)) return;
    const draft = window.MW_COMPOSER?.read();
    b.disabled = !running && !draft?.text.trim() && !draft?.refs.length;
    b.dataset.mode = running ? 'stop' : 'send';
    b.classList.toggle('is-stop', running);
    b.title = T(running ? 'ai.stop' : 'ai.send');
  }

  async function ensureSession(target, epoch) {
    if (tabs.size >= MAX_TABS) throw Error('最多打开 6 个会话标签，请先关闭一个。');
    await bookClosures.get(target);
    if (epoch !== bookEpoch) return null;
    const r = await api.ai.createSession({ bookId: target });
    if (epoch !== bookEpoch) return null;
    if (!r?.ok) throw Error(r?.error || '创建会话失败');
    if (tabs.size >= MAX_TABS) throw Error('最多打开 6 个会话标签，请先关闭一个。');
    if (r.session.warnings?.length) toast(r.session.warnings.map(w => w.name + '：' + w.message).join('；'));
    const tab = openTab(r.session);
    selectTab(tab.id);
    return tab;
  }

  async function send(text) {
    const initial = tabs.get(activeId);
    if (initial?.running) { await api.ai.abort(initial.id); return; }
    const composer = window.MW_COMPOSER;
    const snapshot = text === undefined ? composer.read() : { text: String(text), refs: [], segments: [{ text: String(text) }] };
    if (creating || (!snapshot.text.trim() && !snapshot.refs.length)) return;
    creating = true;
    const target = bookId, epoch = bookEpoch, prepping = node('div','composer-wait reply-loading','准备回复');
    prepping.setAttribute('role','status');
    HQ('.composer').prepend(prepping);
    let tab;
    try {
      if (await window.MW_FLUSH_BOOK?.() === false || epoch !== bookEpoch || tabs.get(activeId) !== initial) return;
      tab = initial || await ensureSession(target, epoch);
    } catch (err) {
      if (epoch === bookEpoch) toast(err.message);
      return;
    } finally {
      creating = false;
      prepping.remove();
    }
    if (epoch !== bookEpoch || !tab || tabs.get(tab.id) !== tab) return;
    const ctx = { ...window.MW_AI_CONTEXT?.(), refs: snapshot.refs, segments: snapshot.segments };
    if (JSON.stringify(composer.read().segments) === JSON.stringify(snapshot.segments)) composer.clear();
    tab.running = true;
    setRunning(tab, true);
    const res = await api.ai.send({ sessionId: tab.id, text: snapshot.text, context: ctx }).catch(e => ({ ok: false, error: e.message }));
    if (!res?.ok && epoch === bookEpoch) {
      const visible = tabs.get(tab.id);
      if (visible) { waiting(visible, false); visible.running = false; setRunning(visible, false); }
      if (activeId === tab.id && !composer.read().segments.length) { composer.restore(snapshot); setRunning(visible, false); }
      toast(res?.error || '发送失败');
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
    tab.bodyEl.addEventListener('scroll', () => {
      const b = tab.bodyEl;
      if (tab.id === activeId && b.clientHeight) tab.follow = b.scrollHeight - b.clientHeight - b.scrollTop <= 32;
    }, { passive: true });
  }

  function hideEmpty(tab) {
    const empty = tab.el && HQ('.ai-empty', tab.el);
    if (empty) empty.remove();
  }

  function prepareSwitchNotice(before) {
    // Capture the originating tab before settings IPC. A later tab switch must not move the notice.
    const tab = tabs.get(activeId);
    if (!tab?.bodyEl) return;
    const previous = before.activeModel || {}, oldLevel = before.model?.thinkingLevel || 'off';
    return saved => {
      if (tabs.get(tab.id) !== tab) return;
      const next = saved.activeModel || {}, level = saved.model?.thinkingLevel || 'off';
      const changes = [];
      if (next.modelId && (previous.providerId !== next.providerId || previous.modelId !== next.modelId)) {
        const provider = saved.providers?.find(p => p.id === next.providerId);
        const binding = provider?.models?.find(m => m.id === next.modelId);
        changes.push(T('ai.modelChanged', {name:[provider?.name || provider?.providerId, binding?.name || next.modelId].filter(Boolean).join(' / ')}));
      }
      if (level !== oldLevel) changes.push(T('ai.thinkingChanged', {level:T('ai.level' + level)}));
      if (!changes.length) return;
      const notice = node('div', 'chat-switch-notice'); notice.setAttribute('role','status');
      notice.append(node('span','',changes.join(' · ') + ' · ' + T('ai.switchCost')));
      hideEmpty(tab); tab.bodyEl.append(notice); scrollToEnd(tab);
    };
  }

  function selectTab(id, reveal = true) {
    activeId = tabs.has(id) ? id : null;
    for (const tab of tabs.values()) renderTab(tab);
    const tab = tabs.get(activeId);
    setRunning(tab, !!tab?.running);
    if (tab) {
      if (reveal) tab.item?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      scrollToEnd(tab);
    }
  }

  function closeTab(tab, moveFocus = false) {
    if (tabs.get(tab.id) !== tab) return;
    const ids = [...tabs.keys()], index = ids.indexOf(tab.id);
    const neighbor = tabs.get(ids[index + 1] ?? ids[index - 1]);
    const wasActive = activeId === tab.id;
    tab.item?.remove();
    tab.el?.remove();
    tabs.delete(tab.id);
    if (wasActive) selectTab(neighbor?.id);
    if (moveFocus) (neighbor?.button || HQ('#ai-tab-add'))?.focus();
  }

  function actionButton(cls, label, glyph, click) {
    const button = node('button', cls, glyph);
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.onclick = click;
    return button;
  }

  function renderTab(tab) {
    if (!tab.item) {
      tab.item = node('div', 'ai-tab');
      tab.item.dataset.session = tab.id;
      tab.button = node('button', 'ai-tab-select');
      tab.button.type = 'button';
      tab.button.setAttribute('aria-controls', 'thread-' + tab.id);
      tab.button.onclick = () => selectTab(tab.id);
      tab.button.oncontextmenu = e => { e.preventDefault(); showSessionMenu(tab, tab.button); };
      tab.label = node('span', 'ai-tab-name');
      tab.button.append(tab.label);
      tab.close = actionButton('ai-tab-x', '', '×', () => closeTab(tab, true));
      tab.item.append(tab.button, tab.close);
      HQ('#ai-tabs .ai-tab-strip')?.append(tab.item);
    }
    const selected = tab.id === activeId;
    tab.el?.classList.toggle('is-active', selected);
    tab.item.classList.toggle('is-active', selected);
    tab.button.setAttribute('aria-pressed', String(selected));
    tab.button.title = tab.label.textContent = tab.title;
    tab.close.setAttribute('aria-label', '关闭标签：' + tab.title);
    tab.close.title = '关闭标签（保留历史）';
  }

  async function forgetSession(record, epoch) {
    try {
      const result = await api.ai.forget(record.id, record.bookId);
      if (epoch === bookEpoch && result?.ok) {
        restores.delete(record.id);
        const tab = tabs.get(record.id);
        if (tab) closeTab(tab);
      }
      return !!result?.ok;
    } catch (err) {
      if (epoch === bookEpoch) toast('删除历史失败：' + err.message);
      return false;
    }
  }

  async function showHistory() {
    const target = bookId, epoch = bookEpoch;
    if (!target) { toast('打开一本书后，才能查看它的对话历史。'); return; }
    historyDialog?.close();
    const d = document.createElement('dialog');
    d.className = 'ai-history-dialog';
    historyDialog = d;
    const head = node('header', 'ai-history-head');
    const title = node('h3', '', '《' + (window.MW_BOOK_SETTINGS_CONTEXT?.()?.title || '当前作品') + '》· 对话历史');
    head.append(title, actionButton('ai-history-close', '关闭', '×', () => d.close()));
    const list = node('div', 'ai-history-list'), foot = node('footer', 'ai-history-foot');
    const note = node('span', 'ai-history-save-note', '每本书独立保存在本机。关闭标签保留记录。');
    const more = actionButton('st-btn sm ai-history-more', '加载更早会话', '加载更早', () => void fill(false));
    more.hidden = true;
    const status = node('p', 'ai-history-page-status');
    status.setAttribute('role', 'status');
    status.hidden = true;
    const reload = node('button', 'st-btn sm', '刷新'), done = node('button', 'st-btn sm primary', '完成');
    reload.onclick = () => void fill(); done.onclick = () => d.close();
    foot.append(note, more, reload, done);
    d.append(head, list, status, foot);
    document.body.append(d);
    d.addEventListener('close', () => { if (historyDialog === d) historyDialog = null; d.remove(); }, { once: true });
    d.addEventListener('click', e => { if (e.target === d) d.close(); });
    d.addEventListener('keydown', e => e.stopPropagation());
    d.showModal();
    const current = () => historyDialog === d && d.open && epoch === bookEpoch;
    const seen = new Set();
    let generation = 0, loading = false, cursor = null;
    function pageStatus(message = '') {
      status.textContent = message;
      status.hidden = !message;
    }
    async function fill(reset = true) {
      if (!current() || (!reset && (loading || !cursor))) return;
      if (reset) {
        cursor = null;
        seen.clear();
        more.hidden = true;
        list.replaceChildren(node('p', 'ai-history-empty', '正在读取本机历史…'));
        list.scrollTop = 0;
      }
      const request = ++generation, after = cursor;
      const focusMore = !reset && document.activeElement === more;
      loading = more.disabled = true;
      pageStatus(reset ? '' : '正在读取更早的会话…');
      try {
        const result = await api.ai.list(target, { cursor: after });
        if (!current() || request !== generation) return;
        if (!result?.ok) throw Error(result?.error || '未能读取对话历史');
        if (reset) list.replaceChildren();
        let firstAdded;
        for (const record of result.sessions || []) {
          if (record.bookId !== target || seen.has(record.id)) continue;
          seen.add(record.id);
          const row = node('div', 'ai-history-row'), open = node('button', 'ai-history-open');
          open.type = 'button';
          const summary = new Date(record.updatedAt).toLocaleString() + ' · ' + record.messageCount + ' 条消息';
          open.append(node('strong', '', record.title || '新会话'), node('small', '', summary + (record.running ? ' · 生成中' : '')));
          if (record.preview) open.append(node('small', '', record.preview));
          open.onclick = async () => {
            try { if (await restoreSession(record) && current()) d.close(); }
            catch (err) { if (current()) toast(err.message); }
          };
          const remove = actionButton('ai-history-remove', '删除永久保存的历史', '×', async () => {
            if (!await api.confirm({ title: '删除对话历史', message: '永久删除“' + record.title + '”及其本机 Agent 上下文？此操作无法撤销。' })) return;
            await forgetSession(record, epoch);
            await fill();
          });
          row.append(open, remove);
          list.append(row);
          firstAdded ||= open;
        }
        if (!seen.size && !list.childElementCount) list.append(node('p', 'ai-history-empty', '还没有历史对话。'));
        cursor = result.nextCursor && result.nextCursor !== after ? result.nextCursor : null;
        if (focusMore && firstAdded && [more, document.body].includes(document.activeElement)) firstAdded.focus();
        more.hidden = !cursor;
        pageStatus(reset ? '' : '已显示 ' + seen.size + ' 条会话' + (cursor ? '' : '，已到最早记录'));
      } catch (err) {
        if (!current() || request !== generation) return;
        if (reset) list.replaceChildren(node('p', 'ai-history-empty', '读取历史失败：' + err.message));
        else pageStatus('读取更早的会话失败，可重试：' + err.message);
      } finally {
        if (current() && request === generation) loading = more.disabled = false;
      }
    }
    await fill();
  }

  async function restoreSession(saved) {
    const target = bookId, epoch = bookEpoch;
    if (!target || saved?.bookId !== target) throw Error('只能恢复当前书籍的对话。');
    if (tabs.has(saved.id)) { selectTab(saved.id); return saved.id; }
    if (restores.has(saved.id)) return restores.get(saved.id).work;
    if (tabs.size + restores.size >= MAX_TABS) throw Error('单本书最多打开 6 个会话标签，请先关闭一个。');
    const restore = { epoch, events: [] };
    restores.set(saved.id, restore);
    const current = () => epoch === bookEpoch && restores.get(saved.id) === restore;
    restore.work = (async () => {
      await bookClosures.get(target);
      if (!current()) return null;
      const result = await api.ai.restore(saved.id, target);
      if (!current()) return null;
      if (!result?.ok) throw Error(result?.error || '恢复会话失败');
      if (result.session.id !== saved.id || result.session.bookId !== target) throw Error('只能恢复当前书籍的对话。');
      if (tabs.size >= MAX_TABS) throw Error('单本书最多打开 6 个会话标签，请先关闭一个。');
      const tab = openTab(result.session);
      // IPC may deliver events before its restore response reaches the renderer.
      for (const event of restore.events) onEvent(event);
      selectTab(tab.id);
      return tab.id;
    })();
    try { return await restore.work; }
    finally { if (current()) restores.delete(saved.id); }
  }

  async function newSession() {
    if (creating) return;
    const epoch = bookEpoch;
    creating = true;
    try { await ensureSession(bookId, epoch); }
    catch (err) { if (epoch === bookEpoch) toast(err.message); }
    finally { creating = false; }
  }
  function toast(msg){if(window.MW_TOAST)window.MW_TOAST(msg);else console.warn('[ai]',msg);}

  async function setBook(next) {
    next ||= null;
    if (next === bookId) return bookId;
    const previous = bookId;
    bookId = next;
    bookEpoch++;
    restores.clear();
    historyDialog?.close();
    document.getElementById('ai-history-menu')?.remove();
    for (const tab of tabs.values()) { tab.item?.remove(); tab.el?.remove(); }
    tabs.clear();
    selectTab(null);
    if (previous) {
      const closing = Promise.resolve(bookClosures.get(previous)).then(() => api.ai.closeBook(previous))
        .catch(err => console.warn('[ai] 关闭旧会话失败', err.message));
      bookClosures.set(previous, closing);
      await closing;
      if (bookClosures.get(previous) === closing) bookClosures.delete(previous);
    }
    return bookId;
  }

  /* ---------------- 初始化 ---------------- */

  function mount() {
    if (root) return;
    root = HQ('#panel-ai') || HQ('.panel-ai') || document.body;
    const head = HQ('.ai-head', root);
    let bar = HQ('#ai-tabs', root);
    if (!bar) {
      bar = node('div', 'ai-tabs');
      bar.id = 'ai-tabs';
      if (head) head.after(bar);
      else root.prepend(bar);
    }
    const strip = node('div', 'ai-tab-strip'), controls = node('div', 'ai-tab-actions');
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', '会话标签');
    const history = actionButton('ai-history-button', '对话历史', '↺', () => void showHistory());
    const add = actionButton('ai-tab-add', T('ai.newSession'), '＋', () => void newSession());
    history.id = 'ai-history-open';
    add.id = 'ai-tab-add';
    controls.append(history, add);
    bar.replaceChildren(strip, controls);
    if (!HQ('#ai-messages', root) && !HQ('#thread', root)) {
      const box = node('div', 'ai-messages'), composer = HQ('.composer', root);
      box.id = 'ai-messages';
      if (composer) composer.before(box);
      else root.append(box);
    }
    api.ai.onEvent(onEvent);
    selectTab(null);
  }
  window.MW_AI = {
    mount,
    prepareSwitchNotice,
    setBook,
    openHistory: showHistory,
    restoreSession,
    send,
    newSession,
    onEvent,
    hasKey: () => true,
  };

  /** 灵感会接管右栏时，先把会话区与输入框让出来 */
  function setMode(brain) {
    const messages = document.querySelector('#ai-messages');
    const composer = document.querySelector('.composer');
    if (messages) messages.hidden = Boolean(brain);
    if (composer) composer.hidden = Boolean(brain);
    const pane = document.querySelector('#wt-brain-pane');
    if (pane) pane.hidden = !brain;
    document.querySelector('#panel-ai')?.classList.toggle('is-brain', Boolean(brain));
  }
  window.MW_AI.setMode = setMode;
})();
