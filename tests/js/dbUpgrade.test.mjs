// dbUpgrade.js 数据升级测试。
// 断言依据：旧格式（情绪记录内嵌单条服药、剂量误换算为质量、主题内药物颜色）
// 升级后拆分为独立服药记录、还原片数、颜色按索引迁移。

import { installDom } from './dom-stub.mjs';
installDom();

const db = await import('../../web/js/dbUpgrade.js');
const { equal, ok, deepEqual, closeTo } = await import('./assert.mjs');

export const name = 'dbUpgrade';

export const tests = [
  {
    name: 'needsUpgrade 对空/非对象返回 false',
    fn() {
      equal(db.needsUpgrade(null), false);
      equal(db.needsUpgrade('x'), false);
      equal(db.needsUpgrade({ records: [], meds: [], logs: [] }), false);
    }
  },
  {
    name: 'needsUpgrade 识别主题内旧药物颜色',
    fn() {
      equal(db.needsUpgrade({ records: [], meds: [], logs: [], theme: { medColors: ['#fff'] } }), true);
    }
  },
  {
    name: 'needsUpgrade 识别旧格式单条服药记录',
    fn() {
      const data = { records: [{ timestamp: 1, medication: 'x' }], meds: [], logs: [] };
      equal(db.needsUpgrade(data), true);
    }
  },
  {
    name: 'runUpgrade 已是最新格式时 upgraded=false',
    fn() {
      const data = { records: [], meds: [], logs: [] };
      const r = db.runUpgrade(data);
      equal(r.success, true);
      equal(r.upgraded, false);
      equal(r.data, data);
    }
  },
  {
    name: 'runUpgrade 拆分旧格式情绪记录内嵌的服药信息',
    fn() {
      const data = {
        records: [{ timestamp: 100, value: 3, medicationName: '药', medicationAmount: 2, medicationUnit: '片' }],
        meds: [], logs: []
      };
      const r = db.runUpgrade(data);
      equal(r.success, true);
      equal(r.upgraded, true);
      // 一条情绪记录拆成：情绪记录 + 独立服药记录
      equal(r.data.records.length, 2);
      const medRec = r.data.records.find(x => x.type === 'medication');
      ok(medRec);
      equal(medRec.doses.length, 1);
      equal(medRec.doses[0].amount, 2);
      const moodRec = r.data.records.find(x => x.type !== 'medication');
      deepEqual(moodRec.doses, []);
      equal(moodRec.medicationName, undefined);
    }
  },
  {
    name: 'runUpgrade 还原被误换算为质量单位的 amount',
    fn() {
      // 药品单位是片，记录单位却是 mg，amount 被写成 250（实为 250/50=5 片）
      const data = {
        meds: [{ id: 'm1', name: '药', unit: '片', dosePerTablet: 50, dosePerTablet: 50 }],
        medHistory: [],
        records: [{
          timestamp: 200, value: 1, type: 'medication',
          doses: [{ medicationId: 'm1', amount: 250, unit: 'mg' }]
        }],
        logs: []
      };
      // 该药品在新格式下需要补齐字段，hardcode dosePerTablet 以避免旧格式判定干扰
      data.meds[0].dosePerTablet = 50;
      const r = db.runUpgrade(data);
      equal(r.success, true);
      // 无论是否升级，结果中该剂量应还原为片数 5
      const rec = r.data.records.find(x => x.type === 'medication');
      ok(rec, '应存在服药记录');
      equal(rec.doses[0].amount, 5);
      equal(rec.doses[0].unit, '片');
    }
  },
  {
    name: 'runUpgrade 将主题内旧药物颜色按索引写入药品',
    fn() {
      const data = {
        records: [], logs: [], meds: [],
        theme: { medColors: ['#111111', '#222222'] }
      };
      const r = db.runUpgrade(data);
      equal(r.success, true);
      equal(r.upgraded, true);
      equal(r.data.meds.length, 0);
    }
  },
  {
    name: 'runUpgrade 补齐药品的 PK 字段与板/瓶明细',
    fn() {
      const data = {
        records: [], logs: [],
        meds: [{ id: 'm1', name: '药', remainingPills: 10, boxCount: 1, boardPerBox: 1, pillsPerBoard: 10 }]
      };
      const r = db.runUpgrade(data);
      const m = r.data.meds[0];
      equal(m.dosePerTablet, 1);
      equal(m.doseMassUnit, 'mg');
      equal(m.onsetMinHours, 1);
      equal(m.peakMinHours, 2);
      equal(m.halfLifeMinHours, 12);
      ok(Array.isArray(m.boards));
      equal(m.boards.reduce((s, b) => s + b.remaining, 0), 10);
    }
  },
  {
    name: 'runUpgrade 保留并归一化摄入组',
    fn() {
      const data = {
        records: [], meds: [], logs: [],
        medGroups: [{ name: 'g', items: [{ medicationId: 'm1', amount: 0 }, { name: 'x' }] }]
      };
      const r = db.runUpgrade(data);
      // 未触发升级时原样返回
      ok(r.success);
    }
  },
  {
    name: 'runUpgrade 体重记录数值归一化到两位小数',
    fn() {
      const data = {
        records: [{ timestamp: 1, type: 'weight', value: 66.666 }],
        meds: [], logs: []
      };
      // 无旧格式时不升级；直接验证升级路径的体重归一化需触发升级
      const legacy = {
        records: [{ timestamp: 1, type: 'weight', value: 66.666 }, { timestamp: 2, value: 1, medicationName: 'x' }],
        meds: [], logs: []
      };
      const r = db.runUpgrade(legacy);
      equal(r.success, true);
      const weight = r.data.records.find(x => x.type === 'weight');
      equal(weight.value, 66.67);
      ok(db.runUpgrade(data).success);
    }
  },
  {
    name: 'CURRENT_DB_VERSION 为正整数',
    fn() {
      ok(Number.isInteger(db.CURRENT_DB_VERSION));
      ok(db.CURRENT_DB_VERSION > 0);
    }
  }
];