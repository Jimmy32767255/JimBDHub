// pk.js 药代动力学纯计算测试。
// 断言依据：模块头部约定（amount 为片数、质量 = amount × dosePerTablet）
// 与 pkShape / pkShapeIntegral / steadyStateDailyMean 的解析公式。

import { installDom } from './dom-stub.mjs';
installDom();

const pk = await import('../../web/js/pk.js');
const { equal, closeTo, ok, greater, less, deepEqual } = await import('./assert.mjs');

const HOUR = pk.HOUR_MS;
const DAY = pk.DAY_MS;

// 便于复用的标准药品：起效 1h、达峰 2h、半衰期 12h、每片 100mg
const MED = {
  id: 'm1',
  name: '测试药',
  doseAmount: 1,
  dosePerTablet: 100,
  onsetMinHours: 1,
  onsetMaxHours: 1,
  peakMinHours: 2,
  peakMaxHours: 2,
  halfLifeMinHours: 12,
  halfLifeMaxHours: 12
};

export const name = 'pk';

export const tests = [
  {
    name: 'rangeMid 优先取区间数组的中点',
    fn() {
      equal(pk.rangeMid({ onsetRangeHours: [2, 6] }, 'onsetRangeHours', 'a', 'b', 'c'), 4);
    }
  },
  {
    name: 'rangeMid 无区间数组时回退到 min/max 中点',
    fn() {
      equal(pk.rangeMid({ onsetMinHours: 1, onsetMaxHours: 5 }, 'x', 'onsetMinHours', 'onsetMaxHours', 'onsetHours'), 3);
    }
  },
  {
    name: 'rangeMid 仅有单值时返回该值',
    fn() {
      equal(pk.rangeMid({ onsetHours: 7 }, 'x', 'a', 'b', 'onsetHours'), 7);
    }
  },
  {
    name: 'rangeMid 全缺省时返回 fallback',
    fn() {
      equal(pk.rangeMid({}, 'x', 'a', 'b', 'c', 42), 42);
      equal(pk.rangeMid(null, 'x', 'a', 'b', 'c', 9), 9);
    }
  },
  {
    name: 'medianPkFor 取中点且保证达峰不早于起效',
    fn() {
      const r = pk.medianPkFor({
        onsetRangeHours: [1, 3],
        peakRangeHours: [2, 8],
        halfLifeRangeHours: [10, 20]
      });
      closeTo(r.onsetHours, 2);
      closeTo(r.peakHours, 5);
      closeTo(r.halfLifeHours, 15);
    }
  },
  {
    name: 'medianPkFor 在 peak < onset 时把 peak 抬到 onset',
    fn() {
      const r = pk.medianPkFor({ onsetHours: 6, peakHours: 2, halfLifeHours: 10 });
      equal(r.peakHours, 6);
    }
  },
  {
    name: 'medianPkFor 对非正半衰期回退到 12 小时',
    fn() {
      equal(pk.medianPkFor({ onsetHours: 1, peakHours: 2, halfLifeHours: 0 }).halfLifeHours, 12);
      equal(pk.medianPkFor({ onsetHours: 1, peakHours: 2, halfLifeHours: -5 }).halfLifeHours, 12);
    }
  },
  {
    name: 'pkShape 起效前为 0',
    fn() {
      const shape = { onsetHours: 2, peakHours: 4, halfLifeHours: 10 };
      equal(pk.pkShape(0, shape), 0);
      equal(pk.pkShape(1.9, shape), 0);
      equal(pk.pkShape(-1, shape), 0);
    }
  },
  {
    name: 'pkShape 上升段线性、峰值恰为 1',
    fn() {
      const shape = { onsetHours: 2, peakHours: 4, halfLifeHours: 10 };
      closeTo(pk.pkShape(3, shape), 0.5);
      closeTo(pk.pkShape(4, shape), 1);
    }
  },
  {
    name: 'pkShape 衰减段按半衰期指数下降',
    fn() {
      const shape = { onsetHours: 0, peakHours: 2, halfLifeHours: 10 };
      // 达峰后经过一个半衰期，值应约为 0.5
      closeTo(pk.pkShape(2 + 10, shape), 0.5, 1e-12);
      closeTo(pk.pkShape(2 + 20, shape), 0.25, 1e-12);
    }
  },
  {
    name: 'pkShapeIntegral 等于三角形面积加指数衰减积分',
    fn() {
      const shape = { onsetHours: 1, peakHours: 3, halfLifeHours: 12 };
      const expected = (3 - 1) / 2 + 12 / Math.LN2;
      closeTo(pk.pkShapeIntegral(shape), expected, 1e-12);
    }
  },
  {
    name: 'pkShapeIntegral 与数值积分一致',
    fn() {
      const shape = { onsetHours: 0.5, peakHours: 2.5, halfLifeHours: 8 };
      const step = 0.001;
      let numeric = 0;
      for (let t = 0; t < 400; t += step) numeric += pk.pkShape(t, shape) * step;
      closeTo(pk.pkShapeIntegral(shape), numeric, 1e-3);
    }
  },
  {
    name: 'doseMass 等于片数乘每片质量',
    fn() {
      equal(pk.doseMass({ amount: 2, dosePerTablet: 250 }), 500);
      // dosePerTablet 缺省时按 1 计
      equal(pk.doseMass({ amount: 3 }), 3);
      equal(pk.doseMass(null), 0);
    }
  },
  {
    name: 'concentrationParamsFor 缺少 Vd/F 时返回 null',
    fn() {
      equal(pk.concentrationParamsFor({}), null);
      equal(pk.concentrationParamsFor(null), null);
      equal(pk.concentrationParamsFor({ vdPerKg: 0.8 }), null);
      equal(pk.concentrationParamsFor({ vdPerKg: 0.8, bioavailability: 0 }), null);
      equal(pk.concentrationParamsFor({ vdPerKg: 0.8, bioavailability: 1.5 }), null);
    }
  },
  {
    name: 'concentrationParamsFor 按体重换算分布容积',
    fn() {
      const p = pk.concentrationParamsFor({ vdPerKg: 0.8, bioavailability: 0.9 }, 50);
      closeTo(p.vd, 40);
      equal(p.f, 0.9);
      equal(p.unit, 'mg/L');
    }
  },
  {
    name: 'concentrationParamsFor mmol/L 缺分子量时返回 null',
    fn() {
      equal(pk.concentrationParamsFor({ vdPerKg: 0.8, bioavailability: 1, therapeuticUnit: 'mmol/L' }), null);
      const p = pk.concentrationParamsFor({
        vdPerKg: 0.8, bioavailability: 1, therapeuticUnit: 'mmol/L', molarMass: 74, activeRatio: 2
      });
      equal(p.unit, 'mmol/L');
      equal(p.activeRatio, 2);
    }
  },
  {
    name: 'cmaxPerMass 按单位换算（mg/L 与 µg/mL 等值，ng/mL ×1000）',
    fn() {
      const base = { vd: 40, f: 1, unit: 'mg/L' };
      closeTo(pk.cmaxPerMass(base), 0.025);
      closeTo(pk.cmaxPerMass({ ...base, unit: 'µg/mL' }), 0.025);
      closeTo(pk.cmaxPerMass({ ...base, unit: 'ng/mL' }), 25);
    }
  },
  {
    name: 'cmaxPerMass 对 mmol/L 应用活性比与摩尔质量',
    fn() {
      const p = { vd: 40, f: 1, unit: 'mmol/L', molarMass: 74, activeRatio: 2 };
      closeTo(pk.cmaxPerMass(p), (1 / 40) * 2 / 74);
    }
  },
  {
    name: 'concentrationAt 忽略未来剂量并正确叠加',
    fn() {
      const params = { vd: 40, f: 1, unit: 'mg/L' };
      const shape = { onsetHours: 0, peakHours: 2, halfLifeHours: 10 };
      const t0 = 1000 * HOUR;
      const doses = [{ timestamp: t0, amount: 1, dosePerTablet: 100 }];
      // 峰值时刻：质量 100 × 形状 1 × 每 mg 峰浓度 1/40
      closeTo(pk.concentrationAt(doses, t0 + 2 * HOUR, params, shape), 100 * (1 / 40), 1e-9);
      // 未来剂量不参与计算
      equal(pk.concentrationAt(doses, t0 - HOUR, params, shape), 0);
    }
  },
  {
    name: 'effectValueAt 无浓度参数时回退为剂量质量',
    fn() {
      const shape = { onsetHours: 0, peakHours: 2, halfLifeHours: 10 };
      const t0 = 5000 * HOUR;
      const doses = [{ timestamp: t0, amount: 2, dosePerTablet: 50 }];
      closeTo(pk.effectValueAt(doses, t0 + 2 * HOUR, null, shape), 100, 1e-9);
    }
  },
  {
    name: 'steadyStateDailyMean 无剂量或时间表时返回 null',
    fn() {
      equal(pk.steadyStateDailyMean({ doseAmount: 0, schedule: ['08:00'] }), null);
      equal(pk.steadyStateDailyMean({ doseAmount: -1, schedule: [] }), null);
      equal(pk.steadyStateDailyMean(null), null);
      // 有剂量但无时间表：按每日一次处理（避免每日剂量被静默忽略）
      equal(pk.steadyStateDailyMean({ doseAmount: 1, schedule: [] }).dosesPerDay, 1);
    }
  },
  {
    name: 'steadyStateDailyMean 按每日总剂量与形状积分计算',
    fn() {
      const med = {
        doseAmount: 2, dosePerTablet: 100, schedule: ['08:00', '20:00'],
        onsetHours: 1, peakHours: 2, halfLifeHours: 12
      };
      const shape = pk.medianPkFor(med);
      const r = pk.steadyStateDailyMean(med, { params: null, pk: shape });
      const massPerDay = 2 * 100 * 2;
      closeTo(r.value, massPerDay * pk.pkShapeIntegral(shape) / 24, 1e-9);
      equal(r.dosesPerDay, 2);
      equal(r.concentration, false);
    }
  },
  {
    name: 'steadyStateDailyMean 有时间表但无 doseAmount 时按每日一次处理',
    fn() {
      const med = { doseAmount: 1, dosePerTablet: 100, schedule: ['08:00'], onsetHours: 1, peakHours: 2, halfLifeHours: 12 };
      const r = pk.steadyStateDailyMean(med, { params: null });
      equal(r.dosesPerDay, 1);
      equal(r.massPerDay, 100);
    }
  },
  {
    name: 'timeToReachTarget 起始已达标时立即返回',
    fn() {
      const shape = { onsetHours: 0, peakHours: 2, halfLifeHours: 10 };
      const t0 = 9000 * HOUR;
      // 起始这一剂在 onset=0 时初始形状值为 0，需有此前残留才可能“已达标”
      const r = pk.timeToReachTarget({
        target: 1,
        startDoses: [{ timestamp: t0, amount: 5, dosePerTablet: 100 }],
        previousDoses: [{ timestamp: t0 - HOUR, amount: 5, dosePerTablet: 100 }],
        params: null, pk: shape, startTs: t0
      });
      equal(r.ts, t0);
      equal(r.immediate, true);
    }
  },
  {
    name: 'timeToReachTarget 在单调上升段找到达标时刻',
    fn() {
      const shape = { onsetHours: 0, peakHours: 4, halfLifeHours: 100 };
      const t0 = 12000 * HOUR;
      // 峰值质量 100，目标 50 → 上升段一半处（2 小时）
      const r = pk.timeToReachTarget({
        target: 50,
        startDoses: [{ timestamp: t0, amount: 1, dosePerTablet: 100 }],
        params: null, pk: shape, startTs: t0, stepMs: 60000
      });
      closeTo((r.ts - t0) / HOUR, 2, 0.02);
      equal(r.immediate, false);
    }
  },
  {
    name: 'timeToReachTarget 目标不可达时标记 unreachable',
    fn() {
      const shape = { onsetHours: 0, peakHours: 2, halfLifeHours: 5 };
      const t0 = 15000 * HOUR;
      const r = pk.timeToReachTarget({
        target: 1e9,
        startDoses: [{ timestamp: t0, amount: 1, dosePerTablet: 100 }],
        params: null, pk: shape, startTs: t0, maxMs: 2 * DAY
      });
      equal(r.ts, null);
      equal(r.unreachable, true);
    }
  },
  {
    name: 'timeToReachTarget 非正目标返回 null',
    fn() {
      equal(pk.timeToReachTarget({ target: 0, startTs: 0 }), null);
      equal(pk.timeToReachTarget({ target: -5, startTs: 0 }), null);
    }
  },
  {
    name: 'plannedIntakeTimes 按时间表展开且严格落在开区间内',
    fn() {
      const med = { schedule: ['08:00', '20:00'] };
      const from = new Date(2026, 0, 1, 9, 0, 0).getTime();
      const to = new Date(2026, 0, 2, 9, 0, 0).getTime();
      const times = pk.plannedIntakeTimes(med, from, to);
      // 1/1 20:00 与 1/2 08:00
      equal(times.length, 2);
      ok(times.every(t => t > from && t < to));
      ok(times[0] < times[1]);
    }
  },
  {
    name: 'plannedIntakeTimes 无时间表或区间无效时返回空数组',
    fn() {
      deepEqual(pk.plannedIntakeTimes({ schedule: [] }, 0, 1000), []);
      deepEqual(pk.plannedIntakeTimes({ schedule: ['08:00'] }, 1000, 1000), []);
      deepEqual(pk.plannedIntakeTimes(null, 0, 1000), []);
    }
  },
  {
    name: 'plannedIntakeTimes 过滤非法时间格式',
    fn() {
      const med = { schedule: ['bad', '08:00', '25:99'] };
      const from = new Date(2026, 0, 1, 0, 0, 0).getTime();
      const to = new Date(2026, 0, 2, 0, 0, 0).getTime();
      const times = pk.plannedIntakeTimes(med, from, to);
      // 仅 '08:00' 合法
      equal(times.length, 1);
    }
  },
  {
    name: '常量与单位换算表符合约定',
    fn() {
      equal(HOUR, 3600000);
      equal(DAY, 86400000);
      equal(pk.MGL_PER_UNIT['mg/L'], 1);
      equal(pk.MGL_PER_UNIT['µg/mL'], 1);
      equal(pk.MGL_PER_UNIT['ng/mL'], 1000);
    }
  }
];