// 轻量测试运行器。
//
// 不引入 npm 依赖：每个测试文件导出 { name, tests: [{ name, fn }] }，
// run-all.mjs 收集并执行，输出逐条结果与汇总，退出码供 pytest 包装。
//
// 断言失败信息包含实际值，便于定位。

export class AssertionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AssertionError';
  }
}

function show(v) {
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number' || typeof v === 'boolean' || v == null) return String(v);
  if (v instanceof Error) return `${v.name}: ${v.message}`;
  try { return JSON.stringify(v); } catch { return String(v); }
}

export function ok(cond, msg = '期望为真') {
  if (!cond) throw new AssertionError(msg);
}

export function equal(actual, expected, msg = '') {
  const same = Object.is(actual, expected)
    || (typeof actual === 'number' && typeof expected === 'number'
      && Number.isNaN(actual) && Number.isNaN(expected));
  if (!same) {
    throw new AssertionError(`${msg ? msg + '：' : ''}期望 ${show(expected)}，实际 ${show(actual)}`);
  }
}

export function notEqual(actual, unexpected, msg = '') {
  if (Object.is(actual, unexpected)) {
    throw new AssertionError(`${msg ? msg + '：' : ''}期望不等于 ${show(unexpected)}`);
  }
}

export function deepEqual(actual, expected, msg = '') {
  if (!deepEqualValue(actual, expected)) {
    throw new AssertionError(`${msg ? msg + '：' : ''}期望 ${show(expected)}，实际 ${show(actual)}`);
  }
}

function deepEqualValue(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every(k => deepEqualValue(a[k], b[k]));
}

export function closeTo(actual, expected, eps = 1e-9, msg = '') {
  if (!Number.isFinite(actual) || Math.abs(actual - expected) > eps) {
    throw new AssertionError(`${msg ? msg + '：' : ''}期望约 ${expected}（误差 ${eps}），实际 ${show(actual)}`);
  }
}

export function greater(actual, expected, msg = '') {
  if (!(actual > expected)) {
    throw new AssertionError(`${msg ? msg + '：' : ''}期望 > ${show(expected)}，实际 ${show(actual)}`);
  }
}

export function less(actual, expected, msg = '') {
  if (!(actual < expected)) {
    throw new AssertionError(`${msg ? msg + '：' : ''}期望 < ${show(expected)}，实际 ${show(actual)}`);
  }
}

export function atLeast(actual, expected, msg = '') {
  if (!(actual >= expected)) {
    throw new AssertionError(`${msg ? msg + '：' : ''}期望 >= ${show(expected)}，实际 ${show(actual)}`);
  }
}

export function match(actual, re, msg = '') {
  if (typeof actual !== 'string' || !re.test(actual)) {
    throw new AssertionError(`${msg ? msg + '：' : ''}期望匹配 ${re}，实际 ${show(actual)}`);
  }
}

export function throws(fn, expectedPart, msg = '') {
  let threw = false;
  let err = null;
  try { fn(); } catch (e) { threw = true; err = e; }
  if (!threw) throw new AssertionError(`${msg ? msg + '：' : ''}期望抛出异常，但未抛出`);
  if (expectedPart && !String(err && err.message).includes(expectedPart)) {
    throw new AssertionError(`${msg ? msg + '：' : ''}期望异常包含 ${show(expectedPart)}，实际 ${show(err && err.message)}`);
  }
}