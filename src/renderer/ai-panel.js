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
  let bookId = null, creating = false;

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

  function ensureTab(id, title) {
    if (tabs.has(id)) return tabs.get(id);
    const tab = { id, title: title || T('ai.newSession'), running: false, el: null, bodyEl: null, bubble: null };
    tab.follow = true;
    tabs.set(id, tab);
    return tab;
  }

  const node=(tag,cls,text)=>Object.assign(document.createElement(tag),{className:cls,textContent:text??''});
  function waiting(tab,on){const load=tab.turn?.loading;if(load)load.hidden=!on;}
  function beginTurn(tab,ev){
    hideEmpty(tab);const wrap=node('section','chat-turn'),user=node('div','msg user'),userBody=node('div','body');
    const ctx=ev.context||{}, bits=ctx.segments?.length?ctx.segments:[{text:ev.text},...(ctx.refs||[]).map(ref=>({ref}))];
    for(const bit of bits){if(!bit.ref){userBody.append(document.createTextNode(bit.text||''));continue;}const ref=bit.ref;const label=node('span','sent-ref',(ref.kind==='skill'?'/':'@')+(ref.label||ref));label.dataset.refId=ref.id||'';label.title=[ref.kind,ref.id].filter(Boolean).join(' · ');userBody.append(label);}
    user.append(node('div','role','你'),userBody);const ai=node('div','msg ai'),body=node('div','body'),loading=node('div','reply-loading','等待回复');loading.setAttribute('role','status');
    ai.append(node('div','role','妙蛙'),body,loading);wrap.append(user,ai);tab.bodyEl.append(wrap);tab.turn={body,loading,tools:new Map(),segment:null};
    if(!tab.named){tab.named=true;tab.title=(ev.text||ctx.refs?.[0]?.label||'对话').slice(0,20);renderTabBar()}scrollToEnd(tab);
  }
  function appendChunk(tab,cls,text){const t=tab.turn;if(!t)return;waiting(tab,false);if(t.segment?.className!==cls){t.segment=node('div',cls);t.segment.append(document.createTextNode(''));t.body.append(t.segment);}t.segment.firstChild.appendData(text);scrollToEnd(tab);}
  function startTool(tab,ev){const t=tab.turn;if(!t)return;t.segment=null;let list=t.body.lastElementChild;if(!list?.classList.contains('turn-tools')){list=node('div','turn-tools');t.body.append(list)}
    const row=node('div','tool-event'), line=node('div','tool-line'), icon=node('span','tool-icon');icon.innerHTML=toolIcon(ev.name);
    const duration=node('time','tool-elapsed','—'),status=node('span','tool-status','执行中');row.dataset.toolId=ev.toolCallId;row.dataset.state='running';
    line.append(icon,node('span','tool-name',ev.label||ev.name),duration,status);row.append(line);list.append(row);t.tools.set(ev.toolCallId,{row,line,duration,status});t.loading.textContent='正在调用工具';waiting(tab,true);scrollToEnd(tab);}
  function finishTool(tab,ev){const t=tab.turn,entry=t?.tools.get(ev.toolCallId);if(!entry)return;const {row,line,duration,status}=entry;
    const ms=Math.max(0,ev.durationMs??0);duration.textContent=ms<1000?Math.round(ms)+' ms':(ms/1000).toFixed(1)+' s';row.dataset.state=ev.isError?'error':'success';status.textContent=ev.isError?'失败 ▸':'成功';
    if(ev.isError){const details=document.createElement('details'),summary=document.createElement('summary');summary.className='tool-line';summary.append(...line.childNodes);details.append(summary,node('pre','tool-error',ev.error||ev.summary||'未提供错误详情'));row.replaceChildren(details);}
    t.loading.textContent='等待回复';waiting(tab,true);scrollToEnd(tab);}
  function onEvent(ev){
    if(ev?.type==='library:changed'){void window.MW_REFRESH_LIBRARY?.();if(ev.bookId===bookId)void window.MW_RELOAD_BOOK?.();return;}
    if(ev?.type==='book:changed'){if(ev.bookId===bookId)void window.MW_RELOAD_BOOK?.();return;}
    const tab=tabs.get(ev?.sessionId);if(!tab)return;
    switch(ev.type){
      case 'user':beginTurn(tab,ev);break;
      case 'run:start':tab.running=true;setRunning(tab,true);waiting(tab,true);break;
      case 'assistant:start':if(tab.turn){tab.turn.segment=null;tab.turn.loading.textContent='等待回复';waiting(tab,true)}break;
      case 'assistant:thinking':appendChunk(tab,'ai-thinking',ev.text);break;
      case 'assistant:delta':appendChunk(tab,'ai-text',ev.text);break;
      case 'tool:start':startTool(tab,ev);break;
      case 'tool:end':finishTool(tab,ev);break;
      case 'assistant:error':waiting(tab,false);tab.turn?.body.append(node('div','ai-error',ev.error));scrollToEnd(tab);break;
      case 'run:end':case 'run:settled':case 'idle':
        waiting(tab,false);tab.running=false;setRunning(tab,false);
        for(const {row,status} of tab.turn?.tools.values()||[])if(row.dataset.state==='running'){row.dataset.state='stopped';status.textContent='已停止'}break;
    }
  }
  function setRunning(tab,running){const b=HQ('#btn-send');if(!b||tab.id!==activeId)return;const draft=window.MW_COMPOSER.read();b.disabled=!running&&!draft.text.trim()&&!draft.refs.length;b.dataset.mode=running?'stop':'send';b.classList.toggle('is-stop',running);b.title=T(running?'ai.stop':'ai.send');}

  async function ensureSession(forceNew = false) {
    if (activeId && !forceNew) return activeId;
    const target = bookId;
    const r = await api.ai.createSession({ bookId: target });
    if (!r || !r.ok) throw new Error((r && r.error) || '创建会话失败');
    if (target !== bookId) { await api.ai.deleteSession(r.session.id); throw new Error('作品已切换'); }
    if (r.session.warnings?.length) toast(r.session.warnings.map(w => w.name + '：' + w.message).join('；'));
    const tab = ensureTab(r.session.id, r.session.title);
    if (!tab.bodyEl && root) attachTab(tab);
    activeId = tab.id;
    selectTab(tab.id);
    return tab.id;
  }

  async function send(text){
    if(tabs.get(activeId)?.running){await api.ai.abort(activeId);return;}
    const composer=window.MW_COMPOSER,snapshot=text===undefined?composer.read():{text:String(text),refs:[],segments:[{text:String(text)}]};
    if(creating||(!snapshot.text.trim()&&!snapshot.refs.length))return;
    creating=true;const target=bookId, prepping=node('div','composer-wait reply-loading','准备回复');prepping.setAttribute('role','status');HQ('.composer').prepend(prepping);
    let id;try{if(await window.MW_FLUSH_BOOK?.()===false)return;id=await ensureSession()}catch(e){toast(e.message);return}finally{creating=false;prepping.remove()}
    if(target!==bookId||!tabs.has(id))return;
    const tab=tabs.get(id);const ctx={...window.MW_AI_CONTEXT?.(),refs:snapshot.refs,segments:snapshot.segments};
    if(JSON.stringify(composer.read().segments)===JSON.stringify(snapshot.segments))composer.clear();tab.running=true;setRunning(tab,true);
    const res=await api.ai.send({sessionId:id,text:snapshot.text,context:ctx}).catch(e=>({ok:false,error:e.message}));
    if(!res?.ok){waiting(tab,false);tab.running=false;if(activeId===id && !composer.read().segments.length)composer.restore(snapshot);setRunning(tab,false);toast(res?.error||'发送失败');}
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

  function selectTab(id) {
    activeId = id;
    for (const [tid, tab] of tabs) {
      if (tab.el) tab.el.classList.toggle('is-active', tid === id);
    }
    if (tabs.has(id)) scrollToEnd(tabs.get(id));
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

  async function newSession() {
    if (creating) return;
    creating = true;
    try { await ensureSession(true); } catch (e) { toast(e.message); } finally { creating = false; }
  }

  function setBook(id) {
    if (bookId === id) return;
    bookId = id; activeId = null;
    for (const tab of tabs.values()) {
      void api.ai.deleteSession(tab.id).catch(() => {});
      cancelAnimationFrame(tab.frame); tab.el?.remove();
    }
    tabs.clear(); renderTabBar(); setRunning({ id: null }, false);
    window.MW_COMPOSER.clear();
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

    // 消息区容器：HTML 里已有 #ai-messages 就直接用，没有才补一个
    if (!HQ('#ai-messages')) {
      const box = document.createElement('div');
      box.id = 'ai-messages';
      box.className = 'ai-messages';
      const composer = HQ('.composer', root);
      if (composer && composer.parentElement) composer.parentElement.insertBefore(box, composer);
      else root.appendChild(box);
    }


    unsubscribe = api.ai.onEvent(onEvent);
    renderTabBar();
  }

  window.MW_AI = {
    mount,
    setBook,
    projectChanged(id){if(id===bookId)selectTab(null);},
    send,
    newSession,
    onEvent,
    hasKey: () => true,
  };
})();
