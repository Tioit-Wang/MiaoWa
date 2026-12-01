/* AI output is untrusted. Build only known presentation elements from Markdown tokens;
   never insert the parser's HTML or load model-supplied image URLs. */
(() => {
  const element = tag => document.createElement(tag);
  const decoder = element('textarea');
  function decode(text) {
    return text.replace(/&(?:#[0-9]+|#x[0-9a-f]+|[a-z][a-z0-9]*);/gi, entity => {
      decoder.innerHTML = entity; // a single character reference, never markup
      return decoder.value;
    });
  }
  const tags = {paragraph:'p', blockquote:'blockquote', strong:'strong', em:'em', del:'del', list_item:'li'};
  function append(parent, tokens) {
    for (const t of tokens) {
      if (Object.hasOwn(tags, t.type) || t.type === 'heading') {
        const el = element(t.type === 'heading' ? 'h' + t.depth : tags[t.type]);
        append(el, t.tokens); parent.append(el); continue;
      }
      switch (t.type) {
        case 'space': break;
        case 'text': if (t.tokens) append(parent, t.tokens); else parent.append(decode(t.text)); break;
        case 'hr': case 'br': parent.append(element(t.type)); break;
        case 'list': {
          const el = element(t.ordered ? 'ol' : 'ul');
          if (t.ordered) el.start = t.start;
          append(el, t.items); parent.append(el); break;
        }
        case 'checkbox': parent.append(t.checked ? '☑ ' : '☐ '); break;
        case 'code': case 'codespan': {
          const code = element('code'); code.textContent = t.text;
          if (t.type === 'code') { const pre = element('pre'); pre.append(code); parent.append(pre); }
          else parent.append(code);
          break;
        }
        case 'link': {
          let url; try { url = new URL(decode(t.href)); } catch { /* no relative/local links */ }
          if (url && ['https:', 'http:'].includes(url.protocol)) {
            const a = element('a'); a.href = url.href; a.target = '_blank'; a.rel = 'noopener noreferrer';
            append(a, t.tokens); parent.append(a);
          } else append(parent, t.tokens);
          break;
        }
        case 'table': {
          const wrap = element('div'), table = element('table'); wrap.className = 'ai-table-scroll';
          for (const [section, rows, cell] of [['thead', [t.header], 'th'], ['tbody', t.rows, 'td']]) {
            const group = element(section);
            for (const cells of rows) {
              const tr = element('tr');
              for (const item of cells) { const el = element(cell); append(el, item.tokens); tr.append(el); }
              group.append(tr);
            }
            table.append(group);
          }
          wrap.append(table); parent.append(wrap); break;
        }
        default: parent.append(t.text ?? t.raw); // HTML, image alt text and escapes are literal
      }
    }
  }

  // Reparse the active segment, not the whole turn. Coalesce deltas; flush synchronously at boundaries.
  function stream(el, afterPaint) {
    let source = '', timer = null, dirty = false, lastPaint = -Infinity;
    function flush() {
      clearTimeout(timer); timer = null;
      if (!dirty) return;
      dirty = false;
      try {
        const tree = document.createDocumentFragment();
        append(tree, window.marked.lexer(source, {gfm:true, breaks:true}));
        el.replaceChildren(tree);
      } catch { el.textContent = source; }
      lastPaint = performance.now(); afterPaint();
    }
    function update(text, replace = false) {
      if (replace && text === source) return;
      source = replace ? text : source + text; dirty = true;
      if (timer !== null) return;
      const delay = Math.min(250, 65 + source.length / 500) - (performance.now() - lastPaint);
      if (delay <= 0) flush(); else timer = setTimeout(flush, delay);
    }
    return {update, flush};
  }
  window.MW_CHAT_MARKDOWN = {stream};
})();
