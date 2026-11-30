/* ============================================================
   妙蛙写作 · 本地项目技能（按作品启用的本地技能库）
   主进程专用。刻意自包含：只碰 dataDir/skills，不 import settings.js
   （避免 settings → ai → settings 循环）。

   几条硬规矩：
   - 技能文件只存在 dataDir/skills/<name>/SKILL.md，不散落别处。
   - 启用清单按作品 id 单独存一个小文件（dataDir/skills/.enabled.json），
     与正文章节完全分开：不写书稿、不碰 settings.json、不并发写正文。
   - 全局 settings.skills 只是「额外发现目录」，用来发现技能，不代表启用。
   - 默认全禁用：没打开作品、没写过清单的作品，一律没有任何启用技能。
   - 技能名按 Agent Skills 规范校验（小写字母 / 数字 / 连字符），
     所有写盘路径都做词法 + 符号链接双重越界检查；已存在就不覆盖。
   - 只写 Markdown，绝不执行任何脚本 / 命令。
   - 方法全部同步（fs 同步 API）：主进程调用点拿到的就是普通对象，
     不返回 Promise，也不需要 await。
   ============================================================ */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSkills } from '@earendil-works/pi-coding-agent';

/** 内置技能：只在本书启用它之后才允许模型新建技能 */
export const CREATE_SKILL_NAME = 'create-skill';

const MAX_BOOK_ID = 200;
const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 1024;
const MAX_BODY_BYTES = 64 * 1024;
/** 按作品保存的启用清单（独立本地文件，不进 settings.json） */
const MANIFEST_FILE_NAME = '.enabled.json';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** 预装 SKILL.md 的打包内路径（electron-builder.yml 里为它保留了 md 例外） */
const BUILTIN_SKILL_FILE = path.resolve(HERE, '..', 'skills', CREATE_SKILL_NAME, 'SKILL.md');

let builtinTemplateCache;

/* ------------------------------------------------------------
   小工具
   ------------------------------------------------------------ */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/** target 是否在 root 之内（都应是已 realpath 的绝对路径） */
function isWithin(root, target) {
  if (!root || !target) return false;
  if (target === root) return true;
  return target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

function realpathOrNull(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return null;
  }
}

/** 作品 id → 清单键；不是合法 id 就返回 null（= 没有打开作品，一切不启用） */
export function bookKey(bookId) {
  if (typeof bookId !== 'string') return null;
  const key = bookId.trim();
  if (!key) return null;
  if (key.length > MAX_BOOK_ID) return null;
  return key;
}

function requireBookKey(bookId) {
  if (typeof bookId !== 'string' || !bookId.trim()) {
    throw new Error('还没有打开作品，无法保存技能启用清单。');
  }
  const key = bookKey(bookId);
  if (!key) throw new Error('作品 ID 不合法，无法保存技能启用清单。');
  return key;
}

/** 额外发现目录：只接受绝对路径，其余静默忽略（settings.skills 已校验过） */
function normalizeExtraPaths(extraPaths) {
  if (!Array.isArray(extraPaths)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of extraPaths) {
    if (typeof raw !== 'string') continue;
    const value = raw.trim();
    if (!value || !path.isAbsolute(value)) continue;
    const key = path.resolve(value);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

/* ------------------------------------------------------------
   技能名 / description / body 校验
   ------------------------------------------------------------ */
/**
 * 技能名按 Agent Skills 规范校验，同时也是落盘目录名（slug），
 * 所以这里直接挡住了 `..`、`/`、绝对路径、盘符这些东西。
 * @returns {string}
 */
export function validateSkillName(raw) {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name) throw new Error('技能名不能为空。');
  if (name.length > MAX_NAME_LENGTH) throw new Error(`技能名最多 ${MAX_NAME_LENGTH} 个字符。`);
  if (!/^[a-z0-9-]+$/.test(name)) {
    throw new Error('技能名只能用小写字母、数字和连字符，例如 chapter-role-recap。');
  }
  if (name.startsWith('-') || name.endsWith('-')) throw new Error('技能名不能以连字符开头或结尾。');
  if (name.includes('--')) throw new Error('技能名不能有连续的连字符。');
  return name;
}

/** description 压成单行，免得作者写进换行把 YAML 结构弄坏 */
export function validateSkillDescription(raw) {
  const description = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (!description) throw new Error('技能描述不能为空：一句话写清做什么、什么时候用。');
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    throw new Error(`技能描述最多 ${MAX_DESCRIPTION_LENGTH} 个字符。`);
  }
  return description;
}

export function validateSkillBody(raw) {
  const body = typeof raw === 'string' ? raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim() : '';
  if (!body) throw new Error('技能正文不能为空。');
  if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) throw new Error('技能正文超过 64KB，请精简。');
  return body;
}

/** 生成标准 SKILL.md：YAML frontmatter（name + description）+ 正文 */
export function renderSkillFile({ name, description, body }) {
  return `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body.trim()}\n`;
}

/** 读包内的 create-skill 模板（打包态从 asar 里读）。读不到就返回 '' */
export function builtinSkillTemplate() {
  if (builtinTemplateCache !== undefined) return builtinTemplateCache;
  try {
    builtinTemplateCache = fs.readFileSync(BUILTIN_SKILL_FILE, 'utf8');
  } catch {
    builtinTemplateCache = '';
  }
  return builtinTemplateCache;
}

/* ------------------------------------------------------------
   技能发现
   ------------------------------------------------------------ */
/**
 * 发现技能：本地库目录 + 额外发现目录（全局 settings.skills）。
 * 只收可被模型调用的技能（disable-model-invocation 的不列、也不可启用）；
 * 解析后的真实路径必须落在某个发现根之内，防止符号链接把技能指到库外。
 *
 * @param {string} directory 本地技能库（dataDir/skills）
 * @param {string[]} [extraPaths] 额外发现目录 / .md 文件
 * @param {{warnLocal?: boolean}} [options]
 * @returns {{skills: {name: string, description: string, filePath: string, local: boolean}[], warnings: {kind:'skill', name:string, message:string}[]}}
 */
export function discoverProjectSkills(directory, extraPaths = [], options = {}) {
  const warnings = [];
  const roots = [];
  const seen = new Set();
  const pushRoot = (value) => {
    const key = path.resolve(value);
    if (seen.has(key)) return;
    seen.add(key);
    roots.push(key);
  };
  if (typeof directory === 'string' && directory.trim()) pushRoot(directory);
  for (const extra of normalizeExtraPaths(extraPaths)) {
    if (!fs.existsSync(extra)) {
      warnings.push({ kind: 'skill', name: extra, message: '技能路径不存在，已跳过' });
      continue;
    }
    pushRoot(extra);
  }

  const present = roots.filter((root) => fs.existsSync(root));
  if (!present.length) return { skills: [], warnings };

  let loaded;
  try {
    loaded = loadSkills({
      cwd: process.cwd(),
      // includeDefaults 为 false 时 agentDir 只用于给来源打标签，给个稳定值即可
      agentDir: path.join(process.cwd(), '.pi'),
      skillPaths: present,
      includeDefaults: false,
    });
  } catch {
    for (const root of present) {
      if (options.warnLocal || root !== path.resolve(directory || '')) {
        warnings.push({ kind: 'skill', name: root, message: '技能加载失败，已跳过' });
      }
    }
    return { skills: [], warnings };
  }

  const realRoots = present.map(realpathOrNull).filter(Boolean);
  const localRoot = realpathOrNull(directory);
  const skills = [];
  const used = new Set();
  for (const skill of Array.isArray(loaded?.skills) ? loaded.skills : []) {
    if (skill?.disableModelInvocation) continue;
    const real = realpathOrNull(skill.filePath);
    // 符号链接逃逸：真实路径必须落在某个发现根里
    if (!real || !realRoots.some((root) => isWithin(root, real))) continue;
    if (used.has(skill.name)) continue;
    used.add(skill.name);
    skills.push({
      name: String(skill.name),
      description: String(skill.description || ''),
      filePath: skill.filePath,
      local: localRoot ? isWithin(localRoot, real) : false,
    });
  }
  return { skills, warnings };
}

/* ------------------------------------------------------------
   本地技能库
   ------------------------------------------------------------ */
class ProjectSkillStore {
  /** @param {string} dataDir 已解析的绝对数据目录 */
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.dir = path.join(dataDir, 'skills');
    this.manifestFile = path.join(this.dir, MANIFEST_FILE_NAME);
  }

  /* ---------------- 初始化 ---------------- */

  /** 建库目录 + 安全预装 create-skill（已存在绝不覆盖；失败不致命） */
  ensureLocal() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
    } catch {
      return false;
    }
    try {
      this.ensureBuiltin();
    } catch {
      /* 预装失败不该让技能库整个不可用 */
    }
    return true;
  }

  ensureBuiltin() {
    const skillDir = path.join(this.dir, CREATE_SKILL_NAME);
    const file = path.join(skillDir, 'SKILL.md');
    if (fs.existsSync(file)) return;
    const template = builtinSkillTemplate();
    if (!template) return;
    try {
      // 非递归 mkdir：目标已存在（含指向外部的符号链接）直接 EEXIST，不跟进去
      fs.mkdirSync(skillDir);
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
    if (!this.insideLocal(skillDir)) return;
    try {
      // 'wx'：目标已存在就失败，绝不覆盖作者改过的技能
      fs.writeFileSync(file, template, { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
  }

  /** 路径是否真的（解析符号链接后）落在本地技能库里 */
  insideLocal(target) {
    const root = realpathOrNull(this.dir);
    if (!root) return false;
    const resolved = realpathOrNull(target);
    if (!resolved) return false;
    return isWithin(root, resolved);
  }

  /* ---------------- 启用清单 ---------------- */

  readManifest() {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(this.manifestFile, 'utf8'));
    } catch {
      return {};
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const manifest = {};
    for (const [key, value] of Object.entries(raw)) {
      if (!Array.isArray(value)) continue;
      const names = [];
      for (const item of value) {
        if (typeof item !== 'string') continue;
        const name = item.trim();
        if (name && !names.includes(name)) names.push(name);
      }
      manifest[key] = names;
    }
    return manifest;
  }

  writeManifest(manifest) {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.manifestFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, this.manifestFile);
  }

  /** 某作品已保存的启用名字（未打开作品 → 空） */
  enabledNames(bookId) {
    const key = bookKey(bookId);
    if (!key) return [];
    return this.readManifest()[key] || [];
  }

  /* ---------------- 对外方法（同步） ---------------- */

  /**
   * 列出本地技能库与「当前作品」的启用状态。
   * 同步返回；未打开作品、没写过清单 → 全部 enabled: false。
   *
   * @param {string|null|undefined} bookId
   * @param {string[]} [extraPaths] 额外发现目录（全局 settings.skills）
   * @returns {{directory: string, skills: {name: string, description: string, enabled: boolean}[]}}
   */
  list(bookId, extraPaths = []) {
    const view = this.inspect(bookId, extraPaths);
    return {
      directory: view.directory,
      skills: view.skills.map(({ name, description, enabled }) => ({ name, description, enabled })),
    };
  }

  /**
   * 保存某作品的启用清单，返回和 list() 同形的视图。
   * 同步；名字必须是当前能发现到的技能，未知名字直接报错（不猜）。
   *
   * @param {string} bookId
   * @param {string[]} names
   * @param {string[]} [extraPaths]
   * @returns {{directory: string, skills: {name: string, description: string, enabled: boolean}[]}}
   */
  set(bookId, names, extraPaths = []) {
    const key = requireBookKey(bookId);
    if (!Array.isArray(names)) throw new Error('技能启用清单必须是字符串数组。');
    this.ensureLocal();
    const extra = normalizeExtraPaths(extraPaths);
    const { skills } = discoverProjectSkills(this.dir, extra);
    const known = new Set(skills.map((skill) => skill.name));
    const wanted = [];
    for (const raw of names) {
      if (typeof raw !== 'string') throw new Error('技能启用清单的每一项都必须是字符串。');
      const name = raw.trim();
      if (!name) continue;
      if (!known.has(name)) throw new Error(`没有名为「${name}」的技能，无法启用。`);
      if (!wanted.includes(name)) wanted.push(name);
    }
    const manifest = this.readManifest();
    manifest[key] = wanted;
    this.writeManifest(manifest);
    return this.list(bookId, extraPaths);
  }

  /**
   * 会话内检查用视图：比 list() 多带 filePath / warnings / enabledSkills。
   * 给 openExtensions 用，不是渲染层契约。
   *
   * @param {string|null|undefined} bookId
   * @param {string[]} [extraPaths]
   */
  inspect(bookId, extraPaths = []) {
    this.ensureLocal();
    const discovered = discoverProjectSkills(this.dir, extraPaths);
    const key = bookKey(bookId);
    const enabled = new Set(key ? this.enabledNames(key) : []);
    const skills = discovered.skills.map((skill) => ({ ...skill, enabled: enabled.has(skill.name) }));
    return {
      directory: this.dir,
      skills,
      enabledSkills: skills.filter((skill) => skill.enabled).map((skill) => skill.name),
      warnings: discovered.warnings,
    };
  }

  /**
   * 新建一个本地技能：只写 dataDir/skills/<name>/SKILL.md。
   * - 仅当本书启用了 create-skill 才允许（每次调用现查，禁用后旧会话也立刻失效）
   * - 词法 + 符号链接双重越界检查，绝不写到库外
   * - 不覆盖任何已存在的文件 / 目录；不自动启用；不执行脚本
   *
   * @param {string} bookId
   * @param {{name?: unknown, description?: unknown, body?: unknown}} input
   * @param {string[]} [extraPaths]
   * @returns {{name: string, description: string, path: string, directory: string, enabled: false}}
   */
  create(bookId, input = {}, extraPaths = []) {
    const key = requireBookKey(bookId);
    this.ensureLocal();
    if (!this.enabledNames(key).includes(CREATE_SKILL_NAME)) {
      throw new Error('本作品没有启用 create-skill，不能新建技能。请先在设置 → 技能里为当前作品启用它。');
    }
    // 额外发现目录只用于发现，不参与写入
    void extraPaths;

    const name = validateSkillName(input?.name);
    const description = validateSkillDescription(input?.description);
    const body = validateSkillBody(input?.body);

    const skillDir = path.join(this.dir, name);
    // 词法越界检查（name 已过规则，这里再兜一层）
    if (!isWithin(path.resolve(this.dir), path.resolve(skillDir))) {
      throw new Error('技能目录越界，已拒绝。');
    }
    try {
      // 非递归：已存在（包括符号链接）直接失败，避免跟进库外的目录
      fs.mkdirSync(skillDir);
    } catch (error) {
      if (error?.code === 'EEXIST') throw new Error(`技能「${name}」已存在，不能覆盖。`);
      throw new Error(`创建技能目录失败：${errorMessage(error)}`);
    }
    if (!this.insideLocal(skillDir)) {
      try {
        fs.rmdirSync(skillDir);
      } catch {
        /* ignore */
      }
      throw new Error('技能目录越界（疑似符号链接逃逸），已拒绝。');
    }

    const file = path.join(skillDir, 'SKILL.md');
    try {
      fs.writeFileSync(file, renderSkillFile({ name, description, body }), { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      try {
        fs.rmdirSync(skillDir);
      } catch {
        /* ignore */
      }
      if (error?.code === 'EEXIST') throw new Error(`技能「${name}」已存在，不能覆盖。`);
      throw new Error(`写入技能失败：${errorMessage(error)}`);
    }

    // 不自动启用：清单一个字节都不动
    return { name, description, path: file, directory: this.dir, enabled: false };
  }
}

/**
 * 本地项目技能库。同事有多个 dataDir 时各建各的，互不影响。
 * 同步无副作用地构造（目录在首次 list/set 时懒建）。
 *
 * @param {string} dataDir 数据目录（绝对路径，通常 app.getPath('userData')）
 */
export function ProjectSkills(dataDir) {
  const value = typeof dataDir === 'string' ? dataDir.trim() : '';
  if (!value) throw new Error('ProjectSkills 需要数据目录。');
  if (!path.isAbsolute(value)) throw new Error(`ProjectSkills 的数据目录必须是绝对路径：${value}`);
  return new ProjectSkillStore(path.resolve(value));
}

export { ProjectSkillStore };
export default ProjectSkills;
