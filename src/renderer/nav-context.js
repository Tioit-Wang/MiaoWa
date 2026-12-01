/* Sidebar popups. Only app.js knows about the current book and editor. */
(() => {
  const shapes = {
    volume: '<path d="M3 7V5a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v2M3 9h18l-2 11H4L2 9z"/>',
    chapter: '<path d="M5 3h9l5 5v13H5zM14 3v6h5M8.5 13h7M8.5 17h5"/>',
    role: '<circle cx="12" cy="7.5" r="3.5"/><path d="M4.5 20v-1.6c0-3.5 3.4-5.9 7.5-5.9s7.5 2.4 7.5 5.9V20z"/>',
    lore: '<path d="M5 3.5h14v17H6.5A2.5 2.5 0 0 1 4 18V6a2.5 2.5 0 0 1 2.5-2.5M4 18a2 2 0 0 1 2-2h13M10 3.5v7l2-1.7 2 1.7v-7"/>',
    add: '<path d="M12 5v14M5 12h14"/>',
    addVolume: '<path d="M3 19V5h6l2 2h10v12zM12 10v6M9 13h6"/>',
    addChapter: '<path d="M5 3h9l5 5v13H5zM14 3v5h5M12 11v7M8.5 14.5h7"/>',
    edit: '<path d="m4 15 11.3-11.3a2 2 0 0 1 2.8 0l2.2 2.2a2 2 0 0 1 0 2.8L9 20l-6 1zM13.5 5.5l5 5"/>',
    history: '<path d="M3 4v5h5M3.6 9a8.6 8.6 0 1 1 .4 7M12 7v5l3.5 2"/>',
    reference: '<path d="M3 4h18v13H9l-6 4zM8 8.5v3h2v-3M14 8.5v3h2v-3"/>',
    state: '<path d="M4 5h10M4 11h6M4 17h5"/><circle cx="16.5" cy="15.5" r="4.5"/><path d="M16.5 13v2.8l1.8.9"/>',
    remove: '<path d="M3 6h18M9 6V3h6v3M5.5 6l1 15h11l1-15M10 10v7M14 10v7"/>',
  };
  function icon(key) {
    return '<svg class="nav-glyph" aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">' + shapes[key] + '</svg>';
  }

  function mount({root, describe, onError}) {
    let menu, trigger;
    function close(restore = false) {
      if (!menu) return;
      const origin = trigger;
      menu.remove(); menu = trigger = null;
      origin.removeAttribute('data-menu-open');
      origin.removeAttribute('aria-controls');
      origin.setAttribute('aria-expanded', 'false');
      if (restore && origin.isConnected) origin.focus({preventScroll:true});
    }
    function show(origin, coords) {
      const model = describe(origin);
      if (!model) return;
      close(); trigger = origin;
      menu = document.createElement('div'); menu.className = 'nav-context'; menu.id = 'nav-context-menu';
      menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', model.type + '：' + model.title);
      origin.setAttribute('aria-controls', menu.id); origin.setAttribute('aria-expanded', 'true'); origin.dataset.menuOpen = '';
      const head = document.createElement('div'); head.className = 'nav-context-heading'; head.setAttribute('aria-hidden', 'true');
      const badge = document.createElement('span'); badge.className = 'nav-context-badge'; badge.innerHTML = icon(model.icon);
      const text = document.createElement('div'), type = document.createElement('small'), name = document.createElement('strong');
      type.textContent = model.type; name.textContent = model.title; name.title = model.title; text.append(type, name); head.append(badge, text); menu.append(head);
      for (const item of model.items) {
        if (item.divider) { const line = document.createElement('div'); line.className = 'nav-context-divider'; line.setAttribute('role', 'separator'); menu.append(line); }
        const b = document.createElement('button'); b.type = 'button'; b.tabIndex = -1; b.setAttribute('role','menuitem');
        b.dataset.command = item.icon; b.innerHTML = icon(item.icon); b.append(document.createTextNode(item.label));
        if (item.danger) b.className = 'danger';
        if (item.reason) { b.disabled = true; b.title = item.reason; b.setAttribute('aria-label', item.label + '：' + item.reason); }
        b.onclick = async () => {
          close(true);
          try { await item.run(); } catch (error) { onError(error); }
          if (document.activeElement === document.body && root.getClientRects().length) (root.querySelector('.is-active') || root).focus({preventScroll:true});
        };
        menu.append(b);
      }
      document.body.append(menu);
      const rect = origin.getBoundingClientRect();
      const {width,height} = menu.getBoundingClientRect();
      const [x,y] = coords || [rect.left + 8, rect.bottom];
      menu.style.left = Math.max(8, Math.min(x, innerWidth - width - 8)) + 'px';
      menu.style.top = Math.max(8, Math.min(y, innerHeight - height - 8)) + 'px';
      const items = [...menu.querySelectorAll('button:not(:disabled)')];
      items[0]?.focus({preventScroll:true});
      menu.onkeydown = e => {
        if (e.key === 'Tab') { close(true); return; }
        if (!['ArrowDown','ArrowUp','Home','End','Escape','Enter',' ','ContextMenu','F10'].includes(e.key)) return;
        e.preventDefault(); e.stopPropagation();
        const i = items.indexOf(document.activeElement);
        if (e.key === 'Escape' || e.key === 'ContextMenu' || e.key === 'F10') return close(true);
        if (e.key === 'Enter' || e.key === ' ') return items[i]?.click();
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length-1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next].focus();
      };
      menu.oncontextmenu = e => e.preventDefault();
    }
    const selector = '[data-volume], .nav-row, .chap, .nav-tab, #nav';
    for (const area of [root, document.querySelector('#nav-tabs')].filter(Boolean)) {
      area.addEventListener('contextmenu', e => {
        const target = e.target.closest(selector);
        if (!target) return;
        e.preventDefault(); show(target, e.clientX || e.clientY ? [e.clientX,e.clientY] : null);
      });
      area.addEventListener('keydown', e => {
        const target = e.target.closest(selector);
        if (!target || !(e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) return;
        e.preventDefault(); e.stopPropagation(); show(target);
      });
    }
    root.addEventListener('click', e => { const volume = e.target.closest('[data-volume]'); if (volume) show(volume); });
    document.addEventListener('pointerdown', e => { if (menu && !menu.contains(e.target)) close(); }, true);
    document.addEventListener('focusin', e => { if (menu && !menu.contains(e.target)) close(); });
    document.addEventListener('scroll', e => { if (menu && !menu.contains(e.target)) close(true); }, true);
    window.addEventListener('resize', () => close(true)); window.addEventListener('blur', () => close());
    return {close};
  }

  // Electron does not implement window.prompt. Use a labelled, keyboard-modal form.
  function askName(title, value, validate) {
    return new Promise(resolve => {
      const d = document.createElement('dialog'); d.className = 'nav-name-dialog'; d.setAttribute('aria-labelledby','nav-name-heading');
      const form = document.createElement('form'); form.method = 'dialog';
      form.innerHTML = '<h2 id="nav-name-heading"></h2><label for="nav-name-value">名称</label><input id="nav-name-value" autocomplete="off" required aria-describedby="nav-name-error"><p role="status" id="nav-name-error"></p><footer><button type="button">取消</button><button type="submit">确定</button></footer>';
      form.querySelector('h2').textContent = title;
      const input = form.querySelector('input'); input.value = value;
      const error = form.querySelector('p');
      const finish = value => { d.close(); d.remove(); resolve(value); };
      input.oninput = () => { error.textContent = ''; input.removeAttribute('aria-invalid'); };
      form.onsubmit = e => {
        e.preventDefault(); const name = input.value.trim(); const problem = !name ? '名称不能为空。' : validate?.(name);
        if (problem) { error.textContent = problem; input.setAttribute('aria-invalid','true'); input.focus(); return; }
        finish(name);
      };
      form.querySelector('[type=button]').onclick = () => finish(null);
      d.addEventListener('keydown', e => e.stopPropagation());
      d.addEventListener('cancel', e => { e.preventDefault(); finish(null); });
      d.append(form); document.body.append(d); d.showModal(); input.focus(); input.select();
    });
  }
  window.MW_NAV_CONTEXT = {mount, icon, askName};
})();
