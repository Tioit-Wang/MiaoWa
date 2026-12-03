const assert = require('node:assert/strict');
const { row, observe, point } = require('./studio-helpers.cjs');
const MIME = 'application/x-miaowa-reference';
const pointer = (h, type, p, down = false) => h.cdp('Input.dispatchMouseEvent', {
  type, x: p.x, y: p.y, buttons: down ? 1 : 0,
  ...(type !== 'mouseMoved' || down ? { button: 'left' } : {}),
  ...(type !== 'mouseMoved' ? { clickCount: 1 } : {}),
});
const bound = async (promise, name, ms = 3500) => {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new DragUnavailable(name + ' timed out')), ms);
    })]);
  } finally { clearTimeout(timer); }
};
class DragUnavailable extends Error {}
const summary = e => ({ cause: e?.message || String(e), kind: e?.name });
async function snapshot(h) { return bound(observe(h), 'read active drag'); }
async function trusted(h, label, predicate) {
  try { return await h.until(label, async () => predicate(await snapshot(h)), 3600); }
  catch (e) { throw new DragUnavailable(label + ': ' + e.message); }
}

// Same BrowserWindow and debugger session used by the harness; never synthesizes
// DOM events, inserts test DragData, or controls the desktop mouse/keyboard.
async function gesture(h, sourceId, exercise, { intercept }) {
  const wc = h.win.webContents;
  const source = await point(h, row(sourceId));
  assert.ok(source, '源行必须位于可命中视口：' + sourceId);
  assert.ok(await h.eval(s => document.querySelector(s)?.draggable, row(sourceId)), '源行必须可拖动');
  let gotBrowserData, data, at = source, pressed = false, dropped = false;
  const listen = (_event, name, p) => { if (name === 'Input.dragIntercepted' && !gotBrowserData) gotBrowserData = p.data; };
  wc.debugger.on('message', listen);
  const mouse = (type, p, down) => bound(pointer(h, type, p, down), type);
  const drag = (type, p) => bound(h.cdp('Input.dispatchDragEvent', { type, x: p.x, y: p.y, data }), type);
  try {
    try { await bound(h.cdp('Input.setInterceptDrags', { enabled: intercept }), 'set drag interception'); }
    catch (e) { throw new DragUnavailable('CDP drag interception capability: ' + e.message); }
    await mouse('mouseMoved', source);
    pressed = true;
    await mouse('mousePressed', source, true);
    // Move inside the actual row first, then enough to pass the native threshold.
    for (const dx of [4, 12, 24, 38]) {
      at = { x: source.x + dx, y: source.y };
      if (intercept) await mouse('mouseMoved', at, true);
      else {
        // On Windows an in-process drag may hold the CDP mouseMoved completion.
        // Driving later events remains possible only if this kernel services them.
        // Release in finally via the same owned WebContents even when this stalls.
        void pointer(h, 'mouseMoved', at, true).catch(() => {});
      }
    }
    await trusted(h, '真实源 dragstart', s => s.events.some(e => e.type === 'dragstart' && e.trusted && e.id === sourceId));
    const start = (await snapshot(h)).events.find(e => e.type === 'dragstart' && e.trusted && e.id === sourceId);
    assert.ok(start.types.includes(MIME) && start.allowed === 'copyMove', '源必须同时提供章节引用和本地移动');
    assert.equal(JSON.parse(start.custom).id, sourceId);
    h.log('drag-source-' + sourceId, start);
    if (intercept) {
      try { await h.until('Chromium 捕获同一手势的 DragData', () => gotBrowserData, 3600); }
      catch (e) { throw new DragUnavailable('没有 Input.dragIntercepted：' + e.message); }
      data = gotBrowserData;
      const original = data?.items?.find(item => item.mimeType === MIME);
      if (!original) throw new DragUnavailable('Chromium intercepted data did not expose app custom MIME');
      assert.equal(original.data, start.custom, '捕获数据必须来自真实源，不得替换');
      h.log('drag-intercepted', { types: data.items.map(i => i.mimeType), dragOperationsMask: data.dragOperationsMask });
    }
    let entered = false;
    const to = async (selector, fraction = 0.5) => {
      const loc = await point(h, selector, fraction);
      assert.ok(loc, '拖放目标必须可命中：' + selector);
      at = loc;
      if (intercept) {
        if (!entered) { await drag('dragEnter', at); entered = true; }
        // Chromium first emits dragleave/dragenter when crossing a row. Wait
        // for its own dragover at this point before checking the insertion hint.
        const count = (await snapshot(h)).events.filter(e => e.type === 'dragover').length;
        for (let i = 0; i < 3; i++) {
          await drag('dragOver', at);
          const overs = (await snapshot(h)).events.filter(e => e.type === 'dragover');
          if (overs.length > count && overs.at(-1).trusted && Math.abs(overs.at(-1).x - at.x) <= 1 && Math.abs(overs.at(-1).y - at.y) <= 1) return;
        }
        throw new DragUnavailable('Chromium did not deliver dragover at the new coordinates');
      } else {
        await mouse('mouseMoved', at, true);
        await mouse('mouseMoved', { x: at.x + 1, y: at.y }, true);
        await trusted(h, '未拦截路径到达目标', state => state.events.some(e => e.type === 'dragover' && e.trusted &&
          Math.abs(e.x - at.x) <= 1 && Math.abs(e.y - at.y) <= 1));
      }
    };
    if (!intercept) h.log('native-drag-mode', 'owned window pointer');
    const drop = async () => {
      if (intercept) await drag('drop', at);
      await mouse('mouseReleased', at);
      pressed = false;
      dropped = true;
    };
    const escape = async () => {
      assert.equal(intercept, false, 'Esc 要走真实未拦截手势');
      // CDP key events can bypass Electron's window drag controller. Send Escape
      // through only this verified WebContents; never use the OS foreground input.
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
      await trusted(h, '真实 Esc 后 dragend', s => s.events.some(e => e.type === 'dragend' && e.trusted));
      // Release only after observing dragend, so mouse-up cannot fake Esc cancellation.
      const afterEscape = await snapshot(h);
      await mouse('mouseReleased', at);
      pressed = false;
      return afterEscape;
    };
    await exercise({ to, drop, escape, state: () => snapshot(h) });
  } catch (e) {
    try { h.log('drag-last-evidence', { sourceId, intercept, at, dropped, error: summary(e), state: await snapshot(h) }); }
    catch { h.log('drag-last-evidence', { sourceId, intercept, at, dropped, error: summary(e) }); }
    throw e;
  } finally {
    // Cleanup only; never pass the real Escape case via dragCancel.
    if (pressed && data && !dropped) {
      try { await bound(drag('dragCancel', at), 'cleanup cancel', 500); } catch {}
    }
    if (pressed) {
      // Returning to the source is a no-op. Releasing at a valid hovered target
      // after an Escape timeout would itself reorder and muddy the evidence.
      try { await bound(mouse('mouseMoved', source, true), 'cleanup move to source', 500); } catch {}
      try { await bound(mouse('mouseReleased', source), 'cleanup release at source', 500); } catch {}
    }
    try { await bound(h.cdp('Input.setInterceptDrags', { enabled: false }), 'clear drag interception', 600); } catch {}
    wc.debugger.removeListener('message', listen);
  }
}

async function withDrag(h, sourceId, exercise, { intercept = true } = {}) {
  if (!intercept) return gesture(h, sourceId, exercise, { intercept: false });
  let entered = false;
  const run = async drag => { entered = true; await exercise(drag); };
  try { return await gesture(h, sourceId, run, { intercept: true }); }
  catch (e) {
    if (!(e instanceof DragUnavailable) || entered) throw e;
    h.log('fallback-owned-window-pointer', e.message);
    return gesture(h, sourceId, run, { intercept: false });
  }
}

function nativeCase(fn) {
  return async h => {
    try { await fn(h); }
    catch (e) {
      if (e instanceof DragUnavailable) return h.block('原生拖放未验证：' + e.message);
      throw e;
    }
  };
}

module.exports = { withDrag, nativeCase };
