// 服药「误差」配对：把同一药品、同一自然日内计划摄入与实际摄入按时间顺序配对。
//
// 配对规则（与产品约定一致）：
// - 同一天内计划与实际数量相同时，按时间顺序一一对应；
// - 计划多于实际（漏服）时，**优先匹配靠前的**计划，剩余靠后的计划标记为「未服用」，
//   不参与误差计算（因为没有实际摄入可比）；
// - 实际多于计划（加服）时反过来，**从后往前**匹配，剩余靠前的实际摄入不参与误差计算。
//
// 本模块只做纯配对与分组，不涉及 DOM 与浓度计算，便于单独验证。

export const DAY_MS = 24 * 60 * 60 * 1000;

// 自然日键（按本地时区），用于「同一天内配对」
export function localDayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

// 药品键：优先 id，旧数据回退到名称
export function medKeyOf(dose) {
  return (dose && (dose.medicationId || dose.name)) || '';
}

function sortByTime(list) {
  return [...list].sort((a, b) => a.timestamp - b.timestamp);
}

// 将计划摄入与实际摄入配对。
// 返回 { pairs: [{ key, planned, actual }], missed: [plannedDose], extra: [actualDose] }
export function pairPlannedWithActual(plannedDoses = [], actualDoses = []) {
  const buckets = new Map();
  const bucketOf = (dose, field) => {
    const key = `${medKeyOf(dose)}|${localDayKey(dose.timestamp)}`;
    let b = buckets.get(key);
    if (!b) {
      b = { key: medKeyOf(dose), planned: [], actual: [] };
      buckets.set(key, b);
    }
    b[field].push(dose);
    return b;
  };

  plannedDoses.forEach(d => bucketOf(d, 'planned'));
  actualDoses.forEach(d => bucketOf(d, 'actual'));

  const pairs = [];
  const missed = [];
  const extra = [];

  buckets.forEach(bucket => {
    const p = sortByTime(bucket.planned);
    const a = sortByTime(bucket.actual);
    const n = Math.min(p.length, a.length);
    // 计划不多于实际时，从后往前对齐（多余的实际摄入是最靠前的几次）
    const alignFromEnd = a.length > p.length;
    for (let i = 0; i < n; i++) {
      const pi = alignFromEnd ? p.length - n + i : i;
      const ai = alignFromEnd ? a.length - n + i : i;
      pairs.push({ key: bucket.key, planned: p[pi], actual: a[ai] });
    }
    if (p.length > a.length) {
      // 漏服：靠后的计划没有对应实际摄入
      missed.push(...p.slice(n));
    } else if (a.length > p.length) {
      // 加服：靠前的实际摄入没有对应计划
      extra.push(...a.slice(0, a.length - n));
    }
  });

  pairs.sort((x, y) => x.actual.timestamp - y.actual.timestamp);
  missed.sort((x, y) => x.timestamp - y.timestamp);
  extra.sort((x, y) => x.timestamp - y.timestamp);
  return { pairs, missed, extra };
}

// 计划摄入时间戳：按该药 schedule 在 [fromTs, toTs) 内展开（本地时区）。
export function plannedTimesInRange(med, fromTs, toTs) {
  const schedule = Array.isArray(med && med.schedule) ? med.schedule : [];
  if (!schedule.length || !(toTs > fromTs)) return [];
  const minutes = schedule
    .map(s => String(s).split(':').map(Number))
    .filter(([h, m]) => Number.isFinite(h) && Number.isFinite(m) && h >= 0 && h < 24 && m >= 0 && m < 60)
    .map(([h, m]) => h * 60 + m)
    .sort((a, b) => a - b);
  if (!minutes.length) return [];

  const out = [];
  const start = new Date(fromTs);
  start.setHours(0, 0, 0, 0);
  const end = new Date(toTs);
  end.setHours(0, 0, 0, 0);
  for (let day = start.getTime(); day <= end.getTime(); day += DAY_MS) {
    minutes.forEach(m => {
      const ts = day + m * 60 * 1000;
      if (ts >= fromTs && ts <= toTs) out.push(ts);
    });
  }
  return out.sort((a, b) => a - b);
}
