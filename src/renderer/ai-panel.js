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
  let bookEpoch=0, historyDialog=null, loadGeneration=0;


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
    const tab = { id, title: title || T('ai.newSession'), running: false, el: null, bodyEl: null, bubble: null, bookId:bookId||null, turns:[], turn:null, sessionRecord:false };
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
    const turn={id:ev.turnId||crypto.randomUUID(),userText:ev.text||'',segments:structuredClone(ctx.segments||[]),refs:structuredClone(ctx.refs||[]),reply:'',thoughts:[],tools:[],status:'',error:''};
    tab.turn=turn;tab.turns.push(turn);
    ai.append(node('div','role','妙蛙'),body,loading);wrap.append(user,ai);tab.bodyEl.append(wrap);turn.body=body;turn.loading=loading;
    if(!tab.named){tab.named=true;tab.title=(ev.text||ctx.refs?.[0]?.label||'对话').slice(0,60);renderTabBar();}
    if(tab.sessionRecord)void api.ai.update(tab.id,tab.bookId,{title:tab.title,turns:tab.turns}).catch(e=>toast('会话保存失败：'+e.message));
    scrollToEnd(tab);
    return turn;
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
  function restoreTurn(tab,turn){
    hideEmpty(tab);const wrap=node('section','chat-turn'),user=node('div','msg user'),ub=node('div','body');
    if(turn.segments?.length){for(const part of turn.segments){if(!part.ref)ub.append(document.createTextNode(part.text||''));else ub.append(node('span','sent-ref',(part.ref.kind==='skill'?'/':'@')+(part.ref.label||part.ref.id||'')));}}else ub.textContent=turn.userText||'';
    user.append(node('div','role','你'),ub);const ai=node('div','msg ai'),body=node('div','body');ai.append(node('div','role','妙蛙'),body);
    for(const thought of turn.thoughts||[]){const d=node('details','ai-thought'),label=node('summary','thought-label','思考过程'),content=node('div','ai-thinking ai-markdown');d.append(label,content);const m=window.MW_CHAT_MARKDOWN.stream(content,()=>{});m.update(thought);m.flush();body.append(d);}
    if(turn.reply){const el=node('div','ai-text ai-markdown');body.append(el);const m=window.MW_CHAT_MARKDOWN.stream(el,()=>{});m.update(turn.reply);m.flush();}
    if(turn.tools?.length){const tools=node('div','turn-tools');for(const saved of turn.tools){const row=node('div','tool-event'),line=node('div','tool-line'),glyph=node('span','tool-icon');glyph.innerHTML=toolIcon(saved.name);line.append(glyph,node('span','tool-name',saved.label||saved.name),node('time','tool-elapsed'),node('span','tool-status',saved.state==='success'?'成功':saved.state==='error'?'失败':'已停止'));row.dataset.state=['success','error','stopped'].includes(saved.state)?saved.state:'stopped';row.append(line);if(saved.preview){const preview=node('div','tool-target',[saved.preview.target,saved.preview.area].filter(Boolean).join(' · '));if(preview.textContent)row.append(preview);}if(saved.error)row.append(node('pre','tool-error',saved.error));tools.append(row);}body.append(tools);}
    if(turn.status==='failed')ai.append(node('div','ai-error',turn.error));else if(turn.status==='aborted')ai.append(node('div','ai-stopped','已停止生成'));
    wrap.append(user,ai);tab.bodyEl.append(wrap);
  }
  async function loadSessions(){
    const epoch=bookEpoch,gen=++loadGeneration,id=bookId;if(!id)return;
    try{
      const result=await api.ai.list(id);
      if(epoch!==bookEpoch||gen!==loadGeneration||id!==bookId)return;
      /* 只取摘要做清单；正文由 restore() 按需拉取，避免把每条历史全文都塞进 DOM */
      const saved=result.sessions||[];
      if(!saved.length)return;
      for(const summary of saved){
        const tab=[...tabs.values()].find(t=>t.id===summary.id);
        if(tab){tab.title=summary.title||tab.title;continue;}
      }
      renderTabBar();
    }catch(e){toast('读取会话历史失败：'+e.message);}
  }
  function showSessionMenu(tab,anchor){
    document.getElementById('ai-history-menu')?.remove();const menu=document.createElement('div');menu.id='ai-history-menu';menu.className='ai-history-menu';menu.setAttribute('role','menu');
    const remove=node('button','ai-history-delete','删除对话历史…');remove.type='button';remove.setAttribute('role','menuitem');remove.onclick=async()=>{menu.remove();if(!await api.confirm({title:'删除对话历史',message:'永久删除这个会话的本机历史？此操作无法撤销。'}))return;try{await api.ai.forget(tab.id,tab.bookId);tab.el?.remove();tabs.delete(tab.id);if(activeId===tab.id)activeId=null;renderTabBar();}catch(e){toast('删除会话失败：'+e.message);}};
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
      const ms = Math.max(0, ev.durationMs ?? 0); duration.textContent = ms < 1000 ? Math.round(ms)+' ms' : (ms/1000).toFixed(1)+' s';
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
    const tab=tabs.get(ev?.sessionId);if(!tab)return;
    if(ev.type==='user'&&tab.sessionRecord){
      const c=ev.context||{},turn={id:crypto.randomUUID(),userText:String(ev.text||''),segments:c.segments||[],refs:c.refs||[],reply:'',thoughts:[],tools:[],status:'',error:''};
      tab.turns ||= [];tab.turns.push(turn);if(tab.turns.length>200)tab.turns.shift();void api.ai.update(tab.id,tab.bookId,{turns:tab.turns,title:tab.title}).catch(e=>toast('会话保存失败：'+e.message));
    }
    if(tab.turns?.length){const turn=tab.turns.at(-1);
      if(ev.type==='assistant:delta')turn.reply+=String(ev.text||'');
      if(ev.type==='assistant:thinking:end'&&ev.text)turn.thoughts.push(String(ev.text));
      if(ev.type==='tool:input'||ev.type==='tool:start'){const key=String(ev.streamKey||ev.toolCallId||'');let row=turn.tools.find(t=>t.key===key);if(!row){row={key,name:String(ev.name||''),label:String(ev.label||ev.name||''),preview:null,state:'input',error:''};turn.tools.push(row);}row.preview=ev.preview?{target:ev.preview.target||'',area:ev.preview.area||'',lines:ev.preview.lines,excerpt:String(ev.preview.excerpt||'').slice(-240)}:row.preview;row.state=ev.type==='tool:start'?'running':ev.ready?'ready':'input';}
      if(ev.type==='tool:end'){const row=turn.tools.find(t=>t.key===String(ev.streamKey||ev.toolCallId||''));if(row){row.state=ev.cancelled?'stopped':ev.isError?'error':'success';row.error=String(ev.error||'').slice(0,4000);}}
      if(ev.type==='assistant:error'){turn.status=ev.aborted?'aborted':'failed';turn.error=String(ev.error||'').slice(0,4000);}
      if(ev.type==='assistant:end')void api.ai.update(tab.id,tab.bookId,{turns:tab.turns,title:tab.title}).catch(e=>toast('会话保存失败：'+e.message));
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
      case 'run:end':case 'run:settled':case 'idle':
        stopPending(tab,false);waiting(tab,false);tab.running=false;setRunning(tab,false);break;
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
    const tab=ensureTab(r.session.id,r.session.title);tab.bookId=target||null;tab.turns=[];tab.sessionRecord=true;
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

  function selectTab(id) {
    activeId = id;
    for (const [tid, tab] of tabs) {
      if (tab.el) tab.el.classList.toggle('is-active', tid === id);
    }
    if (tabs.has(id)) scrollToEnd(tabs.get(id));
    renderTabBar();
    setRunning(tabs.get(id) || { id }, !!(tabs.get(id) && tabs.get(id).running));
  }

  async function renderTabBar(){
    const bar=HQ('#ai-tabs');if(!bar)return;bar.replaceChildren();bar.classList.add('ai-tabs-controls');
    for(const tab of tabs.values()){const b=node('button','ai-tab'+(tab.id===activeId?' is-active':''));b.type='button';b.dataset.session=tab.id;const label=node('span','ai-tab-name',tab.title||T('ai.newSession'));label.oncontextmenu=e=>{e.preventDefault();showSessionMenu(tab,label);};b.append(label);b.onclick=()=>selectTab(tab.id);
      if(tabs.size>1){const x=node('span','ai-tab-x','×');x.title='关闭标签（保留历史）';x.setAttribute('role','button');x.tabIndex=0;x.onclick=e=>{e.stopPropagation();b.remove();tab.el?.remove();tabs.delete(tab.id);if(activeId===tab.id)activeId=tabs.keys().next().value||null;void renderTabBar();};b.append(x);}bar.append(b);}
    const add=node('button','ai-tab ai-tab-add','＋');add.type='button';add.id='ai-tab-add';add.title=T('ai.newSession');add.onclick=()=>newSession();bar.append(add);
  }
  async function showHistory(){
    if(!bookId){toast('打开一本书后，才能查看它的对话历史。');return;}
    historyDialog?.close();const d=document.createElement('dialog');d.className='ai-history-dialog';historyDialog=d;
    const head=node('header','ai-history-head'),title=node('h3','','《'+(window.MW_BOOK_SETTINGS_CONTEXT?.()?.title||'当前作品')+'》· 对话历史'),close=node('button','ai-history-close','×');close.type='button';close.setAttribute('aria-label','关闭');close.onclick=()=>d.close();head.append(title,close);
    const list=node('div','ai-history-list'),note=node('span','ai-history-save-note','每本书独立保存在本机。关闭标签保留记录。'),foot=node('footer','ai-history-foot'),reload=node('button','st-btn sm','刷新'),done=node('button','st-btn sm primary','完成');
    reload.onclick=()=>{void fill();};done.onclick=()=>d.close();foot.append(note,reload,done);d.append(head,list,foot);document.body.append(d);d.addEventListener('close',()=>{historyDialog=null;d.remove();},{once:true});d.addEventListener('click',e=>{if(e.target===d)d.close();});d.addEventListener('keydown',e=>e.stopPropagation());d.showModal();
    async function fill(){list.replaceChildren(node('p','ai-history-empty','正在读取本机历史…'));try{const result=await api.ai.list(bookId);if(!d.open)return;list.replaceChildren();if(!result.sessions?.length){list.append(node('p','ai-history-empty','还没有历史对话。'));return;}for(const record of result.sessions){const row=node('div','ai-history-row'),open=node('button','ai-history-open'),strong=node('strong','',record.title||'新会话'),small=node('small','',new Date(record.updatedAt).toLocaleString()+' · '+record.messageCount+' 条消息');open.type='button';open.append(strong,small);if(record.preview)open.append(node('small','',record.preview));open.onclick=async()=>{try{await window.MW_AI.restoreSession(record);d.close();}catch(err){toast(err.message);}};const remove=node('button','ai-history-remove','×');remove.type='button';remove.title='删除永久保存的历史';remove.onclick=async()=>{if(!await api.confirm({title:'删除对话历史',message:'永久删除“'+record.title+'”及其本机 Agent 上下文？此操作无法撤销。'}))return;try{await api.ai.forget(record.id,bookId);if(tabs.has(record.id)){tabs.get(record.id).el?.remove();tabs.delete(record.id);if(activeId===record.id)activeId=tabs.keys().next().value||null;}void fill();}catch(err){toast('删除历史失败：'+err.message);}};row.append(open,remove);list.append(row);}}catch(e){list.replaceChildren(node('p','ai-history-empty','读取历史失败：'+e.message));}}
    await fill();
  }
  async function newSession(){if(creating)return;creating=true;try{await ensureSession(true);}catch(e){toast(e.message);}finally{creating=false;}}
  function toast(msg){if(window.MW_TOAST)window.MW_TOAST(msg);else console.warn('[ai]',msg);}

  /* 切换作品：关闭上一本书的会话（历史已落盘），再载入当前书的历史摘要 */
  async function setBook(next){
    if(next===bookId)return bookId;
    const previous=bookId;
    bookId=next||null;bookEpoch++;loadGeneration++;
    for(const tab of [...tabs.values()]){tab.el?.remove();tabs.delete(tab.id);}
    activeId=null;
    if(previous){try{await api.ai.closeBook(previous);}catch(e){console.warn('[ai] 关闭旧会话失败',e.message);}}
    await renderTabBar();
    if(bookId)void loadSessions();
    return bookId;
  }

  /* ---------------- 初始化 ---------------- */

  function mount() {
    root=HQ('#panel-ai')||HQ('.panel-ai')||document.body;
    const head=HQ('.ai-head',root);let bar=HQ('#ai-tabs',root);
    if(head&&!bar){bar=document.createElement('div');bar.className='ai-tabs ai-tabs-controls';bar.id='ai-tabs';head.parentElement.insertBefore(bar,head.nextSibling);}
    if(head&&!HQ('#ai-history-open')){const history=document.createElement('button');history.id='ai-history-open';history.type='button';history.className='ai-history-button';history.title='对话历史';history.setAttribute('aria-label','对话历史');history.textContent='↺';history.onclick=()=>void showHistory();head.append(history);}
    if(!HQ('#ai-messages')){const box=document.createElement('div');box.id='ai-messages';box.className='ai-messages';const composer=HQ('.composer',root);if(composer?.parentElement)composer.parentElement.insertBefore(box,composer);else root.appendChild(box);}
    unsubscribe=api.ai.onEvent(onEvent);renderTabBar();if(bookId)void loadSessions();
  }
  window.MW_AI = {
    mount,
    prepareSwitchNotice,
    setBook,
    openHistory: showHistory,
    async restoreSession(saved){
      if(!bookId||saved?.bookId!==bookId)throw Error('只能恢复当前书籍的对话。');
      if(tabs.has(saved.id)){selectTab(saved.id);return saved.id;}
      if(tabs.size>=6)throw Error('单本书最多打开 6 个会话标签，请先关闭一个。');
      const result=await api.ai.restore(saved.id,bookId);if(!result?.ok)throw Error(result?.error||'恢复会话失败');
      const tab=ensureTab(result.session.id,result.session.title);tab.bookId=bookId;tab.turns=result.session.turns||[];tab.sessionRecord=true;tab.named=true;
      if(root)attachTab(tab);for(const turn of tab.turns)restoreTurn(tab,turn);tab.el?.classList.add('restored');activeId=tab.id;selectTab(tab.id);return tab.id;
    },
    send,
    newSession,
    onEvent,
    hasKey: () => true,
  };
})();
