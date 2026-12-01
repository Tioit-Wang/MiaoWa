/* ============================================================
   src/main/ai/extensions.js 的测试
   - 配置校验（忽略旧技能路径、MCP 结构非法抛错、命名空间冲突）
   - ${ENV} 展开与 stdio 环境变量白名单（不无条件下传宿主凭据）
   - 技能：默认全禁用，只注册「本书启用清单」里的技能 + skill_read
   - skill_create：仅本书启用 create-skill 时提供，不覆盖、不自动启用
   - 真实 stdio MCP fixture 与真实 Streamable HTTP fixture
   - 失败隔离、超时、close() 回收客户端
   ============================================================ */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expandEnvValue,
  openExtensions,
  stdioEnvironment,
  validateExtensions,
} from '../src/main/ai/extensions.js';
import { ProjectSkills } from '../src/main/ai/project-skills.js';
import { startHttpMcpServer } from './fixtures/mcp-http-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(here, 'fixtures');
const SKILLS_DIR = path.join(FIXTURES, 'skills');
const STDIO_SERVER = path.join(FIXTURES, 'mcp-stdio-server.mjs');

const STDIO_SERVER_CONFIG = {
  command: process.execPath,
  args: [STDIO_SERVER],
  timeout: 20,
};

/** 每个用例一套独立 dataDir：ProjectSkills 只在 <dataDir>/skills 里读写 */
function tempSkills(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miaowa-skills-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(SKILLS_DIR, path.join(dir, 'skills'), { recursive: true });
  return { dir, store: ProjectSkills(dir) };
}

function toolNamed(tools, name) {
  return tools.find((tool) => tool.name === name);
}

/** 跑一个工具，返回结果 */
function call(tools, name, args) {
  const tool = toolNamed(tools, name);
  assert.ok(tool, `缺少工具 ${name}，实际有：${tools.map((t) => t.name).join(', ')}`);
  return tool.execute(`call-${name}`, args);
}

function textOf(result) {
  return (result.content || [])
    .filter((block) => block?.type === 'text')
    .map((block) => block.text)
    .join('\n');
}

/* ---------------- 配置校验 ---------------- */
test('validateExtensions：只校验 MCP；旧版技能路径（即使格式非法）一律忽略', () => {
  assert.deepEqual(validateExtensions(), { mcpServers: {} });
  for (const skills of [[SKILLS_DIR], ['relative/dir'], 'nope', [42], null]) {
    assert.deepEqual(validateExtensions({ skills }), { mcpServers: {} });
  }
});

test('validateExtensions：mcpServers 结构非法直接抛错', () => {
  assert.throws(() => validateExtensions({ mcpServers: [] }), /mcpServers 必须是对象/);
  assert.throws(() => validateExtensions({ mcpServers: { bad: {} } }), /command|url/);
  assert.throws(
    () => validateExtensions({ mcpServers: { ok: { command: 'x', args: [1] } } }),
    /args must be an array of strings/
  );
  assert.throws(
    () => validateExtensions({ mcpServers: { web: { url: 'ftp://example.com/mcp' } } }),
    /http or https/
  );
  assert.throws(
    () => validateExtensions({ mcpServers: { web: { url: 'https://example.com/mcp', timeout: -1 } } }),
    /timeout/
  );
});

test('validateExtensions：命名空间冲突的两个服务名不能共存', () => {
  const mcpServers = {
    'a-b': { url: 'https://example.com/one' },
    a_b: { url: 'https://example.com/two' },
  };
  assert.throws(() => validateExtensions({ mcpServers }), /命名空间/);
});

test('validateExtensions：原样保留标准字段', () => {
  const result = validateExtensions({
    mcpServers: {
      docs: {
        url: 'https://example.com/mcp',
        headers: { authorization: 'Bearer ${DOCS_TOKEN}' },
        enabled: false,
        description: '文档',
        timeout: 12,
      },
      local: { command: 'npx', args: ['-y', 'server'], env: { A: '1' }, cwd: '/tmp' },
    },
  });
  assert.deepEqual(result.mcpServers.docs, {
    url: 'https://example.com/mcp',
    headers: { authorization: 'Bearer ${DOCS_TOKEN}' },
    enabled: false,
    description: '文档',
    timeout: 12,
  });
  assert.equal(result.mcpServers.local.command, 'npx');
  assert.deepEqual(result.mcpServers.local.env, { A: '1' });
});

/* ---------------- ${ENV} 与子进程环境变量 ---------------- */
test('expandEnvValue：展开 ${ENV}，$$ 转义，缺变量报名字不带值', () => {
  const source = { TOKEN: 's3cret' };
  assert.equal(expandEnvValue('Bearer ${TOKEN}', source), 'Bearer s3cret');
  assert.equal(expandEnvValue('cost: $$5', source), 'cost: $5');
  assert.equal(expandEnvValue('plain', source), 'plain');
  assert.throws(() => expandEnvValue('Bearer ${MISSING_TOKEN}', source), /MISSING_TOKEN/);
  // 错误信息里不能带上其他变量的值
  try {
    expandEnvValue('${MISSING_TOKEN}', source);
  } catch (error) {
    assert.ok(!error.message.includes('s3cret'));
  }
});

test('stdioEnvironment：只带白名单系统变量 + 用户声明的 env', () => {
  const host = {
    PATH: '/usr/bin',
    SystemRoot: 'C:\\Windows',
    OPENAI_API_KEY: 'host-openai-key',
    DEEPSEEK_API_KEY: 'host-deepseek-key',
    GITHUB_TOKEN: 'host-github-token',
    MIAOWA_API_KEY: 'host-miaowa-key',
  };
  const env = stdioEnvironment({ DECLARED_ONLY: 'yes' }, host);
  assert.equal(env.PATH, '/usr/bin');
  assert.equal(env.SystemRoot, 'C:\\Windows');
  assert.equal(env.DECLARED_ONLY, 'yes');
  for (const leaked of ['OPENAI_API_KEY', 'DEEPSEEK_API_KEY', 'GITHUB_TOKEN', 'MIAOWA_API_KEY']) {
    assert.equal(env[leaked], undefined, `${leaked} 不该无条件传给子进程`);
  }
});

/* ---------------- 技能：默认全禁用 ---------------- */
test('技能：没打开作品时一个技能都不注册，即使有库或旧 settings.skills', async (t) => {
  const { store } = tempSkills(t);
  store.set('book-one', ['writing-style']);
  const session = await openExtensions({ skills: [SKILLS_DIR] }, undefined, { projectSkills: store, bookId: null });
  try {
    assert.deepEqual(session.enabledSkills, [], 'enabledSkills 必须是空数组');
    assert.equal(session.prompt, '');
    assert.deepEqual(session.tools.map((tool) => tool.name), []);
    assert.deepEqual(session.warnings, []);
  } finally {
    await session.close();
  }
});

test('技能：本书没启用任何技能时也不注册', async (t) => {
  const { store } = tempSkills(t);
  const session = await openExtensions({}, undefined, {
    projectSkills: store,
    bookId: 'book-one',
  });
  try {
    assert.deepEqual(session.enabledSkills, []);
    assert.equal(session.prompt, '');
    assert.deepEqual(session.tools.map((tool) => tool.name), []);
  } finally {
    await session.close();
  }
});

test('技能：只注册本书明确启用的技能，skill_read 按名字读取', async (t) => {
  const { store } = tempSkills(t);
  store.set('book-one', ['writing-style']);
  const session = await openExtensions({}, undefined, {
    projectSkills: store,
    bookId: 'book-one',
  });
  try {
    assert.deepEqual(session.enabledSkills, ['writing-style']);
    assert.ok(session.prompt.includes('writing-style'), 'prompt 应列出 writing-style');
    assert.ok(!session.prompt.includes('continuity-check'), '没启用的技能不进 prompt');
    assert.ok(!session.prompt.includes('internal-notes'), 'disable-model-invocation 的技能不进 prompt');
    assert.ok(session.prompt.includes('skill_read'), 'prompt 应说明怎么读技能');

    // 不暴露通用文件 / shell 能力
    const names = session.tools.map((tool) => tool.name);
    for (const forbidden of ['read', 'bash', 'write', 'edit', 'ls', 'grep', 'powershell']) {
      assert.ok(!names.includes(forbidden), `不该暴露 ${forbidden}`);
    }

    const result = await call(session.tools, 'skill_read', { name: 'writing-style' });
    const text = textOf(result);
    assert.ok(text.includes('写作口吻规范'), '应返回技能正文');
    assert.ok(text.includes('name: writing-style') || text.includes('writing-style'));
    assert.equal(result.details.name, 'writing-style');
    assert.equal(result.details.path, path.join(store.dir, 'writing-style', 'SKILL.md'));

    assert.deepEqual(session.warnings, []);
  } finally {
    await session.close();
  }
});

test('仅用户调用的技能已安装、可按书启用，但猜名字也不能从模型工具读取', async (t) => {
  const { store } = tempSkills(t);
  const catalog = store.list(null).skills.find(s => s.name === 'internal-notes');
  assert.equal(catalog.disableModelInvocation, true);
  assert.equal(Object.hasOwn(catalog, 'enabled'), false);
  const saved = store.set('book-one', ['internal-notes', 'writing-style']);
  assert.deepEqual(saved.skills.find(s => s.name === catalog.name), { ...catalog, enabled: true });
  assert.equal(store.list('book-two').skills.find(s => s.name === catalog.name).enabled, false);
  const session = await openExtensions({}, undefined, { projectSkills: store, bookId: 'book-one' });
  t.after(() => session.close());
  assert.deepEqual(session.enabledSkills, ['writing-style']);
  assert.ok(!session.prompt.includes(catalog.name) && !session.prompt.includes(catalog.description));
  await assert.rejects(() => call(session.tools, 'skill_read', { name: catalog.name, explicit: true }), /没有名为/);
  assert.match(store.readExplicit('book-one', catalog.name).text, /# 内部备忘/);
  assert.throws(() => store.readExplicit('book-two', catalog.name), /关闭|不可用/);
});

test('修改可见性后，旧会话的模型读取和 create-skill 写入权限立即失效', async (t) => {
  const { store } = tempSkills(t);
  store.set('book', ['create-skill']);
  const opts = { projectSkills: store, bookId: 'book' };
  const session = await openExtensions({}, undefined, opts);
  t.after(() => session.close());
  assert.ok(session.tools.some(t => t.name === 'skill_create'));
  const file = path.join(store.dir, 'create-skill', 'SKILL.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('name: create-skill', 'disable-model-invocation: true\nname: create-skill'));
  assert.deepEqual(session.modelView(), { prompt: '', read: false, create: false });
  await assert.rejects(() => call(session.tools, 'skill_read', { name: 'create-skill' }), /不可用/);
  assert.match(store.readExplicit('book', 'create-skill').text, /# 创建本地技能/);
  await assert.rejects(() => call(session.tools, 'skill_create', { name: 'forbidden', description: 'd', body: 'b' }), /模型调用权限/);
  assert.equal(fs.existsSync(path.join(store.dir, 'forbidden')), false);
  const reopened = await openExtensions({}, undefined, opts);
  t.after(() => reopened.close());
  assert.deepEqual(reopened.tools, []);
  assert.equal(reopened.prompt, '');
});

test('技能：只认已启用且已发现的名字，路径样子的输入一律拒绝', async (t) => {
  const { store } = tempSkills(t);
  store.set('book-one', ['writing-style']);
  const session = await openExtensions({}, undefined, {
    projectSkills: store,
    bookId: 'book-one',
  });
  try {
    for (const attempt of [
      { name: '../skills/writing-style/SKILL.md' },
      { name: path.join(store.dir, 'writing-style', 'SKILL.md') },
      { name: 'SKILL.md' },
      { name: 'continuity-check' },
      { name: '' },
      {},
    ]) {
      await assert.rejects(() => call(session.tools, 'skill_read', attempt), /没有名为|可用技能/);
    }
  } finally {
    await session.close();
  }
});

test('技能：禁用后旧会话立刻不能再调用', async (t) => {
  const { store } = tempSkills(t);
  store.set('book-one', ['writing-style']);
  const session = await openExtensions({}, undefined, {
    projectSkills: store,
    bookId: 'book-one',
  });
  try {
    await call(session.tools, 'skill_read', { name: 'writing-style' });
    store.set('book-one', []);
    await assert.rejects(
      () => call(session.tools, 'skill_read', { name: 'writing-style' }),
      /关闭/
    );
  } finally {
    await session.close();
  }
});

test('旧清单里的外部技能即使仍在 settings.skills 里，也不会加载', async (t) => {
  const { store } = tempSkills(t);
  fs.rmSync(path.join(store.dir, 'writing-style'), { recursive: true });
  fs.writeFileSync(store.manifestFile, JSON.stringify({ 'book-one': ['writing-style'] }));
  const session = await openExtensions({ skills: [SKILLS_DIR, path.join(FIXTURES, 'missing')] }, undefined, {
    projectSkills: store, bookId: 'book-one',
  });
  t.after(() => session.close());
  assert.deepEqual(session.enabledSkills, []);
  assert.deepEqual(session.tools, []);
  assert.deepEqual(session.warnings, []);
});

test('skill_read 不使用旧会话路径，目录被换成链接后不会读到库外', async (t) => {
  const { store } = tempSkills(t);
  const original = path.join(store.dir, 'writing-style');
  store.set('book-one', ['writing-style']);
  const session = await openExtensions({}, undefined, { projectSkills: store, bookId: 'book-one' });
  t.after(() => session.close());
  // 同名技能仍可发现，但旧路径已是指向库外的 junction。
  fs.renameSync(original, path.join(store.dir, 'moved'));
  fs.symlinkSync(path.join(SKILLS_DIR, 'writing-style'), original, 'junction');
  const result = await call(session.tools, 'skill_read', { name: 'writing-style' });
  assert.equal(result.details.path, path.join(store.dir, 'moved', 'SKILL.md'));
  fs.rmSync(path.join(store.dir, 'moved'), { recursive: true });
  await assert.rejects(() => call(session.tools, 'skill_read', { name: 'writing-style' }), /关闭|不可用/);
});

/* ---------------- skill_create ---------------- */
test('skill_create：本书没启用 create-skill 时不提供这个工具', async (t) => {
  const { dir, store } = tempSkills(t);
  // 内置模板在首次初始化时就预装进本地库（已存在则不覆盖）
  store.list('book-one');
  assert.ok(fs.existsSync(path.join(dir, 'skills', 'create-skill', 'SKILL.md')), '应预装 create-skill');

  const session = await openExtensions({}, undefined, { projectSkills: store, bookId: 'book-one' });
  try {
    assert.deepEqual(session.tools.map((tool) => tool.name), []);
    assert.deepEqual(session.enabledSkills, []);
  } finally {
    await session.close();
  }
});

test('skill_create：只写 dataDir/skills/<name>/SKILL.md，不覆盖、不自动启用', async (t) => {
  const { dir, store } = tempSkills(t);
  store.set('book-one', ['create-skill']);
  const session = await openExtensions({}, undefined, { projectSkills: store, bookId: 'book-one' });
  try {
    assert.deepEqual(session.enabledSkills, ['create-skill']);
    assert.ok(session.prompt.includes('create-skill'));

    const created = await call(session.tools, 'skill_create', {
      name: 'chapter-recap',
      description: '为已定稿章节生成三百字以内、只含既成事实的前情摘要。',
      body: '# 前情摘要\n\n## 步骤\n1. 读相邻两章，只留既成事实。',
    });
    const file = path.join(dir, 'skills', 'chapter-recap', 'SKILL.md');
    assert.equal(created.details.path, file);
    assert.equal(created.details.enabled, false, '新建技能不自动启用');
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.startsWith('---\nname: chapter-recap\ndescription: '), '要有 YAML frontmatter');
    assert.ok(text.includes('## 步骤'));

    // 清单没动：下一次会话仍然只有 create-skill
    assert.deepEqual(store.enabledNames('book-one'), ['create-skill']);
    assert.equal(store.list('book-one').skills.find((s) => s.name === 'chapter-recap').enabled, false);

    // 不覆盖已有技能
    await assert.rejects(
      () => call(session.tools, 'skill_create', { name: 'chapter-recap', description: 'x', body: 'y' }),
      /已存在/
    );
    // 名字就是落盘路径：越界 / 非法一律拒绝
    for (const bad of ['../escape', 'a/b', '..', '.', 'Upper', 'a--b', '-lead', '']) {
      await assert.rejects(
        () => call(session.tools, 'skill_create', { name: bad, description: 'd', body: 'b' }),
        /技能名/
      );
    }
    assert.ok(!fs.existsSync(path.join(dir, 'escape')), '不能写到库外');
  } finally {
    await session.close();
  }
});

test('skill_create：禁用 create-skill 后旧会话也不能再新建', async (t) => {
  const { store } = tempSkills(t);
  store.set('book-one', ['create-skill']);
  const session = await openExtensions({}, undefined, { projectSkills: store, bookId: 'book-one' });
  try {
    store.set('book-one', []);
    await assert.rejects(
      () => call(session.tools, 'skill_create', { name: 'nope', description: 'd', body: 'b' }),
      /没有启用 create-skill/
    );
  } finally {
    await session.close();
  }
});

/* ---------------- 真实 stdio MCP ---------------- */
test('stdio MCP：连接、列工具、调工具、close 回收', async () => {
  const session = await openExtensions({ mcpServers: { fixture: STDIO_SERVER_CONFIG } });
  let closed = false;
  try {
    const names = session.tools.map((tool) => tool.name);
    assert.ok(names.includes('mcp__fixture__echo'), `实际工具：${names.join(', ')}`);
    assert.ok(names.includes('mcp__fixture__env_probe'));
    assert.ok(session.prompt.includes('fixture'), 'prompt 应提到已连接的 MCP 服务');
    assert.deepEqual(session.warnings, [], '成功连接不该留 warning');
    assert.deepEqual(session.enabledSkills, [], 'MCP 不影响技能启用');

    const echoed = await call(session.tools, 'mcp__fixture__echo', { text: '你好' });
    assert.equal(textOf(echoed), 'echo:你好');
    assert.deepEqual(echoed.details, { server: 'fixture', tool: 'echo' });

    // MCP 的 isError 结果变成本地错误结果，而不是抛异常
    const boom = await call(session.tools, 'mcp__fixture__boom', {});
    assert.equal(boom.isError, true);

    // 超长输出被 limitMcpContent 截断
    const big = await call(session.tools, 'mcp__fixture__big_output', {});
    assert.ok(textOf(big).includes('truncated'), '超长输出应被截断');

    await session.close();
    closed = true;
    // 会话关闭后客户端已回收，再调用必须失败
    await assert.rejects(() => call(session.tools, 'mcp__fixture__echo', { text: 'after close' }));
    // close 可重复调用
    await session.close();
  } finally {
    if (!closed) await session.close();
  }
});

test('stdio MCP：子进程拿不到宿主凭据，只拿到声明的 env', async () => {
  const previous = {
    MIAOWA_TEST_HOST_SECRET: process.env.MIAOWA_TEST_HOST_SECRET,
    MIAOWA_TEST_DECLARED: process.env.MIAOWA_TEST_DECLARED,
  };
  process.env.MIAOWA_TEST_HOST_SECRET = 'host-only-secret';
  process.env.MIAOWA_TEST_DECLARED = 'declared-value';
  const session = await openExtensions({
    mcpServers: {
      fixture: {
        ...STDIO_SERVER_CONFIG,
        env: {
          MIAOWA_TEST_DECLARED: '${MIAOWA_TEST_DECLARED}',
          MIAOWA_TEST_LITERAL: 'literal',
        },
      },
    },
  });
  try {
    const probe = await call(session.tools, 'mcp__fixture__env_probe', {
      names: ['MIAOWA_TEST_HOST_SECRET', 'MIAOWA_TEST_DECLARED', 'MIAOWA_TEST_LITERAL'],
    });
    const seen = JSON.parse(textOf(probe));
    assert.equal(seen.MIAOWA_TEST_HOST_SECRET, null, '宿主凭据不该出现在子进程环境里');
    assert.equal(seen.MIAOWA_TEST_DECLARED, 'declared-value');
    assert.equal(seen.MIAOWA_TEST_LITERAL, 'literal');
  } finally {
    await session.close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('MCP：enabled:false 的服务不连接，也不报 warning', async () => {
  const session = await openExtensions({
    mcpServers: { fixture: { ...STDIO_SERVER_CONFIG, enabled: false } },
  });
  try {
    assert.deepEqual(session.tools, []);
    assert.equal(session.prompt, '');
    assert.deepEqual(session.warnings, [], '主动关掉的服务不算失败');
  } finally {
    await session.close();
  }
});

test('MCP：连接失败只跳过该服务，不拖垮会话', async () => {
  const session = await openExtensions({
    mcpServers: {
      dead: {
        command: process.execPath,
        args: [path.join(FIXTURES, 'no-such-server.mjs')],
        timeout: 5,
      },
      fixture: STDIO_SERVER_CONFIG,
    },
  });
  try {
    const names = session.tools.map((tool) => tool.name);
    assert.ok(names.includes('mcp__fixture__echo'), '健康服务应仍可用');
    assert.ok(!names.some((name) => name.startsWith('mcp__dead__')), '坏服务不该产出工具');
    assert.deepEqual(
      session.warnings.map((warning) => [warning.kind, warning.name]),
      [['mcp', 'dead']],
      '只该为坏服务留一条 warning'
    );
  } finally {
    await session.close();
  }
});

test('MCP：服务不应答时按超时放弃', async () => {
  const started = Date.now();
  const session = await openExtensions({
    mcpServers: {
      silent: {
        command: process.execPath,
        args: ['-e', 'process.stdin.resume()'],
        timeout: 1,
      },
    },
  });
  try {
    assert.deepEqual(session.tools, []);
    assert.ok(Date.now() - started < 10000, '超时应该有限');
    assert.deepEqual(
      session.warnings.map((warning) => [warning.kind, warning.name]),
      [['mcp', 'silent']]
    );
  } finally {
    await session.close();
  }
});

/* ---------------- 真实 Streamable HTTP MCP ---------------- */
test('HTTP MCP：headers 里的 ${ENV} 被展开并真的发出去', async () => {
  const server = await startHttpMcpServer({ token: 'http-fixture-token' });
  const previous = process.env.MIAOWA_TEST_MCP_TOKEN;
  process.env.MIAOWA_TEST_MCP_TOKEN = 'http-fixture-token';
  const session = await openExtensions({
    mcpServers: {
      web: { url: server.url, headers: { authorization: 'Bearer ${MIAOWA_TEST_MCP_TOKEN}' } },
    },
  });
  try {
    const names = session.tools.map((tool) => tool.name);
    assert.ok(names.includes('mcp__web__echo'), `实际工具：${names.join(', ')}`);

    const echoed = await call(session.tools, 'mcp__web__echo', { text: 'hi' });
    assert.equal(textOf(echoed), 'echo:hi');

    const whoami = await call(session.tools, 'mcp__web__whoami', {});
    assert.equal(textOf(whoami), 'auth:Bearer http-fixture-token');
    assert.ok(server.seen.authorizations.includes('Bearer http-fixture-token'));
  } finally {
    await session.close();
    await server.close();
    if (previous === undefined) delete process.env.MIAOWA_TEST_MCP_TOKEN;
    else process.env.MIAOWA_TEST_MCP_TOKEN = previous;
  }
});

test('HTTP MCP：凭据不对时降级，warnings 不回显 token', async () => {
  const server = await startHttpMcpServer({ token: 'right-token' });
  const session = await openExtensions({
    mcpServers: { web: { url: server.url, headers: { authorization: 'Bearer wrong-token' }, timeout: 5 } },
  });
  try {
    assert.deepEqual(session.tools, []);
    assert.equal(session.prompt, '');
    assert.deepEqual(
      session.warnings.map((warning) => [warning.kind, warning.name]),
      [['mcp', 'web']]
    );
    // warnings 里不能出现 header 值 / 任何 token
    const serialized = JSON.stringify(session.warnings);
    assert.ok(!serialized.includes('wrong-token'), '不得回显 header 配置值');
    assert.ok(!serialized.includes('right-token'), '不得泄漏服务端 token');
    assert.ok(!serialized.includes('authorization'), '不得回显 header 名');
  } finally {
    await session.close();
    await server.close();
  }
});

test('HTTP MCP：连接被拒（端口关闭）不会抛出', async () => {
  const server = await startHttpMcpServer();
  const url = server.url;
  await server.close();
  const session = await openExtensions({ mcpServers: { gone: { url, timeout: 2 } } });
  try {
    assert.deepEqual(session.tools, []);
    assert.deepEqual(
      session.warnings.map((warning) => [warning.kind, warning.name]),
      [['mcp', 'gone']]
    );
  } finally {
    await session.close();
  }
});
