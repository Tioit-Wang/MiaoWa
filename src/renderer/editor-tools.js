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
  async function project(id) {
    if(!id)return;const {d,content,status}=dialog('本书设置 · 技能');status.textContent='正在读取技能…';
    try {const cfg=await api.projectSkills.list(id);if(!d.open)return;status.textContent='仅对本书生效。新发现的技能不会自动启用。';
      content.append(node('p','技能目录：'+cfg.directory,'book-dialog-path')); const inputs=[];
      for(const s of cfg.skills){const l=node('label',null,'book-skill-row'),box=node('input');box.type='checkbox';box.checked=s.enabled;box.value=s.name;box.dataset.skill=s.name;const text=node('span');text.append(node('strong',s.name),node('small',s.description));l.append(box,text);content.append(l);inputs.push(box)}
      const save=node('button','保存本书设置','st-btn primary');save.dataset.projectSave='';content.append(save);
      save.onclick=async()=>{save.disabled=true;try{await api.projectSkills.set(id,inputs.filter(x=>x.checked).map(x=>x.value));window.MW_AI?.projectChanged?.(id);d.close();window.MW_TOAST?.('本书技能已保存')}catch(e){status.textContent=e.message;save.disabled=false}};
    }catch(e){status.textContent=e.message}
  }
  async function history(bookId,chapterId,title){ if(!bookId||!chapterId)return;const {d,content,status}=dialog('章节版本 · '+title);
    try{if(await window.MW_FLUSH_BOOK?.()===false)throw Error('请先解决当前的保存冲突。');
      const lists=node('div',null,'chapter-version-list'),preview=node('pre','','chapter-version-preview'),more=node('button','加载更多','st-btn sm');more.hidden=true;
      content.append(lists,more,preview);let page=0,count=0,selection=0;
      async function load(){more.disabled=true;const data=await api.invoke('list_chapter_versions',{id:bookId,chapterId,page:page+1,pageSize:20});if(!d.open)return;page++;count+=data.items.length;status.textContent=data.total?'共 '+data.total+' 个完整版本 · 点击查看，不更改当前正文':'此章节还没有已保存的版本。';
        for(const item of data.items){const btn=node('button',item.savedAt+'  ·  '+item.words+' 字','chapter-version');btn.dataset.version=item.version;btn.onclick=async()=>{const n=++selection;try{const ch=await api.invoke('read_chapter_version',{id:bookId,chapterId,version:item.version});if(!d.open||n!==selection)return;const tpl=document.createElement('template');tpl.innerHTML=ch.content||'';for(const el of tpl.content.querySelectorAll('p,br,div,h1,h2,h3,li'))el.append('\n');preview.textContent=ch.title+'\n\n'+tpl.content.textContent;lists.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b===btn)));}catch(e){status.textContent=e.message}};lists.append(btn)}more.hidden=count>=data.total;more.disabled=false; if(page===1)lists.firstChild?.click();}
      more.onclick=()=>load().catch(e=>{status.textContent=e.message;more.disabled=false});await load();
    }catch(e){status.textContent=e.message}
  }
  window.MW_EDITOR_TOOLS={project,history,clockBook,input,clockTick,setScope(value){scope=value||'';}};
})();
