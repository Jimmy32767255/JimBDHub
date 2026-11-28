// 「启动 ETE」：记录服药时，若当下药效已降到目标的阈值比例以下，提示距离
// 重新达到目标药效还要多久。
//
// 说明：
// - 这是只读的辅助提示，不写入任何记录、不改动库存；
// - 「目标」= 按该药「固定每日服药时间」计划长期服用后的稳态日均浓度
//   （见 pk.steadyStateDailyMean，直接由每日总量与 PK 参数算出）；
// - 「当下药效」指本次记录之前体内残留的药效，不含正要记录的这一剂；
// - 「还要多久」从本次服药开始，叠加后续计划服药一起推算（见 pk.timeToReachTarget）。

import { store, formatDateTime, formatDuration } from './store.js';
import { t } from './i18n.js';
import { getTheme } from './theme.js';
import {
  medianPkFor,
  concentrationParamsFor,
  steadyStateDailyMean,
  effectValueAt,
  plannedIntakeTimes,
  timeToReachTarget,
  HOUR_MS,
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

// 收集某药在 beforeTs 之前的实际摄入（含用药历史生成的虚拟摄入），
// 用于计算“当下残留药效”。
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

// 计算某药在 recordTs 时刻的 ETE 信息；不满足触发条件时返回 null。
export function computeEteForMed(med, recordTs) {
  const theme = getTheme();
  if (theme.eteEnabled === false) return null;
  const thresholdPct = Number(theme.eteThresholdPercent);
  const pct = Number.isFinite(thresholdPct) && thresholdPct > 0 ? thresholdPct : 10;
  if (!med || !Array.isArray(med.schedule) || med.schedule.length === 0) return null;
  if (!(Number(med.doseAmount) > 0)) return null;

  const params = concentrationParamsFor(med, theme.bodyWeightKg);
  const pk = medianPkFor(med);
  const targetInfo = steadyStateDailyMean(med, { params, pk });
  if (!targetInfo || !(targetInfo.value > 0)) return null;

  const triggerValue = targetInfo.value * (pct / 100);
  const previous = previousDosesFor(med, recordTs);
  const current = effectValueAt(previous, recordTs, params, pk) || 0;
  // 药效仍高于触发阈值：不需要提示
  if (current > triggerValue) return null;

  // 从本次服药开始，叠加后续计划服药一起推算
  const shape = medDoseShape(med);
  const startDose = { ...shape, timestamp: recordTs };
  const planned = plannedIntakeTimes(med, recordTs, recordTs + LOOKAHEAD_MS)
    .map(ts => ({ ...shape, timestamp: ts }));
  const reach = timeToReachTarget({
    target: targetInfo.value,
    startDoses: [startDose],
    plannedDoses: planned,
    previousDoses: previous,
    params,
    pk,
    startTs: recordTs,
    maxMs: LOOKAHEAD_MS
  });
  if (!reach) return null;

  return {
    med,
    target: targetInfo.value,
    targetUnit: targetInfo.unit,
    concentration: targetInfo.concentration,
    triggerValue,
    thresholdPct: pct,
    current,
    reachTs: reach.ts,
    reachAt: reach.ts === null ? null : formatDateTime(reach.ts),
    waitMs: reach.ts === null ? null : Math.max(0, reach.ts - recordTs),
    unreachable: reach.ts === null
  };
}

function formatValue(value) {
  if (!Number.isFinite(value)) return '—';
  if (Math.abs(value) >= 100) return value.toFixed(0);
  if (Math.abs(value) >= 10) return value.toFixed(1);
  if (Math.abs(value) >= 1) return value.toFixed(2);
  return value.toFixed(3);
}

// 生成提示文案（多药时逐条列出）
export function buildEteMessage(items) {
  if (!items.length) return '';
  const lines = items.map(item => {
    const unit = item.targetUnit ? ` ${item.targetUnit}` : '';
    const head = t('records.ete.line', {
      name: item.med.name,
      current: formatValue(item.current),
      target: formatValue(item.target),
      unit
    });
    const tail = item.unreachable
      ? t('records.ete.unreachable')
      : t('records.ete.eta', { duration: formatDuration(item.waitMs), time: item.reachAt });
    return `${head}\n${tail}`;
  });
  return `${t('records.ete.title')}\n\n${lines.join('\n\n')}`;
}

// 记录服药后调用：对本次涉及的每种药检查 ETE，返回需要提示的条目。
export function evaluateEteForDoses(doses, recordTs) {
  const seen = new Set();
  const items = [];
  (doses || []).forEach(d => {
    const medId = d.medicationId;
    if (!medId || seen.has(medId)) return;
    seen.add(medId);
    const med = store.data.meds.find(m => m.id === medId);
    if (!med) return;
    const info = computeEteForMed(med, recordTs);
    if (info) items.push(info);
  });
  return items;
}

export { HOUR_MS };
