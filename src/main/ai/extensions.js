/* ============================================================
   妙蛙写作 · 扩展（本地技能 + MCP 服务）
   主进程专用：只从设置读取 mcpServers，不 import settings.js。

   几条硬规矩：
   - 配置是信任边界：结构不对就抛错，不做「尽力猜」。
   - stdio 子进程只拿到最小的环境变量白名单 + 用户显式声明的 env，
     不把宿主进程的全部凭据（各种 *_API_KEY）无条件下传。
   - 每个服务都有有限超时；连接失败的只跳过它自己，不拖垮整个会话。
   - 会话关闭时回收所有客户端；close() 可重复调用。
   - 技能默认全部禁用：只注册「本书启用清单」里明确列出的技能 + skill_read。
     技能只来自固定的本地技能库；未指定作品时没有任何技能。
     技能只通过「已启用且已发现的名字」读取，不暴露通用文件 / shell 能力。
     新建技能（skill_create）仅当本书启用 create-skill 时才提供，且不自动启用。
   ============================================================ */
import path from 'node:path';
import { defineTool } from '@earendil-works/pi-coding-agent';
import { CREATE_SKILL_NAME } from './project-skills.js';
import {
  McpClient,
  StdioTransport,
  StreamableHttpTransport,
  createMcpToolName,
  limitMcpContent,
  mcpNamespace,
  normalizeMcpInputSchema,
  toLlmContent,
  validateMcpServerConfig,
} from '@earendil-works/pi-mcp';

const CLIENT_INFO = { name: 'miaowa', version: '0.1.0' };
/** 单次请求超时上限（秒 → 毫秒后夹取），防止设置里写个离谱的数字把界面挂死 */
const DEFAULT_TIMEOUT_SECONDS = 60;
const MAX_TIMEOUT_MS = 120000;
const MIN_TIMEOUT_MS = 1000;
/** 建立连接本身的超时，独立于单次请求超时 */
const CONNECT_TIMEOUT_MS = 15000;

/* ------------------------------------------------------------
   环境变量替换：${NAME} 从宿主环境读，$$ 转义成 $
   ------------------------------------------------------------ */
const ENV_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$\$/g;

/**
 * 展开配置值里的 ${ENV} 引用。缺变量直接抛错（错误里只带变量名，不带值）。
 * @param {string} value
 * @param {Record<string,string|undefined>} [source]
 */
export function expandEnvValue(value, source = process.env) {
  if (typeof value !== 'string') return String(value ?? '');
  return value.replace(ENV_REF, (match, name) => {
    if (!name) return '$';
    const resolved = source[name];
    if (resolved === undefined) throw new Error(`引用了未设置的环境变量 \${${name}}`);
    return resolved;
  });
}

/* ------------------------------------------------------------
   stdio 子进程的环境变量：只给运行必需的系统项 + 用户声明的 env
   ------------------------------------------------------------ */
const STDIO_ENV_ALLOWLIST = new Set([
  'path',
  'pathext',
  'systemroot',
  'systemdrive',
  'windir',
  'comspec',
  'temp',
  'tmp',
  'tmpdir',
  'home',
  'userprofile',
  'homedrive',
  'homepath',
  'appdata',
  'localappdata',
  'programdata',
  'programfiles',
  'programfiles(x86)',
  'programw6432',
  'commonprogramfiles',
  'allusersprofile',
  'username',
  'user',
  'logname',
  'userdomain',
  'shell',
  'lang',
  'lc_all',
  'lc_ctype',
  'tz',
  'term',
  'no_color',
  'node_extra_ca_certs',
]);

/**
 * 构造 stdio 子进程环境变量。
 * 白名单里的宿主变量原样带过去（跑 npx 之类需要 PATH/SystemRoot），
 * 其余宿主变量一律不传——尤其是各种密钥；用户声明的 env 才逐个加入。
 * @param {Record<string,string>} declared 已展开 ${ENV} 的用户声明
 * @param {Record<string,string|undefined>} [host]
 */
export function stdioEnvironment(declared = {}, host = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(host)) {
    if (value === undefined) continue;
    if (STDIO_ENV_ALLOWLIST.has(key.toLowerCase())) env[key] = value;
  }
  for (const [key, value] of Object.entries(declared || {})) env[key] = value;
  return env;
}

/* ------------------------------------------------------------
   配置校验
   ------------------------------------------------------------ */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extensionInput(raw) {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) throw new Error('扩展配置必须是对象');
  return raw;
}

/**
 * 校验设置里的扩展配置，结构非法直接抛错。
 *
 * - 旧版 skills 字段不再参与配置，不验证也不使用。
 * - mcpServers：名字 → 服务条目，逐条过 pi-mcp 的 validateMcpServerConfig；
 *   额外拦掉命名空间冲突（`a-b` 与 `a_b` 会映射到同一组工具名）
 *
 * @param {{mcpServers?: unknown}} [input]
 * @returns {{mcpServers: Record<string, object>}}
 */
export function validateExtensions(input = {}) {
  const raw = extensionInput(input);

  const rawServers = raw.mcpServers === undefined ? {} : raw.mcpServers;
  if (!isPlainObject(rawServers)) throw new Error('mcpServers 必须是对象');

  const mcpServers = {};
  const errors = [];
  const namespaces = new Map();
  for (const [name, entry] of Object.entries(rawServers)) {
    const result = validateMcpServerConfig(name, entry);
    if (result.kind === 'invalid') {
      errors.push(result.error);
      continue;
    }
    const namespace = mcpNamespace(name);
    const conflict = namespaces.get(namespace);
    if (conflict) {
      errors.push(`server "${name}" 与 "${conflict}" 用同一套工具命名空间（${namespace}），不能同时存在`);
      continue;
    }
    namespaces.set(namespace, name);
    mcpServers[name] = result.config;
  }
  if (errors.length) throw new Error(errors.join('；'));

  return { mcpServers };
}

/* ------------------------------------------------------------
   小工具
   ------------------------------------------------------------ */
function clampTimeoutMs(seconds) {
  const n = Number(seconds);
  const fallback = DEFAULT_TIMEOUT_SECONDS * 1000;
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(n * 1000)));
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
    timer.unref?.();
  });
  // 超时后原来的 promise 可能还会失败，吞掉它，避免未处理的 rejection
  promise.catch(() => {});
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/* ------------------------------------------------------------
   技能
   ------------------------------------------------------------ */
/** 只按「已启用且已发现」的名字查表，任何路径样子的输入都落到「找不到」 */
function findSkill(skills, name) {
  const key = String(name ?? '').trim();
  if (!key) return undefined;
  return skills.find((skill) => skill.name === key);
}

/**
 * 选出「本书明确启用」的技能。
 * 没给 projectSkills / bookId（= 没打开作品）时就一个都没有：默认全禁用。
 *
 * @returns {{name:string, description:string}[]}
 */
function enabledSkillList({ projectSkills, bookId, warnings }) {
  if (!bookId || !projectSkills) return [];
  let view;
  try {
    view = projectSkills.inspect(bookId);
  } catch {
    warnings.push({ kind: 'skill', name: 'skills', message: '技能库读取失败，本次未加载技能' });
    return [];
  }
  for (const warning of Array.isArray(view?.warnings) ? view.warnings : []) warnings.push(warning);
  const skills = Array.isArray(view?.skills) ? view.skills : [];
  return skills
    .filter((skill) => skill?.enabled && !skill.disableModelInvocation)
    .map(({ name, description }) => ({ name, description }));
}

function createSkillTools({ skills, projectSkills, bookId }) {
  const tools = [];
  if (skills.length) {
    tools.push(
      defineTool({
        name: 'skill_read',
        label: '读取技能',
        description:
          '按名字读取一个已为本书启用的技能（SKILL.md）的完整内容，然后按其中的步骤做事。只能读 prompt 里列出的技能名，不能当通用文件读取用。',
        promptSnippet: 'skill_read — 按名字读取某个技能的说明',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '技能名，必须是 prompt 里列出的名字之一' },
          },
          required: ['name'],
          additionalProperties: false,
        },
        execute: async (_toolCallId, params) => {
          const wanted = String(params?.name ?? '').trim();
          const skill = findSkill(skills, wanted);
          if (!skill) {
            throw new Error(`没有名为「${wanted}」的可用技能。`);
          }
          const file = projectSkills.readEnabled(bookId, skill.name);
          return {
            content: [{ type: 'text', text: file.text }],
            details: { name: skill.name, path: file.path },
          };
        },
      })
    );
  }
  // 新建技能是单独授权的：只有本书启用了 create-skill 才提供这个工具
  if (skills.some((skill) => skill.name === CREATE_SKILL_NAME) && typeof projectSkills?.create === 'function') {
    tools.push(
      defineTool({
        name: 'skill_create',
        label: '新建技能',
        description:
          '在本地技能库（dataDir/skills/<name>/SKILL.md）新建一个技能。只能新建，不能覆盖已有技能、不能改书稿、不执行任何脚本；新建后默认禁用，需作者手动启用。',
        promptSnippet: 'skill_create — 把一段可复用的流程存成本地技能',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '技能名：只能用小写字母、数字、连字符，例如 chapter-recap' },
            description: { type: 'string', description: '一句话说明做什么、什么时候用（写进 YAML description）' },
            body: { type: 'string', description: 'SKILL.md 正文（Markdown）' },
          },
          required: ['name', 'description', 'body'],
          additionalProperties: false,
        },
        execute: async (_toolCallId, params) => {
          // create() 内部会再读一次启用清单：禁用后旧会话立刻失效；它同时负责
          // 名字校验、路径/符号链接越界检查和「不覆盖已有文件」。
          const created = projectSkills.create(bookId, {
            name: params?.name,
            description: params?.description,
            body: params?.body,
          });
          return {
            content: [
              {
                type: 'text',
                text: `已保存技能「${created.name}」到 ${created.path}。\n新建技能默认为禁用：需要在「本书设置」里启用后，它才会出现在会话里。`,
              },
            ],
            details: { name: created.name, path: created.path, enabled: false },
          };
        },
      })
    );
  }
  return tools;
}

function skillsPrompt(skills) {
  if (!skills.length) return '';
  const lines = ['', '', '[可用技能]', '任务与之匹配时，先用 skill_read（参数 name）读取技能内容，再按其中步骤执行：'];
  for (const skill of skills) {
    const description = String(skill.description || '').replace(/\s+/g, ' ').trim();
    lines.push(`- ${skill.name}：${description}`);
  }
  return lines.join('\n');
}

/* ------------------------------------------------------------
   MCP
   ------------------------------------------------------------ */
function createTransport(config, fetchImpl) {
  if (config.url) {
    const headers = {};
    for (const [key, value] of Object.entries(config.headers || {})) {
      headers[key] = expandEnvValue(value);
    }
    return new StreamableHttpTransport({ url: config.url, headers, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  }
  const env = {};
  for (const [key, value] of Object.entries(config.env || {})) {
    env[key] = expandEnvValue(value);
  }
  return new StdioTransport({
    command: expandEnvValue(config.command),
    args: Array.isArray(config.args) ? config.args.map((arg) => expandEnvValue(arg)) : [],
    cwd: config.cwd ? path.resolve(config.cwd) : process.cwd(),
    env: stdioEnvironment(env),
    // 关键：不继承宿主全部环境变量
    inheritEnv: false,
    stderr: 'pipe',
  });
}

function createMcpTools({ server, config, client, listed, isTaken }) {
  const timeoutMs = clampTimeoutMs(config.timeout);
  return listed.map((tool) => {
    const name = createMcpToolName(server, tool.name, (candidate) => isTaken.has(candidate));
    isTaken.add(name);
    const title = tool.title || tool.annotations?.title;
    return defineTool({
      name,
      label: `${server}/${tool.name}`,
      description: tool.description?.trim() || title || `MCP 服务「${server}」提供的工具 ${tool.name}`,
      promptSnippet: `${name} — MCP ${server}/${tool.name}`,
      parameters: normalizeMcpInputSchema(tool.inputSchema || {}),
      execute: async (_toolCallId, params, signal) => {
        const args = params && typeof params === 'object' ? params : {};
        const result = await client.callTool(tool.name, args, { signal, timeoutMs });
        const limited = await limitMcpContent(toLlmContent(result));
        return {
          content: limited.content,
          details: { server, tool: tool.name, ...(limited.fullOutputPath ? { fullOutputPath: limited.fullOutputPath } : {}) },
          ...(result.isError ? { isError: true } : {}),
        };
      },
    });
  });
}

/**
 * 连接失败时给 UI 的简短原因。
 * 只说「哪一类问题」，不回显任何配置内容——header / env 的值一律不进 warnings。
 */
function connectionReason(error) {
  const message = errorMessage(error);
  if (/超时/.test(message)) return '连接超时';
  const name = error?.name;
  const status = error?.status;
  if (name === 'McpAuthRequiredError' || status === 401 || status === 403) return '需要授权，凭据被拒绝';
  if (name === 'McpSessionExpiredError') return '会话已失效';
  if (name === 'McpHttpError' && typeof status === 'number') return `服务返回 HTTP ${status}`;
  if (name === 'McpConnectionClosedError') return '连接已关闭';
  return '连接失败，详情见服务端日志';
}

async function connectServer(server, config, fetchImpl, isTaken) {
  const timeoutMs = clampTimeoutMs(config.timeout);
  const client = new McpClient({ ...CLIENT_INFO, requestTimeoutMs: timeoutMs });
  try {
    const transport = createTransport(config, fetchImpl);
    await withTimeout(
      client.connect(transport),
      Math.min(timeoutMs, CONNECT_TIMEOUT_MS),
      `MCP 服务「${server}」连接超时`
    );
    const listed = await withTimeout(client.listTools({ timeoutMs }), timeoutMs, `MCP 服务「${server}」列工具超时`);
    return { client, tools: createMcpTools({ server, config, client, listed: listed || [], isTaken }) };
  } catch (error) {
    await client.close().catch(() => {});
    // 完整错误留在内部，对外只给分类后的简短原因
    return { client: undefined, tools: [], reason: connectionReason(error) };
  }
}

/* ------------------------------------------------------------
   入口
   ------------------------------------------------------------ */
/**
 * 打开扩展：只注册「本书明确启用」的本地技能 + 连接启用的 MCP 服务。
 *
 * 没给 projectSkills / bookId（没打开作品）时一个技能都不注册。
 *
 * @param {object} settings          设置对象（只用 mcpServers）
 * @param {typeof fetch} [fetchImpl] 代理或自定义 fetch（HTTP MCP 用）
 * @param {{projectSkills?: {inspect: Function, readEnabled: Function, create?: Function}, bookId?: string|null}} [options]
 * @returns {Promise<{
 *   tools: unknown[],
 *   prompt: string,
 *   warnings: {kind: 'skill'|'mcp', name: string, message: string}[],
 *   enabledSkills: string[],
 *   close: () => Promise<void>,
 * }>}
 */
export async function openExtensions(settings = {}, fetchImpl, options = {}) {
  const { mcpServers } = validateExtensions(settings ?? {});
  const projectSkills = options?.projectSkills;
  const bookId = options?.bookId ?? null;

  const warnings = [];
  const skills = enabledSkillList({ projectSkills, bookId, warnings });
  const isTaken = new Set();
  const tools = createSkillTools({ skills, projectSkills, bookId });
  const clients = [];
  const serverLines = [];

  const entries = Object.entries(mcpServers).filter(([, config]) => config.enabled !== false);
  const results = await Promise.all(
    entries.map(async ([server, config]) => {
      const checked = validateMcpServerConfig(server, config);
      if (checked.kind === 'invalid') return { server, client: undefined, tools: [], reason: '配置不合法' };
      return { server, ...(await connectServer(server, config, fetchImpl, isTaken)) };
    })
  );

  for (const result of results) {
    if (result.reason || !result.client) {
      // 名字取自配置键，原因取自分类结果，都不含 header / env 的值
      warnings.push({ kind: 'mcp', name: result.server, message: `${result.reason}，本次已跳过` });
      continue;
    }
    clients.push(result.client);
    tools.push(...result.tools);
    serverLines.push(`- ${result.server}：${result.tools.length} 个工具`);
  }

  const mcpPrompt = serverLines.length
    ? ['', '', '[已连接的 MCP 服务]', '这些服务提供的工具已经可以直接调用：', ...serverLines].join('\n') : '';
  const enabledSkills = skills.map(s => s.name);
  // 默认不扩大旧会话权限。每次向模型发请求前剔除已关闭或改为仅用户调用的技能。
  function modelView() {
    const current = skills.length ? enabledSkillList({ projectSkills, bookId, warnings: [] }).filter(s => enabledSkills.includes(s.name)) : [];
    return { prompt: skillsPrompt(current) + mcpPrompt, read: current.length > 0, create: current.some(s => s.name === CREATE_SKILL_NAME) };
  }

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
  };

  return { tools, prompt: skillsPrompt(skills) + mcpPrompt, warnings, enabledSkills, modelView, close };
}
