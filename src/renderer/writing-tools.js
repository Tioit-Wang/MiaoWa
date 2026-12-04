/* ============================================================
   妙蛙写作 · 写作工具（用语标记 / 标点整理 / 划词改进 / 灵感会）
   - 用语标记、标点整理都在本地完成，不动网络
   - 划词改进、灵感会走主进程的纯文本流式调用（无工具、不改稿）
   ============================================================ */
(() => {
  'use strict';
  const api = window.miaowa;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const mk = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; };
  const toast = (t) => window.MW_TOAST?.(t);

  /* ---------------- 状态 ---------------- */
  let ai = null;                 // 当前运行的 ai-stream 句柄
  let job = null;                // 划词改进任务
  let selection = null;          // {range, value}
  let undo = null;               // {html, bookId, chapterId}
  let rules = [];                // 全局用语规则（来自设置）
  let showRules = true;
  let ruleRevision = 0;
  let brainOpen = false;
  const ruleCache = new WeakMap();
  let currentStrip = null, currentSlide = 0;
  let rounds = [];
  let roundId = null, chatFor = null, drafting = '';
  const running = new Set();

  const doc = () => $('#doc');
  const scroller = () => $('#ed-scroll');
  const chapterKey = () => (window.MW_CURRENT_BOOK_ID || '') + ':' + (window.MW_CURRENT_CHAPTER_ID?.() || '');
  const manuscript = () => {
    const clone = doc().cloneNode(true);
    clone.querySelector(':scope > .wt-cand')?.remove();
    return clone.innerHTML;
  };

  /* ---------------- 用语标记：全局设置 + 实时高亮 ---------------- */
  const paragraphs = () => {
    const d = doc();
    if (!d) return [];
    return [...d.children].filter(n => n !== job?.box);
  };
  function matchRule(value, rule) {
    const hits = [];
    if (!rule.pattern) return hits;
    if (rule.kind === 'word') {
      let at = 0;
      while ((at = value.indexOf(rule.pattern, at)) >= 0) { hits.push([at, at + rule.pattern.length]); at += rule.pattern.length || 1; }
      return hits;
    }
    const [a, b] = String(rule.pattern).split('…');
    if (!a || !b) return hits;
    for (const sent of value.matchAll(/[^。！？；!?;\n]+/gu)) {
      const at = sent[0].indexOf(a);
      if (at < 0) continue;
      const mid = sent[0].indexOf(b, at + a.length);
      if (mid < 0) continue;
      // 命中区间不超过 80 字（含句末补齐），跨太远的不算同一句式
      const end = sent.index + Math.min(sent[0].length, mid + b.length + 12);
      if (end - (sent.index + at) > 80) continue;
      hits.push([sent.index + at, end]);
    }
    return hits;
  }
  function rangeAt(root, start, end) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    const r = document.createRange();
    let acc = 0, started = false, n;
    while ((n = w.nextNode())) {
      const len = n.data.length;
      if (!started && start <= acc + len) { r.setStart(n, start - acc); started = true; }
      if (started && end <= acc + len) { r.setEnd(n, end - acc); return r; }
      acc += len;
    }
    r.selectNodeContents(root);
    return r;
  }
  const PALETTES = ['amber', 'blue', 'purple'];
  function paintRules() {
    if (!window.CSS || !CSS.highlights) return;
    const d = doc();
    const perColor = new Map();
    const counts = new Map();
    if (d) {
      for (const p of paragraphs()) {
        const value = p.textContent;
        let cached = ruleCache.get(p);
        if (!cached || cached.value !== value || cached.revision !== ruleRevision) {
          const hits = [];
          rules.forEach((r, index) => { if (r.on) for (const [s, e] of matchRule(value, r)) hits.push([r.id, index, s, e]); });
          cached = { value, revision: ruleRevision, hits };
          ruleCache.set(p, cached);
        }
        for (const [id, index, s, e] of cached.hits) {
          counts.set(id, (counts.get(id) || 0) + 1);
          if (!showRules) continue;
          const color = PALETTES[index % PALETTES.length];
          if (!perColor.has(color)) perColor.set(color, []);
          perColor.get(color).push(rangeAt(p, s, e));
        }
      }
      for (const name of PALETTES) CSS.highlights.set('mw-rule-' + name, new Highlight(...(perColor.get(name) || [])));
    }
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    const badge = $('#rule-badge');
    if (badge) { badge.textContent = total ? String(total) : ''; badge.hidden = !total || !showRules; }
    $('#btn-rules')?.classList.toggle('is-on', showRules && total > 0);
    for (const el of $$('[data-rule-hits]')) el.textContent = counts.get(el.dataset.ruleHits) || 0;
  }
  let ruleFrame = 0;
  const schedulePaint = () => { cancelAnimationFrame(ruleFrame); ruleFrame = requestAnimationFrame(paintRules); };

  function ruleRow(rule, index) {
    const row = mk('div', null, 'wt-rule');
    const sw = mk('label', null, 'wt-sw');
    const input = document.createElement('input');
    input.type = 'checkbox'; input.checked = rule.on; input.setAttribute('aria-label', '启用 ' + rule.name);
    input.onchange = () => { const next = rules.map(r => r.id === rule.id ? { ...r, on: input.checked } : r); void storeRules(next); };
    sw.append(input, document.createElement('i'));
    const txt = mk('div', null, 'wt-rule-text');
    txt.append(mk('div', rule.name, 'wt-rule-name'),
      mk('div', rule.kind === 'pair' ? rule.pattern.replace('…', ' … ') : '包含「' + rule.pattern + '」', 'wt-rule-pat'));
    const hits = mk('span', '0', 'wt-rule-hits'); hits.dataset.ruleHits = rule.id;
    const del = mk('button', '×', 'wt-rule-del'); del.type = 'button'; del.title = '删除规则';
    del.setAttribute('aria-label', '删除 ' + rule.name);
    del.onclick = () => void storeRules(rules.filter(r => r.id !== rule.id));
    row.append(sw, txt, hits, del);
    return row;
  }
  function renderRuleList() {
    const host = $('#wt-rule-list');
    if (!host) return;
    host.replaceChildren(...rules.map(ruleRow));
    if (!rules.length) host.append(mk('p', '还没有规则。可以先用上面的模板，或自己加一条。', 'wt-note'));
    const sw = $('#wt-show');
    if (sw) sw.checked = showRules;
  }
  async function storeRules(next, show = showRules) {
    try {
      const saved = await api.settings.set({ writingRules: { show: show, rules: next } });
      window.MW_SETTINGS?.setSaved?.(saved);
      applyRulesFromSettings(saved);
      toast('用语标记已保存（全局）');
    } catch (err) { toast('保存用语规则失败：' + (err?.message || err)); }
  }
  function applyRulesFromSettings(settings) {
    const cfg = settings?.writingRules || {};
    rules = Array.isArray(cfg.rules) ? cfg.rules : rules;
    showRules = cfg.show !== false;
    ruleRevision++;
    renderRuleList();
    schedulePaint();
  }
  function openRules() {
    renderRuleList();
    const dlg = $('#rules-dialog');
    if (dlg && !dlg.open) dlg.showModal();
  }
  function mountRulesDialog() {
    $('#rules-close')?.addEventListener('click', () => $('#rules-dialog')?.close());
    const show = $('#wt-show');
    if (show) show.onchange = () => { showRules = show.checked; void storeRules(rules, showRules); };
    const kind = $('#wt-kind');
    kind?.addEventListener('change', () => {
      const pair = kind.value === 'pair';
      $('#wt-pattern').placeholder = pair ? '用 … 连接，例如：不是…而是' : '词语，例如：下意识';
      $('#wt-hint').textContent = pair ? '同一句内，区间不超过 80 字' : '精确匹配，区分前后文';
    });
    $('#wt-form')?.addEventListener('submit', e => {
      e.preventDefault();
      const name = $('#wt-name').value.trim();
      const k = $('#wt-kind').value;
      let pattern = $('#wt-pattern').value.trim().replace(/\.{3,}/g, '…');
      if (k === 'pair') pattern = pattern.split('…').map(s => s.trim()).join('…');
      const badPair = k === 'pair' && (pattern.split('…').length !== 2 || pattern.split('…').some(s => !s));
      const err = $('#wt-error');
      if (!name || !pattern || badPair) { err.textContent = '请填写规则名和有效的匹配内容。'; return; }
      err.textContent = '';
      const rule = { id: 'r' + Date.now().toString(36), name: name.slice(0, 30), kind: k, pattern: pattern.slice(0, 120), on: true };
      $('#wt-form').reset(); kind.dispatchEvent(new Event('change'));
      void storeRules([...rules, rule]);
    });
    for (const chip of $$('#wt-templates [data-rule]')) {
      chip.addEventListener('click', () => {
        const [name, kind, pattern] = JSON.parse(chip.dataset.rule);
        $('#wt-name').value = name; $('#wt-kind').value = kind;
        kind.dispatchEvent(new Event('change')); $('#wt-pattern').value = pattern; $('#wt-name').focus();
      });
    }
  }

  /* ---------------- 标点整理 ---------------- */
  const PUNCT = { ',': '，', '.': '。', '?': '？', '!': '！', ':': '：', ';': '；' };
  const PROTECTED = /(?:https?:\/\/[^\s\p{Script=Han}，。！？]+|[\w.+-]+@[\w.-]+\.[a-z]+|\b\d+(?:\.\d+)+\b|^[ \t]*\d+[.)][ \t]+|\b(?:[A-Za-z]\.){2,})/giu;
  function punctChanges(text) {
    const guard = new Uint8Array(text.length);
    for (const m of text.matchAll(PROTECTED)) guard.fill(1, m.index, m.index + m[0].length);
    const out = [];
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (!guard[i] && PUNCT[ch] && /\p{Script=Han}/u.test(text[i - 1] || '') && !/[A-Za-z0-9]/u.test(text[i + 1] || '')) out.push(i);
    }
    return out;
  }
  let punctPlan = [];
  function openPunct() {
    const d = doc();
    if (!d) return;
    if (!canEdit()) { toast('这一章当前不能编辑'); return; }
    punctPlan = [];
    const walker = document.createTreeWalker(d, NodeFilter.SHOW_TEXT, n =>
      n.parentElement.closest('.wt-cand') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
    let n;
    while ((n = walker.nextNode())) {
      const changes = punctChanges(n.data);
      if (changes.length) punctPlan.push({ node: n, value: n.data, changes });
    }
    const count = punctPlan.reduce((s, p) => s + p.changes.length, 0);
    $('#punct-summary').textContent = count ? '本章找到 ' + count + ' 处可转换的半角标点，确认后作为一次修改写入并保存。' : '本章没有需要转换的半角标点。';
    const box = $('#punct-diff');
    box.replaceChildren();
    const cell = (label, p, after) => {
      const wrap = mk('div');
      wrap.append(mk('div', label, 'wt-diff-label'));
      const line = mk('p');
      let from = 0;
      for (const i of p.changes) { line.append(p.value.slice(from, i), mk('mark', after ? PUNCT[p.value[i]] : p.value[i])); from = i + 1; }
      line.append(p.value.slice(from));
      wrap.append(line);
      return wrap;
    };
    for (const p of punctPlan) box.append(cell('原文', p, false), cell('转换后', p, true));
    const apply = $('#punct-apply');
    apply.disabled = !count;
    $('#punct-dialog').showModal();
  }
  function applyPunct() {
    const d = doc();
    if (!d || !punctPlan.length) return;
    if (!canEdit() || punctPlan.some(p => !d.contains(p.node) || p.node.data !== p.value)) { $('#punct-dialog').close(); toast('正文已变化或不可编辑，未应用'); return; }
    dismissCandidate();
    rememberUndo();
    for (const p of punctPlan) p.node.data = p.changes.reduceRight((s, i) => s.slice(0, i) + PUNCT[s[i]] + s.slice(i + 1), p.value);
    $('#punct-dialog').close();
    window.MW_WRITING_TOOLS_AFTER_EDIT?.();
    undo.after = manuscript();
    schedulePaint();
    toast('已应用标点整理');
  }

  /* ---------------- 撤销（一次工具修改） ---------------- */
  function rememberUndo() {
    const d = doc();
    if (!d) return;
    undo = { html: manuscript(), key: chapterKey(), after: null };
    const btn = $('#tool-undo');
    if (btn) btn.hidden = false;
  }
  function clearUndoIfOtherChapter() {
    if (!undo || undo.key === chapterKey()) return;
    undo = null;
    if ($('#tool-undo')) $('#tool-undo').hidden = true;
  }
  function undoLast() {
    const d = doc();
    if (!d || !undo) return;
    if (undo.key !== chapterKey()) { toast('已切换章节，无法撤销上一章的修改'); undo = null; $('#tool-undo').hidden = true; return; }
    if (!canEdit()) { toast('这一章当前不能编辑'); return; }
    if (manuscript() !== undo.after) { undo = null; $('#tool-undo').hidden = true; toast('正文已有后续修改，未覆盖'); return; }
    dismissCandidate();
    d.innerHTML = undo.html;
    undo = null;
    $('#tool-undo').hidden = true;
    window.MW_WRITING_TOOLS_AFTER_EDIT?.();
    schedulePaint();
    toast('已撤销上次工具修改');
  }

  /* ---------------- 划词改进 ---------------- */
  const ask = () => $('#wt-ask');
  const canEdit = () => $('#doc')?.contentEditable === 'true';
  let model = '', level = '平衡', useContext = false;
  const LEVELS = ['收敛', '平衡', '发散'];
  function models() {
    const s = window.MW_SETTINGS?.getSaved?.() || {};
    const out = [];
    for (const p of s.providers || []) {
      if (p.enabled === false) continue;
      for (const m of p.models || []) out.push({ id: m.id, name: m.name || m.id, provider: p.name || p.providerId, profileId: p.id, key: JSON.stringify([p.id, m.id]) });
    }
    return out;
  }
  function paintModels() {
    const list = models();
    const pop = $('#wt-model-pop');
    if (!list.length) {
      pop.replaceChildren(mk('div', '没有可选模型，请先在设置里添加。', 'wt-note'));
      $('#wt-model-name').textContent = '未配置模型';
      model = '';
      return;
    }
    if (!list.some(m => m.key === model)) {
      const active = window.MW_SETTINGS?.getSaved?.()?.activeModel;
      model = (list.find(m => m.profileId === active?.providerId && m.id === active?.modelId) || list[0]).key;
    }
    $('#wt-model-name').textContent = list.find(m => m.key === model).name;
    pop.replaceChildren(...list.map(m => {
      const b = mk('button', m.name, 'wt-menu-item' + (m.key === model ? ' is-active' : ''));
      b.type = 'button';
      b.append(mk('span', m.provider, 'wt-menu-sub'));
      b.onclick = () => { model = m.key; paintModels(); closeMenus(); };
      return b;
    }));
  }
  function paintLevels() {
    const pop = $('#wt-level-pop');
    pop.replaceChildren(...LEVELS.map(lv => {
      const b = mk('button', '发散 · ' + lv, 'wt-menu-item' + (lv === level ? ' is-active' : ''));
      b.type = 'button';
      b.onclick = () => { level = lv; $('#wt-level-name').textContent = '发散 · ' + lv; paintLevels(); closeMenus(); };
      return b;
    }));
    $('#wt-level-name').textContent = '发散 · ' + level;
  }
  function closeMenus() { for (const id of ['wt-model-pop', 'wt-level-pop']) { const p = $('#' + id); if (p) p.hidden = true; } }

  function positionAsk() {
    const el = ask();
    if (!el || el.hidden || !selection) return;
    const r = selection.range.getBoundingClientRect();
    if (!r.width && !r.height) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    const left = Math.max(8, Math.min(r.left, innerWidth - w - 8));
    let top = r.bottom + 8;
    if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 8);
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }
  function openAsk(range) {
    const value = range.toString();
    if (!canEdit() || !value.trim() || !doc()?.contains(range.commonAncestorContainer)) return;
    if (selection && rangesEqual(selection.range, range) && !ask().hidden) return;
    dismissCandidate();
    clearUndoIfOtherChapter();
    selection = { range: range.cloneRange(), value };
    if (window.CSS && CSS.highlights) CSS.highlights.set('mw-sel', new Highlight(selection.range));
    $('#wt-quote').textContent = value.trim();
    $('#wt-scope').textContent = value.trim().length + ' 字';
    $('#wt-task').value = '';
    $('#wt-task').disabled = false;
    $('#wt-send').disabled = true;
    $('#wt-note').textContent = '原文不会先改，生成后在正文原位对照';
    const el = ask();
    el.hidden = false;
    paintModels(); paintLevels();
    positionAsk();
  }
  const rangesEqual = (a, b) => { try { return a.compareBoundaryPoints(Range.START_TO_START, b) === 0 && a.compareBoundaryPoints(Range.END_TO_END, b) === 0; } catch { return false; } };
  const inDoc = (r) => { const d = doc(); return d && d.contains(r.startContainer) && d.contains(r.endContainer); };
  function clearSelection() { selection = null; window.CSS?.highlights?.delete('mw-sel'); }
  function closeAsk() { const el = ask(); if (el) el.hidden = true; closeMenus(); if (!job) clearSelection(); }
  function selectedText() { const s = getSelection(); return s && s.rangeCount ? s.getRangeAt(0) : null; }

  doc()?.addEventListener('pointerup', () => {
    if (job || !canEdit()) return;
    const r = selectedText();
    if (r && !r.collapsed && doc().contains(r.commonAncestorContainer)) openAsk(r);
    else if (!ask()?.contains(document.activeElement)) closeAsk();
  });
  doc()?.addEventListener('keyup', e => {
    if (job || !canEdit() || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    const r = selectedText();
    if (e.shiftKey && r && !r.collapsed) openAsk(r);
    else if (!r || r.collapsed) closeAsk();
  });
  doc()?.addEventListener('input', () => { if (!ask().hidden) closeAsk(); });
  document.addEventListener('pointerdown', e => { if (ask()?.hidden) return; if (ask().contains(e.target) || doc()?.contains(e.target)) return; closeAsk(); }, true);
  addEventListener('resize', positionAsk);
  scroller()?.addEventListener('scroll', () => { if (!ask()?.hidden) closeAsk(); }, { passive: true });

  function promptFor(value, paragraph) {
    const before = paragraph?.previousElementSibling;
    const after = paragraph?.nextElementSibling;
    const context = useContext ? [before, after].filter(n => n?.matches('p, div') && !n.matches('.wt-cand')).map(n => n.textContent.slice(0, 1500)).join('\n') : '';
    return [
      '你是中文小说局部修订助手。只输出可直接替换选区的正文，不输出解释、标题、代码围栏或多套备选。不要改动选区以外的内容。',
      '保留人物、视角、时态和已经发生的情节；用户明确要求的变化除外。用简体中文。',
      '发散程度：' + level + '（' + ({ 收敛: '尽量保留结构与用词', 平衡: '可调整措辞与节奏，不新增情节', 发散: '可重组表达，不擅自改设定' }[level]) + '）。',
      '用户要求：' + $('#wt-task').value.trim(),
      '待改原文：\n' + value,
      ...(context ? ['相邻段落（只作参考，不要改写）：\n' + context] : []),
    ].join('\n');
  }
  function startJob() {
    const chosen = models().find(m => m.key === model);
    if (!canEdit() || !selection || !$('#wt-task').value.trim() || !chosen) return;
    const r = selection.range;
    if (!inDoc(r) || r.toString() !== selection.value) { closeAsk(); toast('选区已变化，请重新划选'); return; }
    dismissCandidate();
    const frozen = r.cloneRange();
    const paragraph = paragraphOf(frozen);
    const value = r.toString();
    const prompt = promptFor(value, paragraph);
    $('#wt-task').disabled = true; $('#wt-send').disabled = true;
    closeAsk();
    if (window.CSS?.highlights) CSS.highlights.set('mw-sel', new Highlight(frozen));
    doc().closest('.col-main')?.classList.add('is-working');


    const box = mk('div', null, 'wt-cand');
    box.contentEditable = 'false';
    const head = mk('div', null, 'wt-cand-head');
    head.append(mk('span', '改写候选', 'wt-cand-kicker'), mk('span', chosen.name + ' · ' + level, 'wt-cand-who'), mk('span', '生成中…', 'wt-cand-state'));
    const body = mk('p', null, 'wt-cand-body is-streaming');
    const bodyWrap = mk('span', null, '');
    body.append(bodyWrap);
    const meta = mk('div', '原文 ' + value.length + ' 字', 'wt-cand-meta');
    const act = mk('div', null, 'wt-cand-act');
    const stop = mk('button', '停止', 'wt-btn'); stop.type = 'button';
    const retry = mk('button', '换个说法', 'wt-btn'); retry.type = 'button'; retry.disabled = true; retry.hidden = true;
    const keep = mk('button', '保留原文', 'wt-btn ghost'); keep.type = 'button';
    const applyBtn = mk('button', '用候选替换', 'wt-btn primary'); applyBtn.type = 'button'; applyBtn.disabled = true;
    act.append(stop, retry, mk('span', '', 'spacer'), keep, applyBtn);
    box.append(head, body, meta, act);
    let anchor = frozen.endContainer === doc() ? doc().childNodes[frozen.endOffset - 1] || doc() : frozen.endContainer;
    while (anchor.parentNode && anchor.parentNode !== doc() && anchor !== doc()) anchor = anchor.parentNode;
    if (anchor.parentNode === doc()) anchor.after(box);
    else doc().append(box);

    const task = job = { box, body, bodyWrap, state: head.querySelector('.wt-cand-state'), meta, applyBtn, retry, stop, value, range: frozen, key: chapterKey(), out: '', finished: false };
    stop.onclick = () => { abortJob(); toast('已停止，原文未改'); };
    keep.onclick = () => { dismissCandidate(); toast('已保留原文'); };
    retry.onclick = () => { selection = { range: frozen.cloneRange(), value }; startJob(); };
    applyBtn.onclick = () => applyCandidate();
    paintCandBody();

    ai = api.ai.stream({ kind: 'rewrite', model: chosen.id, profileId: chosen.profileId, prompt });
    ai.on((ev) => {
      if (job !== task) return;
      if (ev.type === 'delta') {
        job.out += ev.text || '';
        if (!inDoc(frozen) || frozen.toString() !== value) { abortJob(); toast('选区已改变，已停止生成；原文未改'); return; }
        paintCandBody(true);
      } else if (ev.type === 'done') {
        finishJob();
      } else if (ev.type === 'error') {
        failJob(ev.error || '生成失败');
      }
    });
  }
  function paintCandBody(streaming = false) {
    if (!job) return;
    const out = job.out.replace(/\r/g, '');
    job.bodyWrap.textContent = out;
    job.body.classList.toggle('is-streaming', streaming);
    const delta = out.length - job.value.length;
    job.meta.textContent = '原文 ' + job.value.length + ' 字 → 候选 ' + out.length + ' 字（' + (delta > 0 ? '+' : '') + delta + '）' + (useContext ? ' · 已带相邻段落' : ' · 仅选区');
    if (streaming) {
      const caret = mk('i', '', 'wt-caret');
      job.bodyWrap.append(caret);
    }
  }
  function finishJob() {
    if (!job) return;
    job.finished = true;
    ai = null;
    job.body.classList.remove('is-streaming');
    job.state.textContent = '原文未改';
    job.state.classList.add('is-done');
    job.stop.hidden = true;
    job.retry.hidden = false; job.retry.disabled = false;
    job.applyBtn.disabled = !job.out.trim();
    if (!job.out.trim()) { job.state.textContent = '模型没有返回内容'; job.applyBtn.disabled = true; job.retry.hidden = false; job.retry.disabled = false; }
    doc().closest('.col-main')?.classList.remove('is-working');
    $('#wt-task').disabled = false;
    selection = null;
  }
  function failJob(message) {
    if (!job) return;
    ai = null;
    job.body.classList.remove('is-streaming');
    job.state.textContent = '生成失败';
    job.state.classList.add('is-error');
    job.meta.textContent = String(message || '未知错误').slice(0, 200);
    job.stop.hidden = true;
    job.retry.hidden = false; job.retry.disabled = false;
    doc().closest('.col-main')?.classList.remove('is-working');
    $('#wt-task').disabled = false;
    selection = null;
  }
  function abortJob() {
    if (ai) { try { ai.abort(); } catch {} ai = null; }
    if (!job) return;
    job.body.classList.remove('is-streaming');
    job.stop.hidden = true;
    job.state.textContent = '已停止';
    job.applyBtn.disabled = true;
    job.retry.hidden = false; job.retry.disabled = false;
    doc().closest('.col-main')?.classList.remove('is-working');
    $('#wt-task').disabled = false;
    clearSelection();
  }
  function dismissCandidate() {
    abortJob();
    job?.box.remove(); job = null;
    clearSelection();
  }
  function paragraphOf(range) {
    let n = range.startContainer;
    const d = doc();
    while (n && n !== d && !(n.nodeType === 1 && (n.tagName === 'P' || n.tagName === 'DIV'))) n = n.parentNode;
    return n && n !== d ? n : null;
  }
  function applyCandidate() {
    if (!job || !job.finished || !job.out.trim()) return;
    if (!canEdit()) { toast('这一章当前不能编辑'); return; }
    const { range, key, value, out } = job;
    if (key !== chapterKey() || !inDoc(range) || range.toString() !== value) { dismissCandidate(); toast('选区已变化，未替换'); return; }
    dismissCandidate();
    rememberUndo();
    range.deleteContents();
    range.insertNode(document.createTextNode(out.trim()));
    undo.after = manuscript();
    window.MW_WRITING_TOOLS_AFTER_EDIT?.();
    schedulePaint();
    toast('已替换为候选，可点底部「撤销上次修改」');
  }

  /* ---------------- 灵感会 ---------------- */
  const roundBooks = new WeakMap();
  const answerKey = a => a.profileId ? JSON.stringify([a.profileId, a.model]) : a.model;
  const roundNow = () => new Date().toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  async function saveRound(round) {
    try { await api.writing.saveRound(roundBooks.get(round), round); }
    catch (e) { toast('保存灵感轮次失败：' + (e?.message || e)); }
  }

  function renderRounds() {
    const select = $('#wt-round-select');
    if (!select) return;
    select.replaceChildren();
    for (const r of rounds) { const o = document.createElement('option'); o.value = r.id; o.textContent = r.question.length > 30 ? r.question.slice(0, 30) + '…' : r.question; select.append(o); }
    const fresh = document.createElement('option'); fresh.value = 'new'; fresh.textContent = '＋ 新的一轮'; select.append(fresh);
    select.value = roundId ?? 'new';
    select.onchange = () => { if (select.value === 'new') { roundId = null; chatFor = null; drafting = ''; } else { roundId = select.value; chatFor = null; } renderRounds(); };
    const host = $('#wt-round-body'), askHost = $('#wt-brain-ask');
    host.replaceChildren(); askHost.replaceChildren();
    currentStrip = null;
    const round = rounds.find(r => r.id === roundId);
    $('#wt-round-meta').textContent = round ? round.time + ' · ' + round.answers.length + ' 个模型' + (chatFor ? ' · 单模型续聊' : '') : '';
    if (!round) { makeDraft(askHost); syncSlide(); return; }
    host.append(mk('p', round.question, 'wt-round-q'));
    if (chatFor) {
      const back = mk('div', '', 'wt-row'); back.style.marginBottom = '8px';
      const b = mk('button', '← 回到这一轮的其它回答', 'wt-link'); b.type = 'button';
      b.onclick = () => { chatFor = null; renderRounds(); };
      back.append(b); host.append(back);
      const answer = round.answers.find(a => answerKey(a) === chatFor);
      host.append(mk('div', answer?.text || '', 'wt-chat-quoted'));
      for (const turn of round.chats?.[chatFor] || []) {
        host.append(mk('div', '你：' + turn.question, 'wt-chat-me'), mk('div', turn.answer || '', 'wt-chat-ai'));
      }
      makeFollowUp(askHost, round, chatFor);
      syncSlide();
      return;
    }
    const strip = mk('div', '', 'wt-strip');
    strip.setAttribute('role', 'list');
    strip.addEventListener('scroll', () => { clearTimeout(strip.tick); strip.tick = setTimeout(syncSlide, 90); }, { passive: true });
    round.answers.forEach((a, index) => {
      const card = mk('div', null, a.complete ? 'wt-ans' : 'wt-ans is-pending');
      card.setAttribute('role', 'listitem');
      const top = mk('div', '', 'wt-ans-top');
      top.append(mk('span', '第 ' + (index + 1) + ' 条', 'wt-ans-index'), mk('span', a.label || a.model, 'wt-ans-model'), mk('span', a.model !== a.label ? a.model : '', 'wt-ans-title'));
      if (a.complete) {
        const star = mk('button', a.star ? '★' : '☆', 'wt-ans-star');
        star.type = 'button'; star.title = '收藏这一条'; star.setAttribute('aria-pressed', String(!!a.star));
        star.onclick = () => { a.star = !a.star; star.textContent = a.star ? '★' : '☆'; star.setAttribute('aria-pressed', String(a.star)); void saveRound(round); };
        top.append(star);
      }
      card.append(top);
      card.append(mk('div', a.text || (a.complete ? '模型没有返回内容' : running.has(round.id) ? '等待回复…' : '这一条回复中断了，可以复用问题重发。'), 'wt-ans-body'));
      if (a.complete) {
        const act = mk('div', '', 'wt-ans-act');
        const cont = mk('button', '用此模型继续', 'wt-link'); cont.type = 'button';
        cont.onclick = () => { chatFor = answerKey(a); renderRounds(); $('#wt-followup')?.focus(); };
        const copy = mk('button', '复制', 'wt-link'); copy.type = 'button';
        copy.onclick = async () => { try { await navigator.clipboard.writeText(a.text); toast('已复制'); } catch { toast('无法访问剪贴板'); } };
        act.append(cont, copy);
        card.append(act);
      }
      const wrap = mk('div', '', 'wt-ans-wrap');
      wrap.dataset.index = String(index);
      wrap.append(card);
      strip.append(wrap);
    });
    host.append(strip);
    currentStrip = strip;
    syncSlide();
    const bar = mk('div', '', 'wt-row'); bar.style.margin = '4px 0 10px';
    const reuse = mk('button', '复用问题，再发一轮', 'wt-link'); reuse.type = 'button';
    reuse.onclick = () => { roundId = null; drafting = round.question; renderRounds(); $('#wt-question')?.focus(); };
    bar.append(reuse); host.append(bar);
    makeDraft(askHost, true);
  }
  function makeDraft(host, inline = false) {
    const wrap = mk('div', '', 'wt-draft');
    wrap.append(mk('div', inline ? '再次发起一轮 · 与原轮次互不覆盖' : '一轮内多个模型各自回答，互不看答案', 'wt-note'));
    const pick = mk('div', '', 'wt-pick');
    const list = models();
    if (!list.length) pick.append(mk('span', '还没有可用模型，请先在设置里添加。', 'wt-note'));
    for (const m of list) {
      const label = mk('label', '', 'wt-pick-item');
      const c = document.createElement('input');
      c.type = 'checkbox'; c.checked = pick.querySelectorAll('input').length < 6; c.dataset.model = m.key;
      label.append(c, document.createTextNode(m.name));
      pick.append(label);
    }
    const row = mk('div', '', 'wt-ask-row');
    const field = document.createElement('textarea');
    field.id = 'wt-question'; field.rows = 2; field.maxLength = 2000; field.value = drafting; field.placeholder = '这一轮想讨论什么？可选 2 至 6 个模型';
    field.oninput = () => { drafting = field.value; };
    const send = mk('button', '', 'wt-send');
    send.type = 'button'; send.title = '发起一轮'; send.setAttribute('aria-label', '发起一轮');
    send.innerHTML = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M7 11.4V2.6M3.4 6.2 7 2.6l3.6 3.6"/></svg>';
    const err = mk('div', '', 'wt-note is-error');
    err.setAttribute('role', 'alert');
    const submit = async () => {
      const q = field.value.trim();
      const selected = new Set([...pick.querySelectorAll('input:checked')].map(i => i.dataset.model));
      const chosen = list.filter(m => selected.has(m.key));
      if (!q || chosen.length < 2 || chosen.length > 6) { err.textContent = '请填写问题，并选择 2 至 6 个模型。'; return; }
      const round = { id: 'rd-' + crypto.randomUUID(), time: roundNow(), question: q, answers: chosen.map(m => ({ model: m.id, profileId: m.profileId, label: m.name, text: '', complete: false, star: false })), chats: {} };
      roundBooks.set(round, window.MW_CURRENT_BOOK_ID);
      rounds.unshift(round); roundId = round.id; chatFor = null; drafting = '';
      running.add(round.id);
      renderRounds();
      await saveRound(round);
      round.answers.forEach((a, i) => runAnswer(round, a, i));
    };
    send.onclick = submit;
    field.onkeydown = e => { if (e.isComposing) return; if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); } };
    row.append(field, send);
    wrap.append(pick, row, err);
    host.append(wrap);
  }
  function runAnswer(round, answer, index) {
    const handle = api.ai.stream({ kind: 'brainstorm', model: answer.model, profileId: answer.profileId, prompt: '[独立作答]\n' + round.question });
    handle.on(ev => {
      const visible = roundBooks.get(round) === window.MW_CURRENT_BOOK_ID && roundId === round.id && !chatFor;
      if (ev.type === 'delta') {
        answer.text += ev.text || '';
        const body = visible && currentStrip?.children[index]?.querySelector('.wt-ans-body');
        if (body) body.textContent = answer.text;
      } else if (ev.type === 'done' || ev.type === 'error') {
        answer.complete = true;
        if (ev.type === 'error') answer.text += (answer.text ? '\n' : '') + '（失败：' + ev.error + '）';
        if (round.answers.every(a => a.complete)) running.delete(round.id);
        void saveRound(round);
        if (visible) {
          const left = currentStrip?.scrollLeft || 0;
          renderRounds();
          if (currentStrip) currentStrip.scrollLeft = left;
          syncSlide();
        }
      }
    });
  }
  function makeFollowUp(host, round, who) {
    const row = mk('div', '', 'wt-ask-row');
    const field = document.createElement('textarea');
    field.id = 'wt-followup'; field.rows = 2; field.maxLength = 2000; field.placeholder = '沿这条回答追问…';
    const send = mk('button', '', 'wt-send');
    send.type = 'button'; send.setAttribute('aria-label', '发送追问');
    send.innerHTML = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M7 11.4V2.6M3.4 6.2 7 2.6l3.6 3.6"/></svg>';
    send.onclick = () => {
      const q = field.value.trim(); if (!q) return;
      const answer = round.answers.find(a => answerKey(a) === who);
      if (!answer) return;
      const turns = Object.hasOwn(round.chats, who) ? round.chats[who] : (round.chats[who] = []);
      const turn = { question: q, answer: '' };
      turns.push(turn);
      renderRounds();
      const handle = api.ai.stream({ kind: 'followup', model: answer.model, profileId: answer.profileId, prompt: '[单模型续聊]\n原始问题：' + round.question + '\n所选回答：\n' + (answer.text || '') + '\n我的追问：' + q });
      handle.on(ev => {
        const visible = roundBooks.get(round) === window.MW_CURRENT_BOOK_ID && roundId === round.id && chatFor === who;
        if (ev.type === 'delta') turn.answer += ev.text || '';
        if (ev.type === 'error') turn.answer += (turn.answer ? '\n' : '') + '（失败：' + ev.error + '）';
        if (ev.type === 'done' || ev.type === 'error') void saveRound(round);
        const output = visible && $$('#wt-round-body .wt-chat-ai')[turns.indexOf(turn)];
        if (output) output.textContent = turn.answer;
      });
    };
    row.append(field, send);
    host.append(mk('div', '只带原问题和这一条回答，不混入其它几条', 'wt-note'), row);
  }
  /* 轮播：窄栏一条一条，宽栏两列 */
  const answerCount = () => (currentStrip ? currentStrip.children.length : 0);
  const perView = () => (currentStrip && getComputedStyle(currentStrip).gridAutoFlow === 'row' ? 2 : 1);
  function syncSlide() {
    const n = answerCount();
    const pos = $('#wt-ans-pos');
    if (!pos) return;
    $('#wt-ans-nav').hidden = !n;
    if (!n) { pos.textContent = '—'; $('#wt-ans-dots').replaceChildren(); return; }
    const scrollable = perView() === 1 && n > 1;
    if (scrollable) {
      const w = currentStrip.children[0]?.offsetWidth || 1;
      currentSlide = Math.max(0, Math.min(n - 1, Math.round(currentStrip.scrollLeft / (w + 8))));
    } else currentSlide = 0;
    pos.textContent = scrollable ? (currentSlide + 1) + ' / ' + n : '全部 ' + n + ' 条';
    const dots = $('#wt-ans-dots');
    dots.replaceChildren(...(scrollable ? Array.from({ length: n }, (_, i) => mk('i', '', 'wt-dot' + (i === currentSlide ? ' is-on' : ''))) : []));
    $('#wt-ans-prev').disabled = !scrollable || currentSlide === 0;
    $('#wt-ans-next').disabled = !scrollable || currentSlide === n - 1;
    $('#wt-ans-hint').textContent = scrollable ? '左右切换' : '两列并排';
  }
  function slideTo(index) {
    if (!currentStrip) return;
    const target = currentStrip.children[Math.max(0, Math.min(index, answerCount() - 1))];
    if (!target) return;
    if (perView() > 1) { syncSlide(); return; }
    const i = Number(target.dataset.index);
    currentStrip.scrollTo({ left: i * (target.offsetWidth + 8), behavior: 'smooth' });
  }

  function mountBrain() {
    $('#wt-ans-prev')?.addEventListener('click', () => slideTo(Math.max(0, currentSlide - 1)));
    $('#wt-ans-next')?.addEventListener('click', () => slideTo(Math.min(answerCount() - 1, currentSlide + 1)));
    const pane = $('#panel-ai');
    if (pane && window.ResizeObserver) new ResizeObserver(() => syncSlide()).observe(pane);
  }

  /* ---------------- 面板装载 / 刷新 ---------------- */
  function mount() {
    mountRulesDialog();
    mountBrain();
    $('#punct-cancel')?.addEventListener('click', () => $('#punct-dialog')?.close());
    $('#punct-apply')?.addEventListener('click', applyPunct);
    $('#wt-ask-model')?.addEventListener('click', e => { e.stopPropagation(); const pop = $('#wt-model-pop'); const open = pop.hidden; closeMenus(); pop.hidden = !open; e.currentTarget.setAttribute('aria-expanded', String(open)); });
    $('#wt-ask-level')?.addEventListener('click', e => { e.stopPropagation(); const pop = $('#wt-level-pop'); const open = pop.hidden; closeMenus(); pop.hidden = !open; e.currentTarget.setAttribute('aria-expanded', String(open)); });
    $('#wt-ask-close')?.addEventListener('click', () => { closeAsk(); toast('已关闭要求框，原文未改'); });
    $('#wt-send')?.addEventListener('click', startJob);
    $('#wt-task')?.addEventListener('input', () => { $('#wt-send').disabled = !$('#wt-task').value.trim(); });
    $('#wt-task')?.addEventListener('keydown', e => { if (e.isComposing || e.keyCode === 229) return; if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); startJob(); } else if (e.key === 'Escape') closeAsk(); });
    for (const b of $$('#wt-ask [data-preset]')) b.addEventListener('click', () => { const f = $('#wt-task'); if (f.disabled) return; f.value = [f.value.trim(), b.dataset.preset].filter(Boolean).join('\n'); f.focus(); $('#wt-send').disabled = !f.value.trim(); });
    $('#wt-ask-context')?.addEventListener('click', e => { useContext = !useContext; e.currentTarget.classList.toggle('is-off', !useContext); e.currentTarget.setAttribute('aria-pressed', String(useContext)); });
    $('#tool-undo')?.addEventListener('click', undoLast);
    const d = doc();
    if (d) {
      new MutationObserver(() => {
        if (job && !d.contains(job.box)) dismissCandidate();
        if (selection && !inDoc(selection.range)) closeAsk();
        clearUndoIfOtherChapter(); schedulePaint();
      }).observe(d, { childList: true, characterData: true, subtree: true });
      d.addEventListener('input', schedulePaint);
    }
    // 换书、AI 改稿、工具改稿都走 DOM 变化：撤消作用域与高亮自动跟上
    for (const id of ['btn-rules', 'btn-punct', 'btn-brain']) {
      const el = $('#' + id);
      if (!el) continue;
      el.dataset.bound = '1';
      if (id === 'btn-rules') el.addEventListener('click', openRules);
      if (id === 'btn-punct') el.addEventListener('click', openPunct);
      if (id === 'btn-brain') el.addEventListener('click', () => setBrainMode(!brainOpen));
    }
  }
  function setBrainMode(on) {
    brainOpen = on;
    if (on) window.MW_OPEN_AI?.();
    window.MW_AI?.setMode?.(on);
    $('#btn-brain')?.classList.toggle('is-on', on);
    if (on) renderRounds();

    schedulePaint();
  }
  async function onBookOpen() {
    const bookId = window.MW_CURRENT_BOOK_ID;
    rounds = []; roundId = null; chatFor = null; drafting = '';
    renderRounds();
    try {
      const { items } = await api.writing.listRounds(bookId);
      if (bookId !== window.MW_CURRENT_BOOK_ID) return;
      rounds = [...rounds, ...(items || []).filter(item => !rounds.some(r => r.id === item.id)).map(item => { roundBooks.set(item, bookId); return item; })];
      if (!roundId && !drafting) renderRounds();
    } catch (e) { if (bookId === window.MW_CURRENT_BOOK_ID) toast('读取灵感轮次失败'); }
  }
  function onChapterLoad() {
    dismissCandidate(); closeAsk(); undo = null;
    if ($('#tool-undo')) $('#tool-undo').hidden = true;
    schedulePaint();
  }
  function onSettings(settings) { applyRulesFromSettings(settings); paintModels(); paintLevels(); }

  window.MW_WRITING_TOOLS = {
    mount, onSettings, onBookOpen, onChapterLoad, openRules, openPunct, setBrainMode, undoLast,
    paintRules: schedulePaint,
    get undoAvailable() { return Boolean(undo); },
  };

})();
