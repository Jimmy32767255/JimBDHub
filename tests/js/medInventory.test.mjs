// medInventory.js 药品库存板/瓶粒度工具测试。
// 断言依据模块头部设计目标：sum(boards[].remaining) === remainingPills 始终一致，
// 以及 distributeRemaining / applyBoardDelta / groupBoardsByBox / filterArchivedGroups 的约定。

import { installDom } from './dom-stub.mjs';
installDom();

const mi = await import('../../web/js/medInventory.js');
const { equal, closeTo, ok, deepEqual, greater, atLeast } = await import('./assert.mjs');

function sum(boards) {
  return boards.reduce((s, b) => s + b.remaining, 0);
}

export const name = 'medInventory';

export const tests = [
  {
    name: 'boardCapacityOf 取每板容量，非法值回退 0',
    fn() {
      equal(mi.boardCapacityOf({ pillsPerBoard: 24 }), 24);
      equal(mi.boardCapacityOf({ pillsPerBoard: -5 }), 0);
      equal(mi.boardCapacityOf(null), 0);
    }
  },
  {
    name: 'boardCountOf 等于盒数乘每盒板数',
    fn() {
      equal(mi.boardCountOf({ boxCount: 2, boardPerBox: 3 }), 6);
      equal(mi.boardCountOf({ boxCount: 2.9, boardPerBox: 1.9 }), 2);
      equal(mi.boardCountOf(null), 0);
    }
  },
  {
    name: 'sumBoards 对非法输入返回 0',
    fn() {
      equal(mi.sumBoards(null), 0);
      equal(mi.sumBoards([{ remaining: 3 }, { remaining: -1 }]), 3);
    }
  },
  {
    name: 'distributeRemaining 顺序填满各容器',
    fn() {
      const b = mi.distributeRemaining(30, 2, 10);
      equal(b.length, 2);
      equal(b[0].remaining, 10);
      equal(b[1].remaining, 20); // 超出总容量的溢出放在末位
      equal(sum(b), 30);
    }
  },
  {
    name: 'distributeRemaining 未填满时后续容器为空',
    fn() {
      const b = mi.distributeRemaining(7, 3, 10);
      equal(b[0].remaining, 7);
      equal(b[1].remaining, 0);
      equal(b[2].remaining, 0);
    }
  },
  {
    name: 'distributeRemaining 无容量时退化为单个散装容器',
    fn() {
      const b = mi.distributeRemaining(15, 0, 0);
      equal(b.length, 1);
      equal(b[0].remaining, 15);
      equal(b[0].capacity, null);
    }
  },
  {
    name: 'ensureMedBoards 补齐 boards 且总和等于 remainingPills',
    fn() {
      const med = { remainingPills: 30, boxCount: 2, boardPerBox: 2, pillsPerBoard: 10 };
      mi.ensureMedBoards(med);
      equal(med.boards.length, 4);
      equal(mi.sumBoards(med.boards), 30);
      equal(med.remainingPills, 30);
    }
  },
  {
    name: 'ensureMedBoards 已有明细时以明细和为准',
    fn() {
      const med = { remainingPills: 99, boards: [{ id: 'b1', remaining: 3 }, { id: 'b2', remaining: 4 }] };
      mi.ensureMedBoards(med);
      equal(med.remainingPills, 7);
    }
  },
  {
    name: 'rebuildBoardsForSpec 按新规格重建并保留总量',
    fn() {
      const med = { boxCount: 2, boardPerBox: 2, pillsPerBoard: 10 };
      const out = mi.rebuildBoardsForSpec(med, [{ id: 'old', remaining: 25 }]);
      equal(out.length, 4);
      equal(mi.sumBoards(out), 25);
      equal(out[0].id, 'old');
    }
  },
  {
    name: 'rebuildBoardsForSpec 无容量时回退单容器',
    fn() {
      const out = mi.rebuildBoardsForSpec({ boxCount: 1, boardPerBox: 1, pillsPerBoard: 0 }, null, 12);
      equal(out.length, 1);
      equal(out[0].remaining, 12);
    }
  },
  {
    name: 'applyBoardDelta 增加时从有空间的板回补且总和一致',
    fn() {
      const boards = [
        { id: 'a', remaining: 10, capacity: 10 },
        { id: 'b', remaining: 3, capacity: 10 }
      ];
      const total = mi.applyBoardDelta(boards, 4);
      equal(total, 17);
      equal(boards[1].remaining, 7);
    }
  },
  {
    name: 'applyBoardDelta 扣减时优先扣剩余最少的板',
    fn() {
      const boards = [
        { id: 'a', remaining: 5, capacity: 10 },
        { id: 'b', remaining: 2, capacity: 10 }
      ];
      const total = mi.applyBoardDelta(boards, -3);
      equal(total, 4);
      equal(boards[1].remaining, 0);
      equal(boards[0].remaining, 4);
    }
  },
  {
    name: 'applyBoardDelta 库存不足时不越界扣成负数',
    fn() {
      const boards = [{ id: 'a', remaining: 2, capacity: 10 }];
      const total = mi.applyBoardDelta(boards, -5);
      equal(total, 0);
      equal(boards[0].remaining, 0);
    }
  },
  {
    name: 'applyBoardDelta preferredBoardId 优先操作指定板',
    fn() {
      const boards = [
        { id: 'a', remaining: 1, capacity: 10 },
        { id: 'b', remaining: 8, capacity: 10 }
      ];
      mi.applyBoardDelta(boards, -2, 'b');
      equal(boards[1].remaining, 6);
      equal(boards[0].remaining, 1);
    }
  },
  {
    name: 'defaultOpenBoardId 取剩余最少的非空板',
    fn() {
      const med = { boards: [{ id: 'a', remaining: 5 }, { id: 'b', remaining: 2 }, { id: 'c', remaining: 0 }] };
      equal(mi.defaultOpenBoardId(med), 'b');
    }
  },
  {
    name: 'defaultOpenBoardId 全空时回退第一板',
    fn() {
      const med = { boards: [{ id: 'a', remaining: 0 }, { id: 'b', remaining: 0 }] };
      equal(mi.defaultOpenBoardId(med), 'a');
      equal(mi.defaultOpenBoardId({ boards: [] }), null);
    }
  },
  {
    name: 'groupBoardsByBox 单盒不标盒号但 boxIndex 始终有值',
    fn() {
      const med = { boxCount: 1, boardPerBox: 2, boards: [{ remaining: 1 }, { remaining: 2 }, { remaining: 3 }] };
      const groups = mi.groupBoardsByBox(med);
      ok(groups.length >= 1);
      equal(groups[0].boxed, false);
      equal(groups[0].boxIndex, 0);
      // 单盒时即便重组也按真实盒切分，每组都有可定位的 boxIndex
      groups.forEach(g => ok(Number.isInteger(g.boxIndex)));
    }
  },
  {
    name: 'groupBoardsByBox 多盒时标盒号并切分',
    fn() {
      const med = { boxCount: 2, boardPerBox: 2, boards: [{ remaining: 1 }, { remaining: 2 }, { remaining: 3 }, { remaining: 4 }] };
      const groups = mi.groupBoardsByBox(med);
      equal(groups.length, 2);
      equal(groups[0].boxed, true);
      equal(groups[0].boxIndex, 0);
      equal(groups[1].boxIndex, 1);
      equal(groups[0].boards.length, 2);
    }
  },
  {
    name: 'groupBoardsByBox 每盒板数未知时全部归第 1 盒',
    fn() {
      const med = { boxCount: 3, boardPerBox: 0, boards: [{ remaining: 1 }, { remaining: 2 }] };
      const groups = mi.groupBoardsByBox(med);
      ok(groups.every(g => g.boxIndex === 0));
    }
  },
  {
    name: 'isEmptyBoard 无容量散装视为非空',
    fn() {
      equal(mi.isEmptyBoard({ remaining: 0, capacity: null }), false);
      equal(mi.isEmptyBoard({ remaining: 0, capacity: 10 }), true);
      equal(mi.isEmptyBoard({ remaining: 1, capacity: 10 }), false);
      equal(mi.isEmptyBoard(null), false);
    }
  },
  {
    name: 'isEmptyBox 所有板都空才算空',
    fn() {
      equal(mi.isEmptyBox({ boards: [{ remaining: 0, capacity: 5 }, { remaining: 3, capacity: 5 }] }), false);
      equal(mi.isEmptyBox({ boards: [{ remaining: 0, capacity: 5 }] }), true);
      equal(mi.isEmptyBox({ boards: [] }), false);
    }
  },
  {
    name: 'filterArchivedGroups 隐藏整盒空并统计归档数',
    fn() {
      const groups = [
        { boxIndex: 0, boards: [{ remaining: 0, capacity: 5 }, { remaining: 0, capacity: 5 }] },
        { boxIndex: 1, boards: [{ remaining: 2, capacity: 5 }, { remaining: 0, capacity: 5 }] }
      ];
      const r = mi.filterArchivedGroups(groups);
      equal(r.groups.length, 1);
      equal(r.groups[0].boxIndex, 1);
      equal(r.groups[0].boards.length, 1);
      equal(r.archivedBoxes, 1);
      equal(r.archivedBoards, 3);
    }
  },
  {
    name: 'filterArchivedGroups showEmpty=true 时原样返回',
    fn() {
      const groups = [{ boxIndex: 0, boards: [{ remaining: 0, capacity: 5 }] }];
      const r = mi.filterArchivedGroups(groups, true);
      equal(r.groups, groups);
      equal(r.archivedBoxes, 0);
    }
  },
  {
    name: 'normalizeBoxSerials 按盒数对齐并清洗',
    fn() {
      const med = { boxCount: 3, boxSerials: [' A ', 42, 'B'] };
      mi.normalizeBoxSerials(med);
      deepEqual(med.boxSerials, ['A', '', 'B']);
    }
  },
  {
    name: 'boxSerialAt 取指定盒序列号，缺省空串',
    fn() {
      const med = { boxSerials: ['A', 'B'] };
      equal(mi.boxSerialAt(med, 0), 'A');
      equal(mi.boxSerialAt(med, 5), '');
      equal(mi.boxSerialAt({}, 0), '');
    }
  },
  {
    name: 'computeFillPercent 仅按未空容器统计容量',
    fn() {
      const med = { boards: [
        { remaining: 5, capacity: 10 },
        { remaining: 0, capacity: 10 }
      ] };
      equal(mi.computeFillPercent(med), 50);
    }
  },
  {
    name: 'computeFillPercent 无容量信息时回退总量',
    fn() {
      equal(mi.computeFillPercent({ totalPills: 10, remainingPills: 3, boards: [] }), 30);
      equal(mi.computeFillPercent({ totalPills: 0, remainingPills: 3, boards: [] }), 0);
    }
  },
  {
    name: 'normalizeBoxStockTimes 按盒数对齐并清非法值',
    fn() {
      const med = { boxCount: 2, boxStockTimes: [1000, 'bad'] };
      mi.normalizeBoxStockTimes(med);
      deepEqual(med.boxStockTimes, [1000, null]);
    }
  },
  {
    name: 'boxStockTimeAt 未填写时返回 null',
    fn() {
      equal(mi.boxStockTimeAt({ boxStockTimes: [1000] }, 0), 1000);
      equal(mi.boxStockTimeAt({ boxStockTimes: [] }, 2), null);
      equal(mi.boxStockTimeAt({}, 0), null);
    }
  }
];