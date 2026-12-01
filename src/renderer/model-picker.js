// The composer consumes saved bindings; discovery and editing belong to Settings.
(function () {
  'use strict';
  const $ = (s, parent = document) => parent.querySelector(s);
  const levels = ['off', 'low', 'medium', 'high'];
  const levelName = level => level === 'off' ? '关' : level;
  let trigger, menu, list, search, highlight = -1, saving = false;
  const settings = () => window.MW_SETTINGS?.getSaved?.() || {};
  const node = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, textContent: text ?? '' });

  function sync() {
    if (!trigger) return;
    const s = settings(), choice = s.activeModel;
    const provider = s.providers?.find(p => p.id === choice?.providerId && p.enabled !== false);
    const model = provider?.models.find(m => m.id === choice?.modelId);
    const label = model?.name || model?.id || '选择模型';
    const level = s.model?.thinkingLevel;
    $('#model-chip-name').textContent = label + (model && level && level !== 'off' ? ' · ' + level : '');
    trigger.title = model ? provider.name + ' / ' + model.id : '请先在模型设置中添加服务商和模型';
    if (!menu.hidden) render();
  }

  function render() {
    const s = settings(), choice = s.activeModel;
    const query = search.value.trim().toLocaleLowerCase();
    list.replaceChildren();
    for (const p of s.providers || []) {
      if (p.enabled === false) continue;
      const matches = p.models.filter(m => [p.name, m.name, m.id].some(v => String(v || '').toLocaleLowerCase().includes(query)));
      if (!matches.length) continue;
      const group = node('div', 'mm-group', p.name); list.append(group);
      for (const m of matches) {
        const selected = p.id === choice?.providerId && m.id === choice?.modelId;
        const btn = node('button', 'mm-row' + (selected ? ' is-active' : ''));
        btn.type = 'button'; btn.dataset.provider = p.id; btn.dataset.model = m.id;
        btn.setAttribute('role', 'menuitemradio'); btn.setAttribute('aria-checked', String(selected));
        const info = m.metadata;
        btn.title = [p.name + ' / ' + m.id, info?.contextWindow && '上下文 ' + info.contextWindow.toLocaleString() + ' (' + info.contextWindowSource + ')', info?.maxTokens && '最大输出 ' + info.maxTokens.toLocaleString() + ' (' + info.maxTokensSource + ')'].filter(Boolean).join('；');
        btn.append(node('span','mm-row-name',m.name || m.id), node('span','mm-row-meta',m.name && m.name !== m.id ? m.id : ''), node('span','mm-check',selected ? '✓' : ''));
        list.append(btn);
      }
    }
    if (!list.childElementCount) list.append(node('div','mm-empty',query ? '没有匹配的模型' : '没有可选模型，请到设置添加或启用模型。'));
    for (const b of menu.querySelectorAll('[data-think]')) {
      const active = b.dataset.think === (s.model?.thinkingLevel || 'off');
      b.classList.toggle('is-active', active); b.setAttribute('aria-pressed', String(active));
    }
  }

  async function commit(patch, dismiss) {
    if (saving) return;
    saving = true;
    try {
      const notify = window.MW_AI?.prepareSwitchNotice?.(settings());
      const saved = await window.miaowa.settings.set(patch);
      notify?.(saved);
      window.MW_SETTINGS.setSaved(saved); window.MW_APPLY_SETTINGS?.(saved); sync();
      if (dismiss) { close(); trigger.focus(); }
    } catch (err) { window.MW_TOAST?.('切换失败：' + err.message); }
    finally { saving = false; }
  }
  function outside(e) { if (!menu.contains(e.target) && !trigger.contains(e.target)) close(); }
  function close() {
    if (!menu || menu.hidden) return;
    menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); document.removeEventListener('pointerdown',outside,true);
  }
  function open() {
    if (!menu || !menu.hidden) return;
    menu.hidden = false; trigger.setAttribute('aria-expanded','true'); search.value = ''; highlight = -1;
    render(); search.focus(); document.addEventListener('pointerdown',outside,true);
  }
  function mount() {
    if (menu) return;
    trigger = $('#btn-model'); menu = $('#model-menu'); if (!trigger || !menu) return;
    menu.innerHTML = '<div class="mm-search"><input id="mm-q" type="search" placeholder="搜索服务商、模型或别名" aria-label="搜索已配置模型"></div><div class="mm-list" id="mm-list"></div><div class="mm-think-row"><span class="mm-think-label">思考</span><div class="mm-think-group"></div></div><div class="mm-foot"><button type="button" class="mm-settings" id="mm-settings">管理服务商和模型…</button></div>';
    search = $('#mm-q',menu); list = $('#mm-list',menu);
    for (const level of levels) { const b = node('button','mm-think',levelName(level)); b.type='button'; b.dataset.think=level; $('.mm-think-group',menu).append(b); }
    search.oninput = () => { highlight = -1; render(); };
    trigger.onclick = () => menu.hidden ? open() : close();
    menu.onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.model) void commit({activeModel:{providerId:b.dataset.provider,modelId:b.dataset.model}},true);
      else if (b.dataset.think) void commit({model:{thinkingLevel:b.dataset.think}},false);
      else if (b.id === 'mm-settings') { close(); window.MW_SETTINGS.open('model'); }
    };
    menu.onkeydown = e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); trigger.focus(); return; }
      const rows = [...list.querySelectorAll('button')]; if (!rows.length || e.target !== search) return;
      if (e.key === 'Enter') { e.preventDefault(); rows[Math.max(0,highlight)].click(); return; }
      if (!['ArrowDown','ArrowUp'].includes(e.key)) return;
      e.preventDefault(); highlight = (highlight + (e.key === 'ArrowDown' ? 1 : highlight < 0 ? 0 : -1) + rows.length) % rows.length;
      rows.forEach((r,i) => r.classList.toggle('is-kb', i === highlight));
      const top = rows[highlight].getBoundingClientRect().top - list.getBoundingClientRect().top;
      if (top < 0) list.scrollTop += top; else if (top + rows[highlight].offsetHeight > list.clientHeight) list.scrollTop += top + rows[highlight].offsetHeight - list.clientHeight;
    };
    sync();
  }
  window.MW_MODEL_PICKER = {mount, sync, open, close};
})();
