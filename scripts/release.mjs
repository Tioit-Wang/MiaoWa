#!/usr/bin/env node
/* ============================================================
   妙蛙写作 · 发版脚本
   用法：
     node scripts/release.mjs 0.2.0                 # 正式版
     node scripts/release.mjs 0.2.0-beta.1          # 开发版（预发布）
     node scripts/release.mjs 0.2.0 --tag           # 顺便提交并打 tag
     node scripts/release.mjs 0.2.0 --tag --push    # 再推到远端
   不带参数：只打印当前版本与下一步。
   ============================================================ */
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgPath = path.join(root, 'package.json');
const cargoPath = path.join(root, 'crates/miaowa-core/Cargo.toml');

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const version = args.find((a) => !a.startsWith('--'));

const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));

if (!version) {
  const isPre = pkg.version.includes('-');
  console.log(`当前版本：${pkg.version}（${isPre ? '开发版' : '正式版'}）`);
  console.log('');
  console.log('下一步，二选一：');
  console.log('  node scripts/release.mjs 0.2.0 --tag --push          # 发正式版');
  console.log('  node scripts/release.mjs 0.2.0-beta.1 --tag --push   # 发开发版');
  process.exit(0);
}

const m = SEMVER.exec(version);
if (!m) {
  console.error(`版本号不合法：${version}`);
  console.error('要写成 0.2.0 或 0.2.0-beta.1 这种形式。');
  process.exit(1);
}

const isPrerelease = Boolean(m[4]);
const baseVersion = `${m[1]}.${m[2]}.${m[3]}`;
const tagName = `v${version}`;

// 工作区必须干净，除非 --force
if (flags.has('--tag')) {
  try {
    const dirty = execSync('git status --porcelain', { cwd: root, encoding: 'utf8' }).trim();
    if (dirty && !flags.has('--force')) {
      console.error('工作区不干净，先提交或 stash（或用 --force 跳过检查）：');
      console.error(dirty.split('\n').slice(0, 10).join('\n'));
      process.exit(1);
    }
  } catch {
    console.error('不是 git 仓库，无法打 tag');
    process.exit(1);
  }
}

// 1. package.json
pkg.version = version;
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
console.log(`✓ package.json → ${version}`);

// 2. Cargo.toml 只跟基础版本号（0.2.0-beta.1 → 0.2.0），crate 不吃预发布号
try {
  const cargo = readFileSync(cargoPath, 'utf8');
  const next = cargo.replace(/^version\s*=\s*"[^"]*"/m, `version = "${baseVersion}"`);
  if (next !== cargo) {
    writeFileSync(cargoPath, next, 'utf8');
    console.log(`✓ crates/miaowa-core/Cargo.toml → ${baseVersion}`);
  }
} catch {
  console.log('- 跳过 Cargo.toml（没找到）');
}

if (!flags.has('--tag')) {
  console.log('');
  console.log('版本号已改。确认无误后再：');
  console.log(`  git add -A && git commit -m "chore(release): ${tagName}"`);
  console.log(`  git tag ${tagName} && git push origin main ${tagName}`);
  process.exit(0);
}

// 3. 提交 + 打 tag
const label = isPrerelease ? '开发版' : '正式版';
try {
  execSync(`git add -A`, { cwd: root, stdio: 'inherit' });
  execSync(`git commit -m "chore(release): ${tagName}（${label}）"`, { cwd: root, stdio: 'inherit' });
  execSync(`git tag -a ${tagName} -m "妙蛙写作 ${version}（${label}）"`, { cwd: root, stdio: 'inherit' });
  console.log(`✓ 已提交并打 tag ${tagName}`);
} catch (err) {
  console.error('提交或打 tag 失败：', err.message);
  process.exit(1);
}

if (flags.has('--push')) {
  const branch = execSync('git rev-parse --abbrev-ref HEAD', { cwd: root, encoding: 'utf8' }).trim();
  execSync(`git push origin ${branch} ${tagName}`, { cwd: root, stdio: 'inherit' });
  console.log(`✓ 已推送 ${branch} 与 ${tagName}，Release 流水线会开始构建`);
} else {
  console.log('');
  console.log('还没推。推送后 Release 流水线才会跑：');
  console.log(`  git push origin HEAD ${tagName}`);
}
