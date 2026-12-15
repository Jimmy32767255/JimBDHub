// chart.js 可测部分：剂量提取、有效剂量合成、单剂药效终点、共享时间窗口。
// 断言依据：chart.js 头部约定与 pkEffect / effectEndTime 的解析式。
// 纯渲染函数（renderXxxChart）需要真实 DOM/SVG 布局，不在本套件覆盖；它们由 contracts 测试做导入契约校验。

import { installDom } from './dom-stub.mjs';
installDom();

const chart = await import('../../web/js/chart.js');
const { store } = await import('../../web/js/store.js');
const { equal, closeTo, ok, greater, less, deepEqual } = await import('./assert.mjs');

const HOUR = 3600000;
const DAY = 24 * HOUR;

function reset() {
  store.clearAll();
  store.data.medGroups = [];
}

export const name = 'chart';

export const tests = [
  {
    name: 'extractDoses 展平记录中的剂量并带上记录时间与备注',
    fn() {
      const records = [
        { timestamp: 1000, note: '早', doses: [{ name: 'A', amount: 1 }] },
        { timestamp: 2000, doses: [{ name: 'B', amount: 2 }, { name: 'C', amount: 3 }] },
        { timestamp: 3000 }
      ];
      const doses = chart.extractDoses(records);
      equal(doses.length, 3);
      equal(doses[0].timestamp, 1000);
      equal(doses[0].note, '早');
      equal(doses[1].amount, 2);
      equal(doses[2].name, 'C');
    }
  },
  {
    name: 'extractDoses 空记录返回空数组',
    fn() {
      deepEqual(chart.extractDoses([]), []);
    }
  },
  {
    name: 'getEffectiveDoses 合并实际剂量与选项中的预测剂量',
    fn() {
      reset();
      const records = [{ timestamp: 1000, doses: [{ name: 'A', amount: 1 }] }];
      const projected = [{ name: 'A', amount: 1, timestamp: 5000 }];
      const doses = chart.getEffectiveDoses(records, { projectedDoses: projected });
      // 无用药历史时不应生成虚拟剂量
      equal(doses.length, 2);
      equal(doses.filter(d => d.historical).length, 0);
    }
  },
  {
    name: 'getEffectiveDoses 无 medHistory 时不产生历史虚拟摄入',
    fn() {
      reset();
      store.data.medHistory = [];
      const doses = chart.getEffectiveDoses([{ timestamp: 1000, doses: [{ name: 'A', amount: 1 }] }]);
      equal(doses.length, 1);
    }
  },
  {
    name: 'effectEndTime 峰值后按半衰期衰减到阈值的时间可解析计算',
    fn() {
      reset();
      // amount=1, dosePerTablet=100 → mass=100；从峰值起衰减到 0.01 需 halfLife*log2(100/0.01) 小时
      const dose = {
        amount: 1, dosePerTablet: 100, timestamp: 0,
        peakMaxHours: 2, halfLifeMaxHours: 12
      };
      const end = chart.effectEndTime(dose, 0.01);
      const expectedHours = 2 + 12 * Math.log(100 / 0.01) / Math.LN2;
      closeTo(end, expectedHours * HOUR, 1);
    }
  },
  {
    name: 'effectEndTime 质量不超过阈值时退化为峰值时间点',
    fn() {
      reset();
      const dose = {
        amount: 0.00001, dosePerTablet: 1, timestamp: 0,
        peakMaxHours: 3, halfLifeMaxHours: 12
      };
      const end = chart.effectEndTime(dose, 0.01);
      equal(end, 3 * HOUR);
    }
  },
  {
    name: 'effectEndTime 半衰期非法时也退化为峰值时间点',
    fn() {
      reset();
      const dose = {
        amount: 1, dosePerTablet: 100, timestamp: 0,
        peakMaxHours: 4, halfLifeMaxHours: 0
      };
      equal(chart.effectEndTime(dose, 0.01), 4 * HOUR);
    }
  },
  {
    name: 'computeChartDisplayRange 无数据时仍返回有限区间',
    fn() {
      const range = chart.computeChartDisplayRange([], [], []);
      ok(Number.isFinite(range.displayMinTime));
      ok(Number.isFinite(range.displayMaxTime));
      greater(range.displayMaxTime, range.displayMinTime);
    }
  },
  {
    name: 'computeChartDisplayRange 显式 displayRange 保持给定上下界并含前后留白',
    fn() {
      const min = 10 * DAY;
      const max = 11 * DAY;
      const range = chart.computeChartDisplayRange([], [], [], [], {
        displayRange: { min, max }
      });
      // 默认前后各留白 6 小时
      equal(range.displayMinTime, min - 6 * HOUR);
      equal(range.displayMaxTime, max + 6 * HOUR);
    }
  },
  {
    name: 'computeChartDisplayRange displayRange 可关闭留白',
    fn() {
      const min = 10 * DAY;
      const max = 11 * DAY;
      const range = chart.computeChartDisplayRange([], [], [], [], {
        displayRange: { min, max, padStart: false, padEnd: false }
      });
      equal(range.displayMinTime, min);
      equal(range.displayMaxTime, max);
    }
  },
  {
    name: 'computeChartDisplayRange 覆盖睡眠与事件的极值',
    fn() {
      const base = 10 * DAY;
      const range = chart.computeChartDisplayRange(
        [{ timestamp: base + HOUR }],
        [{ startTime: base, endTime: base + 8 * HOUR }],
        [{ timestamp: base + 9 * HOUR }]
      );
      equal(range.displayMinTime, base - 6 * HOUR);
      equal(range.displayMaxTime, base + 9 * HOUR + 6 * HOUR);
    }
  },
  {
    name: 'computeChartDisplayRange 超长区间按 30 天上限截断并保留最新端',
    fn() {
      const base = 1000 * DAY;
      const range = chart.computeChartDisplayRange(
        [{ timestamp: base }, { timestamp: base + 200 * DAY }],
        [], []
      );
      less(range.displayMaxTime - range.displayMinTime, 30 * DAY + 1);
      closeTo(range.displayMaxTime, base + 200 * DAY + 6 * HOUR, 2);
    }
  },
  {
    name: 'computeChartDisplayRange 药效衰减延伸窗口但不越过 padEnd 允许的未来上限',
    fn() {
      reset();
      const base = 5000 * DAY;
      const dose = {
        timestamp: base,
        amount: 1,
        dosePerTablet: 100,
        peakMaxHours: 2,
        halfLifeMaxHours: 12
      };
      const range = chart.computeChartDisplayRange(
        [{ timestamp: base }], [], [], [dose]
      );
      const end = chart.effectEndTime(dose, chart.EFFECT_VISIBLE_THRESHOLD);
      // 显示上界应至少覆盖药效可见终点
      greater(range.displayMaxTime, end - 1);
      // 且不超过数据最大时间 + 7 天（允许的未来窗口）
      less(range.displayMaxTime, base + 7 * DAY + 1);
    }
  },
  {
    name: 'computeMoodValueRange 默认按数据自适应且不强制包含 0',
    fn() {
      const r = chart.computeMoodValueRange([
        { value: 4, type: 'mood' },
        { value: 6, type: 'mood' },
        { value: 5, type: 'mood' }
      ]);
      equal(r.auto, true);
      less(r.max, 10);
      greater(r.min, -10);
      // 关键需求：纯数据自适应，不强制 0 在范围内
      greater(r.min, 0);
      // 刻度覆盖数据范围
      less(r.min, 4);
      greater(r.max, 6);
      ok(r.ticks.length >= 2);
    }
  },
  {
    name: 'computeMoodValueRange 关闭自动范围时固定 -10~+10（步长 2）',
    fn() {
      const r = chart.computeMoodValueRange([{ value: 4, type: 'mood' }], { autoRange: false });
      equal(r.auto, false);
      equal(r.min, -10);
      equal(r.max, 10);
      equal(r.step, 2);
      deepEqual(r.ticks, [-10, -8, -6, -4, -2, 0, 2, 4, 6, 8, 10]);
    }
  },
  {
    name: 'computeMoodValueRange 混合期上下值与单点/贴边数据也能得到有效范围',
    fn() {
      const mixed = chart.computeMoodValueRange([
        { value: -2, mixed: true, mixedValue: 3, type: 'mood' }
      ]);
      equal(mixed.auto, true);
      less(mixed.min, -2);
      greater(mixed.max, 3);
      const single = chart.computeMoodValueRange([{ value: 5, type: 'mood' }]);
      less(single.min, 5);
      greater(single.max, 5);
      greater(single.max - single.min, 0);
      const edge = chart.computeMoodValueRange([{ value: 10, type: 'mood' }, { value: 9, type: 'mood' }]);
      equal(edge.max, 10);
      less(edge.min, 9);
      less(edge.max - edge.min, 2);
      ok(edge.ticks.length >= 2);
    }
  },
  {
    name: 'listEffectMedKeys 按药品库顺序列出药页并去重，filterDosesByMed 只保留当前药',
    fn() {
      reset();
      store.data.meds.push({ id: 'm2', name: '药B' }, { id: 'm1', name: '药A' });
      const doses = [
        { medicationId: 'm1', name: '药A', timestamp: 1 },
        { medicationId: 'm2', name: '药B', timestamp: 2 },
        { medicationId: 'm1', name: '药A', timestamp: 3 },
        { name: '旧药', timestamp: 4 }
      ];
      const pages = chart.listEffectMedKeys(doses, store.data.meds);
      deepEqual(pages.map(p => p.key), ['m2', 'm1', '旧药']);
      deepEqual(pages.map(p => p.name), ['药B', '药A', '旧药']);
      const onlyM1 = chart.filterDosesByMed(doses, 'm1');
      equal(onlyM1.length, 2);
      ok(onlyM1.every(d => d.medicationId === 'm1'));
      equal(chart.filterDosesByMed(doses, '旧药').length, 1);
      equal(chart.filterDosesByMed(doses, null).length, doses.length);
    }
  },
  {
    name: 'filterEffectMedPages 按名称/键忽略大小写筛选并支持空查询',
    fn() {
      const pages = [
        { key: 'm1', medicationId: 'm1', name: 'Lithium' },
        { key: 'm2', medicationId: 'm2', name: '药B' }
      ];
      deepEqual(chart.filterEffectMedPages(pages, '').map(p => p.key), ['m1', 'm2']);
      deepEqual(chart.filterEffectMedPages(pages, '  ').map(p => p.key), ['m1', 'm2']);
      deepEqual(chart.filterEffectMedPages(pages, 'lith').map(p => p.key), ['m1']);
      deepEqual(chart.filterEffectMedPages(pages, '药b').map(p => p.key), ['m2']);
      equal(chart.filterEffectMedPages(pages, '不存在').length, 0);
      equal(chart.filterEffectMedPages(null, 'x').length, 0);
    }
  },
  {
    name: 'computeChartGridColumns 按横屏宽度与可见数量决定列数且不产生空位',
    fn() {
      equal(chart.computeChartGridColumns(4, 700), 1);
      equal(chart.computeChartGridColumns(1, 1200), 1);
      equal(chart.computeChartGridColumns(2, 1200), 2);
      equal(chart.computeChartGridColumns(3, 1200), 2);
      equal(chart.computeChartGridColumns(4, 1200), 2);
      equal(chart.computeChartGridColumns(3, 1800), 3);
      equal(chart.computeChartGridColumns(4, 1800), 4);
      equal(chart.computeChartGridColumns(0, 1800), 1);
    }
  },
  {
    name: 'computeChartGridSpans 末行不足时用跨列填满整行',
    fn() {
      deepEqual(chart.computeChartGridSpans(4, 2), [1, 1, 1, 1]);
      deepEqual(chart.computeChartGridSpans(3, 2), [1, 1, 2]);
      deepEqual(chart.computeChartGridSpans(3, 3), [1, 1, 1]);
      deepEqual(chart.computeChartGridSpans(2, 4), [2, 2]);
      deepEqual(chart.computeChartGridSpans(5, 4), [1, 1, 1, 1, 4]);
      deepEqual(chart.computeChartGridSpans(6, 4), [1, 1, 1, 1, 2, 2]);
      deepEqual(chart.computeChartGridSpans(0, 2), []);
    }
  },
  {
    name: 'setChartSyncEnabled 与 registerChartWrap 幂等且不抛错',
    fn() {
      chart.setChartSyncEnabled(true);
      chart.setChartSyncEnabled(false);
      const fakeWrap = {
        scrollLeft: 0,
        listeners: {},
        addEventListener(type, fn) { this.listeners[type] = fn; }
      };
      chart.registerChartWrap(fakeWrap);
      ok(typeof fakeWrap.listeners.scroll === 'function');
      // 重复注册不应重复绑定或抛错
      chart.registerChartWrap(fakeWrap);
    }
  }
];
