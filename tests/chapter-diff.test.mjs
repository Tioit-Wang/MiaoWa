import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const window = {};
vm.runInNewContext(readFileSync(new URL('../src/renderer/chapter-diff.js', import.meta.url),'utf8'), {window});
const diff = window.MW_CHAPTER_DIFF;

test('history highlights independent Chinese edits without splitting supplementary characters', () => {
  const parts = [...diff('甲三乙🌊丙。\n尾声', '甲五乙🌿丙！\n尾声')];
  assert.deepEqual(parts.filter(p=>p.type==='del').map(p=>p.text), ['三','🌊','。']);
  assert.deepEqual(parts.filter(p=>p.type==='add').map(p=>p.text), ['五','🌿','！']);
});

test('diff reconstructs both versions for insert, delete, equal, moved paragraph and bounded large edits', () => {
  for(const [a,b] of [['',''],['','一\n二\n'],['一',''],['a\nb','a\nb'],['一\n二\n三','三\n一\n二'],['甲'.repeat(3000),'乙'.repeat(3000)]]) {
    const parts=[...diff(a,b)];
    assert.equal(parts.filter(p=>p.type!=='add').map(p=>p.text).join(''),a);
    assert.equal(parts.filter(p=>p.type!=='del').map(p=>p.text).join(''),b);
  }
});
