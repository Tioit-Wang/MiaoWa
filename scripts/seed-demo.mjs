#!/usr/bin/env node
/* ============================================================
   妙蛙写作 · 种一本 demo 书
   把 scripts/demo-book.json 交给 Rust 核心 write_book 落盘，
   这样写出来的文件一定符合 docs/DATA-MODEL.md 的规范化结果
   （字数重算、卷名补全、id 不丢）。

   用法：
     node scripts/seed-demo.mjs                 # 写进默认数据目录
     node scripts/seed-demo.mjs --data-dir=D:\稿子\妙蛙
     node scripts/seed-demo.mjs --force         # 已存在也覆盖
   ============================================================ */
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const demoPath = path.join(root, 'scripts/demo-book.json');

const args = process.argv.slice(2);
const force = args.includes('--force');
const dataArg = args.find((a) => a.startsWith('--data-dir='));
const dataDir = dataArg
  ? dataArg.slice('--data-dir='.length)
  : path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'MiaoWa', 'workspace');

const bin = path.join(
  root,
  'crates/miaowa-core/target/release',
  process.platform === 'win32' ? 'miaowa-core.exe' : 'miaowa-core'
);
if (!existsSync(bin)) {
  console.error(`找不到核心：${bin}\n先跑 pnpm run build:core`);
  process.exit(1);
}

const demo = JSON.parse(readFileSync(demoPath, 'utf8'));
const bookFile = path.join(dataDir, 'books', `${demo.id}.json`);
if (existsSync(bookFile) && !force) {
  console.log(`已存在 ${bookFile}`);
  console.log('要覆盖请加 --force');
  process.exit(0);
}

// 一个进程里把 ping / write_book / read_book 连着发
const lines = [
  { id: 1, cmd: 'ping', args: {} },
  { id: 2, cmd: 'write_book', args: { book: demo } },
  { id: 3, cmd: 'read_book', args: { id: demo.id } },
]
  .map((r) => JSON.stringify(r))
  .join('\n');

const proc = spawnSync(bin, [`--data-dir=${dataDir}`], {
  input: lines + '\n',
  encoding: 'utf8',
  windowsHide: true,
});

if (proc.error) {
  console.error('启动核心失败：', proc.error.message);
  process.exit(1);
}

const responses = String(proc.stdout || '')
  .split('\n')
  .map((l) => l.trim())
  .filter((l) => l.startsWith('{'))
  .map((l) => {
    try {
      return JSON.parse(l);
    } catch {
      return null;
    }
  })
  .filter(Boolean);

const byId = new Map(responses.map((r) => [r.id, r]));
const ping = byId.get(1);
const write = byId.get(2);
const read = byId.get(3);

if (!ping || !ping.ok) {
  console.error('核心无响应：', proc.stderr || '(no stderr)');
  process.exit(1);
}
if (!write || !write.ok) {
  console.error('写入失败：', write ? write.error : '没有返回');
  process.exit(1);
}
if (!read || !read.ok) {
  console.error('回读失败：', read ? read.error : '没有返回');
  process.exit(1);
}

// 用真实落盘的结果做汇报，不用源文件
const book = read.data;
const words = (book.chapters || []).reduce((a, c) => a + (c.words || 0), 0);
const vols = [];
for (const c of book.chapters || []) {
  if (vols[vols.length - 1] !== c.vol) vols.push(c.vol);
}

console.log(`核心版本 ${ping.data.version}`);
console.log(`数据目录 ${ping.data.dataDir}`);
console.log('');
console.log(`《${book.title}》 · ${book.genre} · ${book.status}`);
console.log(`  卷    ${vols.join(' / ')}`);
console.log(`  章节  ${book.chapters.length} 章，共 ${words} 字`);
for (const c of book.chapters) {
  const mark = { draft: '草稿', revise: '修订中', final: '已定稿' }[c.state] || c.state;
  console.log(`        [${mark}] ${c.title}（${c.words} 字）`);
}
console.log(`  角色  ${book.roles.length} 个，近况 ${book.roles.reduce((a, r) => a + r.states.length, 0)} 条`);
for (const r of book.roles) {
  console.log(`        ${r.name}${r.sub ? ' / ' + r.sub : ''}${r.main ? '（主角）' : ''} · ${r.states.length} 条近况`);
}
console.log(`  设定  ${book.lore.length} 条`);
const cats = {};
for (const l of book.lore) cats[l.cat] = (cats[l.cat] || 0) + 1;
console.log(`        ${Object.entries(cats).map(([k, v]) => `${k}×${v}`).join('、')}`);
console.log('');
console.log(`已写入 ${bookFile}`);
