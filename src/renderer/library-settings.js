/* Per-dialog book preferences and explicit ZIP transfer actions. */
(() => {
  const t = (k,v) => window.MW_I18N.t('settings.' + k, v);
  const api = window.miaowa;
  function openBook(book) {
    let config, loading, enabled = new Set(), dirty = false;
    async function bind(pane) {
      const list = pane.querySelector('[data-book-skills]');
      if (!list || !book) return;
      try {
        if (!config || !dirty) {
          loading ||= api.projectSkills.list(book.id).then(c => {
            config = c; enabled = new Set(c.skills.filter(s => s.enabled).map(s => s.name));
          }).finally(() => { loading = null; });
          await loading;
        }
        if (!list.isConnected) return;
        list.replaceChildren();
        const count = document.createElement('p'); count.className='cap-note';
        const updateCount = () => { count.textContent=t('capabilities.bookCount',{count:enabled.size,total:config.skills.length}); };
        const items=document.createElement('div'); items.className='cap-list'; updateCount(); list.append(count,items);
        for (const skill of config.skills) {
          const label = document.createElement('label'), input = document.createElement('input');
          const body = document.createElement('span'), name = document.createElement('strong'), desc = document.createElement('small');
          label.className = 'cap-item cap-book-row'; body.className='cap-copy'; input.type = 'checkbox'; input.setAttribute('role','switch'); input.checked = enabled.has(skill.name); input.dataset.skill = skill.name;
          input.onchange = () => { if (input.checked) enabled.add(skill.name); else enabled.delete(skill.name); dirty = true; updateCount(); };
          name.textContent = skill.name; desc.textContent = skill.description;
          if (skill.disableModelInvocation) { const tag=document.createElement('i');tag.className='cap-badge';tag.textContent=t('capabilities.manualOnly'); name.append(' ',tag); }
          const toggle=document.createElement('span');toggle.className='st-switch';toggle.append(input,document.createElement('span'));
          body.append(name, desc); label.append(body,toggle); items.append(label);
        }
        if (!config.skills.length) list.textContent = t('book.empty');
      } catch (err) { list.textContent = err.message; }
    }
    async function save() {
      if (!dirty) return;
      if (book.id !== window.MW_BOOK_SETTINGS_CONTEXT?.()?.id) throw Error(t('book.changed'));
      await api.projectSkills.set(book.id, [...enabled]); dirty = false;
      window.MW_AI?.projectChanged?.(book.id);
    }
    return {book, bind, save, get dirty() {return dirty;}};
  }
  const dailyGoalSelector = '[data-book-daily-goal]';
  const dailyGoalViews = new WeakMap();
  window.addEventListener('mw:localechange', () => {
    for (const panel of document.querySelectorAll(dailyGoalSelector)) dailyGoalViews.get(panel)?.();
  });

  function bindDailyGoal(container, book) {
    const panel = container.matches(dailyGoalSelector) ? container : container.querySelector(dailyGoalSelector);
    if (!panel || !book) return;
    const label = document.createElement('label'), row = document.createElement('div');
    const input = document.createElement('input'), save = document.createElement('button');
    const title = document.createElement('span'), status = document.createElement('p');
    label.className = 'st-svc-field';
    row.className = 'st-input-row';
    input.className = 'st-input';
    input.type = 'text';
    input.inputMode = 'numeric';
    input.value = String(book.dailyWordGoal ?? 0);
    label.append(title, input);
    save.type = 'button'; save.className = 'st-btn';
    status.className = 'cap-note'; status.setAttribute('role', 'status');
    row.append(label, save);
    panel.replaceChildren(row, status);

    let statusKey, statusVars;
    const renderStatus = () => { status.textContent = statusKey ? t('dailyGoal.' + statusKey, statusVars) : ''; };
    const renderLabels = () => {
      title.textContent = t('dailyGoal.label');
      save.textContent = t('dailyGoal.save');
      renderStatus();
    };
    const setStatus = (key, vars) => { statusKey = key; statusVars = vars; renderStatus(); };
    dailyGoalViews.set(panel, renderLabels);
    renderLabels();

    input.oninput = () => { setStatus(); input.removeAttribute('aria-invalid'); };
    input.onkeydown = event => {
      if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); save.click(); }
    };
    save.onclick = async () => {
      const value = input.value.trim(), goal = Number(value);
      if (!/^\d+$/.test(value) || !Number.isInteger(goal) || goal > 1_000_000) {
        setStatus('invalid');
        input.setAttribute('aria-invalid', 'true'); input.focus(); return;
      }
      input.disabled = save.disabled = true;
      setStatus('saving');
      try {
        // Studio owns the latest book/revision and refreshes after persistence;
        // the settings dialog's book snapshot may already be stale.
        if (await window.MW_SET_DAILY_GOAL(book.id, goal) === false) throw Error(t('book.changed'));
        if (!row.isConnected) return;
        input.value = String(goal);
        setStatus('saved');
      } catch (err) {
        setStatus('failed', {error: err?.message || String(err)});
      } finally {
        input.disabled = save.disabled = false;
      }
    };
  }
  function transferHtml() {
    return '<h3 class="st-section-title">' + t('nav.data') + '</h3>' +
      '<p class="st-section-desc">' + t('data.desc') + '</p>' +
      '<h4>' + t('data.export') + '</h4><p class="st-help">' + t('data.warning') + '</p>' +
      '<label class="book-skill-row"><input type="checkbox" data-with-settings><span>' + t('data.include') + '</span></label>' +
      '<button type="button" class="st-btn" data-zip="export">' + t('data.export') + '</button>' +
      '<h4>' + t('data.import') + '</h4><p class="st-help">' + t('data.clean') + '</p>' +
      '<button type="button" class="st-btn" data-zip="import">' + t('data.import') + '</button><p role="status" data-zip-status></p>';
  }
  function bindTransfer(pane, {before, imported, lock}) {
    const status = pane.querySelector('[data-zip-status]');
    for (const button of pane.querySelectorAll('[data-zip]')) button.onclick = async () => {
      const importing = button.dataset.zip === 'import';
      const includeSettings = pane.querySelector('[data-with-settings]').checked;
      lock(true); status.textContent = t('data.working');
      try {
        if (await before(importing) === false) { status.textContent = t('data.canceled'); return; }
        const r = importing ? await api.backup.importZip() : await api.backup.exportZip({includeSettings});
        if (r.canceled) { status.textContent = t('data.canceled'); return; }
        if (!r.ok) throw Error(r.error);
        const message = t(importing ? 'data.imported' : 'data.exported', {count:r.bookCount});
        status.textContent = message;
        if (importing) await imported(r);
        window.MW_TOAST?.(message);
      } catch (err) { status.textContent = err.message; } finally { lock(false); }
    };
  }
  window.MW_LIBRARY_SETTINGS = {openBook, transferHtml, bindTransfer, bindDailyGoal};
})();
