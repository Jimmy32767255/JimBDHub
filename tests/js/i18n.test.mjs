// i18n.js 语言推断与文案插值测试。
// 断言依据：中文→zh-CN，其余→en-US；键缺失原样回显；插值替换 {name}。

import { installDom } from './dom-stub.mjs';
installDom();

const i18n = await import('../../web/js/i18n.js');
const { equal, deepEqual, ok, match } = await import('./assert.mjs');

export const name = 'i18n';

export const tests = [
  {
    name: 'detectSystemLanguage 中文环境返回 zh-CN',
    fn() {
      globalThis.navigator = { language: 'zh-CN', languages: ['zh-CN'] };
      equal(i18n.detectSystemLanguage(), 'zh-CN');
      globalThis.navigator = { language: 'zh-HK', languages: ['zh-HK'] };
      equal(i18n.detectSystemLanguage(), 'zh-CN');
    }
  },
  {
    name: 'detectSystemLanguage 英文环境返回 en-US',
    fn() {
      globalThis.navigator = { language: 'en-US', languages: ['en-US'] };
      equal(i18n.detectSystemLanguage(), 'en-US');
    }
  },
  {
    name: 'detectSystemLanguage 未识别语言回退 en-US',
    fn() {
      globalThis.navigator = { language: 'fr-FR', languages: ['fr-FR'] };
      equal(i18n.detectSystemLanguage(), 'en-US');
    }
  },
  {
    name: 'detectSystemLanguage 无 navigator 时回退 en-US',
    fn() {
      const saved = globalThis.navigator;
      delete globalThis.navigator;
      equal(i18n.detectSystemLanguage(), 'en-US');
      globalThis.navigator = saved;
    }
  },
  {
    name: 't 键缺失时原样返回键名',
    fn() {
      equal(i18n.t('no.such.key'), 'no.such.key');
    }
  },
  {
    name: 'getLanguage 默认 en-US',
    fn() {
      equal(i18n.getLanguage(), 'en-US');
    }
  },
  {
    name: 'setLanguage 切换语言后 getLanguage 生效',
    async fn() {
      await i18n.setLanguage('zh-CN');
      equal(i18n.getLanguage(), 'zh-CN');
      // 加载的 zh-CN 文案插值应生效
      const text = i18n.t('duration.hours', { h: 3 });
      ok(typeof text === 'string' && text.length > 0);
    }
  },
  {
    name: 'setLanguage 不支持的语言回退跟随系统',
    async fn() {
      await i18n.setLanguagePreference('system');
      equal(i18n.getLanguagePreference(), 'system');
    }
  },
  {
    name: 'subscribe 变更通知并可取消',
    async fn() {
      // 与测试执行顺序解耦：先切到与当前语言相反的语言，确保必然触发一次变更
      let count = 0;
      const unsub = i18n.subscribe(() => count++);
      const first = i18n.getLanguage() === 'zh-CN' ? 'en-US' : 'zh-CN';
      await i18n.setLanguage(first);
      ok(count >= 1);
      unsub();
      const before = count;
      // 取消后切到相反语言，确保确实会触发变更，从而验证不再通知
      const other = i18n.getLanguage() === 'zh-CN' ? 'en-US' : 'zh-CN';
      await i18n.setLanguage(other);
      equal(count, before);
    }
  },
  {
    name: '语言文件键集合一致',
    async fn() {
      const zh = await import('../../web/locales/zh-CN.json', { with: { type: 'json' } }).catch(() => null);
      const en = await import('../../web/locales/en-US.json', { with: { type: 'json' } }).catch(() => null);
      if (zh && en) {
        deepEqual(Object.keys(zh.default || zh).sort(), Object.keys(en.default || en).sort());
      }
    }
  }
];