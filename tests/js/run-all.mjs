// 测试运行器：收集 tests/js/*.test.mjs，每个文件在独立子进程中执行以隔离模块级单例状态
// （web/js 下的模块都持有模块作用域状态，例如 i18n 的当前语言、theme 的当前主题，
//  同一进程内连续 import 会让后一个套件看到前一个套件留下的状态）。
// 输出可被 pytest 解析的结果。
//
// 用法：
//   node tests/js/run-all.mjs               # 跑全部
//   node tests/js/run-all.mjs pk            # 只跑文件名含 pk 的套件
//   node tests/js/run-all.mjs --single pk   # 内部使用：单文件模式

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const args = process.argv.slice(2);
const singleMode = args.includes('--single');
const only = args.find(a => a !== '--single') || null;

function discover() {
  return fs.readdirSync(__dirname)
    .filter(f => f.endsWith('.test.mjs'))
    .sort()
    .map(f => path.join(__dirname, f));
}

function selectedFiles() {
  return discover().filter(f => !only || path.basename(f).includes(only));
}

function report(passed, failed, failures) {
  console.log('\n' + '='.repeat(60));
  if (failures.length) {
    console.log('失败详情：');
    for (const f of failures) {
      console.log(`\n[${f.suite}] ${f.name}`);
      console.log(`  ${f.detail}`);
    }
  }
  console.log(`\n汇总：通过 ${passed}，失败 ${failed}，共 ${passed + failed}`);
}

async function runSingle(file) {
  let passed = 0;
  let failed = 0;
  const failures = [];
  const mod = await import(`file://${file}`);
  const suiteName = mod.name || path.basename(file, '.test.mjs');
  const tests = mod.tests || [];
  console.log(`\n== ${suiteName} (${tests.length}) ==`);
  for (const t of tests) {
    try {
      await t.fn();
      passed += 1;
      console.log(`PASS ${suiteName} :: ${t.name}`);
    } catch (e) {
      failed += 1;
      const detail = e && e.stack ? e.stack.split('\n').slice(0, 6).join('\n    ') : String(e);
      failures.push({ suite: suiteName, name: t.name, message: e && e.message, detail });
      console.log(`FAIL ${suiteName} :: ${t.name}`);
      console.log(`    ${e && e.message}`);
    }
  }
  report(passed, failed, failures);
  return failed;
}

if (singleMode) {
  const files = selectedFiles();
  if (files.length === 0) {
    console.error(`未找到匹配的测试文件（过滤词：${only ?? '无'}）`);
    process.exit(1);
  }
  // 子进程只接收一个精确文件名
  const target = files.find(f => path.basename(f) === only) || files[0];
  const failed = await runSingle(target);
  process.exit(failed ? 1 : 0);
}

const files = selectedFiles();
if (files.length === 0) {
  console.error(`未找到匹配的测试文件（过滤词：${only ?? '无'}）`);
  process.exit(1);
}

let passed = 0;
let failed = 0;
const failures = [];

for (const file of files) {
  const res = spawnSync(
    process.execPath,
    [...process.execArgv, __filename, '--single', path.basename(file)],
    { encoding: 'utf8', cwd: __dirname }
  );
  const out = `${res.stdout || ''}${res.stderr || ''}`;
  process.stdout.write(out);
  const m = out.match(/汇总：通过 (\d+)，失败 (\d+)，共 (\d+)/);
  if (m) {
    passed += Number(m[1]);
    failed += Number(m[2]);
  } else {
    failed += 1;
    failures.push({
      suite: path.basename(file),
      name: '(套件崩溃)',
      message: out.slice(-800),
      detail: out.slice(-2000)
    });
  }
}

report(passed, failed, failures);
process.exit(failed ? 1 : 0);
