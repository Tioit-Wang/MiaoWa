/* Read-only diff: align paragraphs first, then highlight character edits inside changed hunks. */
(() => {
  const LIMIT = 400000;
  function align(a, b, emit) {
    let start = 0, endA = a.length, endB = b.length;
    while (start < endA && start < endB && a[start] === b[start]) start++;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
    const slice = (kind, arr, i, j) => { if (i < j) emit(kind, arr.slice(i, j).join('')); };
    slice('same', a, 0, start);
    const rows = endA - start, cols = endB - start, w = cols + 1;
    if (!rows || !cols || rows * cols > LIMIT) {
      slice('del', a, start, endA); slice('add', b, start, endB);
    } else {
      const lcs = new Uint32Array((rows + 1) * w);
      for (let i = rows - 1; i >= 0; i--) for (let j = cols - 1; j >= 0; j--) {
        const p = i * w + j;
        lcs[p] = a[start + i] === b[start + j] ? 1 + lcs[p + w + 1] : Math.max(lcs[p + w], lcs[p + 1]);
      }
      let i = 0, j = 0;
      while (i < rows && j < cols) {
        if (a[start + i] === b[start + j]) { emit('same', a[start + i++]); j++; }
        else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) emit('del', a[start + i++]);
        else emit('add', b[start + j++]);
      }
      slice('del', a, start + i, endA); slice('add', b, start + j, endB);
    }
    slice('same', a, endA, a.length);
  }
  function diff(before, after) {
    const result = [];
    function append(type, text) {
      if (!text) return;
      if (result.at(-1)?.type === type) result.at(-1).text += text;
      else result.push({ type, text });
    }
    let deleted = '', added = '';
    function flush() {
      if (deleted && added) align(Array.from(deleted), Array.from(added), append);
      else { append('del', deleted); append('add', added); }
      deleted = added = '';
    }
    const lines = s => s.match(/[^\n]*\n|[^\n]+$/g) || [];
    align(lines(before), lines(after), (type, text) => {
      if (type === 'same') { flush(); append(type, text); }
      else if (type === 'del') deleted += text;
      else added += text;
    });
    flush();
    return result;
  }
  window.MW_CHAPTER_DIFF = diff;
})();
