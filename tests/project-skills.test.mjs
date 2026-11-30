/* ============================================================
   src/main/ai/project-skills.js 的测试
   - list/set 的形状与方法同步语义
   - 默认全禁用：没有打开作品 / 没写过清单 → 一个都不启用
   - 启用清单是独立本地文件，不碰 settings.json / 书稿
   - 全局 settings.skills 只当额外发现目录
   - 预装 create-skill（安全新建，不覆盖）
   - create()：未授权、路径越界、符号链接逃逸、重名覆盖、不自动启用
   ============================================================ */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CREATE_SKILL_NAME,
  ProjectSkills,
  builtinSkillTemplate,
  renderSkillFile,
  validateSkillName,
} from '../src/main/ai/project-skills.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SKILLS_DIR = path.join(here, 'fixtures', 'skills');

function tempDir(t, prefix = 'miaowa-ps-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 用给定名字写一个 test-dir 里的技能目录（模拟外部技能来源） */
function writeSkill(dir, name, { frontmatter = '', body = '# 正文\n' } = {}) {
  const skillDir = path.join(dir, name);
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${name} 的测试技能。\n${frontmatter}---\n\n${body}`,
    'utf8'
  );
  return skillDir;
}

/* ---------------- 契约 ---------------- */
test('ProjectSkills：需要绝对 dataDir，list/set 同步返回', (t) => {
  assert.throws(() => ProjectSkills(''), /数据目录/);
  assert.throws(() => ProjectSkills('relative/dir'), /绝对路径/);

  const dir = tempDir(t);
  const store = new ProjectSkills(dir);
  const listed = store.list(null);
  assert.ok(!(listed instanceof Promise), 'list 必须是同步的');
  assert.equal(typeof listed.directory, 'string');
  assert.ok(Array.isArray(listed.skills));
  assert.equal(listed.directory, path.join(dir, 'skills'));
  for (const skill of listed.skills) {
    assert.deepEqual(Object.keys(skill).sort(), ['description', 'enabled', 'name']);
    assert.equal(typeof skill.enabled, 'boolean');
  }

  const applied = store.set('book-one', []);
  assert.ok(!(applied instanceof Promise), 'set 必须是同步的');
  assert.equal(applied.directory, listed.directory);
  assert.deepEqual(applied.skills.map((s) => s.enabled), applied.skills.map(() => false));
});

/* ---------------- 默认全禁用 ---------------- */
test('默认全禁用：没打开作品时一个都不启用，清单里的也不算', (t) => {
  const dir = tempDir(t);
  const store = new ProjectSkills(dir);
  writeSkill(store.dir, 'chapter-recap');

  const state = (bookId) => Object.fromEntries(store.list(bookId).skills.map((s) => [s.name, s.enabled]));
  assert.equal(state('book-one')['chapter-recap'], false);
  store.set('book-one', ['chapter-recap']);
  assert.equal(state('book-one')['chapter-recap'], true);
  // 未打开作品：即使别的作品启用了，也是全禁用
  for (const bookId of [null, undefined, '', '   ', 42, {}]) {
    const view = store.list(bookId);
    assert.ok(view.skills.length > 0);
    assert.deepEqual(view.skills.filter((s) => s.enabled), [], `${String(bookId)} 不该启用任何技能`);
  }
  assert.throws(() => store.set(null, ['chapter-recap']), /还没有打开作品/);
  assert.throws(() => store.set('  ', []), /还没有打开作品/);
});

test('启用清单按作品隔离，未打开作品不能写', (t) => {
  const dir = tempDir(t);
  const store = new ProjectSkills(dir);
  writeSkill(store.dir, 'chapter-recap');
  writeSkill(store.dir, 'character-voice');

  store.set('book-a', ['chapter-recap']);
  store.set('book-b', ['character-voice']);
  const a = Object.fromEntries(store.list('book-a').skills.map((s) => [s.name, s.enabled]));
  const b = Object.fromEntries(store.list('book-b').skills.map((s) => [s.name, s.enabled]));
  assert.deepEqual(a['chapter-recap'], true);
  assert.deepEqual(a['character-voice'], false);
  assert.deepEqual(b['chapter-recap'], false);
  assert.deepEqual(b['character-voice'], true);

  // 未知名字直接报错，不猜
  assert.throws(() => store.set('book-a', ['no-such-skill']), /没有名为「no-such-skill」/);
  assert.throws(() => store.set('book-a', 'chapter-recap'), /字符串数组/);
  assert.throws(() => store.set('book-a', [1]), /每一项都必须是字符串/);
});

/* ---------------- 独立清单文件 ---------------- */
test('启用清单是独立本地文件，不碰 settings.json', (t) => {
  const dir = tempDir(t);
  const store = new ProjectSkills(dir);
  writeSkill(store.dir, 'chapter-recap');
  store.set('book-one', ['chapter-recap']);

  const manifest = path.join(dir, 'skills', '.enabled.json');
  assert.ok(fs.existsSync(manifest), '清单应存在 dataDir/skills/.enabled.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(manifest, 'utf8')), { 'book-one': ['chapter-recap'] });
  assert.ok(!fs.existsSync(path.join(dir, 'settings.json')), '不得写 settings.json');
  for (const leftover of fs.readdirSync(store.dir)) {
    assert.ok(!leftover.endsWith('.tmp'), `不该留下临时文件 ${leftover}`);
  }

  // 新实例读同一份清单（持久化，不依赖内存）
  const reopened = new ProjectSkills(dir).list('book-one');
  const reopenedState = Object.fromEntries(reopened.skills.map((s) => [s.name, s.enabled]));
  assert.equal(reopenedState['chapter-recap'], true);
  assert.equal(reopenedState[CREATE_SKILL_NAME], false, '内置技能默认不启用');

  // 清单损坏时安静退回「全禁用」
  fs.writeFileSync(manifest, '{ not json', 'utf8');
  assert.deepEqual(
    new ProjectSkills(dir).list('book-one').skills.filter((s) => s.enabled),
    []
  );
});

/* ---------------- 额外发现目录 ---------------- */
test('额外发现目录只用于发现，启用与否仍由本书清单决定', (t) => {
  const dir = tempDir(t);
  const store = new ProjectSkills(dir);
  store.set('book-one', ['writing-style'], [SKILLS_DIR]);
  const view = store.list('book-one', [SKILLS_DIR]);
  const found = Object.fromEntries(view.skills.map((s) => [s.name, s.enabled]));
  assert.equal(found['writing-style'], true, '额外目录里的技能可以被显式启用');
  assert.equal(found[CREATE_SKILL_NAME], false, '内置技能默认不启用');

  // 只给额外目录、不给清单 → 依然全禁用
  const other = new ProjectSkills(tempDir(t));
  const otherSkills = other.list('book-x', [SKILLS_DIR]).skills;
  assert.ok(otherSkills.some((s) => s.name === 'writing-style'), '额外目录的技能应被发现');
  assert.deepEqual(otherSkills.filter((s) => s.enabled), [], '没有清单就一个都不启用');

  // 不存在的额外目录只留 warning，不影响 list 形状
  const missing = path.join(dir, 'nope');
  const inspected = store.inspect('book-one', [missing]);
  assert.deepEqual(inspected.warnings, [
    { kind: 'skill', name: path.resolve(missing), message: '技能路径不存在，已跳过' },
  ]);
});

/* ---------------- 预装 create-skill ---------------- */
test('预装 create-skill：标准 SKILL.md、安全新建、不覆盖作者改动', (t) => {
  const dir = tempDir(t);
  const store = new ProjectSkills(dir);
  store.list(null); // 触发初始化
  const file = path.join(dir, 'skills', CREATE_SKILL_NAME, 'SKILL.md');
  assert.ok(fs.existsSync(file), '应预装 create-skill/SKILL.md');

  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.startsWith('---\nname: create-skill\ndescription: '), '要有 YAML name + description');
  assert.ok(text.includes('https://github.com/anthropics/skills/tree/main/skills/skill-creator'), '要保留官方参考');
  assert.ok(text.includes('skill_create'), '要写明唯一的写入工具');
  assert.ok(text.includes('手动启用'), '要写明新技能需手动启用');
  assert.match(text, /禁止.*shell/, '要明确禁止让模型执行 shell');
  assert.ok(builtinSkillTemplate().includes('create-skill'), '包内模板要读得到');

  // 作者改过之后，再次初始化不能覆盖
  fs.writeFileSync(file, '---\nname: create-skill\ndescription: 作者自己改的。\n---\n\n自定义\n', 'utf8');
  new ProjectSkills(dir).list(null);
  assert.ok(fs.readFileSync(file, 'utf8').includes('作者自己改的'), '已存在的技能不得被覆盖');
});

/* ---------------- create() ---------------- */
test('create：未启用 create-skill 时拒绝，启用后才可写，且不自动启用', (t) => {
  const dir = tempDir(t);
  const store = new ProjectSkills(dir);

  assert.throws(
    () => store.create('book-one', { name: 'chapter-recap', description: '摘要。', body: '# 摘要\n' }),
    /没有启用 create-skill/
  );

  store.set('book-one', [CREATE_SKILL_NAME]);
  const created = store.create('book-one', {
    name: 'chapter-recap',
    description: '为已定稿章节生成三百字以内的前情摘要。',
    body: '# 前情摘要\n\n## 什么时候用\n作者要续写但记不清前情时。\n',
  });
  assert.equal(created.name, 'chapter-recap');
  assert.equal(created.enabled, false, '新建技能不自动启用');
  assert.equal(created.path, path.join(dir, 'skills', 'chapter-recap', 'SKILL.md'));

  const text = fs.readFileSync(created.path, 'utf8');
  assert.equal(
    text,
    renderSkillFile({
      name: 'chapter-recap',
      description: '为已定稿章节生成三百字以内的前情摘要。',
      body: '# 前情摘要\n\n## 什么时候用\n作者要续写但记不清前情时。',
    })
  );
  // 清单一个字节都没动
  assert.deepEqual(store.enabledNames('book-one'), [CREATE_SKILL_NAME]);
  assert.deepEqual(store.list('book-one').skills.filter((s) => s.enabled).map((s) => s.name), [CREATE_SKILL_NAME]);
});

test('create：名字即路径，越界 / 非法名字一律拒绝且不落盘', (t) => {
  const dir = tempDir(t);
  const store = new ProjectSkills(dir);
  store.set('book-one', [CREATE_SKILL_NAME]);

  const before = fs.readdirSync(store.dir).sort();
  for (const bad of ['../escape', '..', '.', 'a/b', 'a\\b', '/abs', 'C:evil', 'Upper', 'a--b', '-x', 'x-', 'a b', '', '  ']) {
    assert.throws(
      () => store.create('book-one', { name: bad, description: 'd', body: 'b' }),
      /技能名/,
      `应拒绝 ${JSON.stringify(bad)}`
    );
  }
  assert.throws(
    () => store.create('book-one', { name: 'ok-name', description: '', body: 'b' }),
    /技能描述不能为空/
  );
  assert.throws(
    () => store.create('book-one', { name: 'ok-name', description: 'd', body: '   ' }),
    /技能正文不能为空/
  );
  assert.equal(validateSkillName('chapter-recap'), 'chapter-recap');
  assert.deepEqual(fs.readdirSync(store.dir).sort(), before, '失败的调用不该留下任何文件');
  assert.ok(!fs.existsSync(path.join(dir, 'escape')));
});

test('create：不覆盖已有技能（同名的外部技能目录也一样）', (t) => {
  const dir = tempDir(t);
  const store = new ProjectSkills(dir);
  store.set('book-one', [CREATE_SKILL_NAME]);
  writeSkill(store.dir, 'chapter-recap', { body: '# 作者的版本\n' });

  assert.throws(
    () => store.create('book-one', { name: 'chapter-recap', description: 'd', body: 'b' }),
    /已存在，不能覆盖/
  );
  assert.ok(fs.readFileSync(path.join(store.dir, 'chapter-recap', 'SKILL.md'), 'utf8').includes('作者的版本'));
});

test('create：符号链接指向库外时拒绝，不写穿过去', (t) => {
  const dir = tempDir(t);
  const outside = tempDir(t, 'miaowa-outside-');
  const store = new ProjectSkills(dir);
  store.set('book-one', [CREATE_SKILL_NAME]);

  const link = path.join(store.dir, 'linked');
  try {
    fs.symlinkSync(outside, link, 'junction');
  } catch {
    t.skip?.('本机不允许创建符号链接');
    return;
  }
  assert.throws(
    () => store.create('book-one', { name: 'linked', description: 'd', body: 'b' }),
    /已存在|cannot|越界/
  );
  assert.deepEqual(fs.readdirSync(outside), [], '库外目录不得被写入');
});

test('create：额外发现目录不参与写入', (t) => {
  const dir = tempDir(t);
  const extra = tempDir(t, 'miaowa-extra-');
  const store = new ProjectSkills(dir);
  store.set('book-one', [CREATE_SKILL_NAME], [extra]);

  const created = store.create('book-one', { name: 'extra-skill', description: 'd', body: 'b' }, [extra]);
  assert.equal(created.directory, path.join(dir, 'skills'));
  assert.ok(created.path.startsWith(path.join(dir, 'skills')));
  assert.deepEqual(fs.readdirSync(extra), [], '不得写进额外发现目录');
});

test('create：未打开作品时拒绝', (t) => {
  const dir = tempDir(t);
  const store = new ProjectSkills(dir);
  assert.throws(() => store.create(null, { name: 'x', description: 'd', body: 'b' }), /还没有打开作品/);
});
