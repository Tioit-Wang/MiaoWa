/* ============================================================
   妙蛙写作 · 本地项目技能（按作品启用的本地技能库）
   主进程专用。刻意自包含：只碰 dataDir/skills，不 import settings.js
   （避免 settings → ai → settings 循环）。

   几条硬规矩：
   - 技能文件只存在 dataDir/skills/<name>/SKILL.md，不散落别处。
   - 启用清单按作品 id 单独存一个小文件（dataDir/skills/.enabled.json），
     与正文章节完全分开：不写书稿、不碰 settings.json、不并发写正文。
   - 不读取旧版 settings.skills 里的路径，也不迁移、修改外部技能文件。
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
import { randomUUID } from 'node:crypto';
import { parseFrontmatter } from '@earendil-works/pi-coding-agent';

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
  const rel = path.relative(root, target);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

function skillMetadata(file, text) {
  const { frontmatter } = parseFrontmatter(text);
  if (typeof frontmatter.description !== 'string' || !frontmatter.description.trim()) return null;
  const name = validateSkillName(frontmatter.name || path.basename(path.dirname(file)));
  return { name, description: frontmatter.description,
    ...(frontmatter['disable-model-invocation'] === true ? { disableModelInvocation: true } : {}) };
}

function limitSkillText(text) {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= MAX_BODY_BYTES) return text;
  const suffix = '\n\n[技能文件过长，已截断]';
  let end = MAX_BODY_BYTES - Buffer.byteLength(suffix);
  while ((bytes[end] & 0xc0) === 0x80) end--; // 不在 UTF-8 字符中间截断
  return bytes.toString('utf8', 0, end) + suffix;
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

  /** skills 本身必须是数据目录的普通子目录，不把链接的目的地当成新的信任根。 */
  localRoot(create = false) {
    if (!fs.lstatSync(this.dataDir).isDirectory()) throw new Error('技能库的数据目录不能是链接。');
    const parent = fs.realpathSync(this.dataDir);
    const root = path.join(parent, 'skills');
    if (create && !fs.lstatSync(root, { throwIfNoEntry: false })) fs.mkdirSync(root);
    if (!fs.lstatSync(this.dir).isDirectory() || path.relative(root, fs.realpathSync(this.dir)) !== '') {
      throw new Error('技能目录不是数据目录下的普通目录，已拒绝访问。');
    }
    return root;
  }

  /** 返回供主进程打开的固定路径；预装失败不妨碍浏览。 */
  ensureLocal() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.localRoot(true);
    try { this.#ensureBuiltin(); } catch { /* 不覆盖或修复用户文件 */ }
    return this.dir;
  }

  #ensureBuiltin() {
    const skillDir = path.join(this.dir, CREATE_SKILL_NAME);
    const file = path.join(skillDir, 'SKILL.md');
    const entry = fs.lstatSync(skillDir, { throwIfNoEntry: false });
    if (!entry) fs.mkdirSync(skillDir);
    else if (!entry.isDirectory()) return;
    if (!this.insideLocal(skillDir) || fs.lstatSync(file, { throwIfNoEntry: false })) return;
    const template = builtinSkillTemplate();
    if (!template) return;
    try {
      // 'wx'：目标已存在就失败，绝不覆盖作者改过的技能
      fs.writeFileSync(file, template, { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
  }

  /** 路径是否真的（解析符号链接后）落在本地技能库里 */
  insideLocal(target) {
    return isWithin(this.localRoot(), fs.realpathSync(target));
  }

  /** 读取普通文件；打开后用同一个描述符读取，不重新跟随路径。 */
  readLocalFile(file) {
    const stat = fs.lstatSync(file, { bigint: true });
    if (!stat.isFile() || !this.insideLocal(file)) throw new Error('技能文件不是库内普通文件。');
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    try {
      const opened = fs.fstatSync(fd, { bigint: true });
      if (opened.dev !== stat.dev || opened.ino !== stat.ino || !this.insideLocal(file)) throw new Error('技能路径已改变。');
      return fs.readFileSync(fd, 'utf8');
    } finally { fs.closeSync(fd); }
  }

  /** 先检查再解析：不能把目录交给会递归跟随符号链接的加载器。 */
  discover() {
    const skills = [], warnings = [], seen = new Set();
    const warn = (name, message) => warnings.push({ kind: 'skill', name, message });
    const load = (file) => {
      try {
        const meta = skillMetadata(file, this.readLocalFile(file));
        if (!meta || seen.has(meta.name)) return;
        seen.add(meta.name);
        skills.push({ ...meta, filePath: file });
      } catch { warn(path.relative(this.dir, file), '技能文件无效或无法安全读取，已跳过'); }
    };
    const scan = (dir) => {
      if (!fs.lstatSync(dir).isDirectory() || !this.insideLocal(dir)) return;
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      if (entries.some(e => e.name === 'SKILL.md' && e.isFile())) {
        load(path.join(dir, 'SKILL.md'));
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const child = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) { warn(path.relative(this.dir, child), '不跟随技能链接，已跳过'); continue; }
        if (entry.isDirectory()) scan(child);
        else if (dir === this.dir && entry.isFile() && entry.name.endsWith('.md')) load(child);
      }
    };
    try { scan(this.ensureLocal()); } catch { warn('skills', '无法安全读取固定技能目录'); }
    return { skills, warnings };
  }

  /* ---------------- 启用清单 ---------------- */

  readManifest() {
    let raw;
    try {
      raw = JSON.parse(this.readLocalFile(this.manifestFile));
    } catch {
      return Object.create(null);
    }
    const manifest = Object.create(null);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return manifest;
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
    this.localRoot();
    const existing = fs.lstatSync(this.manifestFile, { throwIfNoEntry: false });
    if (existing && !existing.isFile()) throw new Error('启用清单不是普通文件，不能覆盖。');
    const tmp = `${this.manifestFile}.${randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, this.manifestFile);
  }

  /** 某作品已保存的启用名字（未打开作品 → 空） */
  enabledNames(bookId) {
    const key = bookKey(bookId);
    if (!key) return [];
    return this.readManifest()[key] || [];
  }

  /* ---------------- 对外方法（同步） ---------------- */

  /** 无作品时只返回全局目录；有作品时附上本书的启用状态。 */
  list(bookId) {
    const view = this.inspect(bookId);
    return {
      directory: view.directory,
      skills: view.skills.map(({ name, description, enabled, disableModelInvocation }) => ({ name, description,
        ...(bookKey(bookId) ? { enabled } : {}), ...(disableModelInvocation ? { disableModelInvocation: true } : {}) })),
      warnings: view.warnings,
    };
  }

  /**
   * 保存某作品的启用清单，返回和 list() 同形的视图。
   * 同步；名字必须是当前能发现到的技能，未知名字直接报错（不猜）。
   *
   * @param {string} bookId
   * @param {string[]} names
   * @returns {{directory: string, skills: {name: string, description: string, enabled: boolean}[]}}
   */
  set(bookId, names) {
    const key = requireBookKey(bookId);
    if (!Array.isArray(names)) throw new Error('技能启用清单必须是字符串数组。');
    const { skills } = this.discover();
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
    return this.list(bookId);
  }

  /**
   * 会话内检查用视图：比 list() 多带 filePath / warnings / enabledSkills。
   * 给 openExtensions 用，不是渲染层契约。
   *
   * @param {string|null|undefined} bookId
   */
  inspect(bookId) {
    const discovered = this.discover();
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

  /** 模型工具和用户显式调用走不同入口；授权以调用时的书、清单和文件为准。 */
  readEnabled(bookId, name) { return this.#readSkill(bookId, name, false); }
  readExplicit(bookId, name) { return this.#readSkill(bookId, name, true); }

  #readSkill(bookId, name, explicit) {
    const skill = this.inspect(bookId).skills.find(s => s.name === name && s.enabled);
    if (!skill || (!explicit && skill.disableModelInvocation)) throw new Error(`技能「${name}」已关闭或不可用。`);
    const text = this.readLocalFile(skill.filePath);
    // 文件可能在扫描后被编辑；校验的必须是将要注入模型的这一份内容。
    const meta = skillMetadata(skill.filePath, text);
    if (meta?.name !== name || (!explicit && meta.disableModelInvocation)) throw new Error(`技能「${name}」已变更或不可用。`);
    return { text: limitSkillText(text), path: skill.filePath };
  }

  /**
   * 新建一个本地技能：只写 dataDir/skills/<name>/SKILL.md。
   * - 仅当本书启用了 create-skill 才允许（每次调用现查，禁用后旧会话也立刻失效）
   * - 词法 + 符号链接双重越界检查，绝不写到库外
   * - 不覆盖任何已存在的文件 / 目录；不自动启用；不执行脚本
   *
   * @param {string} bookId
   * @param {{name?: unknown, description?: unknown, body?: unknown}} input
   * @returns {{name: string, description: string, path: string, directory: string, enabled: false}}
   */
  create(bookId, input = {}) {
    const key = requireBookKey(bookId);
    const view = this.inspect(key);
    if (!view.skills.some(s => s.enabled && s.name === CREATE_SKILL_NAME && !s.disableModelInvocation)) {
      throw new Error('本作品没有启用 create-skill 的模型调用权限，不能新建技能。');
    }

    const name = validateSkillName(input?.name);
    const description = validateSkillDescription(input?.description);
    const body = validateSkillBody(input?.body);
    if (view.skills.some(skill => skill.name === name)) throw new Error(`技能「${name}」已存在，不能覆盖。`);
    // 保留旧清单，但不让新建技能悄悄继承已经失效的同名授权（包括其他作品）。
    if (Object.values(this.readManifest()).some(names => names.includes(name))) {
      throw new Error(`技能名「${name}」仍在作品启用清单中，请换一个名字。`);
    }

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
