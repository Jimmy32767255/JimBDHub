// 跨模块静态契约测试：解析 web/*.html 与 web/js/*.js / web/locales/*.json 源码，
// 校验多文件之间靠字符串（data-i18n 键、具名导入、元素 id、script 引用）建立的隐式契约。
// 这类破坏不会在单模块单元测试里暴露，但在浏览器运行时会直接表现为文案变键名、
// import 报 SyntaxError 或运行时 null 元素。
//
// 说明：本文件只读源码，不加载产品模块，因此无需 installDom。但按项目测试约定
// 仍统一 installDom()，避免与其它套件混跑时依赖外部遗留的全局状态。

import fs from 'node:fs';
import path from 'node:path';
import { installDom, REPO_ROOT, WEB_ROOT } from './dom-stub.mjs';

installDom();

const { equal, ok, deepEqual } = await import('./assert.mjs');

export const name = 'contracts';

const WEB = WEB_ROOT;
const JS_DIR = path.join(WEB, 'js');
const LOCALES_DIR = path.join(WEB, 'locales');

const jsFiles = fs.readdirSync(JS_DIR).filter(f => f.endsWith('.js')).sort();
const htmlFiles = fs.readdirSync(WEB).filter(f => f.endsWith('.html')).sort();
const jsSource = Object.fromEntries(
  jsFiles.map(f => [f, fs.readFileSync(path.join(JS_DIR, f), 'utf8')])
);
const htmlSource = Object.fromEntries(
  htmlFiles.map(f => [f, fs.readFileSync(path.join(WEB, f), 'utf8')])
);
const locales = Object.fromEntries(
  fs.readdirSync(LOCALES_DIR).filter(f => f.endsWith('.json')).sort()
    .map(f => [path.basename(f, '.json'), JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, f), 'utf8'))])
);

const ALL_HTML = Object.values(htmlSource).join('\n');
const ALL_JS = Object.values(jsSource).join('\n');

// ---- 通用提取器 ----
const isIdent = s => /^[A-Za-z_$][\w$]*$/.test(s);

function exportsOf(src) {
  const names = new Set();
  for (const m of src.matchAll(/export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)) {
    names.add(m[1]);
  }
  for (const m of src.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const raw of m[1].split(',')) {
      const part = raw.trim();
      if (!part) continue;
      const mm = part.match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
      if (mm) names.add(mm[2] || mm[1]);
    }
  }
  if (/export\s+default\b/.test(src)) names.add('default');
  return names;
}

const EXPORTS = Object.fromEntries(jsFiles.map(f => [f, exportsOf(jsSource[f])]));

function htmlIds(src) {
  const ids = new Set();
  for (const m of src.matchAll(/\bid\s*=\s*"([^"]+)"/g)) ids.add(m[1]);
  for (const m of src.matchAll(/\bid\s*=\s*'([^']+)'/g)) ids.add(m[1]);
  return ids;
}

const ALL_HTML_IDS = new Set();
for (const src of Object.values(htmlSource)) for (const id of htmlIds(src)) ALL_HTML_IDS.add(id);

function i18nKeysOf(src) {
  const keys = new Set();
  for (const m of src.matchAll(/data-i18n(?:-placeholder|-aria)?\s*=\s*"([^"]+)"/g)) keys.add(m[1]);
  return keys;
}

function localeKeysOf(src) {
  const keys = new Set();
  for (const m of src.matchAll(/\bt\(\s*'([^']+)'/g)) keys.add(m[1]);
  for (const m of src.matchAll(/\bt\(\s*"([^"]+)"/g)) keys.add(m[1]);
  return keys;
}

// 动态拼接的键（例如 `'page.' + hash`、`t('settings.autoLock.' + v)`）是模板前缀，
// 不构成静态键，扫描时把出现在字符串拼接左侧的片段剔除。
function isDynamicKeyFragment(key, src) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`['"]${escaped}['"]\\s*\\+`).test(src);
}

// 送的静态字面量 t() 键：排除动态拼接前缀，跳过 `t(key)` 变量调用（正则天然不匹配）。
// 已知缺陷 `mdexport.empty` 由下面专门的测试断言，这里不重复报，保持单一红点。
function staticTKeysOf(src) {
  const keys = localeKeysOf(src);
  return [...keys].filter(k => !isDynamicKeyFragment(k, src) && k !== 'mdexport.empty');
}

export const tests = [
  {
    name: '自测：提取器确实扫到了 HTML/JS/语言包（防止空转通过）',
    fn() {
      equal(htmlFiles.includes('index.html'), true, '应发现 web/index.html');
      equal(jsFiles.length >= 15, true, `发现 ${jsFiles.length} 个 JS 模块`);
      equal(Object.keys(locales).sort().join(','), 'en-US,zh-CN');
      // data-i18n 与 getElementById 是真实存在的约定，提取量不能为 0
      const htmlKeyCount = [...i18nKeysOf(ALL_HTML)].length;
      equal(htmlKeyCount >= 300, true, `HTML 提取到 ${htmlKeyCount} 个 data-i18n 键`);
      const importCount = [...ALL_JS.matchAll(/import\s*\{[^}]*\}\s*from\s*['"]\.\//g)].length;
      equal(importCount >= 20, true, `JS 提取到 ${importCount} 条具名相对导入`);
      equal(ALL_HTML_IDS.size >= 300, true, `HTML 提取到 ${ALL_HTML_IDS.size} 个 id`);
      equal(EXPORTS['store.js'].has('store'), true);
      equal(EXPORTS['sync.js'].has('lastSyncMutation'), true);
      equal(Object.keys(locales['zh-CN']).length >= 600, true);
    }
  },
  {
    name: 'HTML 的 data-i18n 键全部存在于 zh-CN 与 en-US',
    fn() {
      const missing = [];
      for (const [file, src] of Object.entries(htmlSource)) {
        for (const key of i18nKeysOf(src)) {
          for (const lang of ['zh-CN', 'en-US']) {
            if (!(key in locales[lang])) missing.push(`${file}: data-i18n="${key}" 缺于 ${lang}`);
          }
        }
      }
      deepEqual(missing, [], 'HTML 中存在语言包缺失的键');
    }
  },
  {
    name: 'JS 中所有静态字面量 t() 键存在于 zh-CN 与 en-US',
    fn() {
      const missing = [];
      for (const [file, src] of Object.entries(jsSource)) {
        for (const key of staticTKeysOf(src)) {
          for (const lang of ['zh-CN', 'en-US']) {
            if (!(key in locales[lang])) missing.push(`${file}: t('${key}') 缺于 ${lang}`);
          }
        }
      }
      deepEqual(missing, [], 'JS 中存在语言包缺失的 t() 键');
    }
  },
  {
    name: '回归：mdexport.js 不再引用缺失的 mdexport.empty 键',
    fn() {
      // 历史缺陷：buildMarkdown 曾调用 t('mdexport.empty')，而语言包只有 settings.mdexport.empty，
      // 导致「无记录导出 Markdown」时用户看到原始键名。产品已改调 settings.mdexport.empty，
      // 本测试锁定该修复：不允许再出现指向缺失键的调用点。
      // 注意子串陷阱：'settings.mdexport.empty' 以 'mdexport.empty' 结尾，
      // 因此必须用「前面不是 settings.」的精确匹配来判断。
      const src = jsSource['mdexport.js'];
      const badCalls = [...src.matchAll(/(?<!settings\.)t\('mdexport\.empty'/g)];
      const zh = locales['zh-CN'];
      const en = locales['en-US'];
      const hasKey = ('mdexport.empty' in zh) && ('mdexport.empty' in en);
      // 修复方式二选一：改调 settings.mdexport.empty（badCalls 为空），或补上 mdexport.empty 键
      ok(badCalls.length === 0 || hasKey,
        'web/js/mdexport.js 仍在调用缺失的 mdexport.empty 键，无记录导出时会显示原始键名');
      // 且确实改用可用的键
      ok(src.includes("t('settings.mdexport.empty')"),
        '空记录占位文案应调用 settings.mdexport.empty');
    }
  },
  {
    name: 'JS 具名导入的每个名字都能在目标模块的导出中找到',
    fn() {
      const problems = [];
      for (const [file, src] of Object.entries(jsSource)) {
        for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]\.\/([^'"]+)['"]/g)) {
          const target = m[2];
          if (!target.endsWith('.js')) continue;
          if (!(target in EXPORTS)) {
            problems.push(`${file}: 导入目标文件不存在 ./${target}`);
            continue;
          }
          const exported = EXPORTS[target];
          for (const raw of m[1].split(',')) {
            const part = raw.trim();
            if (!part || part.startsWith('//') || part.startsWith('/*')) continue;
            const name = part.split(/\s+as\s+/)[0].trim();
            if (!isIdent(name)) continue;
            if (!exported.has(name)) problems.push(`${file}: import { ${name} } from './${target}' 但该模块未导出`);
          }
        }
      }
      deepEqual(problems, [], '存在导入未导出名字的模块');
    }
  },
  {
    name: 'JS 相对导入的目标文件都存在',
    fn() {
      const missing = [];
      for (const [file, src] of Object.entries(jsSource)) {
        for (const m of src.matchAll(/from\s*['"](\.\/[^'"]+)['"]/g)) {
          const resolved = path.resolve(JS_DIR, m[1]);
          if (!fs.existsSync(resolved)) missing.push(`${file}: ./${m[1]} 不存在`);
        }
      }
      deepEqual(missing, []);
    }
  },
  {
    name: 'export 列表里的名字都有对应声明（防止导出拼写错误）',
    fn() {
      const problems = [];
      for (const [file, src] of Object.entries(jsSource)) {
        for (const m of src.matchAll(/export\s*\{([^}]*)\}/g)) {
          for (const raw of m[1].split(',')) {
            const part = raw.trim();
            if (!part) continue;
            const name = part.split(/\s+as\s+/)[0].trim();
            if (!isIdent(name)) continue;
            const decl = new RegExp(
              `(?:^|\\n)\\s*(?:export\\s+)?(?:async\\s+)?(?:function|const|let|var|class)\\s+${name.replace(/\$/g, '\\$')}\\b`
            );
            if (!decl.test(src) && !new RegExp(`(?:^|\\n)\\s*(?:const|let|var)\\s+\\{[^}]*\\b${name}\\b`).test(src)) {
              problems.push(`${file}: export { ${name} } 但未找到声明`);
            }
          }
        }
      }
      deepEqual(problems, []);
    }
  },
  {
    name: 'HTML 中 getElementById 用到的 id 均存在或由 JS 动态创建',
    fn() {
      const missing = [];
      for (const [file, src] of Object.entries(jsSource)) {
        for (const m of src.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) {
          const id = m[1];
          if (ALL_HTML_IDS.has(id)) continue;
          // 动态创建判定：源码里以字符串形式出现该 id（如 el.id = 'x' / createElement 后赋值），
          // 或存在模板拼接（`${id}` 片段）。
          const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const looksDynamic = new RegExp(`(['"\`])${escaped}\\1`).test(ALL_JS);
          if (!looksDynamic) missing.push(`${file}: getElementById('${id}') 在 HTML 与动态创建中都未找到`);
        }
      }
      deepEqual(missing, []);
    }
  },
  {
    name: 'HTML 引用的 web/js/*.js 脚本文件都存在',
    fn() {
      const missing = [];
      for (const [file, src] of Object.entries(htmlSource)) {
        for (const m of src.matchAll(/<script[^>]*\bsrc\s*=\s*["']([^"']+)["']/g)) {
          const ref = m[1];
          const resolved = path.resolve(WEB, ref);
          if (!fs.existsSync(resolved)) missing.push(`${file}: <script src="${ref}"> 指向的文件不存在`);
        }
        // 模块内 import 的图形/样式等静态资源不做全量校验；仅校验 HTML 直接引用。
      }
      deepEqual(missing, []);
    }
  },
  {
    name: '所有 HTML 里出现的 js 相对引用都指向存在的 JS 模块',
    fn() {
      const referenced = new Set();
      for (const src of Object.values(htmlSource)) {
        for (const m of src.matchAll(/(?:src|href)\s*=\s*["']([^"']*\.js)["']/g)) {
          referenced.add(m[1]);
        }
      }
      const missing = [...referenced]
        .filter(ref => !/^https?:|^data:/.test(ref))
        .filter(ref => !fs.existsSync(path.resolve(WEB, ref)));
      deepEqual(missing, []);
      ok(referenced.size >= 1, 'HTML 应至少引用一个 JS 模块');
    }
  },
  {
    name: '两个语言文件的键集合一致（契约兜底）',
    fn() {
      deepEqual(Object.keys(locales['zh-CN']).sort(), Object.keys(locales['en-US']).sort());
    }
  },
  {
    name: '语言包的值均为字符串且无「值等于键名」的未翻译残留',
    fn() {
      const bad = [];
      for (const [lang, table] of Object.entries(locales)) {
        for (const [key, value] of Object.entries(table)) {
          // 空字符串是刻意的：如英文无量词「条」(meds.logs.batchSelectedUnit)、
          // 中文无需 Dp/d 悬停说明 (samplingRate.full)，故不判空。
          if (typeof value !== 'string') bad.push(`${lang}: "${key}" 值不是字符串`);
          if (typeof value === 'string' && value === key) bad.push(`${lang}: "${key}" 的值等于键名（疑似未翻译）`);
        }
      }
      deepEqual(bad, []);
    }
  },
  {
    name: '语言包中 {param} 占位符命名在两种语言间一致',
    fn() {
      const placeholder = s => new Set([...String(s).matchAll(/\{(\w+)\}/g)].map(m => m[1]));
      const mismatch = [];
      for (const key of Object.keys(locales['zh-CN'])) {
        const zh = [...placeholder(locales['zh-CN'][key])].sort().join(',');
        const en = [...placeholder(locales['en-US'][key])].sort().join(',');
        if (zh !== en) mismatch.push(`${key}: zh{${zh}} vs en{${en}}`);
      }
      deepEqual(mismatch, []);
    }
  },
  {
    name: '每个 JS 模块的 import 路径都带 .js 扩展名（浏览器 ES Module 要求）',
    fn() {
      const bad = [];
      for (const [file, src] of Object.entries(jsSource)) {
        for (const m of src.matchAll(/from\s*['"](\.\/[^'"]+)['"]/g)) {
          if (!m[1].endsWith('.js')) bad.push(`${file}: ./${m[1]} 缺 .js 扩展名`);
        }
      }
      deepEqual(bad, []);
    }
  },
  {
    name: 'setTheme 的 Internal 理由不会触发自动备份（源码级契约）',
    fn() {
      // autobackup.js 依赖 reason === 'RestoreBackup' / 'Internal' 的跳过语义；
      // 若 theme.js 把内部更新改成其它理由，这条隐式契约会被悄悄破坏。
      ok(/reason\s*===\s*'RestoreBackup'\s*\|\|\s*reason\s*===\s*'Internal'/.test(jsSource['autobackup.js']),
        'autobackup 应显式跳过 RestoreBackup 与 Internal');
      ok(jsSource['theme.js'].includes("setTheme({ autoBackupEnabled: enabled }, 'Internal')")
        || jsSource['autobackup.js'].includes("'Internal'"),
        '自动备份自身设置应走 Internal 理由');
    }
  },
  {
    name: 'sync 与 autobackup 之间的事件理由字符串一致',
    fn() {
      // autobackup 依赖 sync 发出的 SyncEnabled / SyncDisabled 事件名；
      // 任一模块改名而另一模块未同步更新时，自动备份会静默失效。
      // 事件理由：SyncChange 为初始哨兵值（未发生真实开关事件前的缺省），
      // 真实开关事件只应是 SyncEnabled / SyncDisabled。
      const syncReasons = [...jsSource['sync.js'].matchAll(/reason:\s*'(Sync\w+)'/g)].map(m => m[1]);
      const eventReasons = [...new Set(syncReasons)].filter(r => r !== 'SyncChange').sort();
      deepEqual(eventReasons, ['SyncDisabled', 'SyncEnabled']);
      for (const reason of ['SyncEnabled', 'SyncDisabled']) {
        ok(jsSource['autobackup.js'].includes(`'${reason}'`), `autobackup 应引用 ${reason}`);
      }
      // 同步发出的 reason 必须能在自动备份的理由表中翻译
      for (const reason of ['SyncEnabled', 'SyncDisabled']) {
        ok(jsSource['autobackup.js'].includes(`${reason}: 'settings.backup.autoReason.`),
          `理由表应含 ${reason}`);
      }
    }
  },
  {
    name: 'unlock 与 app 之间的自动锁定超时哨兵值一致',
    fn() {
      // unlock.js 以 -1 永不、0 立即切后台、>0 空闲超时解释分钟数；
      // app.js 在未启用加密/未解锁时用 -1 关闭自动锁定。
      ok(/-1\s*\/\/\s*永不/.test(jsSource['unlock.js']) || jsSource['unlock.js'].includes('minutes < 0'),
        'unlock 应以负值表示永不');
      ok(/return\s+-1/.test(jsSource['app.js']), 'app 未解锁时应返回 -1');
      ok(jsSource['unlock.js'].includes('minutes === 0'), 'unlock 应特判 0 分钟');
    }
  },
  {
    name: 'autobackup 的文件名前缀与 native/pytest 侧约定一致（若存在）',
    fn() {
      const prefix = 'JimBDHub_AutoBackup_';
      ok(jsSource['autobackup.js'].includes(`'${prefix}'`), 'autobackup 前缀常量被改动');
      const elsewhere = [];
      const scanDirs = [WEB, path.join(REPO_ROOT, 'tests')];
      for (const dir of scanDirs) {
        if (!fs.existsSync(dir)) continue;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (!entry.isFile()) continue;
          const p = path.join(dir, entry.name);
          if (!/\.(py|mjs|js|kt|java|html)$/.test(entry.name)) continue;
          if (p === path.join(JS_DIR, 'autobackup.js')) continue;
          let text = '';
          try { text = fs.readFileSync(p, 'utf8'); } catch { continue; }
          if (text.includes('AUTO_BACKUP_FILE_PREFIX') && !text.includes(prefix)) {
            elsewhere.push(path.relative(REPO_ROOT, p));
          }
        }
      }
      deepEqual(elsewhere, [], '其它文件复制了不一致的前缀常量');
    }
  }
];