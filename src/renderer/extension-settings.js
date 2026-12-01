/* Settings-only views. MCP edits stay in the dialog draft; rendering never starts a service. */
(() => {
  const t = (key, vars) => window.MW_I18N.t('settings.capabilities.' + key, vars);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const paths = {skills:'M4 3h10l3 3v12H4z M13 3v4h4 M7 10h7 M7 13h5', folder:'M2 6h6l2 2h8v8H2z', stdio:'M2 4h16v12H2z M5 8l2 2-2 2 M9 12h4', http:'M10 2a8 8 0 1 0 .01 0 M2 10h16 M10 2c-4 4-4 12 0 16 M10 2c4 4 4 12 0 16', edit:'m4 13 9-9 3 3-9 9-4 1z', remove:'M3 6h14 M7 6V3h6v3 M5 6l1 11h8l1-11', plus:'M10 4v12 M4 10h12'};
  const icon = k => `<svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[k]}"/></svg>`;
  const button = (action, label, glyph, primary=false) => `<button type="button" class="st-btn sm cap-btn${primary?' primary':''}" data-cap="${action}">${glyph?icon(glyph):''}${esc(label)}</button>`;
  const iconButton = (action, label, glyph) => `<button type="button" class="cap-icon" data-cap="${action}" aria-label="${esc(label)}" title="${esc(label)}">${icon(glyph)}</button>`;
  const rowsOf = obj => Object.entries(obj || {}).map(([key,value])=>({key,value}));
  function skillsHtml() {
    return `<section class="cap-page"><h3 class="st-section-title">${t('skills')}</h3><p class="st-section-desc">${t('skillsHint')}</p>
      <div class="cap-dir">${icon('folder')}<div><small>${t('directory')}</small><code data-skill-path>…</code></div>${button('open',t('open'))}</div>
      <header class="cap-head"><h4>${t('installed')}</h4><span class="st-count" data-skills-count>—</span></header>
      <div data-skill-catalog class="cap-list"></div><p class="cap-note" role="status" data-skills-status>${t('loading')}</p></section>`;
  }
  async function bindSkills(pane) {
    const catalog = pane.querySelector('[data-skill-catalog]'), status = pane.querySelector('[data-skills-status]');
    const open = pane.querySelector('[data-cap=open]');
    open.onclick = async () => { open.disabled=true; try {await window.miaowa.projectSkills.openDirectory();} catch(e){status.textContent=e.message;} finally {open.disabled=false;} };
    try {
      const {directory,skills,warnings} = await window.miaowa.projectSkills.list(null);
      if (!catalog.isConnected) return;
      pane.querySelector('[data-skill-path]').textContent=directory;
      pane.querySelector('[data-skills-count]').textContent=skills.length;
      catalog.innerHTML=skills.map(s=>`<div class="cap-item"><span class="cap-tile">${icon('skills')}</span><div class="cap-copy"><strong>${esc(s.name)}${s.disableModelInvocation?` <i class="cap-badge">${t('manualOnly')}</i>`:''}</strong><small>${esc(s.description)}</small></div></div>`).join('') || `<p class="cap-empty">${t('skillsEmpty')}</p>`;
      status.textContent=(warnings || []).map(w=>w.message).join(' · ');
    } catch(e) { status.textContent=e.message; }
  }

  function createMcpPage() {
    let edit=null, armed=null, query='', error='';
    function start(name, original={}) {
      edit={original, originalName:name, name:name ?? '', kind:original.url?'http':'stdio', dirty:false,
        description:original.description || '', timeout:original.timeout ?? '', command:original.command || '', cwd:original.cwd || '',
        url:original.url || '', args:[...(original.args || [])], env:rowsOf(original.env), headers:rowsOf(original.headers)};
      error=''; armed=null;
    }
    function pairs(rows, http) {
      const result=[], seen=new Set();
      for(const {key,value} of rows){
        const k=key.trim(), normalized=http?k.toLowerCase():k;
        if (!k || seen.has(normalized) || Object.hasOwn(Object.prototype,k) || (http && !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(k))) throw Error(t('badPair'));
        seen.add(normalized);result.push([k,value]);
      }
      return Object.fromEntries(result);
    }
    function apply(servers, patch) {
      if(!edit) return '';
      try {
        const e=edit, name=e.name.trim();
        if(!/^[A-Za-z0-9_-]+$/.test(name) || Object.hasOwn(Object.prototype,name)) throw Error(t('badName'));
        if(Object.keys(servers).some(k=>k!==e.originalName && k.replaceAll('-','_')===name.replaceAll('-','_'))) throw Error(t('duplicate'));
        const timeout=Number(e.timeout);
        if(String(e.timeout).trim() && (!Number.isFinite(timeout) || timeout<=0)) throw Error(t('badTimeout'));
        // Preserve existing optional/unknown fields; drop incompatible transport data only on conversion.
        const next={...e.original}, wasHttp=!!e.original.url;
        if(e.kind==='http') {
          let url;try {url=new URL(e.url.trim());} catch {}
          if(!url || !['http:','https:'].includes(url.protocol))throw Error(t('badUrl'));
          for(const k of ['command','args','cwd','env'])delete next[k];
          next.url=e.url.trim();setOptional(next,'headers',pairs(e.headers,true),e.headers.length);
        }else{
          if(!e.command.trim())throw Error(t('badCommand'));
          for(const k of ['url','headers','oauth'])delete next[k];
          next.command=e.command.trim();setOptional(next,'args',e.args,e.args.length);setOptional(next,'cwd',e.cwd.trim(),e.cwd.trim());setOptional(next,'env',pairs(e.env,false),e.env.length);
        }
        if(wasHttp!==(e.kind==='http') && 'type' in next)next.type=e.kind;
        setOptional(next,'timeout',timeout,String(e.timeout).trim());setOptional(next,'description',e.description.trim(),e.description.trim());
        const updated={...servers};if(e.originalName!==null && name!==e.originalName)delete updated[e.originalName];
        updated[name]=next;patch({mcpServers:updated});edit=null;error='';return '';
      }catch(e){error=e.message;return error;}
    }
    function setOptional(obj,k,v,on){if(on)obj[k]=v;else delete obj[k];}
    function field(key,label,placeholder='',type='text') {
      return `<label class="cap-field"><span>${t(label)}</span><input class="st-input" data-mcp-field="${key}" type="${type}" autocomplete="off" spellcheck="false" placeholder="${esc(placeholder)}" value="${esc(edit[key])}"></label>`;
    }
    function collection(key,label){
      const args=key==='args';
      const rows=edit[key].map((v,i)=>`<div class="cap-values${args?' single':''}" data-group="${key}" data-index="${i}">
        ${args?'':`<input class="st-input" data-part="key" aria-label="${t('key')} ${i+1}" placeholder="${key==='env'?'API_TOKEN':'Authorization'}" value="${esc(v.key)}">`}
        <input class="st-input" data-part="value" type="${args?'text':'password'}" autocomplete="off" spellcheck="false" aria-label="${t(args?'argument':'value')} ${i+1}" placeholder="${args?t('argument'):t('value')}" value="${esc(args?v:v.value)}">
        ${iconButton('remove-row',t('removeRow'),'remove')}</div>`).join('');
      return `<section class="cap-collection"><header class="cap-head"><h4>${t(label)}</h4><button type="button" class="st-btn sm cap-btn" data-add-row="${key}">${icon('plus')}${t('addRow')}</button></header>${rows}</section>`;
    }
    function form(){
      return `<section class="cap-page"><header class="cap-head"><h3 class="st-section-title">${t(edit.originalName===null?'add':'edit')}</h3><span class="cap-badge">MCP</span></header>
        <p class="st-section-desc">${t('formHint')}</p><div class="cap-form">
        <div class="cap-fields">${field('name','name','notes')}${field('description','description')}</div>
        <div class="cap-transports">${['stdio','http'].map(kind=>`<button type="button" data-transport="${kind}" aria-pressed="${edit.kind===kind}">${icon(kind)}<span>${t(kind)}</span></button>`).join('')}</div>
        ${edit.kind==='stdio'?`<div class="cap-fields">${field('command','command','node')}${field('cwd','cwd')}</div>${collection('args','args')}${collection('env','env')}`:
          `${field('url','url','https://example.com/mcp')}${collection('headers','headers')}`}
        <div class="cap-fields">${field('timeout','timeout','60','number')}</div><p class="cap-note">${t(edit.kind==='stdio'?'trust':'httpHint')}</p>
        <p role="alert" class="st-help err" data-cap-error>${esc(error)}</p><div class="cap-actions">${button('back',t('discard'))}${button('apply',t('apply'),null,true)}</div></div></section>`;
    }
    function overview(servers){
      const entries=Object.entries(servers);const list=entries.map(([name,c])=>{
        const kind=c.url?'http':'stdio', on=c.enabled!==false;
        let endpoint='';if(c.url){try{endpoint=new URL(c.url).host;}catch{}}else endpoint=c.command;
        return `<div class="cap-item" data-server="${esc(name)}"><span class="cap-tile">${icon(kind)}</span><div class="cap-copy"><strong>${esc(name)} <i class="cap-badge">${kind==='stdio'?'STDIO':'HTTP'}</i></strong><small>${esc(c.description || endpoint || '—')}</small></div>
          ${armed===name?`<span class="cap-confirm">${t('removeQuestion')}</span>${button('keep',t('keep'))}${button('confirm-remove',t('remove'))}`:`<label class="st-switch" title="${t('enabled')}"><input type="checkbox" role="switch" aria-label="${esc(t('enabled')+' · '+name)}" data-cap-toggle ${on?'checked':''}><span></span></label>${iconButton('edit',t('edit')+' · '+name,'edit')}${iconButton('remove',t('remove')+' · '+name,'remove')}`}</div>`;
      }).join('');
      return `<section class="cap-page"><h3 class="st-section-title">${t('mcp')}</h3><p class="st-section-desc">${t('mcpHint')}</p>
        <header class="cap-head"><h4>${t('configured')}</h4><span class="st-count">${entries.length}</span>${button('new',t('add'),'plus',true)}</header>
        ${entries.length?`<input class="st-input cap-search" type="search" data-cap-search aria-label="${t('search')}" placeholder="${t('search')}" value="${esc(query)}">`:''}
        <div class="cap-list">${list || `<p class="cap-empty">${t('mcpEmpty')}</p>`}<p class="cap-empty" data-no-match hidden>${t('noMatches')}</p></div></section>`;
    }
    function bind(pane,ctx){
      const root=pane.querySelector('.cap-page'), servers=ctx.getDraft().mcpServers || {};
      const redraw=ctx.rerender;
      const filter=()=>{const rows=[...root.querySelectorAll('[data-server]')];for(const row of rows)row.hidden=!row.querySelector('.cap-copy').textContent.toLowerCase().includes(query.trim().toLowerCase());const none=root.querySelector('[data-no-match]');if(none)none.hidden=!rows.length || rows.some(r=>!r.hidden);};
      filter();
      root.oninput=({target})=>{
        if(target.hasAttribute('data-cap-search')){query=target.value;filter();return;}
        if(!edit)return;
        if(target.dataset.mcpField)edit[target.dataset.mcpField]=target.value;
        else if(target.dataset.part){const {group,index}=target.closest('[data-group]').dataset;if(group==='args')edit.args[index]=target.value;else edit[group][index][target.dataset.part]=target.value;}
        else return;
        edit.dirty=true;error='';root.querySelector('[data-cap-error]').textContent='';
      };
      root.onchange=({target})=>{if(target.hasAttribute('data-cap-toggle')){const name=target.closest('[data-server]').dataset.server;ctx.patch({mcpServers:{...servers,[name]:{...servers[name],enabled:target.checked}}});redraw();}};
      root.onclick=event=>{
        const b=event.target.closest('button');if(!b)return;
        const name=b.closest('[data-server]')?.dataset.server;
        if(b.dataset.transport){edit.kind=b.dataset.transport;edit.dirty=true;error='';}
        else if(b.dataset.addRow){const k=b.dataset.addRow;edit[k].push(k==='args'?'':{key:'',value:''});edit.dirty=true;redraw();pane.querySelector(`[data-group="${k}"][data-index="${edit[k].length-1}"] input`)?.focus();return;}
        else switch(b.dataset.cap){
          case 'new':start(null);break;
          case 'edit':start(name,servers[name]);break;
          case 'back':edit=null;error='';break;
          case 'apply':if(apply(servers,ctx.patch)){root.querySelector('[data-cap-error]').textContent=error;return;}query='';break;
          case 'remove':armed=name;break;
          case 'keep':armed=null;break;
          case 'confirm-remove':{const next={...servers};delete next[name];ctx.patch({mcpServers:next});armed=null;break;}
          case 'remove-row':{const {group,index}=b.closest('[data-group]').dataset;edit[group].splice(Number(index),1);edit.dirty=true;break;}
          default:return;
        }
        redraw();
        if(b.dataset.cap==='new'||b.dataset.cap==='edit')pane.querySelector('[data-mcp-field="name"]')?.focus();
      };
    }
    return {html:s=>edit?form():overview(s.mcpServers || {}),bind,get dirty(){return !!edit?.dirty;},finish:(s,patch)=>edit?.dirty?apply(s.mcpServers || {},patch):''};
  }
  window.MW_EXTENSIONS_UI={skillsHtml,bindSkills,createMcpPage};
})();
