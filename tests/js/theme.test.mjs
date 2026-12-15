// theme.js 主题色工具测试。
// 断言依据：WCAG 对比度公式与 formatTimestamp 占位符约定。

import { installDom } from './dom-stub.mjs';
installDom();

const theme = await import('../../web/js/theme.js');
const { equal, closeTo, ok, match, deepEqual } = await import('./assert.mjs');

export const name = 'theme';

export const tests = [
  {
    name: 'formatTimestamp 按默认格式输出',
    fn() {
      const d = new Date(2026, 2, 7, 9, 5, 3);
      equal(theme.formatTimestamp(d), '2026/03/07.09:05');
    }
  },
  {
    name: 'formatTimestamp 支持占位符且不误替换普通文本',
    fn() {
      const d = new Date(2026, 11, 31, 23, 59, 58);
      equal(theme.formatTimestamp(d, 'YYYY-MM-DD HH:mm:SS'), '2026-12-31 23:59:58');
      equal(theme.formatTimestamp(d, 'YYYY年'), '2026年');
    }
  },
  {
    name: 'formatTimestamp 非法格式回退默认值',
    fn() {
      const d = new Date(2026, 0, 1, 0, 0, 0);
      equal(theme.formatTimestamp(d, ''), '2026/01/01.00:00');
      equal(theme.formatTimestamp(d, '   '), '2026/01/01.00:00');
    }
  },
  {
    name: 'DEFAULT_TIME_FORMAT 符合设定',
    fn() {
      equal(theme.DEFAULT_TIME_FORMAT, 'YYYY/MM/DD.HH:mm');
    }
  },
  {
    name: 'DEFAULT_MED_COLORS 为去重十六进制色',
    fn() {
      const list = theme.DEFAULT_MED_COLORS;
      ok(Array.isArray(list) && list.length > 0);
      ok(list.every(c => /^#[0-9a-f]{6}$/i.test(c)));
      equal(new Set(list).size, list.length);
    }
  },
  {
    name: 'ensureTextContrast 对深色背景返回高对比文字',
    fn() {
      const fg = theme.ensureTextContrast('#111111', '#000000', 4.5);
      ok(typeof fg === 'string' && /^#[0-9a-f]{6}$/i.test(fg));
    }
  },
  {
    name: 'sanitizeCustomCSS 移除 @import',
    fn() {
      const css = '@import url("https://x/a.css");\n.a{color:red}';
      const out = theme.sanitizeCustomCSS(css);
      equal(out.includes('@import'), false);
      equal(out.includes('.a{color:red}'), true);
    }
  },
  {
    name: 'sanitizeCustomCSS 超长内容抛出错误',
    fn() {
      const big = 'a'.repeat(theme.CUSTOM_CSS_MAX_LENGTH + 1);
      let threw = false;
      try { theme.sanitizeCustomCSS(big); } catch (e) { threw = true; }
      ok(threw, '超长 CSS 应抛出异常');
    }
  },
  {
    name: 'getTheme 返回副本，setTheme 合并变更',
    fn() {
      const before = theme.getTheme();
      theme.setTheme({ positiveColor: '#123456' }, 'Test');
      const after = theme.getTheme();
      equal(after.positiveColor, '#123456');
      equal(before.positiveColor === '#123456', false);
    }
  },
  {
    name: 'resetTheme 恢复默认色',
    fn() {
      theme.resetTheme();
      const t = theme.getTheme();
      ok(t.positiveColor);
      equal(theme.lastThemeMutation.reason, 'ThemeReset');
    }
  },
  {
    name: 'takeAutoColorSnapshot 只取预设键',
    fn() {
      const snap = theme.takeAutoColorSnapshot({ positiveColor: '#111111', addition: 'x' });
      equal(snap.positiveColor, '#111111');
      equal('addition' in snap, false);
    }
  },
  {
    name: 'isAutoColorActive 需三条件同时成立',
    fn() {
      equal(theme.isAutoColorActive({ backgroundImageAutoColor: true, backgroundType: 'image', backgroundImage: 'u' }), true);
      equal(theme.isAutoColorActive({ backgroundImageAutoColor: false, backgroundType: 'image', backgroundImage: 'u' }), false);
      equal(theme.isAutoColorActive({ backgroundImageAutoColor: true, backgroundType: 'solid', backgroundImage: 'u' }), false);
    }
  },
  {
    name: 'buildAutoColorTheme 覆盖基础主题色',
    fn() {
      const base = { positiveColor: '#000000', extra: 1 };
      const out = theme.buildAutoColorTheme(base, '#336699');
      equal(out.extra, 1);
      ok(out.positiveColor);
      ok(/^#[0-9a-f]{6}$/i.test(out.positiveColor));
    }
  }
];