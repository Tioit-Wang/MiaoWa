(() => {
  const api=window.miaowa, node=(tag,text,cls)=>{const e=document.createElement(tag);e.textContent=text??'';if(cls)e.className=cls;return e};
  const IDLE_MS=30000;
  let clockKey=null, elapsed=0, last=null, tickAt=null, scope='';
  function advance(now) { if(last===null)return; elapsed+=Math.max(0,Math.min(now,last+IDLE_MS)-tickAt);tickAt=Math.max(tickAt,Math.min(now,last+IDLE_MS)); if(now>=last+IDLE_MS)last=null; }
  function persist(){ if(clockKey)try{localStorage.setItem(clockKey,String(Math.floor(elapsed)))}catch{} }
  function clockBook(bookId){ if(clockKey){advance(Date.now());persist()}last=tickAt=null;clockKey=bookId?'miaowa:editing-ms:'+JSON.stringify([scope,bookId]):null;elapsed=0;if(clockKey)try{elapsed=Number(localStorage.getItem(clockKey))||0}catch{}; clockTick(); }
  function input(now=Date.now()){if(!clockKey)return;advance(now);last=tickAt=now;clockTick(now)}
  function clockTick(now=Date.now()) {const running=last!==null;advance(now);if(running)persist(); const s=Math.floor(elapsed/1000), m=Math.floor(s/60); const el=document.querySelector('#speed-meter');if(el)el.title='本书累计编辑时长：'+Math.floor(m/60)+' 小时 '+(m%60)+' 分 '+(s%60)+' 秒'+(last===null?'（已暂停）':'（编辑中）');return last!==null;}
  function dialog(title, className) {
    const d=node('dialog',null,'book-dialog '+className);const top=node('div',null,'book-dialog-head'), h=node('h2',title), close=node('button','关闭','st-btn sm');close.type='button';close.onclick=()=>{d.close();d.remove();};top.append(h,close);
    const content=node('div',null,'book-dialog-content'), status=node('p','','book-dialog-status');status.setAttribute('role','status');d.setAttribute('aria-label',title);d.append(top,content,status);document.body.append(d);
    d.addEventListener('close',()=>d.remove(),{once:true});d.addEventListener('keydown',e=>e.stopPropagation());d.showModal();return {d,content,status};
  }
  function chapterText(chapter) {
    if (!chapter) return '';
    const tpl = document.createElement('template');
    tpl.innerHTML = chapter.content || '';
    for (const el of tpl.content.querySelectorAll('script,style,noscript')) el.remove();
    for (const el of tpl.content.querySelectorAll('br')) el.replaceWith('\n');
    for (const el of tpl.content.querySelectorAll('p,div,li,h1,h2,h3,h4,h5,h6,blockquote,pre')) el.append('\n');
    return (chapter.title || '') + '\n\n' + tpl.content.textContent;
  }
  const chapterStateLabels = new Map([['draft', '草稿'], ['revise', '修订中'], ['final', '已定稿'], ['published', '已发布']]);
  function versionSource(item) {
    switch (item.source) {
      case 'human': return '手动保存';
      case 'agent': return 'Agent 修改';
      case 'restore': return item.restoredFrom == null ? '版本恢复' : '恢复自 v' + item.restoredFrom;
      default: return '来源未知';
    }
  }
  function historyButton(text, className = 'st-btn sm') {
    const button = node('button', text, className);
    button.type = 'button';
    return button;
  }
  function showHistoryMessage(container, text, retry) {
    container.replaceChildren(node('p', text, 'chapter-history-message'));
    if (retry) {
      const button = historyButton('重试');
      button.onclick = retry;
      container.append(button);
    }
  }
  const errorText = error => error?.message || String(error);

  async function history(bookId, chapterId, title, state) {
    if (!bookId || !chapterId) return;
    const {d,content,status} = dialog('章节版本 · ' + title, 'chapter-history');
    const readOnly = state === 'published';
    status.textContent = readOnly ? '章节已发布，只能查看版本，不能恢复。' : '恢复仅替换正文，不会回滚章节标题、分卷、状态或概要。';

    const listPane = node('section', null, 'chapter-history-versions');
    const listHead = node('header', null, 'chapter-history-pane-head');
    const more = historyButton('加载更多');
    more.hidden = true;
    listHead.append(node('h3', '版本列表'), more);
    const listScroll = node('div', null, 'chapter-history-list-scroll');
    const list = node('ul', null, 'chapter-version-list');
    const listStatus = node('div', null, 'chapter-history-list-status');
    listStatus.setAttribute('role', 'status');
    listScroll.append(list);
    listPane.append(listHead, listStatus, listScroll);

    const diffPane = node('section', null, 'chapter-history-diff');
    const diffHead = node('header', null, 'chapter-history-diff-head');
    const diffToolbar = node('div', null, 'chapter-history-pane-head');
    const comparison = node('h3', '版本差异');
    const restoreButton = historyButton('恢复正文…');
    restoreButton.disabled = true;
    restoreButton.hidden = readOnly;
    diffToolbar.append(comparison, restoreButton);
    const diffInfo = node('div', null, 'chapter-history-diff-info');
    const summary = node('div', null, 'chapter-history-summary');
    summary.setAttribute('role', 'status');
    const legend = node('div', null, 'chapter-history-legend');
    legend.setAttribute('aria-label', '差异图例');
    legend.append(node('ins', '新增'), node('del', '移除'));
    diffInfo.append(summary, legend);
    diffHead.append(diffToolbar, diffInfo);
    const preview = node('div', null, 'chapter-version-preview');
    preview.tabIndex = 0;
    preview.setAttribute('role', 'region');
    preview.setAttribute('aria-label', '版本差异内容');
    diffPane.append(diffHead, preview);
    content.append(listPane, diffPane);

    const args = {id:bookId, chapterId}, pageSize = 20;
    const items = [], buttons = new Map();
    let page = 0, total = Infinity, pendingPage, selection = 0, selected, compared = false;
    let needsFlush = true, resetting = false, restoring = false, listRun = 0;
    const hasMore = () => page * pageSize < total;
    const updateControls = () => {
      more.hidden = resetting || page === 0 || !hasMore();
      more.disabled = !!pendingPage || restoring;
      more.textContent = pendingPage ? '加载中…' : '加载更多';
      restoreButton.disabled = readOnly || resetting || restoring || !compared;
    };
    function appendVersion(item) {
      if (buttons.has(item.version)) return;
      const row = node('li');
      const button = historyButton(null, 'chapter-version');
      button.dataset.version = item.version;
      button.disabled = restoring;
      button.setAttribute('aria-pressed', 'false');
      const label = node('span', null, 'chapter-history-version-label');
      label.append(node('strong', 'v' + item.version), node('span', versionSource(item), 'chapter-history-source'));
      const meta = node('span', null, 'chapter-history-version-meta');
      const date = new Date(item.savedAt);
      const time = node('time', item.savedAt && !Number.isNaN(date.valueOf()) ? date.toLocaleString() : (item.savedAt || '时间未知'));
      if (item.savedAt) time.dateTime = item.savedAt;
      meta.append(time, node('span', (item.words ?? 0) + ' 字'));
      button.append(label, node('span', item.title || '未命名章节', 'chapter-history-version-title'), meta);
      button.onclick = () => { if (!restoring && !resetting) void select(item); };
      row.append(button);
      list.append(row);
      items.push(item);
      buttons.set(item.version, button);
    }
    function loadPage() {
      if (pendingPage) return pendingPage;
      const nextPage = page + 1;
      const request = Promise.resolve().then(() => api.invoke('list_chapter_versions', {...args, page:nextPage, pageSize})).then(data => {
        if (!d.open || pendingPage !== request) return;
        page = nextPage;
        total = data.total;
        if (page > 1) listStatus.replaceChildren();
        for (const item of data.items) appendVersion(item);
      }).finally(() => {
        if (pendingPage !== request) return;
        pendingPage = null;
        updateControls();
      });
      pendingPage = request;
      updateControls();
      return request;
    }
    async function loadMore() {
      if (!d.open || resetting || restoring || !hasMore()) return;
      const run = listRun;
      listStatus.replaceChildren();
      try { await loadPage(); }
      catch (error) {
        if (d.open && run === listRun) showHistoryMessage(listStatus, '加载更多失败：' + errorText(error), loadMore);
      }
    }
    more.onclick = loadMore;

    const read = item => api.invoke('read_chapter_version', {...args, version:item.version});
    async function select(item) {
      const run = ++selection;
      const active = () => d.open && run === selection;
      const index = items.indexOf(item);
      buttons.get(selected?.version)?.setAttribute('aria-pressed', 'false');
      selected = item;
      buttons.get(item.version).setAttribute('aria-pressed', 'true');
      compared = false;
      updateControls();
      comparison.textContent = 'v' + item.version + ' · 版本差异';
      summary.textContent = '正在比较版本…';
      preview.setAttribute('aria-busy', 'true');
      preview.replaceChildren();
      preview.scrollTop = 0;
      try {
        // The preceding readable version may be on the next page (or after a corrupt record).
        while (active() && !items[index + 1] && hasMore()) await loadPage();
        if (!active()) return;
        const older = items[index + 1];
        const [now, prev] = await Promise.all([read(item), older ? read(older) : null]);
        if (!active()) return;
        const parts = window.MW_CHAPTER_DIFF(chapterText(prev), chapterText(now));
        const changes = node('div', null, 'chapter-history-prose');
        for (const {type, text} of parts) changes.append(type === 'same' ? document.createTextNode(text) : node(type === 'add' ? 'ins' : 'del', text));
        const metadata = node('dl', null, 'chapter-history-metadata');
        for (const [key, label] of [['vol','分卷'], ['state','状态'], ['synopsis','概要']]) {
          if (!prev || (prev[key] || '') === (now[key] || '')) continue;
          const format = value => (key === 'state' ? chapterStateLabels.get(value) : null) || value || '—';
          const row = node('dd');
          row.append(node('del', format(prev[key])), ' → ', node('ins', format(now[key])));
          metadata.append(node('dt', label), row);
        }
        preview.append(changes);
        if (metadata.childElementCount) preview.append(node('h4', '章节属性变化'), metadata);
        const changed = metadata.childElementCount || parts.some(part => part.type !== 'same');
        comparison.textContent = older ? 'v' + older.version + ' → v' + item.version : 'v' + item.version + ' · 初始版本';
        summary.textContent = !older ? '全部为新增内容' : changed ? '与上一版比较' : '文字与章节属性没有改动';
        compared = true;
      } catch (error) {
        if (active()) {
          summary.textContent = '无法显示差异';
          showHistoryMessage(preview, '读取版本差异失败：' + errorText(error), () => void select(item));
        }
      } finally {
        if (active()) {
          preview.removeAttribute('aria-busy');
          updateControls();
        }
      }
    }

    async function refresh() {
      resetting = true;
      ++listRun;
      ++selection;
      pendingPage = null;
      page = 0;
      total = Infinity;
      selected = null;
      compared = false;
      items.length = 0;
      buttons.clear();
      list.replaceChildren();
      listScroll.scrollTop = 0;
      comparison.textContent = '版本差异';
      summary.textContent = '';
      preview.removeAttribute('aria-busy');
      showHistoryMessage(preview, '选择左侧的版本查看差异。');
      showHistoryMessage(listStatus, '正在读取版本…');
      updateControls();
      try {
        if (needsFlush) {
          if (await window.MW_FLUSH_BOOK?.() === false) throw Error('请先解决当前的保存冲突。');
          needsFlush = false;
        }
        while (d.open && !items.length && hasMore()) await loadPage();
        if (!d.open) return;
        listStatus.replaceChildren();
        if (items[0]) void select(items[0]);
        else {
          showHistoryMessage(listStatus, '此章节还没有可读取的版本。');
          showHistoryMessage(preview, '有版本记录后，其差异将显示在这里。');
        }
      } catch (error) {
        if (d.open) showHistoryMessage(listStatus, '读取版本列表失败：' + errorText(error), refresh);
      } finally {
        resetting = false;
        updateControls();
      }
    }

    function setRestoring(value) {
      restoring = value;
      for (const button of buttons.values()) button.disabled = value;
      updateControls();
    }
    restoreButton.onclick = async () => {
      if (readOnly || restoring || !compared || !d.open) return;
      const version = selected.version;
      setRestoring(true);
      try {
        const confirmed = await api.confirm({title:'恢复章节正文', message:'确定用 v' + version + ' 的正文替换当前正文？标题、分卷、状态和概要保持不变。恢复后会产生一条新的版本记录。'});
        if (!confirmed || !d.open) return;
        status.dataset.tone = '';
        status.textContent = '正在恢复 v' + version + ' 的正文…';
        const result = await window.MW_RUN_BOOK_MUTATION(bookId, book => api.invoke('restore_chapter_version', {...args, version, expectedRev:book.rev ?? 0}));
        if (result === false) throw Error('请先解决当前的保存冲突。');
        if (!d.open) return;
        status.textContent = '已恢复 v' + version + ' 的正文，章节属性未变。';
        await refresh();
      } catch (error) {
        if (d.open) {
          status.dataset.tone = 'error';
          status.textContent = '恢复失败：' + errorText(error);
        }
      } finally {
        setRestoring(false);
      }
    };
    await refresh();
  }
  window.MW_EDITOR_TOOLS={history,clockBook,input,clockTick,setScope(value){scope=value||'';}};
})();
