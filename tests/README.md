# 自动化测试说明

本仓库的测试入口是 **pytest**，一条命令同时覆盖 Python 侧与前端 JS 侧：

```bash
python -m pytest           # 全部
python -m pytest -q        # 精简输出
```

JS 侧也可以在纯 Node 环境单独跑：

```bash
node tests/js/run-all.mjs        # 全部 JS 套件（每文件独立子进程）
node tests/js/run-all.mjs pk     # 只跑文件名含 pk 的套件
```

## 目录结构

```
pytest.ini                 # pytest 配置：收集 tests/py
tests/py/
  conftest.py              # 把 Tools/Script 加入 sys.path；提供 repo_root / scripts_dir / sample_backup
  test_jimbdhub_crypt.py   # 加解密工具：往返、信封、错误密码、篡改、CLI、目录批处理
  test_meddb_updater.py    # MedDB 更新：离线写 Vd/F、在线取分子量（全部打桩）、CLI
  test_sync2backupfile.py  # 同步文件转备份：结构校验、syncedAt 去除、exportedAt 刷新
  test_desktop_main.py     # 桌面端：资源路径、HTTP 服务、自动备份排序与裁剪、SyncManager/Bridge
  test_js_suite.py         # 调用 node 运行全部 JS 套件（未安装 Node 时自动 skip）
tests/js/
  dom-stub.mjs             # 最小 DOM 垫片（document/window/localStorage/getComputedStyle…）
  assert.mjs               # 轻量断言库
  run-all.mjs              # JS 运行器：发现 *.test.mjs，逐文件在子进程中执行
  *.test.mjs               # 各模块套件（见下表）
```

## JS 套件与覆盖范围

| 套件 | 条数 | 覆盖内容 |
|---|---|---|
| pk | 31 | 药代动力学：形状函数、积分、稳态日均、达标时间、计划摄入 |
| medInventory | 29 | 盒/板/瓶库存：分组、拆分、归档、数量归一化 |
| autobackup | 21 | 自动备份：文件名解析、理由标签、订阅、数量上限 |
| unlock | 21 | 解锁屏与自动锁定：超时哨兵、前后台切换、计时器 |
| store | 19 | 数据层：库存变更、日志撤销、备份校验、批量通知 |
| widget | 7 | 小部件注入时序：载入前写入不覆盖数据、载入后合并新旧记录、宿主就绪通知时机 |
| sync | 18 | 同步：状态订阅、文件变更容错、写抑制窗口、启用/禁用 |
| contracts | 18 | 跨模块静态契约：i18n 键、具名导入、DOM id、事件名 |
| chart | 14 | 剂量提取、浓度换算、药效终点、共享时间窗口 |
| theme | 13 | 时间格式、配色、对比度、自定义 CSS 清洗 |
| doseDiff | 13 | 计划服药与实际服药的配对与误差 |
| ete | 12 | 「启动 ETE」提示：触发阈值、目标值、文案组装 |
| dbUpgrade | 10 | 旧版数据结构升级 |
| i18n | 10 | 语言推断、插值、订阅 |
| mdexport | 10 | Markdown 导出：表格结构、单元格转义、条目上限 |

## 设计约定

- **每个 JS 文件独立子进程**：`web/js` 模块持有模块级状态（当前语言、当前主题），
  同进程连续 import 会让套件互相污染，因此运行器为每个文件单独拉起 Node 进程。
- **断言基于真实契约**：以模块头部注释、`web/js/store.js`、语言包和产品文档为准，
  不为了让测试通过而放宽。
- **发现缺陷时先修产品**：测试若暴露真实缺陷，修复产品代码并把对应的
  `xfail` 转成正常断言（回归保护），不在测试里绕过。
- **CI 无显示/无网络**：桌面端测试在导入前注入假 `webview`，网络调用全部打桩；
  未安装 `cryptography` 时互验用例自动 skip。

## CI

`.github/workflows/tests.yml` 在 push / PR 到 `dev`、`main`、`master` 时运行，
Python 3.10 与 3.12 双版本矩阵，同时安装 Node.js 用于 JS 套件。
