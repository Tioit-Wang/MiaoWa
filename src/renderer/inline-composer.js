// Inline tokens are atomic in the editor; the same sequence is used by the transcript and Agent.
(() => {
  const labels = { chapter:'章节', role:'角色', lore:'设定', skill:'技能' };
  let ask, panel, options, lastRange, triggerRange, matches=[], active=0, generation=0;
  const selection = () => window.getSelection();
  function currentRange() { const s=selection(); return s.rangeCount && ask.contains(s.getRangeAt(0).commonAncestorContainer) ? s.getRangeAt(0).cloneRange() : null; }
  function endRange() { const r=document.createRange(); r.selectNodeContents(ask); r.collapse(false); return r; }
  function caret(r) { ask.focus(); const s=selection(); s.removeAllRanges(); s.addRange(r); lastRange=r.cloneRange(); }
  function token(ref) {
    const chip=document.createElement('span'); chip.className='composer-chip inline-ref'; chip.contentEditable='false';
    chip.dataset.ref=JSON.stringify(ref); chip.dataset.refId=ref.id || ''; chip.dataset.kind=ref.kind;
    chip.textContent=(ref.kind==='skill' ? '/' : '@')+ref.label; chip.title=(labels[ref.kind] || '引用')+' · '+ref.label+(ref.id ? ' · '+ref.id : ''); return chip;
  }
  function read() {
    const segments=[];
    function text(s) { if (!s) return; const prev=segments.at(-1); if(prev?.text!==undefined) prev.text+=s; else segments.push({text:s}); }
    function visit(el) {
      if(el.nodeType===Node.TEXT_NODE) return text(el.data);
      if(el.dataset?.ref) {segments.push({ref:JSON.parse(el.dataset.ref)});return;}
      if(el.nodeName==='BR') return text('\n');
      if((el.nodeName==='DIV'||el.nodeName==='P') && el.previousSibling) text('\n');
      el.childNodes.forEach(visit);
    }
    ask?.childNodes.forEach(visit);
    return {segments, refs:segments.filter(s=>s.ref).map(s=>s.ref), text:segments.map(s=>s.text??'').join('')};
  }
  function sync() { const d=read(), b=document.querySelector('#btn-send'); if(b) b.disabled=!b.classList.contains('is-stop') && !d.text.trim() && !d.refs.length; }
  function hide() {generation++; triggerRange=null;matches=[];panel?.classList.remove('is-open');ask?.setAttribute('aria-expanded','false');}
  function insert(ref, range) {
    if(!ask||!ref?.label) return;
    const r=range || currentRange() || (lastRange && ask.contains(lastRange.commonAncestorContainer) ? lastRange : endRange());
    r.deleteContents(); const el=token(ref);r.insertNode(el);r.setStartAfter(el);r.collapse(true);caret(r);hide();sync();
  }
  function insertText(s) { const r=currentRange()||endRange();r.deleteContents();const t=document.createTextNode(s);r.insertNode(t);r.setStartAfter(t);r.collapse(true);caret(r);sync(); }
  function drop(ref,x,y) {const r=document.caretRangeFromPoint?.(x,y);insert(ref, r&&ask.contains(r.commonAncestorContainer)?r:null);}
  function clear() {if(!ask)return;ask.replaceChildren();lastRange=null;hide();sync();}
  function restore(snapshot) { clear(); for(const s of snapshot?.segments||[]) ask.append(s.ref?token(s.ref):document.createTextNode(s.text));sync(); }
  function draw(hint) {
    panel.replaceChildren();const head=document.createElement('div');head.className='ac-head';head.textContent=hint;panel.append(head);
    matches.forEach((item,i)=>{const b=document.createElement('button');b.type='button';b.className='ac-item'+(active===i?' is-active':'');b.setAttribute('role','option');b.setAttribute('aria-selected',String(active===i));b.dataset.refId=item.id;
      const name=document.createElement('span');name.textContent=item.label;const type=document.createElement('small');type.className='ac-hint';type.textContent=item.hint || labels[item.kind];b.append(name,type);b.onmousedown=e=>{e.preventDefault();insert(item,triggerRange)};panel.append(b);});
    panel.classList.add('is-open');ask.setAttribute('aria-expanded','true');
  }
  async function suggest() {
    hide();const r=currentRange(); if(!r?.collapsed||r.startContainer.nodeType!==Node.TEXT_NODE)return;
    const prefix=r.startContainer.data.slice(0,r.startOffset),m=/([@/])([^\s@/]*)$/.exec(prefix);if(!m)return;
    const run=generation,kind=m[1],q=m[2].toLocaleLowerCase().replace(kind==='/' ? /^skill:/ : /$^/,'');
    let items;try{items=kind==='@'?options.refs():await options.skills();}catch{if(run===generation)draw('无法读取技能，请检查本书设置');return;}
    if(run!==generation)return;matches=items.filter(v=>v.label.toLocaleLowerCase().includes(q)||String(v.hint||'').toLocaleLowerCase().includes(q)).slice(0,50);
    triggerRange=r.cloneRange();triggerRange.setStart(r.startContainer,r.startOffset-m[0].length);active=0;
    draw(matches.length?(kind==='@'?'引用资料':'本书技能'):(kind==='/'?'没有匹配的已启用技能 · 在「本书设置」中启用':'没有匹配的资料'));
  }
  function mount(opts) {
    options=opts;ask=document.querySelector('#ask');panel=document.querySelector('#ac-panel');
    document.addEventListener('selectionchange',()=>{const r=currentRange();if(r)lastRange=r;});
    ask.addEventListener('input',e=>{sync();if(!e.isComposing)void suggest()});
    ask.addEventListener('compositionend',()=>void suggest());ask.addEventListener('blur',hide);
    ask.addEventListener('paste',e=>{e.preventDefault();insertText(e.clipboardData.getData('text/plain'));void suggest()});
    ask.addEventListener('keydown',e=>{if(e.isComposing||e.keyCode===229)return;
      if(triggerRange && matches.length && ['ArrowUp','ArrowDown','Enter','Tab'].includes(e.key)) {e.preventDefault();if(e.key==='Enter'||e.key==='Tab')insert(matches[active],triggerRange);else{active=(active+(e.key==='ArrowDown'?1:-1)+matches.length)%matches.length;draw('选择引用');panel.children[active+1]?.scrollIntoView({block:'nearest'})}return;}
      if(e.key==='Escape'&&panel.classList.contains('is-open')){e.preventDefault();e.stopPropagation();hide();return;}
      if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();options.send();}
      else if(['Home','End','ArrowLeft','ArrowRight'].includes(e.key))hide();
    });sync();
  }
  window.MW_COMPOSER={mount,read,insert,drop,clear,restore};
})();
