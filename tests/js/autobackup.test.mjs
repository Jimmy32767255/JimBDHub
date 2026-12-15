// autobackup.js 测试：备份文件名解析/理由标签映射/订阅通知与取消/最大数量边界。
// 断言依据：AUTO_BACKUP_FILE_PREFIX 固定前缀；文件名中操作段为固定英文，
// 非法/未知操作段必须原样回退，不能抛异常或吞掉其余内容。

import { installDom } from './dom-stub.mjs';
installDom();

const ab = await import('../../web/js/autobackup.js');
const i18n = await import('../../web/js/i18n.js');
const theme = await import('../../web/js/theme.js');
const { equal, ok, deepEqual, greater } = await import('./assert.mjs');

export const name = 'autobackup';

const PREFIX = 'JimBDHub_AutoBackup_';

function sampleName(reason, stamp = '20261207223001234') {
  return `${PREFIX}${reason}_${stamp}.json`;
}

export const tests = [
  {
    name: 'AUTO_BACKUP_FILE_PREFIX 常量与文件名格式一致',
    fn() {
      equal(ab.AUTO_BACKUP_FILE_PREFIX, PREFIX);
      ok(sampleName('Manual').startsWith(ab.AUTO_BACKUP_FILE_PREFIX));
    }
  },
  {
    name: 'formatAutoBackupName 去掉前缀并翻译已知操作段',
    async fn() {
      await i18n.setLanguage('zh-CN');
      const out = ab.formatAutoBackupName(sampleName('Manual'));
      equal(out, `手动备份_20261207223001234.json`);
    }
  },
  {
    name: 'formatAutoBackupName 保留时间戳与扩展名原样',
    fn() {
      const out = ab.formatAutoBackupName(sampleName('AddRecord', '20260101000000000'));
      ok(out.endsWith('_20260101000000000.json'), out);
      ok(!out.includes(PREFIX), out);
    }
  },
  {
    name: 'formatAutoBackupName 未知操作段原样保留（降级）',
    async fn() {
      await i18n.setLanguage('zh-CN');
      const raw = sampleName('NoSuchReason');
      const out = ab.formatAutoBackupName(raw);
      equal(out, 'NoSuchReason_20261207223001234.json');
    }
  },
  {
    name: 'formatAutoBackupName 非备份文件名原样返回（降级）',
    fn() {
      equal(ab.formatAutoBackupName('pre_upgrade_backup_2026-12-07.json'), 'pre_upgrade_backup_2026-12-07.json');
      equal(ab.formatAutoBackupName(''), '');
      equal(ab.formatAutoBackupName('JimBDHub_AutoBackup_'), '');
    }
  },
  {
    name: 'formatAutoBackupName 无操作段分隔符时不抛异常',
    fn() {
      // 无第二个下划线时只剩剥离前缀后的剩余部分，不翻译、不抛异常
      equal(ab.formatAutoBackupName(`${PREFIX}Manual`), 'Manual');
      equal(ab.formatAutoBackupName(`${PREFIX}.json`), '.json');
      equal(ab.formatAutoBackupName('_leading'), '_leading');
    }
  },
  {
    name: 'formatAutoBackupName 只切分第一个下划线，不误伤时间戳',
    fn() {
      const out = ab.formatAutoBackupName('JimBDHub_AutoBackup_DataChange_2026_12_07.json');
      ok(out.includes('_2026_12_07.json'), out);
    }
  },
  {
    name: 'getAutoBackupReasonLabel 只返回翻译后的操作段',
    async fn() {
      await i18n.setLanguage('zh-CN');
      equal(ab.getAutoBackupReasonLabel(sampleName('DeleteMed')), '删除药品');
      await i18n.setLanguage('en-US');
      equal(ab.getAutoBackupReasonLabel(sampleName('DeleteMed')), 'Delete medication');
    }
  },
  {
    name: 'getAutoBackupReasonLabel 未知操作段回退到完整展示名',
    async fn() {
      await i18n.setLanguage('zh-CN');
      equal(ab.getAutoBackupReasonLabel(sampleName('NoSuchReason')), 'NoSuchReason_20261207223001234.json');
      equal(ab.getAutoBackupReasonLabel('plain.json'), 'plain.json');
    }
  },
  {
    name: 'DeleteLogs 与 DeleteLog 共用同一理由键',
    async fn() {
      await i18n.setLanguage('zh-CN');
      equal(
        ab.getAutoBackupReasonLabel(sampleName('DeleteLogs')),
        ab.getAutoBackupReasonLabel(sampleName('DeleteLog'))
      );
    }
  },
  {
    name: '所有已知操作段都能映射到已存在的语言键',
    async fn() {
      const reasons = [
        'Manual', 'DataChange', 'AddRecord', 'UpdateRecord', 'DeleteRecord',
        'AddSleep', 'UpdateSleep', 'DeleteSleep', 'AddEvent', 'UpdateEvent', 'DeleteEvent',
        'AddMed', 'UpdateMed', 'DeleteMed', 'AddMedHistory', 'UpdateMedHistory', 'DeleteMedHistory',
        'AddMedGroup', 'UpdateMedGroup', 'DeleteMedGroup', 'AddLog', 'UpdateLog', 'DeleteLog', 'DeleteLogs',
        'TakeMed', 'AddHistoricalLog', 'RestoreBackup', 'ClearAll', 'ThemeChange', 'ThemeReset',
        'SystemTheme', 'ThemeImport', 'ColorChange', 'ChartStyleChange', 'BackgroundChange',
        'DisplayChange', 'MedSettingsChange', 'SimpleModeChange', 'SyncEnabled', 'SyncDisabled'
      ];
      await i18n.setLanguage('zh-CN');
      const missing = reasons.filter(r => ab.getAutoBackupReasonLabel(sampleName(r)) === r);
      deepEqual(missing, [], '存在未翻译的操作段');
    }
  },
  {
    name: 'subscribeAutoBackup 订阅时立即回调当前状态',
    fn() {
      let got = null;
      const unsub = ab.subscribeAutoBackup(status => { got = status; });
      ok(got && typeof got === 'object');
      equal(typeof got.enabled, 'boolean');
      equal(typeof got.maxCount, 'number');
      ok(Array.isArray(got.list));
      unsub();
    }
  },
  {
    name: 'subscribeAutoBackup 返回取消函数后不再回调',
    fn() {
      let count = 0;
      const unsub = ab.subscribeAutoBackup(() => { count++; });
      const afterSubscribe = count;
      unsub();
      const unsub2 = ab.subscribeAutoBackup(() => { count++; });
      equal(count, afterSubscribe + 1);
      unsub2();
      equal(count, afterSubscribe + 1);
    }
  },
  {
    name: 'setAutoBackupEnabled(false) 清空列表并通知订阅者',
    async fn() {
      await theme.setTheme({ autoBackupEnabled: true, autoBackupFolder: '' }, 'Internal');
      const seen = [];
      const unsub = ab.subscribeAutoBackup(s => seen.push({ ...s }));
      ab.setAutoBackupEnabled(false);
      unsub();
      ok(seen.length >= 1);
      equal(theme.getTheme().autoBackupEnabled, false);
      const last = seen[seen.length - 1];
      equal(last.enabled, false);
      deepEqual(last.list, []);
      equal(last.loaded, false);
    }
  },
  {
    name: 'setAutoBackupEnabled 走 Internal 理由，不触发新备份',
    fn() {
      ab.setAutoBackupEnabled(true);
      equal(theme.lastThemeMutation.reason, 'Internal');
      equal(theme.getTheme().autoBackupEnabled, true);
      ab.setAutoBackupEnabled(false);
    }
  },
  {
    name: 'getAutoBackupMaxCount 默认 10',
    fn() {
      theme.setTheme({ autoBackupMaxCount: undefined }, 'Internal');
      equal(ab.getAutoBackupMaxCount(), 10);
    }
  },
  {
    name: 'getAutoBackupMaxCount 对非法值回退 10',
    fn() {
      for (const bad of [null, NaN, 0, -5, 3.5, 'abc', Infinity]) {
        theme.setTheme({ autoBackupMaxCount: bad }, 'Internal');
        equal(ab.getAutoBackupMaxCount(), 10, `非法值 ${String(bad)}`);
      }
    }
  },
  {
    name: 'getAutoBackupMaxCount 接受 >=1 的整数',
    fn() {
      theme.setTheme({ autoBackupMaxCount: 1 }, 'Internal');
      equal(ab.getAutoBackupMaxCount(), 1);
      theme.setTheme({ autoBackupMaxCount: 100 }, 'Internal');
      equal(ab.getAutoBackupMaxCount(), 100);
      theme.setTheme({ autoBackupMaxCount: 42 }, 'Internal');
      equal(ab.getAutoBackupMaxCount(), 42);
    }
  },
  {
    name: 'setAutoBackupMaxCount 夹取到 1..100 并返回实际值',
    fn() {
      equal(ab.setAutoBackupMaxCount(0), 1);
      equal(ab.setAutoBackupMaxCount(-10), 1);
      equal(ab.setAutoBackupMaxCount(1000), 100);
      equal(ab.setAutoBackupMaxCount(7.9), 7);
      equal(ab.setAutoBackupMaxCount('x'), 10);
      equal(theme.getTheme().autoBackupMaxCount, 10);
    }
  },
  {
    name: '模块导出的公开 API 形状稳定',
    fn() {
      for (const key of ['formatAutoBackupName', 'getAutoBackupReasonLabel', 'getAutoBackupMaxCount',
        'setAutoBackupEnabled', 'setAutoBackupMaxCount', 'subscribeAutoBackup',
        'initAutoBackup', 'refreshList', 'backupNow']) {
        equal(typeof ab[key], 'function', `缺少导出 ${key}`);
      }
      equal(typeof ab.AUTO_BACKUP_FILE_PREFIX, 'string');
      greater(ab.AUTO_BACKUP_FILE_PREFIX.length, 0);
    }
  },
  {
    name: 'initAutoBackup 在未配置文件夹时可安全调用且列表为空',
    async fn() {
      await theme.setTheme({ autoBackupEnabled: true, autoBackupFolder: '' }, 'Internal');
      ab.initAutoBackup();
      const status = ab.subscribeAutoBackup(() => {});
      status();
      await ab.refreshList();
      let snapshot = null;
      const unsub = ab.subscribeAutoBackup(s => { snapshot = s; });
      unsub();
      equal(snapshot.folder, '');
      deepEqual(snapshot.list, []);
      equal(snapshot.enabled, true);
    }
  }
];