// doseDiff.js 服药误差配对测试。
// 断言依据模块头部约定：同日配对；漏服优先匹配靠前的计划、剩余靠后标记未服用；
// 加服从后往前匹配、剩余靠前不参与误差计算。

import { installDom } from './dom-stub.mjs';
installDom();

const dd = await import('../../web/js/doseDiff.js');
const { equal, deepEqual, ok, closeTo } = await import('./assert.mjs');

const DAY = dd.DAY_MS;

function dayTs(y, m, d, h = 0, min = 0) {
  return new Date(y, m - 1, d, h, min, 0, 0).getTime();
}

function dose(id, ts, amount = 1) {
  return { medicationId: id, timestamp: ts, amount };
}

export const name = 'doseDiff';

export const tests = [
  {
    name: 'localDayKey 按本地自然日生成键',
    fn() {
      equal(dd.localDayKey(dayTs(2026, 3, 7, 0, 0)), '2026-3-7');
      equal(dd.localDayKey(dayTs(2026, 12, 31, 23, 59)), '2026-12-31');
    }
  },
  {
    name: 'medKeyOf 优先 id，回退名称',
    fn() {
      equal(dd.medKeyOf({ medicationId: 'a', name: 'b' }), 'a');
      equal(dd.medKeyOf({ name: 'b' }), 'b');
      equal(dd.medKeyOf(null), '');
    }
  },
  {
    name: '同日数量相等时按时间顺序一一对应',
    fn() {
      const t1 = dayTs(2026, 3, 7, 8, 0);
      const t2 = dayTs(2026, 3, 7, 20, 0);
      const r = dd.pairPlannedWithActual([dose('m1', t1), dose('m1', t2)], [dose('m1', t1), dose('m1', t2)]);
      equal(r.pairs.length, 2);
      equal(r.missed.length, 0);
      equal(r.extra.length, 0);
      equal(r.pairs[0].planned.timestamp, t1);
      equal(r.pairs[0].actual.timestamp, t1);
      equal(r.pairs[1].planned.timestamp, t2);
    }
  },
  {
    name: '漏服时优先匹配靠前的计划，靠后的计划记为 missed',
    fn() {
      const t1 = dayTs(2026, 3, 7, 8, 0);
      const t2 = dayTs(2026, 3, 7, 20, 0);
      const r = dd.pairPlannedWithActual([dose('m1', t1), dose('m1', t2)], [dose('m1', t1)]);
      equal(r.pairs.length, 1);
      equal(r.pairs[0].planned.timestamp, t1);
      equal(r.missed.length, 1);
      equal(r.missed[0].timestamp, t2);
      equal(r.extra.length, 0);
    }
  },
  {
    name: '加服时从后往前匹配，靠前的实际记为 extra',
    fn() {
      const t1 = dayTs(2026, 3, 7, 8, 0);
      const t2 = dayTs(2026, 3, 7, 20, 0);
      const t3 = dayTs(2026, 3, 7, 22, 0);
      const r = dd.pairPlannedWithActual(
        [dose('m1', t1), dose('m1', t2)],
        [dose('m1', t1), dose('m1', t2), dose('m1', t3)]
      );
      equal(r.pairs.length, 2);
      equal(r.pairs[0].planned.timestamp, t1);
      equal(r.pairs[0].actual.timestamp, t2);
      equal(r.pairs[1].planned.timestamp, t2);
      equal(r.pairs[1].actual.timestamp, t3);
      equal(r.extra.length, 1);
      equal(r.extra[0].timestamp, t1);
      equal(r.missed.length, 0);
    }
  },
  {
    name: '不同自然日的计划与实际不会配对',
    fn() {
      const d1 = dayTs(2026, 3, 7, 8, 0);
      const d2 = dayTs(2026, 3, 8, 8, 0);
      const r = dd.pairPlannedWithActual([dose('m1', d1), dose('m1', d2)], [dose('m1', d1), dose('m1', d2)]);
      equal(r.pairs.length, 2);
      equal(r.pairs[0].planned.timestamp, d1);
      equal(r.pairs[1].planned.timestamp, d2);
    }
  },
  {
    name: '不同药品即使同日也不配对',
    fn() {
      const t = dayTs(2026, 3, 7, 8, 0);
      const r = dd.pairPlannedWithActual([dose('m1', t)], [dose('m2', t)]);
      equal(r.pairs.length, 0);
      equal(r.missed.length, 1);
      equal(r.extra.length, 1);
    }
  },
  {
    name: '配对结果按实际摄入时间升序',
    fn() {
      const t1 = dayTs(2026, 3, 7, 8, 0);
      const t2 = dayTs(2026, 3, 7, 20, 0);
      const r = dd.pairPlannedWithActual([dose('m1', t1), dose('m1', t2)], [dose('m1', t2), dose('m1', t1)]);
      equal(r.pairs.length, 2);
      ok(r.pairs[0].actual.timestamp <= r.pairs[1].actual.timestamp);
    }
  },
  {
    name: '空输入返回空结果',
    fn() {
      const r = dd.pairPlannedWithActual([], []);
      equal(r.pairs.length, 0);
      equal(r.missed.length, 0);
      equal(r.extra.length, 0);
      const r2 = dd.pairPlannedWithActual();
      equal(r2.pairs.length, 0);
    }
  },
  {
    name: 'plannedTimesInRange 按时间表展开（含端点）',
    fn() {
      const med = { schedule: ['08:00', '20:00'] };
      const from = dayTs(2026, 3, 7, 8, 0);
      const to = dayTs(2026, 3, 7, 20, 0);
      const times = dd.plannedTimesInRange(med, from, to);
      equal(times.length, 2);
      equal(times[0], from);
      equal(times[1], to);
    }
  },
  {
    name: 'plannedTimesInRange 过滤非法时刻并排序',
    fn() {
      const med = { schedule: ['20:00', 'bad', '08:00', '24:00'] };
      const from = dayTs(2026, 3, 7, 0, 0);
      const to = dayTs(2026, 3, 8, 0, 0);
      const times = dd.plannedTimesInRange(med, from, to);
      equal(times.length, 2);
      equal(new Date(times[0]).getHours(), 8);
      equal(new Date(times[1]).getHours(), 20);
    }
  },
  {
    name: 'plannedTimesInRange 无时间表或区间无效返回空数组',
    fn() {
      deepEqual(dd.plannedTimesInRange({ schedule: [] }, 0, 1000), []);
      deepEqual(dd.plannedTimesInRange({ schedule: ['08:00'] }, 1000, 1000), []);
      deepEqual(dd.plannedTimesInRange(null, 0, 1000), []);
    }
  },
  {
    name: 'DAY_MS 等于 24 小时',
    fn() {
      equal(DAY, 24 * 60 * 60 * 1000);
    }
  }
];