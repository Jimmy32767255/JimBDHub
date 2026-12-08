// ete.js 测试：「启动 ETE」提示的触发条件、目标值与文案组装。
// 断言依据：ete.js 头部约定（目标=稳态日均浓度；当下=本次记录前的残留；还要多久=叠加后续计划）。

import { installDom } from './dom-stub.mjs';
installDom();

const ete = await import('../../web/js/ete.js');
const { store } = await import('../../web/js/store.js');
const { setTheme, resetTheme } = await import('../../web/js/theme.js');
const i18n = await import('../../web/js/i18n.js');
// 文案断言需要真实语言包；否则 t() 只返回键名。
await i18n.setLanguage('zh-CN');
const { equal, closeTo, ok, greater, less, deepEqual } = await import('./assert.mjs');

const HOUR = 3600000;

// 起效 1h、达峰 2h、半衰期 12h，每片 100mg，每天 08:00 一次
function makeMed(overrides = {}) {
  return {
    id: 'med-ete',
    name: 'ETE 测试药',
    doseAmount: 1,
    dosePerTablet: 100,
    schedule: ['08:00'],
    onsetMinHours: 1,
    onsetMaxHours: 1,
    peakMinHours: 2,
    peakMaxHours: 2,
    halfLifeMinHours: 12,
    halfLifeMaxHours: 12,
    ...overrides
  };
}

function reset() {
  store.clearAll();
  resetTheme();
  store.data.medGroups = [];
}

export const name = 'ete';

export const tests = [
  {
    name: '禁用药效提示时 computeEteForMed 返回 null',
    fn() {
      reset();
      const med = makeMed();
      store.data.meds.push(med);
      setTheme({ eteEnabled: false });
      equal(ete.computeEteForMed(med, 1000), null);
      setTheme({ eteEnabled: true });
    }
  },
  {
    name: '未配置服药时间表时返回 null',
    fn() {
      reset();
      const med = makeMed({ schedule: [] });
      store.data.meds.push(med);
      equal(ete.computeEteForMed(med, 1000), null);
    }
  },
  {
    name: '无剂量时返回 null',
    fn() {
      reset();
      const med = makeMed({ doseAmount: 0 });
      store.data.meds.push(med);
      equal(ete.computeEteForMed(med, 1000), null);
    }
  },
  {
    name: '药效仍高于触发阈值时不提示',
    fn() {
      reset();
      const med = makeMed();
      store.data.meds.push(med);
      // 记录一次服药后 2 小时（已达峰），浓度仍高，不应提示
      const recordTs = new Date(2026, 0, 1, 8, 30, 0).getTime();
      store.data.records.push({
        timestamp: recordTs - 2 * HOUR,
        type: 'medication',
        doses: [{ medicationId: med.id, name: med.name, amount: 1, dosePerTablet: 100 }]
      });
      equal(ete.computeEteForMed(med, recordTs), null);
    }
  },
  {
    name: '药效已低于阈值时返回完整 ETE 信息',
    fn() {
      reset();
      const med = makeMed();
      store.data.meds.push(med);
      // 上一次服药在 60 小时前，残留已降到阈值以下
      const recordTs = new Date(2026, 0, 2, 8, 0, 0).getTime();
      store.data.records.push({
        timestamp: recordTs - 60 * HOUR,
        type: 'medication',
        doses: [{ medicationId: med.id, name: med.name, amount: 1, dosePerTablet: 100 }]
      });
      const info = ete.computeEteForMed(med, recordTs);
      ok(info, '应触发 ETE 提示');
      greater(info.target, 0);
      equal(info.thresholdPct, 10);
      closeTo(info.triggerValue, info.target * 0.1, 1e-9);
      less(info.current, info.triggerValue);
      ok(Number.isFinite(info.waitMs));
      greater(info.waitMs, 0);
      equal(info.reachTs, recordTs + info.waitMs);
    }
  },
  {
    name: '阈值百分比可配置且影响触发值',
    fn() {
      reset();
      const med = makeMed();
      store.data.meds.push(med);
      setTheme({ eteThresholdPercent: 50 });
      const recordTs = new Date(2026, 0, 2, 8, 0, 0).getTime();
      store.data.records.push({
        timestamp: recordTs - 60 * HOUR,
        type: 'medication',
        doses: [{ medicationId: med.id, name: med.name, amount: 1, dosePerTablet: 100 }]
      });
      const info = ete.computeEteForMed(med, recordTs);
      ok(info);
      equal(info.thresholdPct, 50);
      closeTo(info.triggerValue, info.target * 0.5, 1e-9);
      resetTheme();
    }
  },
  {
    name: '非法阈值回退到 10%',
    fn() {
      reset();
      const med = makeMed();
      store.data.meds.push(med);
      setTheme({ eteThresholdPercent: -5 });
      const recordTs = new Date(2026, 0, 2, 8, 0, 0).getTime();
      store.data.records.push({
        timestamp: recordTs - 60 * HOUR,
        type: 'medication',
        doses: [{ medicationId: med.id, name: med.name, amount: 1, dosePerTablet: 100 }]
      });
      const info = ete.computeEteForMed(med, recordTs);
      if (info) equal(info.thresholdPct, 10);
      resetTheme();
    }
  },
  {
    name: 'collectEteForChart 无触发项时返回空数组',
    fn() {
      reset();
      const med = makeMed();
      store.data.meds.push(med);
      // 3 小时前刚服药，残留仍高于触发阈值，不应出现在图表条目里
      const atTs = new Date(2026, 0, 2, 8, 0, 0).getTime();
      store.data.records.push({
        timestamp: atTs - 3 * HOUR,
        type: 'medication',
        doses: [{ medicationId: med.id, name: med.name, amount: 1, dosePerTablet: 100 }]
      });
      deepEqual(ete.collectEteForChart(atTs), []);
    }
  },
  {
    name: 'collectEteForChart 汇总多种需提示药品，且只含有计划的药品',
    fn() {
      reset();
      const med = makeMed();
      const medNoPlan = makeMed({ id: 'med-ete-noplan', name: '无计划药', schedule: [] });
      const medTriggered = makeMed({ id: 'med-ete-2', name: '第二种药' });
      store.data.meds.push(med, medNoPlan, medTriggered);
      const atTs = new Date(2026, 0, 2, 8, 0, 0).getTime();
      // 两种有计划的药都久未服药，均应触发；无计划药永远不产生目标值
      for (const m of [med, medTriggered]) {
        store.data.records.push({
          timestamp: atTs - 60 * HOUR,
          type: 'medication',
          doses: [{ medicationId: m.id, name: m.name, amount: 1, dosePerTablet: 100 }]
        });
      }
      const items = ete.collectEteForChart(atTs);
      equal(items.length, 2);
      const ids = items.map(i => i.med.id).sort();
      deepEqual(ids, ['med-ete', 'med-ete-2']);
      // 每条都应带有图表绘制所需的字段
      for (const item of items) {
        ok(item.med);
        greater(item.target, 0);
        ok(Number.isFinite(item.triggerValue));
        ok(Number.isFinite(item.current));
        ok(item.reachTs === null || Number.isFinite(item.reachTs));
      }
    }
  },
  {
    name: 'collectEteForChart 禁用 ETE 时返回空数组',
    fn() {
      reset();
      const med = makeMed();
      store.data.meds.push(med);
      const atTs = new Date(2026, 0, 2, 8, 0, 0).getTime();
      store.data.records.push({
        timestamp: atTs - 60 * HOUR,
        type: 'medication',
        doses: [{ medicationId: med.id, name: med.name, amount: 1, dosePerTablet: 100 }]
      });
      setTheme({ eteEnabled: false });
      deepEqual(ete.collectEteForChart(atTs), []);
      setTheme({ eteEnabled: true });
      equal(ete.collectEteForChart(atTs).length, 1);
      resetTheme();
    }
  },
  {
    name: 'computeEteForMed 按药品 id 区分，不把其它药的记录算作残留',
    fn() {
      reset();
      const med = makeMed();
      const other = makeMed({ id: 'med-other', name: '其它药' });
      store.data.meds.push(med, other);
      const atTs = new Date(2026, 0, 2, 8, 0, 0).getTime();
      // 只有其它药在 1 小时前服过，本药已 60 小时未服
      store.data.records.push({
        timestamp: atTs - 1 * HOUR,
        type: 'medication',
        doses: [{ medicationId: other.id, name: other.name, amount: 1, dosePerTablet: 100 }]
      });
      store.data.records.push({
        timestamp: atTs - 60 * HOUR,
        type: 'medication',
        doses: [{ medicationId: med.id, name: med.name, amount: 1, dosePerTablet: 100 }]
      });
      const info = ete.computeEteForMed(med, atTs);
      ok(info, '其它药的高残留不应掩盖本药的低药效');
      less(info.current, info.triggerValue);
    }
  },
  {
    name: 'computeEteForMed 非法评估时刻返回 null',
    fn() {
      reset();
      const med = makeMed();
      store.data.meds.push(med);
      equal(ete.computeEteForMed(med, Number.NaN), null);
    }
  }
];
