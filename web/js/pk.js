// 药代动力学（PK）纯计算模块。
//
// 设计目标：把「单剂药效曲线形状」「真实血药浓度换算」「稳态日均浓度」
// 「从某一时刻起叠加后续计划服药后达到目标浓度的时间」等与 DOM 无关的数学
// 集中到这里，供 chart.js（绘图）、records.js（启动 ETE 提示）与将来的
// 报表功能共用，避免同一公式在多处各写一份而逐渐偏离。
//
// 约定：
// - 所有 amount 均表示「片/粒」数量，质量由 doseMass = amount × dosePerTablet 换算；
// - 「中值曲线」指起效/达峰/半衰期都取各自范围（min~max）的中点，用于表达
//   “平均水平”的估算，不同于图表上界（upper）/下界（lower）曲线。

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

// mg/L 与 µg/mL 数值相等；ng/mL 需 ×1000；mmol/L 需再乘 activeRatio / molarMass。
export const MGL_PER_UNIT = { 'mg/L': 1, 'µg/mL': 1, 'ng/mL': 1000 };

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function positive(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// 取范围中点；数组缺省时回退到单值字段，再回退到 fallback。
export function rangeMid(med, arrayKey, minKey, maxKey, singleKey, fallback = 0) {
  const arr = med ? med[arrayKey] : null;
  if (Array.isArray(arr) && arr.length >= 2) {
    const lo = num(arr[0], NaN);
    const hi = num(arr[1], NaN);
    if (Number.isFinite(lo) && Number.isFinite(hi)) return (lo + hi) / 2;
  }
  if (med && med[minKey] != null && med[maxKey] != null) {
    const lo = num(med[minKey], NaN);
    const hi = num(med[maxKey], NaN);
    if (Number.isFinite(lo) && Number.isFinite(hi)) return (lo + hi) / 2;
  }
  if (med && med[singleKey] != null) return num(med[singleKey], fallback);
  return fallback;
}

// 该药的「中值」PK 形状参数（起效/达峰/半衰期均取范围中点）。
export function medianPkFor(med) {
  const onset = rangeMid(med, 'onsetRangeHours', 'onsetMinHours', 'onsetMaxHours', 'onsetHours', 1);
  const peak = rangeMid(med, 'peakRangeHours', 'peakMinHours', 'peakMaxHours', 'peakHours', 2);
  const halfLife = rangeMid(med, 'halfLifeRangeHours', 'halfLifeMinHours', 'halfLifeMaxHours', 'halfLifeHours', 12);
  // 达峰不得早于起效，半衰期必须为正，否则后续积分/求根会退化
  return {
    onsetHours: Math.max(0, onset),
    peakHours: Math.max(Math.max(0, onset), peak),
    halfLifeHours: halfLife > 0 ? halfLife : 12
  };
}

// 单剂归一化形状：起效前为 0，起效~达峰线性上升，达峰后指数衰减。
export function pkShape(dtHours, pk) {
  const onset = Math.max(0, num(pk.onsetHours));
  const peak = Math.max(onset, num(pk.peakHours));
  const halfLife = positive(pk.halfLifeHours) || 12;
  if (dtHours < 0 || dtHours < onset) return 0;
  if (dtHours <= peak) {
    const denom = Math.max(0.1, peak - onset);
    return (dtHours - onset) / denom;
  }
  return Math.exp(-(dtHours - peak) * Math.LN2 / halfLife);
}

// 单剂归一化形状对时间的全积分（小时），解析解：
// 上升段三角形面积 (peak-onset)/2，衰减段 halfLife/ln2。
export function pkShapeIntegral(pk) {
  const onset = Math.max(0, num(pk.onsetHours));
  const peak = Math.max(onset, num(pk.peakHours));
  const halfLife = positive(pk.halfLifeHours) || 12;
  return (peak - onset) / 2 + halfLife / Math.LN2;
}

// 每片/粒的质量（mg 等）
export function doseMass(dose) {
  return num(dose && dose.amount) * (num(dose && dose.dosePerTablet) || 1);
}

// 真实血药浓度换算参数（Vd、F、单位）。缺少 Vd/F 时返回 null，
// 表示该药只能以“剂量质量”作为估算药效的纵轴。
export function concentrationParamsFor(med, bodyWeightKg = 70) {
  if (!med) return null;
  const vdPerKg = positive(med.vdPerKg);
  const f = Number(med.bioavailability);
  if (!vdPerKg) return null;
  if (!Number.isFinite(f) || f <= 0 || f > 1) return null;
  const weight = positive(bodyWeightKg) || 70;
  const unit = med.therapeuticUnit || med.concentrationUnit || 'mg/L';
  const molarMass = positive(med.molarMass);
  if (unit === 'mmol/L' && !molarMass) return null;
  return {
    vd: vdPerKg * weight,
    f,
    unit,
    molarMass,
    activeRatio: positive(med.activeRatio) || 1
  };
}

// 每 1 mg 剂量在各浓度单位下的峰浓度（单位：unit / mg）。
export function cmaxPerMass(params) {
  if (!params) return null;
  const cMgL = params.f / params.vd;
  if (params.unit === 'mmol/L') {
    return cMgL * params.activeRatio / params.molarMass;
  }
  return cMgL * (MGL_PER_UNIT[params.unit] ?? 1);
}

// 一组剂量在 ts 时刻的总浓度（按中值形状叠加）。
// doses: [{ timestamp, amount, dosePerTablet }]
export function concentrationAt(doses, ts, params, pk) {
  const perMass = cmaxPerMass(params);
  if (perMass === null) return null;
  let total = 0;
  (doses || []).forEach(d => {
    if (!d || !Number.isFinite(d.timestamp)) return;
    const dt = (ts - d.timestamp) / HOUR_MS;
    if (dt < 0) return;
    total += doseMass(d) * pkShape(dt, pk) * perMass;
  });
  return total;
}

// 药效“强度”：有浓度换算参数时返回真实血药浓度，否则回退到剂量质量（与图表纵轴一致）。
export function effectValueAt(doses, ts, params, pk) {
  if (params) return concentrationAt(doses, ts, params, pk);
  let total = 0;
  (doses || []).forEach(d => {
    if (!d || !Number.isFinite(d.timestamp)) return;
    const dt = (ts - d.timestamp) / HOUR_MS;
    if (dt < 0) return;
    total += doseMass(d) * pkShape(dt, pk);
  });
  return total;
}

// 稳态日均浓度：等同“按计划剂量长期服用、浓度达到稳态后的一天平均值”。
//
// 推导：周期性给药在稳态下，任一天的平均浓度 = (1/24h) × Σ(当天各次剂量峰浓度) × ∫形状
// 其中 ∫形状 = pkShapeIntegral（小时）。该式与剂量间隔无关，只依赖一天总剂量，
// 因此“每日总量稳定后的日均值”可以直接由每日总剂量算出，无需迭代模拟。
export function steadyStateDailyMean(med, options = {}) {
  const pk = options.pk || medianPkFor(med);
  const params = options.params !== undefined
    ? options.params
    : concentrationParamsFor(med, options.bodyWeightKg);
  const doseAmount = positive(med && med.doseAmount) || 0;
  const schedule = Array.isArray(med && med.schedule) ? med.schedule : [];
  const dosesPerDay = schedule.length > 0 ? schedule.length : (doseAmount > 0 ? 1 : 0);
  if (dosesPerDay <= 0 || doseAmount <= 0) return null;

  const perTablet = positive(med && med.dosePerTablet) || 1;
  const massPerDose = doseAmount * perTablet;
  const massPerDay = massPerDose * dosesPerDay;
  const integral = pkShapeIntegral(pk);

  if (params) {
    const perMass = cmaxPerMass(params);
    if (perMass === null) return null;
    return {
      value: massPerDay * perMass * integral / 24,
      unit: params.unit,
      concentration: true,
      dosesPerDay,
      massPerDay
    };
  }
  // 无 Vd/F：纵轴为“剂量质量”估算药效，单位无实际意义
  return {
    value: massPerDay * integral / 24,
    unit: null,
    concentration: false,
    dosesPerDay,
    massPerDay
  };
}

// 某时刻起（含该剂）叠加后续计划服药后，首次达到 target 的时间戳。
//
// 说明：从 startTs 开始的浓度由三部分组成——起始这一剂、startTs 之后的计划服药、
// 以及此前残留（previousDoses）。先以 stepMs 粗扫找到跨越点，再二分细化，
// 避免逐分钟模拟数十天带来的开销。
export function timeToReachTarget({
  target,
  startDoses = [],
  plannedDoses = [],
  previousDoses = [],
  params = null,
  pk,
  startTs,
  maxMs = 30 * DAY_MS,
  stepMs = 5 * 60 * 1000
}) {
  if (!(target > 0)) return null;
  const all = [...previousDoses, ...startDoses, ...plannedDoses];
  const at = ts => effectValueAt(all, ts, params, pk) || 0;
  const endTs = startTs + maxMs;
  const startValue = at(startTs);
  if (startValue >= target) return { ts: startTs, value: startValue, immediate: true };

  let prevTs = startTs;
  let prevVal = startValue;
  for (let ts = startTs + stepMs; ts <= endTs; ts += stepMs) {
    const val = at(ts);
    if (val >= target) {
      // 在 (prevTs, ts] 之间二分，精度 1 秒
      let lo = prevTs;
      let hi = ts;
      while (hi - lo > 1000) {
        const mid = (lo + hi) / 2;
        if (at(mid) >= target) hi = mid;
        else lo = mid;
      }
      return { ts: hi, value: at(hi), immediate: false };
    }
    prevTs = ts;
    prevVal = val;
  }
  return { ts: null, value: prevVal, immediate: false, unreachable: true };
}

// 从某药的计划表生成 [fromTs, toTs) 区间内的计划摄入时间戳（按时间升序）。
export function plannedIntakeTimes(med, fromTs, toTs) {
  const schedule = Array.isArray(med && med.schedule) ? med.schedule : [];
  if (schedule.length === 0 || !(toTs > fromTs)) return [];
  const times = schedule
    .map(s => String(s).split(':').map(Number))
    .filter(([h, m]) => Number.isFinite(h) && Number.isFinite(m))
    .map(([h, m]) => h * 60 + m)
    .sort((a, b) => a - b);
  if (times.length === 0) return [];

  const out = [];
  const startDay = new Date(fromTs);
  startDay.setHours(0, 0, 0, 0);
  const lastDay = new Date(toTs);
  lastDay.setHours(0, 0, 0, 0);
  for (let dayTs = startDay.getTime(); dayTs <= lastDay.getTime(); dayTs += DAY_MS) {
    times.forEach(minutes => {
      const ts = dayTs + minutes * 60 * 1000;
      if (ts > fromTs && ts < toTs) out.push(ts);
    });
  }
  return out.sort((a, b) => a - b);
}
