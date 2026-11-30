/* ============================================================
   妙蛙写作 · 首次引导
   三步：主题 → 语言 → 模型。每步复用设置面板的同一套控件，
   不重复实现一遍。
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

  const STEPS = [
    { id: 'theme', section: 'appearance', titleKey: 'onboarding.themeTitle', descKey: 'onboarding.themeDesc' },
    { id: 'language', section: 'language', titleKey: 'onboarding.languageTitle', descKey: 'onboarding.languageDesc' },
    { id: 'model', section: 'model', titleKey: 'onboarding.modelTitle', descKey: 'onboarding.modelDesc' },
  ];

  let backdrop = null;
  let step = 0;
  let working = null; // 草稿设置
  let opener = null;

  function settingsApi() {
    return window.MW_SETTINGS;
  }

  function render() {
    if (!backdrop) return;
    const s = STEPS[step];
    const total = STEPS.length;

    const progress = HQ('.ob-progress', backdrop);
    if (progress) progress.textContent = T('onboarding.progress', { current: step + 1, total });

    const h2 = HQ('.ob-head h2', backdrop);
    if (h2) h2.textContent = T(s.titleKey);
    const p = HQ('.ob-head p', backdrop);
    if (p) p.textContent = T(s.descKey);

    const dots = HQ('.ob-dots', backdrop);
    if (dots) dots.innerHTML = STEPS.map((_x, i) => '<i class="' + (i <= step ? 'on' : '') + '"></i>').join('');

    const body = HQ('.ob-body', backdrop);
    if (body) {
      body.innerHTML = '<div id="ob-pane"></div>' + (s.id === 'model' ? '<div class="ob-note">' + esc(T('onboarding.modelSkipHint')) + '</div>' : '');
      const pane = HQ('#ob-pane', body);
      const MWS = settingsApi();
      if (MWS && MWS.renderSection) {
        MWS.renderSection(s.section, pane, working, (next) => {
          working = next;
        });
      }
    }

    const back = HQ('[data-ob="back"]', backdrop);
    if (back) back.disabled = step === 0;
    const next = HQ('[data-ob="next"]', backdrop);
    if (next) next.textContent = step === total - 1 ? T('onboarding.finish') : T('onboarding.next');
    const skip = HQ('[data-ob="skip"]', backdrop);
    if (skip) skip.textContent = T('onboarding.skip');
  }

  async function show(force) {
    if (backdrop) return;
    if (!force && working) return;

    const MWS = settingsApi();
    let saved;
    try {
      saved = await api.settings.get();
    } catch {
      saved = MWS ? MWS.DEFAULTS : {};
    }
    if (!force && saved && saved.onboardingDone === true) {
      MWS?.setSaved?.(saved);
      return;
    }

    // 以设置面板已经整理过的快照为底：providers / activeModel 都在里面
    working = MWS && MWS.getSaved ? MWS.getSaved() : JSON.parse(JSON.stringify(MWS ? MWS.DEFAULTS : {}));
    Object.assign(working, saved || {});
    if (saved && saved.network) working.network = { ...working.network, ...saved.network };
    // 引导里不预填已存在的 apiKey 明文（本来也拿不到），只保留 apiKeySet 标志
    working.model = { ...(working.model || {}), apiKey: '' };
    if (Array.isArray(working.providers)) {
      working.providers = working.providers.map((p) => ({ ...p, apiKey: '' }));
    }

    step = 0;
    opener = document.activeElement;

    backdrop = document.createElement('div');
    backdrop.className = 'st-backdrop ob-backdrop';
    backdrop.setAttribute('role', 'presentation');
    backdrop.innerHTML =
      '<div class="ob-dialog" role="dialog" aria-modal="true" aria-labelledby="ob-title">' +
        '<div class="ob-head">' +
          '<span class="ob-progress"></span>' +
          '<h2 id="ob-title"></h2>' +
          '<p></p>' +
          '<div class="ob-dots"></div>' +
        '</div>' +
        '<div class="ob-body"></div>' +
        '<div class="ob-foot">' +
          '<button type="button" class="ob-skip" data-ob="skip"></button>' +
          '<button type="button" class="st-btn" data-ob="back">' + esc(T('onboarding.back')) + '</button>' +
          '<button type="button" class="st-btn primary" data-ob="next"></button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(backdrop);

    backdrop.addEventListener('click', (e) => {
      const act = e.target.closest('[data-ob]')?.getAttribute('data-ob');
      if (act === 'skip') return finish(true);
      if (act === 'back' && step > 0) {
        step -= 1;
        render();
      } else if (act === 'next') {
        if (step < STEPS.length - 1) {
          step += 1;
          render();
        } else {
          finish(false);
        }
      }
    });
    backdrop.addEventListener('mousedown', (e) => {
      if (e.target === backdrop) {
        /* 引导不建议点外部关闭，忽略 */
      }
    });
    document.addEventListener('keydown', onKeydown, true);

    render();
    setTimeout(() => HQ('.ob-body button, .ob-body input', backdrop)?.focus(), 40);
  }

  function onKeydown(e) {
    if (!backdrop) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish(true);
    }
  }

  function closeDialog() {
    if (backdrop) {
      backdrop.remove();
      backdrop = null;
    }
  }

  async function finish(skipped) {
    document.removeEventListener('keydown', onKeydown, true);
    const net = working.network || {};
    const memset = window.MW_MODEL_PROFILES;
    const built = memset
      ? memset.buildModelPayload(working)
      : { providers: working.providers || [], activeModel: working.activeModel || null, model: working.model || {} };
    const payload = {
      onboardingDone: true,
      theme: working.theme,
      accent: working.accent,
      fontSize: working.fontSize,
      lineHeight: working.lineHeight,
      locale: working.locale,
      providers: built.providers,
      activeModel: built.activeModel,
      model: built.model,
      network: { mode: net.mode, proxyUrl: net.proxyUrl },
    };
    // 扩展配置原样带上（结构由主进程再校验一遍）
    if (Array.isArray(working.skills)) payload.skills = working.skills;
    if (working.mcpServers && typeof working.mcpServers === 'object') payload.mcpServers = working.mcpServers;

    const fail = (err) => {
      // 保存失败要让人看见：弹窗留着，把原因写在底部提示里
      const msg = '引导设置保存失败：' + (err?.message || err);
      const note = backdrop ? HQ('.ob-note', backdrop) : null;
      if (note) {
        note.textContent = msg;
        note.classList.add('is-error');
      } else {
        window.MW_TOAST?.(msg);
      }
      console.error('[onboarding]', err);
      // 仍然允许用户关掉弹窗，别把人困住
      document.addEventListener('keydown', onKeydown, true);
    };

    try {
      const saved = await api.settings.set(payload);
      const MWS = settingsApi();
      MWS?.setSaved?.(saved);
      MWS?.apply?.(saved);
      window.MW_APPLY_SETTINGS?.(saved);
      if (skipped) window.MW_TOAST?.('已跳过引导，随时可在设置里调整');
    } catch (err) {
      fail(err);
      return;
    }

    closeDialog();

    if (opener && opener.focus) {
      try {
        opener.focus();
      } catch {
        /* ignore */
      }
    }
    opener = null;
  }

  window.MW_ONBOARDING = {
    show: () => show(true),
    maybeShow: () => show(false),
  };
})();
