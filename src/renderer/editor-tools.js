(() => {
  const api=window.miaowa, node=(tag,text,cls)=>{const e=document.createElement(tag);e.textContent=text??'';if(cls)e.className=cls;return e};
  const IDLE_MS=30000;
  let clockKey=null, elapsed=0, last=null, tickAt=null, scope='';
  function advance(now) { if(last===null)return; elapsed+=Math.max(0,Math.min(now,last+IDLE_MS)-tickAt);tickAt=Math.max(tickAt,Math.min(now,last+IDLE_MS)); if(now>=last+IDLE_MS)last=null; }
  function persist(){ if(clockKey)try{localStorage.setItem(clockKey,String(Math.floor(elapsed)))}catch{} }
  function clockBook(bookId){ if(clockKey){advance(Date.now());persist()}last=tickAt=null;clockKey=bookId?'miaowa:editing-ms:'+JSON.stringify([scope,bookId]):null;elapsed=0;if(clockKey)try{elapsed=Number(localStorage.getItem(clockKey))||0}catch{}; clockTick(); }
  function input(now=Date.now()){if(!clockKey)return;advance(now);last=tickAt=now;clockTick(now)}
  function clockTick(now=Date.now()) {const running=last!==null;advance(now);if(running)persist(); const s=Math.floor(elapsed/1000), m=Math.floor(s/60); const el=document.querySelector('#speed-meter');if(el)el.title='本书累计编辑时长：'+Math.floor(m/60)+' 小时 '+(m%60)+' 分 '+(s%60)+' 秒'+(last===null?'（已暂停）':'（编辑中）');return last!==null;}
  function dialog(title) {
    const d=node('dialog',null,'book-dialog');const top=node('div',null,'book-dialog-head'), h=node('h2',title), close=node('button','关闭','st-btn sm');close.onclick=()=>d.close();top.append(h,close);
    const content=node('div',null,'book-dialog-content'), status=node('p','','book-dialog-status');status.setAttribute('role','status');d.append(top,content,status);document.body.append(d);
    d.addEventListener('close',()=>d.remove(),{once:true});d.addEventListener('keydown',e=>e.stopPropagation());d.showModal();return {d,content,status};
  }
  function chapterText(chapter) {
    if (!chapter) return '';
    const tpl = document.createElement('template');
    tpl.innerHTML = chapter.content || '';
    for (const el of tpl.content.querySelectorAll('br')) el.replaceWith('\n');
    for (const el of tpl.content.querySelectorAll('p,div,li,h1,h2,h3,h4,h5,h6,blockquote,pre')) el.append('\n');
    return (chapter.title || '') + '\n\n' + tpl.content.textContent;
  }
  async function history(bookId, chapterId, title) {
    if (!bookId || !chapterId) return;
    const {d,content,status} = dialog('章节版本 · ' + title);
    const list = node('div', null, 'chapter-version-list');
    const preview = node('div', null, 'chapter-version-preview');
    const more = node('button', '加载更多', 'st-btn sm');
    more.hidden = true;
    content.append(list, more, preview);
    const args = {id:bookId, chapterId}, items = [], pageSize = 20;
    let page = 0, total = Infinity, selection = 0, pending;
    function loadPage() {
      if (pending) return pending;
      more.disabled = true;
      pending = api.invoke('list_chapter_versions', {...args, page:page + 1, pageSize}).then(data => {
        if (!d.open) return;
        page++; total = data.total;
        for (const item of data.items) {
          if (items.some(v => v.version === item.version)) continue;
          const index = items.push(item) - 1;
          const b = node('button', 'v' + item.version + ' · ' + item.savedAt + ' · ' + item.words + ' 字', 'chapter-version');
          b.dataset.version = item.version;
          b.onclick = () => select(index, b);
          list.append(b);
        }
        more.hidden = page * pageSize >= total;
      }).finally(() => { pending = null; more.disabled = false; });
      return pending;
    }
    const read = item => api.invoke('read_chapter_version', {...args, version:item.version});
    async function select(index, button) {
      const run = ++selection;
      for (const b of list.children) b.setAttribute('aria-pressed', String(b === button));
      preview.replaceChildren(); status.textContent = '正在比较版本…';
      try {
        while (!items[index + 1] && page * pageSize < total && d.open && run === selection) await loadPage();
        if (!d.open || run !== selection) return;
        const item = items[index], older = items[index + 1];
        const [now, prev] = await Promise.all([read(item), older ? read(older) : null]);
        if (!d.open || run !== selection) return;
        const parts = window.MW_CHAPTER_DIFF(chapterText(prev), chapterText(now));
        for (const {type, text} of parts) preview.append(type === 'same' ? document.createTextNode(text) : node(type === 'add' ? 'ins' : 'del', text));
        let changed = parts.some(p => p.type !== 'same');
        for (const [key, label] of [['vol','分卷'], ['state','状态'], ['synopsis','概要']]) {
          if (!prev || (prev[key] || '') === (now[key] || '')) continue;
          const row = node('div'); row.append(label + '：', node('del', prev[key] || '—'), ' → ', node('ins', now[key] || '—'));
          preview.append(row); changed = true;
        }
        status.textContent = !older ? '初始版本 · 全部为新增内容' : 'v' + older.version + ' → v' + item.version + (changed ? ' · 下划线为新增，删除线为移除' : ' · 文字与章节属性没有改动');
      } catch (e) { if (run === selection) status.textContent = e.message; }
    }
    const report = e => { status.textContent = e.message; };
    more.onclick = () => loadPage().catch(report);
    try {
      if (await window.MW_FLUSH_BOOK?.() === false) throw Error('请先解决当前的保存冲突。');
      do { await loadPage(); } while (d.open && !items.length && page * pageSize < total);
      if (list.firstChild) list.firstChild.click(); else status.textContent = '此章节还没有可读取的版本。';
    } catch (e) { report(e); }
  }
  window.MW_EDITOR_TOOLS={history,clockBook,input,clockTick,setScope(value){scope=value||'';}};
})();
