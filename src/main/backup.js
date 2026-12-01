import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {crc32} from 'node:zlib';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import yauzl from 'yauzl';
import yazl from 'yazl';
import semver from 'semver';
import {roots, enabledFile, classify, check, portableSettings, replacementSettings, validatePayload, verifyOwners} from './backup-model.js';

const MiB = 1024 * 1024;
const MAX_ENTRY = 16 * MiB, MAX_TOTAL = 128 * MiB, MAX_ZIP = 144 * MiB, MAX_FILES = 10000;
const formatVersion = 1;
const product = 'miaowa-library';
const jsonBytes = v => Buffer.from(JSON.stringify(v));
const digest = b => createHash('sha256').update(b).digest('hex');
const refs = () => ({books:0, owners:new Set(), related:new Set()});
const stat = p => fs.lstatSync(p,{throwIfNoEntry:false});
function dir(p) {
  const s = stat(p);
  check(!s || s.isDirectory(), '数据路径不是普通目录（不能是链接）');
  return !!s;
}
function readRegular(p) {
  const s = stat(p);
  check(s?.isFile() && s.size <= MAX_ENTRY, '文件不是普通文件或超过 16 MiB');
  return fs.readFileSync(p);
}
function parse(bytes) {
  try {
    const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    // Bound object allocation and recursion, not just the compressed/uncompressed byte sizes.
    let depth=0, count=0, quoted=false;
    for (let i=0; i<text.length; i++) {
      const c=text[i];
      if (quoted) { if (c === '\\') i++; else if (c === '"') quoted=false; continue; }
      if (c === '"') quoted=true;
      else if (c === '[' || c === '{') { if (++depth > 80) throw new Error(); }
      else if (c === ']' || c === '}') depth--;
      else if (c !== ',' && c !== ':') continue;
      if (++count > 500000) throw new Error();
    }
    return JSON.parse(text);
  } catch { throw new Error('备份包含无效、过深或过大的 UTF-8 JSON'); }
}
function validVersion(version) { return typeof version === 'string' && semver.valid(version); }
function summary(meta) {
  return {ok:true, bookCount:meta.bookCount, includeSettings:meta.includeSettings, appVersion:meta.appVersion, formatVersion};
}
function inside(parent, target) {
  const rel = path.relative(parent,target);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
}
function bounded(size,total,count) {
  check(Number.isSafeInteger(size) && size >= 0 && size <= MAX_ENTRY && total <= MAX_TOTAL && count <= MAX_FILES, '备份超出安全限制（条目数、文件大小或解压总量）');
}
function recordName(names, name) {
  classify(name);
  // Check directories too: differing only by case would alias on Windows.
  let key = '';
  for (const part of name.split('/')) {
    key += '/' + part;
    const folded = key.toLowerCase();
    check(!names.has(folded) || (key !== '/'+name && names.get(folded) === key), '备份含重复路径或大小写冲突');
    names.set(folded,key);
  }
}

// Capture immutable buffers under the main-process write gate; ZIP compression can then yield.
export async function exportZip({file, dataDir, store, appVersion, includeSettings = false}) {
  check(validVersion(appVersion) && typeof includeSettings === 'boolean');
  check(dir(dataDir) && dir(store.dir));
  const destination = path.join(fs.realpathSync(path.dirname(file)),path.basename(file));
  check(path.extname(destination).toLowerCase() === '.zip' && !inside(fs.realpathSync(dataDir),destination) && !inside(fs.realpathSync(store.dir),destination), '请在数据目录及配置目录以外保存 .zip 文件');
  check(!stat(destination) || stat(destination).isFile(), '不能覆盖链接或目录');
  const files = new Map(), names = new Map(), state = refs();
  let total = 0;
  function add(name, bytes) {
    recordName(names,name);
    bounded(bytes.length, total += bytes.length, files.size + 2);
    validatePayload(name,parse(bytes),state);
    files.set(name,bytes);
  }
  function walk(name, remaining) {
    const root = path.join(dataDir,name);
    if (!dir(root)) return;
    for (const f of fs.readdirSync(root,{withFileTypes:true})) {
      const child = name + '/' + f.name;
      if (f.isDirectory() && remaining > 0) walk(child,remaining-1);
      else { classify(child); add(child,readRegular(path.join(dataDir,child))); }
    }
  }
  for (const name of roots) walk(name, name === 'snapshots' ? 1 : name === 'book-versions' ? 2 : 0);
  if (dir(path.join(dataDir,'skills')) && stat(path.join(dataDir,enabledFile))) add(enabledFile,readRegular(path.join(dataDir,enabledFile)));
  if (includeSettings) add('settings.json',jsonBytes(portableSettings(store.data)));
  verifyOwners(state);
  const meta = {product,formatVersion,appVersion,includeSettings,bookCount:state.books,
    files:Object.fromEntries([...files].map(([name,bytes])=>[name,digest(bytes)]))};
  const manifest = jsonBytes(meta);
  bounded(manifest.length,total + manifest.length,files.size+1);
  const tmp = path.join(path.dirname(destination),`.miaowa-${randomUUID()}.tmp`);
  try {
    const zip = new yazl.ZipFile();
    zip.addBuffer(manifest,'manifest.json',{mode:0o100600});
    // Queue deflaters lazily. Thousands of tiny revisions must not allocate thousands of zlib instances.
    for (const [name,bytes] of files) zip.addReadStreamLazy(name,{size:bytes.length,mode:0o100600},cb=>cb(null,Readable.from([bytes])));
    zip.on('error', err=>zip.outputStream.destroy(err));
    zip.end();
    await pipeline(zip.outputStream,fs.createWriteStream(tmp,{flags:'wx',mode:0o600}));
    fs.renameSync(tmp,destination);
    return summary(meta);
  } finally { fs.rmSync(tmp,{force:true}); }
}

async function unpack(file,stage,appVersion) {
  const s = stat(file);
  check(s?.isFile() && s.size <= MAX_ZIP, '必须选择不超过 144 MiB 的普通 ZIP 文件');
  const zip = await yauzl.openPromise(file,{lazyEntries:true,autoClose:false,strictFileNames:true,validateEntrySizes:true});
  const state = refs(), files = new Map(), names = new Map();
  let total=0, meta=null, settings=null;
  try {
    check(zip.entryCount > 0 && zip.entryCount <= MAX_FILES,'ZIP 条目数无效');
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      recordName(names,name);
      const type = (entry.externalFileAttributes >>> 16) & 0o170000;
      check(!entry.isEncrypted() && [0,8].includes(entry.compressionMethod) && (!type || type === 0o100000) && !(entry.externalFileAttributes & (0x10|0x400)), '不支持加密、目录、链接或特殊 ZIP 条目');
      bounded(entry.uncompressedSize,total += entry.uncompressedSize,files.size + 1);
      const stream = await zip.openReadStreamPromise(entry), chunks = [];
      let n=0;
      for await (const chunk of stream) {
        n += chunk.length;
        check(n <= entry.uncompressedSize,'解压大小不匹配');
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks,n);
      check(n === entry.uncompressedSize && crc32(bytes) === entry.crc32, 'ZIP 条目校验失败');
      const value = parse(bytes);
      if (name === 'manifest.json') {
        meta = value;
        check(meta?.product === product && meta.formatVersion === formatVersion,'未知的备份类型或格式版本');
        check(validVersion(meta.appVersion) && validVersion(appVersion) && !semver.gt(meta.appVersion,appVersion),'不能从更高版本导入，或应用版本无效');
        check(typeof meta.includeSettings === 'boolean' && Number.isSafeInteger(meta.bookCount) && meta.files && typeof meta.files === 'object' && !Array.isArray(meta.files));
      } else {
        const payload = validatePayload(name,value,state);
        files.set(name,digest(bytes));
        if (name === 'settings.json') settings=payload;
        else {
          const dst = path.join(stage,name);
          fs.mkdirSync(path.dirname(dst),{recursive:true});
          fs.writeFileSync(dst,jsonBytes(payload),{flag:'wx',mode:0o600});
        }
      }
    }
  } finally { zip.close(); }
  verifyOwners(state);
  check(meta && meta.bookCount === state.books && meta.includeSettings === !!settings && Object.keys(meta.files).length === files.size && [...files].every(([name,sum])=>Object.hasOwn(meta.files,name) && meta.files[name] === sum), '清单、作品数或 SHA-256 校验不匹配');
  return {meta, settings, names:[...files.keys()].filter(n=>n !== 'settings.json')};
}

function cleanTarget(dataDir) {
  check(dir(dataDir));
  for (const root of roots) {
    const p=path.join(dataDir,root);
    check(!dir(p) || fs.readdirSync(p).length === 0,'目标库不干净，请使用新的空书库');
  }
  check(!dir(path.join(dataDir,'skills')) || !stat(path.join(dataDir,enabledFile)), '目标库已有按书技能清单');
}

// Nothing is overwritten except the opted-in settings file, published by the last rename.
// Exclusive creation also protects new files if a second process races the clean check.
function commit({dataDir,store}, stage, plan) {
  cleanTarget(dataDir);
  const created=[], dirs=[];
  let configTmp=null, next=null;
  function ensureDir(p) {
    if (dir(p)) return;
    ensureDir(path.dirname(p)); fs.mkdirSync(p); dirs.push(p);
  }
  try {
    if (plan.settings) {
      check(dir(store.dir) && (!stat(store.file) || stat(store.file).isFile()),'配置目标不是普通文件');
      next = replacementSettings(store.data,plan.settings);
      configTmp = path.join(store.dir,`.miaowa-${randomUUID()}.tmp`);
      fs.writeFileSync(configTmp,jsonBytes(next),{flag:'wx',mode:0o600});
    }
    for (const name of plan.names) {
      const dst=path.join(dataDir,name);
      ensureDir(path.dirname(dst));
      fs.copyFileSync(path.join(stage,name),dst,fs.constants.COPYFILE_EXCL);
      created.push(dst);
    }
    if (configTmp) { fs.renameSync(configTmp,store.file); configTmp=null; store.data=next; }
  } catch (e) {
    const errors=[];
    for (const p of created.reverse()) try { fs.unlinkSync(p); } catch (err) { errors.push(err); }
    for (const p of dirs.reverse()) try { fs.rmdirSync(p); } catch (err) { errors.push(err); }
    if (errors.length) throw new Error('导入失败，部分新增数据无法撤销；未覆盖已有书本。请检查数据目录。',{cause:e});
    throw e;
  } finally { if (configTmp) fs.rmSync(configTmp,{force:true}); }
}

export async function importZip({file,dataDir,store,appVersion,confirm,checkClean}) {
  await checkClean(); cleanTarget(dataDir);
  const stage = fs.mkdtempSync(path.join(dataDir,'.miaowa-import-'));
  try {
    const plan = await unpack(file,stage,appVersion);
    const result = summary(plan.meta);
    if (!(await confirm(result))) return {ok:false,canceled:true};
    await checkClean();
    commit({dataDir,store},stage,plan);
    return result;
  } finally {
    // A cleanup malfunction after a successful commit must not masquerade as a failed restore.
    try { fs.rmSync(stage,{recursive:true,force:true}); } catch { console.warn('备份临时目录未能清理'); }
  }
}
