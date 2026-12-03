/* Exact number of code points retained as additions, not a display diff. */
(() => {
  const body = text => Array.from(text.replace(/[\s\p{White_Space}]/gu, ''));
  const isSubsequence = (a, b, start, aEnd, bEnd) => {
    let i = start;
    for (let j = start; i < aEnd && j < bEnd; j++) if (a[i] === b[j]) i++;
    return i === aEnd;
  };

  // Small edits far apart need not visit the entire quadratic search space.
  // Return an exact insertion/deletion distance if the frontier reaches the end.
  // A replacement is a deletion plus an insertion, not a single edit.
  function smallDistance(a, b, start, aEnd, bEnd) {
    const limit = 64, n = aEnd - start, m = bEnd - start;
    if (Math.abs(n - m) > limit) return null;
    const mid = limit + 1, frontier = new Int32Array(2 * mid + 1);
    for (let d = 0; d <= limit; d++) {
      for (let k = -d; k <= d; k += 2) {
        const at = mid + k;
        let x = k === -d || (k !== d && frontier[at - 1] < frontier[at + 1])
          ? frontier[at + 1] : frontier[at - 1] + 1;
        let y = x - k;
        while (x < n && y < m && a[start + x] === b[start + y]) { x++; y++; }
        if (x >= n && y >= m) return d;
        frontier[at] = x;
      }
    }
    return null;
  }

  function bitLcs(a, b, start, aEnd, bEnd) {
    // Index the shorter side. Sparse (word, mask) lists keep space linear even
    // when prose contains many distinct CJK/Unicode code points.
    if (aEnd > bEnd) { [a, b] = [b, a]; [aEnd, bEnd] = [bEnd, aEnd]; }
    const masks = new Map(), state = new Uint32Array(Math.ceil((aEnd - start) / 32));
    for (let i = start; i < aEnd; i++) {
      const word = (i - start) >>> 5, bit = 1 << ((i - start) & 31);
      let list = masks.get(a[i]);
      if (!list) masks.set(a[i], list = []);
      const last = list.length - 1;
      if (list[last - 1] === word) list[last] |= bit;
      else list.push(word, bit);
    }
    for (let j = start; j < bEnd; j++) {
      const list = masks.get(b[j]);
      if (!list) continue;
      // Bit-parallel LCS recurrence: X = mask | S; S = X & ~(X - ((S << 1) | 1)).
      let carry = 1, borrow = 0, at = 0, word = list[0];
      for (let i = 0; i < state.length; i++) {
        const prev = state[i];
        let mask = 0;
        if (i === word) { mask = list[at + 1]; at += 2; word = list[at]; }
        const x = (prev | mask) >>> 0, y = ((prev << 1) | carry) >>> 0;
        const sub = x - y - borrow;
        state[i] = x & ~sub;
        borrow = sub < 0 ? 1 : 0;
        carry = prev >>> 31;
      }
    }
    let count = 0;
    for (let x of state) {
      x -= (x >>> 1) & 0x55555555;
      x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
      count += Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
    }
    return count;
  }

  // Additions = |after| − LCS(before, after), on normalized Unicode code points.
  function additions(before, after) {
    if (before === after) return 0;
    const a = body(before), b = body(after);
    let start = 0, aEnd = a.length, bEnd = b.length;
    while (start < aEnd && start < bEnd && a[start] === b[start]) start++;
    while (start < aEnd && start < bEnd && a[aEnd - 1] === b[bEnd - 1]) { aEnd--; bEnd--; }
    if (bEnd === start) return 0;
    if (aEnd === start) return bEnd - start;
    if (aEnd < bEnd && isSubsequence(a, b, start, aEnd, bEnd)) return bEnd - aEnd;
    if (bEnd < aEnd && isSubsequence(b, a, start, bEnd, aEnd)) return 0;
    const distance = smallDistance(a, b, start, aEnd, bEnd);
    if (distance !== null) return (distance + bEnd - aEnd) / 2;
    return bEnd - start - bitLcs(a, b, start, aEnd, bEnd);
  }

  // A new revision often changes only one chapter. Only retain the last batch,
  // with a size cap; the renderer discards this worker on a book/date switch.
  let cached = new Map();
  self.onmessage = ({data}) => {
    try {
      let count = 0, remaining = 1_000_000;
      const next = new Map();
      for (const {chapterId, before, after} of data) {
        const old = cached.get(chapterId);
        const added = old?.before === before && old.after === after ? old.added : additions(before, after);
        count += added;
        const size = before.length + after.length + chapterId.length + 1;
        if (size <= remaining) {
          next.set(chapterId, {before, after, added});
          remaining -= size;
        }
      }
      cached = next;
      self.postMessage({count});
    } catch {
      self.postMessage({error: 'daily word count failed'});
    }
  };
})();
