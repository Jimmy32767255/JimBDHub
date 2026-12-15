// 「启动 ETE」：当某药当前药效已降到目标的阈值比例以下时，推算重新达到
// 目标药效还需要多久。结果在药效图中以「目标浓度横线 + 达标时刻竖虚线 + 标注」
// 呈现（见 chart.js），本模块只做纯计算，不涉及 DOM。
//
// 说明：
// - 只读计算，不写入任何记录、不改动库存；
// - 「目标」= 按该药「固定每日服药时间」计划长期服用后的稳态日均药效
//   （见 pk.steadyStateDailyMean，直接由每日总量与 PK 参数算出）；
// - 「当前药效」指评估时刻之前体内残留的药效；
// - 「还要多久」从评估时刻起、叠加后续计划服药一起推算（见 pk.timeToReachTarget）。

import { store, latestBodyWeightKg } from './store.js';
import { getTheme } from './theme.js';
import {
  medianPkFor,
  concentrationParamsFor,
  steadyStateDailyMean,
  effectValueAt,
  plannedIntakeTimes,
  timeToReachTarget,
  DAY_MS
} from './pk.js';

// 推算上限：超过这个时间仍未达标就按“无法在合理时间内达到”处理
const LOOKAHEAD_MS = 14 * DAY_MS;

function medDoseShape(med) {
  return {
    amount: Number(med.doseAmount) || 1,
    dosePerTablet: med.dosePerTablet ?? 1
  };
}

// 收集某药在 beforeTs 之前的实际摄入，用于计算残留药效。
// 注意匹配口径：药品对象用 id/name，剂量对象用 medicationId/name（旧记录可能没有 id）。
function doseBelongsToMed(dose, med) {
  if (!dose || !med) return false;
  if (dose.medicationId && med.id) return dose.medicationId === med.id;
  if (dose.name && med.name) return dose.name === med.name;
  return false;
}

function previousDosesFor(med, beforeTs) {
  const out = [];
  store.data.records.forEach(r => {
    (r.doses || []).forEach(d => {
      if (!doseBelongsToMed(d, med)) return;
      const ts = d.timestamp || r.timestamp;
      if (Number.isFinite(ts) && ts < beforeTs) {
        out.push({ amount: d.amount, dosePerTablet: d.dosePerTablet ?? med.dosePerTablet ?? 1, timestamp: ts });
      }
    });
  });
  return out;
}

// 计算某药在 atTs 时刻的 ETE 信息；不满足触发条件时返回 null。
// 该药没有固定服药计划时不存在“稳态目标”，直接返回 null。
export function computeEteForMed(med, atTs = Date.now()) {
  const theme = getTheme();
  if (theme.eteEnabled === false) return null;
  const thresholdPct = Number(theme.eteThresholdPercent);
  const pct = Number.isFinite(thresholdPct) && thresholdPct > 0 ? thresholdPct : 10;
  if (!med || !Array.isArray(med.schedule) || med.schedule.length === 0) return null;
  if (!(Number(med.doseAmount) > 0)) return null;
  if (!Number.isFinite(atTs)) return null;

  const params = concentrationParamsFor(med, latestBodyWeightKg());
  const pk = medianPkFor(med);
  const targetInfo = steadyStateDailyMean(med, { params, pk });
  if (!targetInfo || !(targetInfo.value > 0)) return null;

  const triggerValue = targetInfo.value * (pct / 100);
  const previous = previousDosesFor(med, atTs);
  const current = effectValueAt(previous, atTs, params, pk) || 0;
  // 药效仍高于触发阈值：不需要提示
  if (current > triggerValue) return null;

  // 从评估时刻起，叠加后续计划服药一起推算
  const shape = medDoseShape(med);
  const startDose = { ...shape, timestamp: atTs };
  // 只追加评估时刻之后的计划摄入：此前的实际服药已计入 previous，不能重复叠加
  const planned = plannedIntakeTimes(med, atTs, atTs + LOOKAHEAD_MS)
    .filter(ts => ts > atTs)
    .map(ts => ({ ...shape, timestamp: ts }));
  const reach = timeToReachTarget({
    target: targetInfo.value,
    startDoses: [startDose],
    plannedDoses: planned,
    previousDoses: previous,
    params,
    pk,
    startTs: atTs,
    maxMs: LOOKAHEAD_MS
  });
  if (!reach) return null;

  return {
    med,
    atTs,
    target: targetInfo.value,
    targetUnit: targetInfo.unit,
    concentration: targetInfo.concentration,
    triggerValue,
    thresholdPct: pct,
    current,
    reachTs: reach.ts,
    waitMs: reach.ts === null ? null : Math.max(0, reach.ts - atTs),
    unreachable: reach.ts === null
  };
}

// 为图表准备：对每种有服药计划的药品评估 ETE，返回需要显示的条目。
// 只读；药品没有计划或无目标值时会被自然跳过。
export function collectEteForChart(atTs = Date.now()) {
  if (getTheme().eteEnabled === false) return [];
  const items = [];
  store.data.meds.forEach(med => {
    const info = computeEteForMed(med, atTs);
    if (info) items.push(info);
  });
  return items;
}