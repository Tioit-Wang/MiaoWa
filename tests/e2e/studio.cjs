const assert = require('node:assert/strict');
const {
  A, B, order, oldTitle, seed, disk, settings, row, byId, chapterIds, open, back, mode,
  active, checkRows, layout, watch, observe, point, wheelTo, noWrite, reordered,
} = require('./studio-helpers.cjs');
const { withDrag, nativeCase } = require('./studio-drag.cjs');
const switcher = '#st-pane input[data-show-chapter-numbers]';
const selectSwitch = h => h.eval(s => document.querySelector(s)?.checked, switcher);
const closeSettings = async h => {
  await h.click('.st-dialog [data-act="cancel"]');
  await h.until('关闭正式设置', () => h.eval(() => !document.querySelector('.st-dialog')));
};
async function waitSettings(h) {
  await h.until('正式设置窗口可用', () => h.eval(s => {
    const el = document.querySelector(s);
    return !!el && !el.closest('.st-dialog').inert;
  }, switcher));
}
async function showSettings(h) { await h.click('#btn-settings'); await waitSettings(h); }
async function setNumbering(h, on) {
  assert.equal(await selectSwitch(h), !on, 'switch starts in opposite state');
  await h.click(switcher);
  // The root flag and production visuals must flip while the dialog is still open.
  const view = await h.eval(s => ({ open: !!document.querySelector('.st-dialog'),
    on: document.documentElement.hasAttribute('data-show-chapter-numbers'), checkbox: document.querySelector(s)?.checked,
  }), switcher);
  assert.deepEqual(view, { open: true, on, checkbox: on });
  await h.until('未关闭设置时已落盘：' + on, async () => (await settings(h)).json.showChapterNumbers === on);
  assert.ok(await h.eval(() => !!document.querySelector('.st-dialog')));
  assert.equal(await selectSwitch(h), on);
}
async function cursor(h) {
  return h.eval(() => {
    const s = getSelection(), p = document.querySelector('#doc p');
    return { anchor: p.contains(s.anchorNode), focus: p.contains(s.focusNode),
      anchorOffset: s.anchorOffset, focusOffset: s.focusOffset, text: s.toString() };
  });
}

async function activateButton(h) {
  const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
  const carriageReturn = String.fromCharCode(13);
  await h.cdp('Input.dispatchKeyEvent', { ...key, type: 'keyDown', text: carriageReturn, unmodifiedText: carriageReturn });
  await h.cdp('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
}

async function catalogShortcut(h) {
  const key = { key: String.fromCharCode(92), code: 'Backslash', windowsVirtualKeyCode: 220, modifiers: 2 };
  await h.cdp('Input.dispatchKeyEvent', { ...key, type: 'rawKeyDown' });
  await h.cdp('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
}

async function focusNumberingWithoutChange(h) {
  const target = await point(h, switcher);
  const elsewhere = await point(h, '.st-section-title');
  assert.ok(target && elsewhere, '设置焦点对照的起点和落点必须可见');
  const send = (type, pos, buttons) => h.cdp('Input.dispatchMouseEvent', {
    type, ...pos, buttons, ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }),
  });
  await send('mouseMoved', target, 0);
  await send('mousePressed', target, 1);
  try { await send('mouseMoved', elsewhere, 1); }
  finally { await send('mouseReleased', elsewhere, 0); }
  assert.equal(await selectSwitch(h), false, '焦点对照不能改变开关值');
}
async function selectBodyPrefix(h) {
  await h.click('#doc p');
  await h.key('Home');
  await h.key('ArrowRight', 8);
  await h.key('ArrowRight', 8);
  const selection = await cursor(h);
  assert.deepEqual(selection, { anchor: true, focus: true, anchorOffset: 0, focusOffset: 2, text: '古渡' });
  return selection;
}
function sameEditor(after, before) {
  assert.equal(after.editorIdentity, true, '原编辑节点须保留');
  for (const k of ['id', 'active', 'markup', 'head', 'edScroll', 'navScroll']) assert.equal(after[k], before[k], k + ' changed');
}
function cleanDrag(state) {
  assert.deepEqual(state.hint, []);
  assert.equal(state.dragging, 0);
}
function unchangedDuring(after, before) {
  assert.deepEqual(after.records, []);
  assert.equal(after.rowIdentity, true);
  assert.deepEqual(after.order, before.order);
  sameEditor(after, before);
}
const bodyOf = h => h.eval(() => document.querySelector('#doc > p')?.textContent);
const trustedEnd = s => s.events.some(e => e.type === 'dragend' && e.trusted);
async function finishGesture(h) {
  return h.until('真实 dragend 完成清理', async () => {
    const state = await observe(h);
    const detachedAfterDrop = !state.rowIdentity && state.events.some(e => e.type === 'drop' && e.trusted);
    return ((trustedEnd(state) || detachedAfterDrop) && !state.dragging && !state.hint.length) && state;
  });
}
async function clickChapter(h, id) { await h.click(row(id)); }

module.exports.cases = {
  'E2E-ST-01': { priority: 'P0', phases: [
    async h => {
      await seed(h, { numbering: null });
      assert.ok(!Object.hasOwn((await settings(h)).json, 'showChapterNumbers'));
      await h.launch(); await open(h);
      const before = await disk(h);
      const ch = byId(before.json);
      await clickChapter(h, 'a2');
      assert.equal((await h.eval(() => window.miaowa.settings.get())).showChapterNumbers, false);
      await active(h, 'a2', ch.a2); await checkRows(h, order, false);
      const selection = await selectBodyPrefix(h);
      // Control focuses the real switch via pointer down, but releases elsewhere.
      // Thus no value changes and the same opening/focus behavior can be compared.
      await watch(h); await showSettings(h); await focusNumberingWithoutChange(h);
      assert.equal(await selectSwitch(h), false);
      const controlOpen = await cursor(h);
      await closeSettings(h);
      const controlClosed = await cursor(h);
      assert.equal((await observe(h)).editorIdentity, true);
      assert.deepEqual(await selectBodyPrefix(h), selection);
      await watch(h); await showSettings(h);
      await setNumbering(h, true);
      await active(h, 'a2', ch.a2, 2); await checkRows(h, order);
      const after = await observe(h);
      assert.equal(after.editorIdentity, true); assert.equal(after.rowIdentity, true);
      assert.deepEqual(after.records, []);
      assert.deepEqual(await cursor(h), controlOpen, '仅开关编号不应改变原有选区');
      await closeSettings(h);
      assert.deepEqual(await cursor(h), controlClosed, '与不改变编号的关闭对照一致');
      await noWrite(h, before);
    },
    async h => {
      assert.equal((await settings(h)).json.showChapterNumbers, true);
      await h.launch(); await open(h);
      const before = await disk(h);
      await checkRows(h, order); await active(h, 'a1', byId(before.json).a1, 1);
      await showSettings(h); await setNumbering(h, false);
      await checkRows(h, order, false); await active(h, 'a1', byId(before.json).a1);
      await closeSettings(h);
      await noWrite(h, before);
    },
    async h => {
      assert.equal((await settings(h)).json.showChapterNumbers, false);
      await h.launch(); await open(h);
      const before = await disk(h);
      await checkRows(h, order, false); await active(h, 'a1', byId(before.json).a1);
      await showSettings(h); assert.equal(await selectSwitch(h), false); await closeSettings(h);
      assert.equal(before.json.rev, 7); await noWrite(h, before);
    },
  ] },
  'E2E-ST-02': { priority: 'P0', phases: [async h => {
    await seed(h); await h.launch(); await open(h);
    const before = await disk(h), ch = byId(before.json);
    const view = await h.eval(() => Array.from(document.querySelectorAll('#nav .vol'), el => el.dataset.volume));
    assert.deepEqual(view, ['上卷', '下卷']);
    await checkRows(h, order);
    for (const [i, id] of order.entries()) {
      await clickChapter(h, id); await active(h, id, ch[id], i + 1);
    }
    await mode(h, 'outline'); await checkRows(h, order);
    await clickChapter(h, 'b1'); await active(h, 'b1', ch.b1, 4);
    await layout(h, 'b1', '下卷月明正文丁');
    await layout(h, 'a3', '长标题章正文丙', true, true);
    await showSettings(h); await setNumbering(h, false); await closeSettings(h);
    await layout(h, 'b1', '下卷月明正文丁', false); await checkRows(h, order, false);
    await mode(h, 'tree'); await checkRows(h, order, false);
    await showSettings(h); await setNumbering(h, true); await closeSettings(h);
    assert.equal((await disk(h)).hash, before.hash, '仅展示编号不应写书');
    await clickChapter(h, 'a2'); await active(h, 'a2', ch.a2, 2);
    await h.click('#doc > p'); await h.key('Home'); await h.text('青灯');
    assert.equal(await bodyOf(h), '青灯古渡正文乙', '真实编辑生效');
    await h.until('正文自然落盘', async () => (await disk(h)).json.rev > before.json.rev);
    const after = await disk(h);
    const expected = structuredClone(before.json.chapters);
    expected[1].content = expected[1].content.replace('<p>古渡正文乙</p>', '<p>青灯古渡正文乙</p>');
    expected[1].words += 2;
    assert.equal(after.json.rev, before.json.rev + 1);
    assert.deepEqual(after.json.chapters, expected, '持久化仅正文和派生字数，编号与原标题均不改');
    assert.equal(after.json.chapters[1].title, oldTitle);
    await active(h, 'a2', expected[1], 2);
    await noWrite(h, after);
  }] },
  'E2E-ST-03': { priority: 'P0', phases: [nativeCase(async h => {
    await seed(h); await h.launch(); await open(h);
    const before = await disk(h), control = await disk(h, B), ch = byId(before.json);
    await clickChapter(h, 'a2'); await active(h, 'a2', ch.a2, 2);
    const pos = await point(h, '#ed-scroll');
    assert.ok(pos); await h.wheel(pos.x, pos.y, 0, 430);
    await h.until('正文产生真实可保留的非零滚动', () => h.eval(() => {
      const el = document.querySelector('#ed-scroll');
      return el.scrollTop > 0 && el.scrollTop < el.scrollHeight - el.clientHeight;
    }));
    const baseline = await watch(h);
    await withDrag(h, 'a2', async d => {
      for (const [target, fraction, side] of [['a1', 0.25, 'before'], ['a3', 0.8, 'after'], ['a3', 0.8, 'after']]) {
        await d.to(row(target), fraction);
        const during = await d.state();
        assert.deepEqual(during.hint, [[target, side]]);
        assert.ok(during.events.some(e => e.type === 'dragover' && e.trusted && e.id === target));
        unchangedDuring(during, baseline);
        assert.equal((await disk(h)).hash, before.hash, 'hover 不触发磁盘写入');
      }
      await d.drop();
    });
    const after = await finishGesture(h);
    assert.ok(after.events.some(e => e.type === 'drop' && e.trusted && e.id === 'a3'));
    assert.equal(after.records.length, 1, '只一次目录替换批次');
    assert.equal(after.records[0].length, 1, '批次中只有一次直接子节点替换');
    assert.equal(after.rowIdentity, false);
    sameEditor(after, baseline); cleanDrag(after);
    const ids = ['a1', 'a3', 'a2', 'b1', 'b2'];
    await checkRows(h, ids); await active(h, 'a2', ch.a2, 3);
    const saved = await reordered(h, before, ids);
    await clickChapter(h, 'a3'); await active(h, 'a3', ch.a3, 2);
    await clickChapter(h, 'a2'); await active(h, 'a2', ch.a2, 3);
    await back(h); await open(h); await checkRows(h, ids);
    assert.equal((await disk(h)).hash, saved.hash);
    assert.equal((await disk(h, B)).hash, control.hash);
  }), async h => {
    await h.launch(); await open(h);
    const saved = await disk(h), ids = ['a1', 'a3', 'a2', 'b1', 'b2'];
    assert.equal(saved.json.rev, 8); assert.deepEqual(chapterIds(saved.json), ids);
    await checkRows(h, ids); await clickChapter(h, 'a2'); await active(h, 'a2', byId(saved.json).a2, 3);
    await noWrite(h, saved);
  }] },
  'E2E-ST-04': { priority: 'P0', phases: [nativeCase(async h => {
    await seed(h, { ids: ['a1', 'a3', 'a2', 'b1', 'b2'] }); await h.launch(); await open(h);
    const before = await disk(h), ch = byId(before.json);
    await mode(h, 'outline'); await clickChapter(h, 'b1'); await active(h, 'b1', ch.b1, 4);
    const baseline = await watch(h);
    await withDrag(h, 'a2', async d => {
      await d.to(row('a1'), 0.25);
      const during = await d.state();
      assert.deepEqual(during.hint, [['a1', 'before']]); unchangedDuring(during, baseline);
      assert.equal((await disk(h)).hash, before.hash);
      await d.drop();
    });
    const after = await finishGesture(h);
    assert.ok(after.events.some(e => e.type === 'drop' && e.trusted && e.id === 'a1'));
    assert.equal(after.records.length, 1); assert.equal(after.records[0].length, 1);
    sameEditor(after, baseline); cleanDrag(after);
    const ids = ['a2', 'a1', 'a3', 'b1', 'b2'];
    await active(h, 'b1', ch.b1, 4); await checkRows(h, ids);
    const excerpt = await h.eval(s => document.querySelector(s + ' .nav-excerpt').textContent, row('a2'));
    assert.ok(excerpt.startsWith('古渡正文乙') && !excerpt.includes(ch.a2.synopsis));
    await layout(h, 'a1', '海岸潮声甲');
    const saved = await reordered(h, before, ids);
    await clickChapter(h, 'a2'); await active(h, 'a2', ch.a2, 1);
    await clickChapter(h, 'a1'); await active(h, 'a1', ch.a1, 2);
    await mode(h, 'tree'); await checkRows(h, ids);
    await clickChapter(h, 'a2'); await active(h, 'a2', ch.a2, 1);
    await noWrite(h, saved);
  })] },
  'E2E-ST-05': { priority: 'P0', phases: [nativeCase(async h => {
    await seed(h); await h.launch(); await open(h);
    await clickChapter(h, 'a2');
    async function negative(label, selector, fraction, cross = false, escape = false) {
      const before = await disk(h), baseline = await watch(h);
      await withDrag(h, 'a1', async d => {
        if (cross || escape) {
          await d.to(row('a3'), 0.8);
          assert.deepEqual((await d.state()).hint, [['a3', 'after']]);
        }
        if (escape) {
          const canceled = await d.escape();
          assert.ok(canceled.studio, '真实拖拽 Esc 不应冒泡关闭写作台');
          assert.ok(!canceled.events.some(e => e.type === 'drop' && e.trusted), 'Esc 后不得有 drop');
          cleanDrag(canceled);
        } else {
          await d.to(selector, fraction);
          const during = await d.state();
          const targetId = selector.match(/data-chapter-id="([^"]+)"/)?.[1];
          assert.ok(during.events.some(e => e.type === 'dragover' && e.trusted && (targetId ? e.id === targetId : e.editor)),
            '无效手势必须真的命中目标：' + label);
          assert.deepEqual(during.hint, [], '非法落点没有有效提示');
          unchangedDuring(during, baseline);
          await d.drop();
        }
      }, { intercept: !escape }).catch(async error => {
        if (escape) await noWrite(h, before);
        throw error;
      });
      const after = await finishGesture(h);
      unchangedDuring(after, baseline); cleanDrag(after);
      assert.ok(after.studio);
      await noWrite(h, before);
      h.log('negative-' + label, { rev: before.json.rev, hash: before.hash });
    }
    await negative('same-row', row('a1'), 0.8);
    await negative('adjacent-no-op', row('a2'), 0.25);
    await negative('cross-volume-tree', row('b1'), 0.25, true);
    await negative('drop-on-editor', '#doc > p', 0.5);
    await mode(h, 'outline');
    await negative('cross-volume-outline', row('b1'), 0.25, true);
    await mode(h, 'tree');
    await negative('physical-escape-tree', row('a3'), 0.8, false, true);
    await mode(h, 'outline');
    await negative('physical-escape-outline', row('a3'), 0.8, false, true);
    const before = await disk(h); await back(h); await noWrite(h, before);
  })] },
  'E2E-ST-06': { priority: 'P0', phases: [nativeCase(async h => {
    await seed(h); await h.launch(); await open(h);
    const before = await disk(h);
    await clickChapter(h, 'a2');
    await copyToAI(h, 'a1', '写作问题甲', before);
  })] },
  'E2E-ST-07': { priority: 'P0', phases: [async h => {
    await seed(h); await h.launch();
    const before = await disk(h), prefs = await settings(h);
    const top = h => h.eval(() => ({ buttons: [...document.querySelectorAll('.titlebar .tb-group button')].map(b => b.id), old: !!document.getElementById('btn-toggle-nav') }));
    await h.until('书架齿轮已装配', () => h.eval(() => !!document.querySelector('#shelf.is-active #grid .book') && !!document.querySelector('#btn-settings')));
    assert.deepEqual(await top(h), { buttons: ['btn-home', 'btn-settings'], old: false });
    // Start behind a known focusable control. The next tab must be the gear,
    // rather than an invisible/dead copy of the removed catalog button.
    await h.click('#btn-home');
    await h.key('Tab');
    assert.equal(await h.eval(() => document.activeElement.id), 'btn-settings');
    await activateButton(h); await waitSettings(h); await closeSettings(h);
    await open(h); await clickChapter(h, 'a2');
    assert.deepEqual(await top(h), { buttons: ['btn-home', 'btn-settings'], old: false });
    await showSettings(h); await closeSettings(h);
    const nav = () => h.eval(() => {
      const n = document.querySelector('.col-nav'), p = document.querySelector('#pill-catalog');
      return { off: document.body.classList.contains('nav-off'), buttonOff: p.classList.contains('is-off'), pointer: getComputedStyle(n).pointerEvents };
    });
    const navState = async off => {
      assert.deepEqual(await nav(), { off, buttonOff: off, pointer: off ? 'none' : 'auto' });
      assert.equal(Boolean(await point(h, row('a2'))), !off, '目录在折叠时不可命中');
    };
    await navState(false);
    await h.click('#pill-catalog'); await navState(true);
    await activateButton(h); await navState(false);
    await h.click('#doc > p');
    await catalogShortcut(h); await navState(true);
    await catalogShortcut(h); await navState(false);
    await active(h, 'a2', byId(before.json).a2, 2);
    await back(h); await catalogShortcut(h);
    assert.ok(await h.eval(() => document.querySelector('#shelf.is-active') && !document.body.classList.contains('nav-off')));
    await noWrite(h, before);
    assert.equal((await settings(h)).hash, prefs.hash);
  }] },
  'E2E-ST-08': { priority: 'P1', phases: [nativeCase(async h => {
    await seed(h, { ten: true }); await h.launch();
    const [width, height] = h.win.getMinimumSize();
    assert.ok(width > 0 && height > 0, '正式窗口设置受支持最小尺寸');
    h.win.setSize(width, height);
    await h.until('正式窗口调整至最小尺寸', () => h.win.getSize().every((n, i) => n === [width, height][i]));
    await open(h); await mode(h, 'outline');
    const before = await disk(h);
    const ids = chapterIds(before.json);
    await wheelTo(h, row('b7'), '#nav');
    await clickChapter(h, 'b7'); await active(h, 'b7', byId(before.json).b7, 10); await checkRows(h, ids);
    await layout(h, 'b7', '扩展正文己庚10');
    await showSettings(h); await setNumbering(h, false); await closeSettings(h);
    await layout(h, 'b7', '扩展正文己庚10', false); await checkRows(h, ids, false);
    await showSettings(h); await setNumbering(h, true); await closeSettings(h);
    h.log('minimum-width-layout-passed', { width, height });
    await copyToAI(h, 'b7', '大纲引用乙', before);
  })] },
};

async function copyToAI(h, id, text, before) {
  await h.click('#ask'); await h.text(text);
  assert.deepEqual(await h.eval(() => window.MW_COMPOSER.read()), { segments: [{ text }], refs: [], text });
  const baseline = await watch(h);
  await withDrag(h, id, async d => {
    await d.to('#ask');
    const hover = await d.state();
    assert.ok(hover.events.some(e => e.type === 'dragover' && e.trusted && e.ask && e.effect === 'copy'), 'composer 必须用真实 copy 协商');
    assert.deepEqual(hover.hint, []);
    unchangedDuring(hover, baseline);
    assert.equal((await disk(h)).hash, before.hash);
    await d.drop();
  });
  const after = await finishGesture(h);
  assert.ok(after.events.some(e => e.type === 'drop' && e.trusted && e.ask));
  unchangedDuring(after, baseline); cleanDrag(after);
  const result = await h.eval(() => ({ parsed: window.MW_COMPOSER.read(), chips: document.querySelectorAll('#ask .composer-chip').length }));
  assert.equal(result.chips, 1);
  assert.deepEqual(result.parsed.refs, [{ kind: 'chapter', id, bookId: A, label: byId(before.json)[id].title }]);
  assert.equal(result.parsed.text, text);
  assert.equal(result.parsed.segments.filter(s => s.ref).length, 1);
  await noWrite(h, before);
}
