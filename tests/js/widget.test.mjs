// widget.js 契约测试：桌面小部件睡眠记录注入与数据载入顺序。
// 断言依据：用户反馈「用桌面小部件记录睡眠后全部数据丢失，只剩一条新增睡眠记录」，
// 根因为注入早于 store.init() 载入数据，persist 以未载入的空数组覆盖 localStorage。

import { installDom } from './dom-stub.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

installDom();

const KEYS = [
  'jimbdhub_mood_records',
  'jimbdhub_medications',
  'jimbdhub_med_logs',
  'jimbdhub_sleep_records',
  'jimbdhub_events',
  'jimbdhub_med_history',
  'jimbdhub_med_groups'
];

// 预置用户真实数据：模拟用户长期使用后 localStorage 中已存在的全部数据。
const seed = {
  jimbdhub_mood_records: [{ id: 'r1', timestamp: 1000, value: 5 }],
  jimbdhub_medications: [{
    id: 'm1', name: '药', unit: '片', boxCount: 1, boardPerBox: 1, pillsPerBoard: 10, remainingPills: 10
  }],
  jimbdhub_med_logs: [{ id: 'l1', medicationId: 'm1', delta: -1, timestamp: 1000, remainingAfter: 9 }],
  jimbdhub_sleep_records: [{ id: 's1', startTime: 100, endTime: 200, quality: 3 }],
  jimbdhub_events: [{ id: 'e1', timestamp: 1000, title: '事件' }],
  jimbdhub_med_history: [],
  jimbdhub_med_groups: [],
  jimbdhub_db_version: 4
};
for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, JSON.stringify(v));

// 宿主桥桩：记录就绪通知次数，验证通知只在数据载入后才发出。
const readyCalls = [];
window.AndroidBridge = { onWidgetReady: () => readyCalls.push(Date.now()) };

const storeMod = await import('../../web/js/store.js');
const { store } = storeMod;
const { equal, ok } = await import('./assert.mjs');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STORE_SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'js', 'store.js'), 'utf8');

function raw(key) {
  return localStorage.getItem(key);
}

export const name = 'widget';

export const tests = [
  {
    name: '模块加载后不即时通知宿主就绪（避免空数据期注入）',
    fn() {
      equal(readyCalls.length, 0);
      equal(store.initialized, false);
    }
  },
  {
    name: '数据未载入前注入小部件睡眠记录不覆盖任何已存数据',
    async fn() {
      window.__widgetAddSleep({ startTime: 500, endTime: 600, quality: 0, interruptions: [], note: 'Widget' });
      // 等待可能存在的异步落盘（加密路线）落地后再检查
      await new Promise(r => setTimeout(r, 50));
      for (const key of KEYS) {
        equal(raw(key), JSON.stringify(seed[key]), `${key} 不应被空数据覆盖`);
      }
      equal(store.pendingPersist, true);
      equal(readyCalls.length, 0);
      // 新记录已进入内存，等待载入后合并
      equal(store.data.sleeps.length, 1);
      equal(store.data.sleeps[0].startTime, 500);
    }
  },
  {
    name: 'init 载入后合并历史数据与新记录，并统一落盘',
    async fn() {
      await store.init();
      equal(store.initialized, true);
      equal(store.pendingPersist, false);
      // 历史数据未被清空
      equal(store.data.records.length, 1);
      equal(store.data.meds.length, 1);
      equal(store.data.meds[0].remainingPills, 10);
      equal(store.data.logs.length, 1);
      equal(store.data.events.length, 1);
      // 历史睡眠 + 小部件新增睡眠都在，且按时间升序
      equal(store.data.sleeps.length, 2);
      equal(store.data.sleeps[0].startTime, 100);
      equal(store.data.sleeps[1].startTime, 500);
      // 落盘结果与内存一致
      equal(JSON.parse(raw('jimbdhub_mood_records')).length, 1);
      equal(JSON.parse(raw('jimbdhub_medications')).length, 1);
      equal(JSON.parse(raw('jimbdhub_sleep_records')).length, 2);
    }
  },
  {
    name: '数据载入完成后才通知宿主就绪，且仅一次',
    fn() {
      equal(readyCalls.length, 1);
    }
  },
  {
    name: '就绪后的写入照常立即落盘',
    async fn() {
      store.addSleep({ startTime: 700, endTime: 800, quality: 0 });
      await store.persist();
      equal(JSON.parse(raw('jimbdhub_sleep_records')).length, 3);
      equal(JSON.parse(raw('jimbdhub_mood_records')).length, 1);
    }
  },
  {
    name: 'store.js 不在模块顶层调用宿主就绪回调',
    fn() {
      // 就绪通知必须由 init() 末尾的 finishInitialization 发起，
      // 顶层调用会在数据未载入时触发注入，是本次数据丢失的根因。
      const topLevel = STORE_SRC.slice(STORE_SRC.indexOf("window.__widgetAddSleep"));
      const body = topLevel.slice(0, topLevel.indexOf('export function formatDateTime'));
      ok(!/onWidgetReady\(\)/.test(body));
      ok(/finishInitialization\(\)/.test(STORE_SRC));
    }
  },
  {
    // clearAll 是唯一允许在载入完成前落盘的入口：升级失败分支会 clearAll 后
    // continueInit，若被就绪守卫拦下，下次启动仍会读到无法升级的旧数据而陷入循环。
    name: 'clearAll 在载入完成前也必须真正清空磁盘',
    async fn() {
      localStorage.setItem('jimbdhub_mood_records', JSON.stringify([{ id: 'x', timestamp: 1 }]));
      localStorage.setItem('jimbdhub_sleep_records', JSON.stringify([{ id: 'y', startTime: 1, endTime: 2 }]));
      const fresh = await import('../../web/js/store.js?clearall');
      fresh.store.clearAll();
      await new Promise(r => setTimeout(r, 10));
      equal(JSON.parse(localStorage.getItem('jimbdhub_mood_records')).length, 0);
      equal(JSON.parse(localStorage.getItem('jimbdhub_sleep_records')).length, 0);
      equal(fresh.store.initialized, true);
    }
  }
];