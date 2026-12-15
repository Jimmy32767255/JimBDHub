// store.js 数据层测试：CRUD、板级库存同步、备份校验、格式化。
// 断言依据：store 对象方法与 medInventory 一致性约定。

import { installDom } from './dom-stub.mjs';

installDom();

const storeMod = await import('../../web/js/store.js');
const { store, getMaxLoadedRecords, formatDateTime, formatDate, generateId, latestBodyWeightKg, DEFAULT_BODY_WEIGHT_KG } = storeMod;
const { equal, ok, deepEqual, closeTo, atLeast } = await import('./assert.mjs');

function reset() {
  store.clearAll();
  store.data.records = [];
  store.data.meds = [];
  store.data.logs = [];
  store.data.sleeps = [];
  store.data.events = [];
  store.data.medHistory = [];
  store.data.medGroups = [];
}

function med(over = {}) {
  return {
    name: '测试药',
    unit: '片',
    boxCount: 1,
    boardPerBox: 2,
    pillsPerBoard: 10,
    remainingPills: 15,
    ...over
  };
}

export const name = 'store';

export const tests = [
  {
    name: 'addRecord 生成 id 并按时间升序',
    fn() {
      reset();
      const a = store.addRecord({ timestamp: 200, value: 1 });
      const b = store.addRecord({ timestamp: 100, value: 2 });
      ok(a.id && b.id && a.id !== b.id);
      equal(store.data.records.length, 2);
      equal(store.data.records[0].timestamp, 100);
    }
  },
  {
    name: 'updateRecord 合并补丁，deleteRecord 移除',
    fn() {
      reset();
      const r = store.addRecord({ timestamp: 1, value: 1 });
      store.updateRecord(r.id, { value: 5 });
      equal(store.data.records[0].value, 5);
      store.deleteRecord(r.id);
      equal(store.data.records.length, 0);
    }
  },
  {
    name: 'addSleep / updateSleep / deleteSleep',
    fn() {
      reset();
      const s = store.addSleep({ startTime: 100, endTime: 200 });
      ok(s.id);
      store.updateSleep(s.id, { quality: 4 });
      equal(store.data.sleeps[0].quality, 4);
      store.deleteSleep(s.id);
      equal(store.data.sleeps.length, 0);
    }
  },
  {
    name: 'addEvent / updateEvent / deleteEvent',
    fn() {
      reset();
      const e = store.addEvent({ timestamp: 100, title: 't' });
      store.updateEvent(e.id, { title: 'x' });
      equal(store.data.events[0].title, 'x');
      store.deleteEvent(e.id);
      equal(store.data.events.length, 0);
    }
  },
  {
    name: 'addMed 建立板级明细且总和等于总剩余',
    fn() {
      reset();
      const m = store.addMed(med());
      ok(Array.isArray(m.boards));
      equal(m.boards.length, 2);
      equal(m.remainingPills, 15);
      equal(m.boards.reduce((s, b) => s + b.remaining, 0), 15);
    }
  },
  {
    name: 'updateMed 指定 boards 时同步总剩余',
    fn() {
      reset();
      const m = store.addMed(med());
      store.updateMed(m.id, { boards: [{ id: 'b1', remaining: 3, capacity: 10 }, { id: 'b2', remaining: 1, capacity: 10 }] });
      equal(store.data.meds[0].remainingPills, 4);
    }
  },
  {
    name: 'changeMedStock 扣减库存并写日志',
    fn() {
      reset();
      const m = store.addMed(med());
      store.changeMedStock(m.id, -2);
      equal(store.data.meds[0].remainingPills, 13);
      equal(store.data.logs.length, 1);
      equal(store.data.logs[0].delta, -2);
    }
  },
  {
    name: 'deleteLog 撤销对应库存变动',
    fn() {
      reset();
      const m = store.addMed(med());
      store.changeMedStock(m.id, -2);
      const log = store.data.logs[0];
      store.deleteLog(log.id);
      equal(store.data.meds[0].remainingPills, 15);
      equal(store.data.logs.length, 0);
    }
  },
  {
    name: 'deleteLogs 批量撤销并按一次通知',
    fn() {
      reset();
      const m = store.addMed(med());
      store.changeMedStock(m.id, -2);
      store.changeMedStock(m.id, -3);
      equal(store.data.meds[0].remainingPills, 10);
      store.deleteLogs(store.data.logs.map(l => l.id));
      equal(store.data.meds[0].remainingPills, 15);
    }
  },
  {
    name: 'addHistoricalLog 补录历史不重复扣库存',
    fn() {
      reset();
      const m = store.addMed(med());
      store.addHistoricalLog(m.id, { timestamp: 50, delta: -5, note: '历史' });
      equal(store.data.meds[0].remainingPills, 15);
      equal(store.data.logs[0].remainingAfter, 15);
    }
  },
  {
    name: 'validateBackup 校验结构',
    fn() {
      equal(store.validateBackup({ records: [], meds: [], logs: [] }), true);
      equal(store.validateBackup(null), false);
      equal(store.validateBackup({ records: {}, meds: [], logs: [] }), false);
      equal(store.validateBackup({ records: [], meds: [], logs: [], sleep: [] }), true);
      equal(store.validateBackup({ records: [], meds: [], logs: [], language: 1 }), false);
    }
  },
  {
    name: 'buildBackup 不写入设备专属自动备份设置',
    fn() {
      reset();
      store.addMed(med());
      const b = store.buildBackup();
      ok(b.theme);
      equal('autoBackupFolder' in b.theme, false);
      equal('autoBackupEnabled' in b.theme, false);
      equal('autoBackupMaxCount' in b.theme, false);
      equal(b.version, 4);
    }
  },
  {
    name: 'getRecordsInRange 支持对象区间与 week 快捷',
    fn() {
      reset();
      const now = Date.now();
      store.addRecord({ timestamp: now - 100, value: 1 });
      store.addRecord({ timestamp: now - 8 * 24 * 3600 * 1000, value: 2 });
      equal(store.getRecordsInRange({ start: now - 1000 }).length, 1);
      equal(store.getRecordsInRange('week').length, 1);
      equal(store.getRecordsInRange('all').length, 2);
    }
  },
  {
    name: 'getSleepsInRange 用重叠判定',
    fn() {
      reset();
      store.addSleep({ startTime: 0, endTime: 1000 });
      equal(store.getSleepsInRange({ start: 500, end: 600 }).length, 1);
      equal(store.getSleepsInRange({ start: 2000, end: 3000 }).length, 0);
    }
  },
  {
    name: 'addMedGroup 过滤无效条目并归一化数量',
    fn() {
      reset();
      const g = store.addMedGroup({ name: '组合', items: [{ medicationId: 'm1', amount: 0 }, { name: '无 id' }] });
      equal(g.items.length, 1);
      equal(g.items[0].amount, 1);
    }
  },
  {
    name: 'clearAll 清空全部数据',
    fn() {
      reset();
      store.addRecord({ timestamp: 1 });
      store.clearAll();
      equal(store.data.records.length, 0);
      equal(store.data.meds.length, 0);
    }
  },
  {
    name: 'getMaxLoadedRecords 对非法值回退 100',
    fn() {
      equal(getMaxLoadedRecords(), 100);
    }
  },
  {
    name: 'formatDateTime / formatDate 输出本地时间',
    fn() {
      const ts = new Date(2026, 2, 7, 9, 5, 0).getTime();
      equal(formatDateTime(ts), '2026-03-07 09:05');
      equal(formatDate(ts), '2026-03-07');
    }
  },
  {
    name: 'latestBodyWeightKg 取最新体重记录，无记录回退 70kg',
    fn() {
      reset();
      equal(latestBodyWeightKg(), 70);
      equal(DEFAULT_BODY_WEIGHT_KG, 70);
      store.addRecord({ timestamp: 1000, type: 'weight', value: 65.5 });
      store.addRecord({ timestamp: 3000, type: 'weight', value: 68 });
      store.addRecord({ timestamp: 2000, type: 'mood', value: 2 });
      store.addRecord({ timestamp: 4000, type: 'weight', value: 0 });
      store.addRecord({ timestamp: 5000, type: 'weight', value: 61 });
      equal(latestBodyWeightKg(), 61);
    }
  },
  {
    name: 'buildBackup 包含体重记录（沿用 records 数组）',
    fn() {
      reset();
      store.addRecord({ timestamp: 1000, type: 'weight', value: 72.5 });
      const b = store.buildBackup();
      ok(b.records.some(r => r.type === 'weight' && r.value === 72.5));
    }
  },
  {
    name: 'generateId 生成非空且唯一的字符串',
    fn() {
      const a = generateId();
      const b = generateId();
      ok(typeof a === 'string' && a.length > 0);
      ok(a !== b);
    }
  }
];