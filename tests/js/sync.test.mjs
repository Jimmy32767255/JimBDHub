// sync.js 测试：状态订阅、开关流程、非法 JSON 容错、lastSyncMutation 形状。
// 断言依据：status 订阅的立即回调只含快照（不含瞬态 reason）；外部文件变化的非法
// 输入必须以错误状态收敛而不抛异常；写抑制窗口内应忽略外部变化。

import { installDom } from './dom-stub.mjs';
installDom();

const sync = await import('../../web/js/sync.js');
const { store } = await import('../../web/js/store.js');
const { platform } = await import('../../web/js/platform.js');
const i18n = await import('../../web/js/i18n.js');
const { equal, ok, deepEqual, greater, atLeast } = await import('./assert.mjs');

export const name = 'sync';

// ---- 平台桩：只替换平台层方法，产品代码不动 ----
const realPlatform = {};
for (const key of Object.keys(platform)) realPlatform[key] = platform[key];

let writeCalls = 0;
let writeResult = { ok: true };
function stubPlatform(over = {}) {
  platform.isSyncSupported = () => true;
  platform.enableSync = async () => ({ ok: true, path: '/tmp/sync', folderName: 'syncFolder' });
  platform.disableSync = async () => ({ ok: true });
  platform.writeSyncFile = async () => { writeCalls++; return writeResult; };
  platform.onSyncFileChanged = () => {};
  Object.assign(platform, over);
}

function restorePlatform() {
  for (const key of Object.keys(platform)) delete platform[key];
  Object.assign(platform, realPlatform);
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function cleanData() {
  store.data.records = [];
  store.data.meds = [];
  store.data.logs = [];
  store.data.sleeps = [];
  store.data.events = [];
  store.data.medHistory = [];
  store.data.medGroups = [];
}

export const tests = [
  {
    name: 'getStatus 初始为 disabled',
    fn() {
      const status = sync.getStatus();
      equal(status.enabled, false);
      equal('reason' in status, false, '初始状态不应携带 reason');
    }
  },
  {
    name: 'subscribeStatus 立即回调当前快照且不含瞬态 reason',
    fn() {
      const seen = [];
      const unsub = sync.subscribeStatus(s => seen.push({ ...s }));
      unsub();
      equal(seen.length, 1);
      equal(seen[0].enabled, false);
      equal('reason' in seen[0], false);
    }
  },
  {
    name: 'subscribeStatus 状态事件携带 reason，取消后不再通知',
    async fn() {
      stubPlatform({ isSyncSupported: () => false });
      const seen = [];
      const unsub = sync.subscribeStatus(s => seen.push({ ...s }));
      // 双订阅者：验证一对多通知
      let second = 0;
      const unsub2 = sync.subscribeStatus(() => { second++; });
      await sync.enable(); // 平台不支持 → 仅一次 setStatus，带 reason 吗？不带，见下条
      equal(seen.length, 2, '立即回调 + 一次状态变更');
      equal(second, 2);
      unsub();
      unsub2();
      await sync.disable(); // reason: SyncDisabled
      equal(seen.length, 2, '取消后不应再收到通知');
      equal(second, 2);
    }
  },
  {
    name: 'enable 在平台不支持时保持禁用并写入本地开关',
    async fn() {
      stubPlatform({ isSyncSupported: () => false });
      globalThis.localStorage.removeItem('jimbdhub_syncthing_enabled');
      await sync.enable();
      const status = sync.getStatus();
      equal(status.enabled, false);
      ok(typeof status.error === 'string' && status.error.length > 0, '应带平台不支持提示');
      equal(globalThis.localStorage.getItem('jimbdhub_syncthing_enabled'), 'false');
    }
  },
  {
    name: 'enable 在原生启用失败时保持禁用并透传错误',
    async fn() {
      stubPlatform({ enableSync: async () => ({ ok: false, error: 'native-failed' }) });
      await sync.enable();
      equal(sync.getStatus().enabled, false);
      equal(sync.getStatus().error, 'native-failed');
      equal(globalThis.localStorage.getItem('jimbdhub_syncthing_enabled'), 'false');
    }
  },
  {
    name: 'enable 成功时暴露 path/folderName 且 lastSyncMutation 为纯 reason 形状',
    async fn() {
      stubPlatform();
      writeCalls = 0;
      writeResult = { ok: true };
      await sync.enable();
      const status = sync.getStatus();
      equal(status.enabled, true);
      equal(status.path, '/tmp/sync');
      equal(status.folderName, 'syncFolder');
      equal(status.error, null);
      equal(sync.lastSyncMutation.reason, 'SyncEnabled');
      deepEqual(Object.keys(sync.lastSyncMutation), ['reason']);
      equal(globalThis.localStorage.getItem('jimbdhub_syncthing_enabled'), 'true');
      atLeast(writeCalls, 1, '首次启用应写入一次同步文件');
    }
  },
  {
    name: '写抑制窗口内忽略外部文件变化（不报错）',
    async fn() {
      // 承接上一条：enable 刚完成写入，处于 1000ms 写抑制窗口
      const before = sync.getStatus().error;
      await sync.onFileChanged('{invalid json');
      equal(sync.getStatus().error, before, '窗口内应直接返回');
    }
  },
  {
    name: 'onFileChanged 非法 JSON 收敛为导入错误而不抛异常',
    async fn() {
      await sleep(1050); // 越过写抑制窗口
      await sync.onFileChanged('{not json');
      const status = sync.getStatus();
      ok(typeof status.error === 'string' && status.error.length > 0);
      equal(status.enabled, true, '解析失败不应关闭同步');
    }
  },
  {
    name: 'onFileChanged 结构非法时拒绝导入且不改动数据',
    async fn() {
      cleanData();
      store.addRecord({ timestamp: 1, value: 1 });
      const before = JSON.stringify(store.data.records);
      await sync.onFileChanged(JSON.stringify({ records: 'oops', meds: [], logs: [] }));
      equal(JSON.stringify(store.data.records), before);
      ok(sync.getStatus().error);
    }
  },
  {
    name: 'onFileChanged 合法备份会恢复数据并清空错误',
    async fn() {
      cleanData();
      store.addRecord({ timestamp: 11, value: 2 });
      const payload = JSON.stringify(store.buildBackup());
      cleanData();
      await sync.onFileChanged(payload);
      equal(store.data.records.length, 1);
      equal(store.data.records[0].timestamp, 11);
      equal(sync.getStatus().error, null);
    }
  },
  {
    name: 'getStatus 返回副本，外部修改不影响内部状态',
    fn() {
      const status = sync.getStatus();
      status.enabled = 'tampered';
      equal(sync.getStatus().enabled, true);
    }
  },
  {
    name: 'disable 关闭同步并记录 SyncDisabled 原因',
    async fn() {
      let disabledCalled = 0;
      stubPlatform({ disableSync: async () => { disabledCalled++; return { ok: true }; } });
      await sync.disable();
      const status = sync.getStatus();
      equal(status.enabled, false);
      equal(status.path, null);
      equal(status.folderName, null);
      equal(status.error, null);
      equal(sync.lastSyncMutation.reason, 'SyncDisabled');
      deepEqual(Object.keys(sync.lastSyncMutation), ['reason']);
      equal(disabledCalled, 1);
      equal(globalThis.localStorage.getItem('jimbdhub_syncthing_enabled'), 'false');
    }
  },
  {
    name: 'disable 后 store 变更不再触发写文件',
    async fn() {
      writeCalls = 0;
      store.notify('AddRecord');
      await sleep(600);
      equal(writeCalls, 0, '已禁用时不应写同步文件');
    }
  },
  {
    name: 'disable 在原生清理抛错时仍收敛到禁用状态',
    async fn() {
      stubPlatform({ disableSync: async () => { throw new Error('cleanup-boom'); } });
      await sync.disable();
      equal(sync.getStatus().enabled, false);
      equal(sync.lastSyncMutation.reason, 'SyncDisabled');
    }
  },
  {
    name: 'onFileChanged 在禁用状态下是空操作',
    async fn() {
      await sync.disable();
      const before = JSON.stringify(sync.getStatus());
      await sync.onFileChanged('{invalid');
      equal(JSON.stringify(sync.getStatus()), before);
    }
  },
  {
    name: 'setStatus 不把瞬态 reason 残留进后续状态快照',
    async fn() {
      stubPlatform({ writeSyncFile: async () => ({ ok: false, error: 'write-failed' }) });
      await sync.enable(); // reason: SyncEnabled
      equal('reason' in sync.getStatus(), false, 'getStatus 快照不含 reason');
      const seen = [];
      const unsub = sync.subscribeStatus(s => seen.push(s));
      unsub();
      equal('reason' in seen[0], false, '订阅快照不含 reason');
      equal(sync.lastSyncMutation.reason, 'SyncEnabled');
    }
  },
  {
    name: 'initSync 注册外部文件变化回调并重置为禁用',
    fn() {
      let callback = null;
      stubPlatform({ onSyncFileChanged: cb => { callback = cb; } });
      globalThis.localStorage.removeItem('jimbdhub_syncthing_enabled');
      sync.initSync();
      equal(typeof callback, 'function');
      equal(sync.getStatus().enabled, false);
      equal(callback, sync.onFileChanged, '回调应指向同一 onFileChanged 实现');
    }
  },
  {
    name: '导出的公开 API 形状稳定',
    fn() {
      for (const key of ['subscribeStatus', 'getStatus', 'onFileChanged', 'enable', 'disable', 'initSync']) {
        equal(typeof sync[key], 'function', `缺少导出 ${key}`);
      }
      equal(typeof sync.lastSyncMutation, 'object');
      equal(typeof sync.lastSyncMutation.reason, 'string');
      greater(Object.keys(sync).length, 0);
      void i18n;
      restorePlatform();
    }
  }
];