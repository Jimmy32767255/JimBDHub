// 药品库存「板/瓶」粒度工具模块。
//
// 设计目标：med.remainingPills（总剩余，进度条/图表继续使用）与 med.boards
// （每板/瓶明细）始终保持  sum(boards[].remaining) === remainingPills 的一致性。
// 本模块只做纯数据变换，不依赖 i18n / DOM / store，供 dbUpgrade、store、
// meds、records 等共享，避免循环依赖。

function genId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + Math.random().toString(36).slice(0, 2);
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

// 每板/瓶容量：来自 med.pillsPerBoard；<=0 表示未指定容量（视为散装，可无限）。
export function boardCapacityOf(med) {
  return Math.max(0, num(med && med.pillsPerBoard));
}

// 板/瓶数量：盒数 × 每盒板/瓶数。
export function boardCountOf(med) {
  const box = Math.max(0, Math.floor(num(med && med.boxCount)));
  const per = Math.max(0, Math.floor(num(med && med.boardPerBox)));
  return box * per;
}

export function sumBoards(boards) {
  if (!Array.isArray(boards)) return 0;
  return boards.reduce((s, b) => s + Math.max(0, num(b && b.remaining)), 0);
}

// 把总量分配到 count 个容量为 cap 的容器（顺序填充；超出容量时溢出放在末位）。
// 返回新 boards 数组。count<=0 或 cap<=0 时退化为单个「散装容器」。
export function distributeRemaining(total, count, cap) {
  const t = Math.max(0, num(total));
  const capacity = Math.max(0, num(cap));
  const n = Math.max(0, Math.floor(num(count)));
  const out = [];
  if (n <= 0 || capacity <= 0) {
    out.push({ id: genId(), remaining: t, capacity: capacity > 0 ? capacity : null });
    return out;
  }
  let left = t;
  for (let i = 0; i < n; i++) {
    const remaining = Math.max(0, Math.min(capacity, left));
    left -= remaining;
    out.push({ id: genId(), remaining, capacity });
  }
  if (left > 1e-9) out[n - 1].remaining = Math.max(0, num(out[n - 1].remaining)) + left;
  return out;
}

// 确保 med.boards 存在且结构合法（旧数据首次进入新版本时补齐）。
// 会就地修改 med 并返回 med。
export function ensureMedBoards(med) {
  if (!med || typeof med !== 'object') return med;
  if (Array.isArray(med.boards) && med.boards.length > 0) {
    // 修正缺失 id / 空项
    let dirty = false;
    const cleaned = [];
    med.boards.forEach(b => {
      if (!b || typeof b !== 'object') { dirty = true; return; }
      if (!b.id) { b.id = genId(); dirty = true; }
      b.remaining = Math.max(0, num(b.remaining));
      cleaned.push(b);
    });
    if (dirty) med.boards = cleaned;
    // 保持总剩余 = 明细和（优先明细，因为明细是更精确的事实来源）
    const s = sumBoards(med.boards);
    if (Math.abs(s - num(med.remainingPills)) > 1e-9) med.remainingPills = s;
    return med;
  }
  const total = Math.max(0, num(med.remainingPills));
  const count = boardCountOf(med);
  const cap = boardCapacityOf(med);
  med.boards = distributeRemaining(total, count, cap);
  med.remainingPills = sumBoards(med.boards);
  return med;
}

// 规格（盒/板/粒）变化后，按新规格重建 boards。
// preserveRemaining：希望保留的「总剩余」；缺省用现有明细和 / med.remainingPills。
// 返回新数组，不修改 med（调用方负责写回）。
export function rebuildBoardsForSpec(med, existingBoards, preserveRemaining) {
  const count = boardCountOf(med);
  const cap = boardCapacityOf(med);
  let total = preserveRemaining !== undefined ? num(preserveRemaining)
    : (Array.isArray(existingBoards) && existingBoards.length ? sumBoards(existingBoards) : num(med && med.remainingPills));
  if (count <= 0 || cap <= 0) {
    const oldId = Array.isArray(existingBoards) && existingBoards[0] && existingBoards[0].id;
    return [{ id: oldId || genId(), remaining: total, capacity: cap > 0 ? cap : null }];
  }
  const out = [];
  let left = Math.max(0, total);
  for (let i = 0; i < count; i++) {
    const old = Array.isArray(existingBoards) ? existingBoards[i] : null;
    const remaining = Math.max(0, Math.min(cap, left));
    left -= remaining;
    out.push({
      id: (old && old.id) || genId(),
      remaining,
      capacity: cap
    });
  }
  if (left > 1e-9) out[count - 1].remaining = Math.max(0, num(out[count - 1].remaining)) + left;
  return out;
}

// 对 boards 应用库存变动（delta 正=增加，负=减少）。
// preferredBoardId：扣减/回补优先操作的板 id（可为空，自动选「在服板」/「有空间的板」）。
// 就地修改 boards，返回变动后总剩余。
export function applyBoardDelta(boards, delta, preferredBoardId) {
  if (!Array.isArray(boards) || boards.length === 0) return 0;
  let left = num(delta);
  if (left > 1e-9) {
    // 增加：优先回补到有空间(remaining<capacity 或 capacity 为空)的板；全满则溢出到末板
    const capIdx = boards.map((b, i) => ({ b, i }));
    let order = capIdx.slice().sort((a, c) => {
      const aRoom = (a.b.capacity == null) ? Infinity : (num(a.b.capacity) - num(a.b.remaining));
      const cRoom = (c.b.capacity == null) ? Infinity : (num(c.b.capacity) - num(c.b.remaining));
      return (aRoom <= 0 ? 0 : 1) - (cRoom <= 0 ? 0 : 1) || aRoom - cRoom;
    });
    if (preferredBoardId) {
      const pi = boards.findIndex(b => b.id === preferredBoardId);
      if (pi >=0) {
        const cur = order.findIndex(o => o.i === pi);
        if (cur >= 0) {
          const [moved] = order.splice(cur, 1);
          order.unshift(moved);
        }
      }
    }
    for (const o of order) {
      if (left <= 1e-9) break;
      const b = o.b;
      const cur = num(b.remaining);
      if (b.capacity == null) {
        b.remaining = cur + left;
        left = 0;
      } else {
        const room = Math.max(0, num(b.capacity) - cur);
        if (room > 1e-9) {
          const add = Math.min(room, left);
          b.remaining = cur + add;
          left -= add;
        }
      }
    }
    if (left > 1e-9 && boards.length) {
      // 所有板已满仍有剩余：视作溢出（用户可再调整规格/板明细）
      boards[boards.length - 1].remaining = num(boards[boards.length - 1].remaining) + left;
    }
  } else if (left < -1e-9) {
    let need = -left;
    const withStock = boards.map((b, i) => ({ b, i, r: num(b.remaining) }))
      .filter(o => o.r > 1e-9)
      .sort((a, c) => a.r - c.r); // 优先扣剩余最少的「在服板」
    if (preferredBoardId) {
      const pi = boards.findIndex(b => b.id === preferredBoardId);
      if (pi >= 0) {
        const pi2 = withStock.findIndex(o => o.i === pi);
        if (pi2 >= 0) {
          const [moved] = withStock.splice(pi2, 1);
          withStock.unshift(moved);
        } else {
          withStock.unshift({ b: boards[pi], i: pi, r: num(boards[pi].remaining) });
        }
      }
    }
    for (const o of withStock) {
      if (need <= 1e-9) break;
      const take = Math.min(need, Math.max(0, o.r));
      o.b.remaining = Math.max(0, num(o.b.remaining) - take);
      need -= take;
    }
    // need 未扣完（库存不足）时静默忽略（与旧逻辑一致：不越界扣到负数）
  }
  return sumBoards(boards);
}

// 默认「在服板」：剩余最少的非空板（若都则取第一板）。
export function defaultOpenBoardId(med) {
  const boards = (med && Array.isArray(med.boards)) ? med.boards : [];
  if (!boards.length) return null;
  let best = null;
  boards.forEach(b => {
    const r = num(b.remaining);
    if (r > 1e-9 && (!best || r < num(best.remaining))) best = b;
  });
  return best ? best.id : (boards[0] && boards[0].id) || null;
}

// 将 boards 按「盒」分组（盒内板/瓶）。
// 每组：{ boxIndex, boxed, boards: [{...}] }
//   - boxIndex：该组对应的真实盒序号（0 基），**始终有值**，用于取盒序列号/入库时间；
//   - boxed：是否需要在界面上标出「第 N 盒」。盒数 > 1 时为 true（必须区分是哪盒）；
//     单盒时不标盒号，避免多出一层无意义的标题。
// 注意：早期版本在「盒数<=1 或每盒板数<=1」时返回 boxIndex=null，导致调用方
// 只在这两种配置下拿不到盒序号，单盒装药品的序列号因此永远不显示。
export function groupBoardsByBox(med, flat = false) {
  const boards = (med && Array.isArray(med.boards)) ? med.boards : [];
  const box = Math.max(0, Math.floor(num(med && med.boxCount)));
  const per = Math.max(0, Math.floor(num(med && med.boardPerBox)));
  const withIdx = boards.map((b, i) => ({ ...b, index: i }));
  if (boards.length === 0) {
    return [{ boxIndex: 0, boxed: false, label: null, boards: withIdx }];
  }
  // 每盒板数未知（<=0）时视为全部属于第 1 盒，保证盒序号仍可定位
  const boardIndexToBox = i => (per > 0 ? Math.floor(i / per) : 0);
  // boxed = 是否需要标出「第 N 盒」以区分多个盒。只要有多于一盒就必须区分，
  // 否则会出现多个分组都显示中性标题、用户无法分辨是哪一盒的问题。
  const boxed = !flat && box > 1;
  if (!boxed) {
    // 不需要分盒展示：仍按真实盒切分，使每组都能拿到正确盒序号
    const map = new Map();
    withIdx.forEach(b => {
      const bi = boardIndexToBox(b.index);
      if (!map.has(bi)) map.set(bi, []);
      map.get(bi).push(b);
    });
    return [...map.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([bi, list]) => ({ boxIndex: bi, boxed: false, label: null, boards: list }));
  }
  const groups = [];
  if (per <= 0) {
    // 每盒板数未知（<=0）：全部属于第 1 盒，boxIndex 始终为 0。
    // 若仍按 per=0 切分，会得到多个空组、所有板挤进末组，盒序号也会错位。
    return [{ boxIndex: 0, boxed: true, label: null, boards: withIdx }];
  }
  for (let bi = 0; bi < Math.min(box, Math.ceil(boards.length / per)); bi++) {
    groups.push({
      boxIndex: bi,
      boxed: true,
      label: null,
      boards: withIdx.slice(bi * per, bi * per + per)
    });
  }
  // 处理 boards 长度不足 per 的尾组
  const used = groups.reduce((n, g) => n + g.boards.length, 0);
  if (used < withIdx.length) {
    groups.push({ boxIndex: groups.length, boxed: true, label: null, boards: withIdx.slice(used) });
  }
  return groups;
}

// ===== 归档（空容器隐藏）=====
// 判定单个板/瓶是否已空。untracked（无容量、散装）视为非空，避免把“未填写容量”
// 误判成“已用完”而凭空隐藏。
export function isEmptyBoard(board) {
  if (!board) return false;
  const remaining = num(board.remaining);
  if (remaining > 1e-9) return false;
  const capacity = board.capacity == null ? null : num(board.capacity);
  if (capacity == null) return false;
  return true;
}

// 判定整盒是否已空：盒内所有板/瓶都空才算空（一盒里还有任何一片就不归档）。
export function isEmptyBox(group) {
  const boards = (group && group.boards) || [];
  if (!boards.length) return false;
  return boards.every(isEmptyBoard);
}

// 按“是否显示已空”过滤分组：返回可见分组与归档计数。
// 过滤后每个分组的 boards 只保留非空板/瓶，并保留原始序号信息（index 不变），
// 使「板 1 / 板 2」的编号在隐藏后仍与真实容器对应。
export function filterArchivedGroups(groups, showEmpty = false) {
  if (showEmpty) {
    return { groups, archivedBoxes: 0, archivedBoards: 0 };
  }
  const out = [];
  let archivedBoxes = 0;
  let archivedBoards = 0;
  (groups || []).forEach(g => {
    const boards = g.boards || [];
    // 整盒判定：一组即一盒时整盒隐藏；单盒装（boxed=false）也整盒判定，
    // 否则会出现「盒已空但还残留一个空板标题」的错位展示
    if (isEmptyBox(g)) {
      archivedBoxes += 1;
      archivedBoards += boards.length;
      return;
    }
    const kept = boards.filter(b => !isEmptyBoard(b));
    archivedBoards += boards.length - kept.length;
    if (kept.length) out.push({ ...g, boards: kept });
  });
  return { groups: out, archivedBoxes, archivedBoards };
}

// ===== 盒序列号 =====
// med.boxSerials 是长度与「盒数」对齐的字符串数组，第 i 项对应第 i+1 盒的序列号。
// 仅手动录入，不做条码扫描。盒数变化时按序号保留已有值：减少盒数会丢弃靠后的，
// 增加盒数会补空字符串，避免用户已录入的序列号被静默清空。
export function normalizeBoxSerials(med) {
  if (!med || typeof med !== 'object') return med;
  const count = Math.max(0, Math.floor(num(med.boxCount)));
  const src = Array.isArray(med.boxSerials) ? med.boxSerials : [];
  const out = [];
  for (let i = 0; i < count; i++) {
    const v = src[i];
    out.push(typeof v === 'string' ? v.trim() : '');
  }
  med.boxSerials = out;
  return med;
}

// 取第 boxIndex（0 基）盒的序列号；不存在时返回空字符串。
export function boxSerialAt(med, boxIndex) {
  const list = (med && Array.isArray(med.boxSerials)) ? med.boxSerials : [];
  const v = list[boxIndex];
  return typeof v === 'string' ? v : '';
}

// ===== 总量百分比（仅按未空容器计算）=====
// 口径：分母只统计「未空」容器的容量，空容器整体不计入分子与分母，
// 这样已用完的盒/板不会把百分比拉低。与「显示已空」开关无关（始终如此）。
// 无容量信息（散装）时无法按容量计算，回退到 med.totalPills。
export function computeFillPercent(med) {
  const boards = (med && Array.isArray(med.boards)) ? med.boards : [];
  let capacitySum = 0;
  let remainingSum = 0;
  let hasCapacity = false;
  boards.forEach(b => {
    const cap = b && b.capacity != null ? num(b.capacity) : null;
    if (cap == null || cap <= 0) return;
    if (isEmptyBoard(b)) return; // 空容器不参与统计
    hasCapacity = true;
    capacitySum += cap;
    remainingSum += Math.max(0, num(b.remaining));
  });
  if (hasCapacity && capacitySum > 0) {
    return Math.max(0, Math.min(100, Math.round((remainingSum / capacitySum) * 100)));
  }
  // 兜底：没有可用容量信息时按总量计算
  const total = num(med && med.totalPills);
  const remaining = num(med && med.remainingPills);
  return total > 0 ? Math.max(0, Math.min(100, Math.round((remaining / total) * 100))) : 0;
}

// ===== 盒入库时间 =====
// med.boxStockTimes 是长度与「盒数」对齐的时间戳数组（ms），第 i 项对应第 i+1 盒。
// 规则：历史数据留空由用户手动补填；此后新增的盒由界面自动填入当前时间。
// 这里只做长度对齐与合法性清洗，不做自动填充（自动填充只发生在用户新增盒时）。
export function normalizeBoxStockTimes(med) {
  if (!med || typeof med !== 'object') return med;
  const count = Math.max(0, Math.floor(num(med.boxCount)));
  const src = Array.isArray(med.boxStockTimes) ? med.boxStockTimes : [];
  const out = [];
  for (let i = 0; i < count; i++) {
    const v = Number(src[i]);
    out.push(Number.isFinite(v) && v > 0 ? v : null);
  }
  med.boxStockTimes = out;
  return med;
}

// 取第 boxIndex（0 基）盒的入库时间戳；未填写时返回 null。
export function boxStockTimeAt(med, boxIndex) {
  const list = (med && Array.isArray(med.boxStockTimes)) ? med.boxStockTimes : [];
  const v = Number(list[boxIndex]);
  return Number.isFinite(v) && v > 0 ? v : null;
}
