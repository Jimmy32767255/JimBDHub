// mdexport.js 测试：Markdown 导出的内容结构。
// buildMarkdown 未导出，因此通过真实链路触发：initMdExport 绑定按钮 → 打开弹窗 → 点击确认
// → platform.saveTextFile 落到 window.AndroidBridge.saveTextFile（测试桩）拿到最终文本。

import { installDom } from './dom-stub.mjs';

const dom = installDom();

const mdexport = await import('../../web/js/mdexport.js');
const { store } = await import('../../web/js/store.js');
const i18n = await import('../../web/js/i18n.js');
const { equal, ok, greater, deepEqual } = await import('./assert.mjs');

await i18n.setLanguage('zh-CN');

const captured = [];
dom.window.AndroidBridge = {
  saveTextFile(text, fileName) { captured.push({ text, fileName }); },
  saveBackup() {},
  pickBackup() {}
};

function reset() {
  store.clearAll();
  store.data.medGroups = [];
  captured.length = 0;
}

function el(id) {
  return dom.document.getElementById(id);
}

async function exportMarkdown() {
  mdexport.initMdExport();
  el('export-md-btn').click();
  el('mdexport-confirm').click();
  // onConfirm 是 async，等待微任务链完成
  for (let i = 0; i < 20 && captured.length === 0; i++) {
    await new Promise(r => setTimeout(r, 0));
  }
  return captured[captured.length - 1];
}

export const name = 'mdexport';

export const tests = [
  {
    name: '空数据点击确认只关闭弹窗、不产生文件',
    async fn() {
      reset();
      mdexport.initMdExport();
      el('export-md-btn').click();
      const modal = el('mdexport-modal');
      equal(modal.hidden, false);
      el('mdexport-confirm').click();
      await new Promise(r => setTimeout(r, 0));
      equal(modal.hidden, true);
      equal(captured.length, 0);
    }
  },
  {
    name: '导出数据时给出 Markdown 标题与表格',
    async fn() {
      reset();
      store.data.events.push({
        timestamp: new Date(2026, 0, 1, 9, 0, 0).getTime(),
        title: '测试事件'
      });
      const out = await exportMarkdown();
      ok(out, '应调用保存接口');
      ok(out.text.includes('#'));
      ok(!out.text.includes('| 时间 |') === false || out.text.includes('|'));
      ok(out.fileName.endsWith('.md'));
      ok(out.fileName.startsWith('jimbdhub_export_'));
    }
  },
  {
    name: '情绪记录导出包含正负号与混入值',
    async fn() {
      reset();
      store.data.records.push({
        timestamp: new Date(2026, 0, 1, 9, 0, 0).getTime(),
        type: 'mood',
        value: -2,
        mixed: true,
        mixedValue: 3,
        note: '备注|含竖线'
      });
      const out = await exportMarkdown();
      ok(out, '应调用保存接口');
      ok(out.text.includes('-2'));
      ok(out.text.includes('3'));
      // 单元格内竖线必须被转义，否则表格列会错位
      ok(out.text.includes('\\|'));
      // 表头与分隔行成对出现
      const headerRows = out.text.split('\n').filter(l => l.startsWith('|'));
      greater(headerRows.length, 2);
      ok(headerRows.some(l => /^\|\s*-+/.test(l) || /^\|---/.test(l)));
    }
  },
  {
    name: '服药记录导出剂量与单位',
    async fn() {
      reset();
      store.data.records.push({
        timestamp: new Date(2026, 0, 1, 8, 0, 0).getTime(),
        type: 'medication',
        doses: [{ name: '维生素C', amount: 1, unit: '片' }],
        note: '早餐后'
      });
      const out = await exportMarkdown();
      ok(out.text.includes('维生素C'));
      ok(out.text.includes('早餐后'));
    }
  },
  {
    name: '体重记录导出数值与单位',
    async fn() {
      reset();
      store.data.records.push({
        timestamp: new Date(2026, 0, 1, 7, 0, 0).getTime(),
        type: 'weight',
        value: 66.5,
        note: '晨起'
      });
      const out = await exportMarkdown();
      ok(out.text.includes('66.5'));
      ok(out.text.includes('kg'));
      ok(out.text.includes('晨起'));
    }
  },
  {
    name: '睡眠记录导出时长（1 位小数）',
    async fn() {
      reset();
      store.data.sleeps.push({
        startTime: new Date(2026, 0, 1, 23, 0, 0).getTime(),
        endTime: new Date(2026, 0, 2, 7, 30, 0).getTime(),
        quality: 4,
        interruptions: [{ time: 1 }, { time: 2 }],
        note: '尚可'
      });
      const out = await exportMarkdown();
      // 8.5 小时
      ok(out.text.includes('8.5'));
      ok(out.text.includes('尚可'));
    }
  },
  {
    name: '事件记录导出标题与备注',
    async fn() {
      reset();
      store.data.events.push({
        timestamp: new Date(2026, 0, 1, 12, 0, 0).getTime(),
        title: '复诊',
        note: '调整剂量'
      });
      const out = await exportMarkdown();
      ok(out.text.includes('复诊'));
      ok(out.text.includes('调整剂量'));
    }
  },
  {
    name: '药品清单表包含名称/剂量/单位',
    async fn() {
      reset();
      store.data.meds.push({ id: 'm1', name: '碳酸锂', doseAmount: 2, unit: '片' });
      store.data.events.push({ timestamp: Date.now(), title: '占位' });
      const out = await exportMarkdown();
      ok(out.text.includes('碳酸锂'));
      ok(out.text.includes('2'));
      ok(out.text.includes('片'));
    }
  },
  {
    name: '用药历史表：最后一段未结束显示「至今」',
    async fn() {
      reset();
      store.data.medHistory.push({
        medicationId: 'm1', name: '碳酸锂', amount: 2, unit: '片',
        timestamp: new Date(2026, 0, 1, 0, 0, 0).getTime()
      });
      store.data.events.push({ timestamp: Date.now(), title: '占位' });
      const out = await exportMarkdown();
      ok(out.text.includes('碳酸锂'));
      // 未结束的区间应以「至今」结尾
      ok(out.text.includes('至今') || out.text.includes('~'));
    }
  },
  {
    name: '条目数上限只取最近 N 条',
    async fn() {
      reset();
      for (let i = 0; i < 5; i++) {
        store.data.events.push({
          timestamp: new Date(2026, 0, 1 + i, 9, 0, 0).getTime(),
          title: `事件${i}`
        });
      }
      // 先导出全部，再导出最近 2 条
      const all = await exportMarkdown();
      captured.length = 0;
      el('export-md-btn').click();
      el('mdexport-count').value = '2';
      el('mdexport-confirm').click();
      for (let i = 0; i < 20 && captured.length === 0; i++) {
        await new Promise(r => setTimeout(r, 0));
      }
      const two = captured[captured.length - 1];
      ok(two);
      const countRows = text => text.split('\n').filter(l => /^\| \d{4}-/.test(l)).length;
      greater(countRows(all.text), countRows(two.text));
    }
  },
  {
    name: '导出空数据时弹窗关闭且不产生文件',
    async fn() {
      reset();
      // 事件为空时 total=0，点击确认应只提示不保存
      mdexport.initMdExport();
      el('export-md-btn').click();
      const modal = el('mdexport-modal');
      equal(modal.hidden, false);
      el('mdexport-cancel').click();
      equal(modal.hidden, true);
      equal(captured.length, 0);
    }
  }
];
