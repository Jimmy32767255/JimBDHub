"""desktop/main.py 的单元测试。

导入策略：main.py 顶层 `import webview` 且会解析命令行；本文件在导入前
先向 sys.modules 注入一个假的 webview 模块，并临时把 sys.argv 置为无参数，
从而在无显示环境、无 pywebview 依赖下安全导入。绝不调用 main()。

所有网络/GUI/子进程相关路径都不触碰：HTTP 服务用 port=0 真起在 127.0.0.1
并测完 shutdown；文件操作全部落在 tmp_path。
"""

import importlib.util
import json
import sys
import types
import urllib.request
from datetime import datetime
from pathlib import Path

import pytest


# ---------------------------------------------------------------------------
# 注入假 webview 后导入被测模块
# ---------------------------------------------------------------------------

class _FakeWebviewModule(types.ModuleType):
    def __init__(self):
        super().__init__("webview")
        self.SAVE_DIALOG = "save-dialog"
        self.OPEN_DIALOG = "open-dialog"
        self.FOLDER_DIALOG = "folder-dialog"
        self.create_window_calls = []
        self.start_calls = []

        def create_window(**kwargs):
            self.create_window_calls.append(kwargs)
            return types.SimpleNamespace(**kwargs)

        def start(**kwargs):
            self.start_calls.append(kwargs)

        self.create_window = create_window
        self.start = start


fake_webview = _FakeWebviewModule()
_MISSING = object()
_saved_webview = sys.modules.get("webview", _MISSING)
sys.modules["webview"] = fake_webview


def _load_desktop_main():
    path = Path(__file__).resolve().parents[2] / "desktop" / "main.py"
    assert path.is_file(), f"找不到桌面入口: {path}"
    saved_argv = sys.argv
    sys.argv = ["desktop-main-under-test"]
    try:
        spec = importlib.util.spec_from_file_location("desktop_main_under_test", path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    finally:
        sys.argv = saved_argv
        # 恢复 sys.modules，避免假 webview 泄漏给同仓库其他测试。
        if _saved_webview is _MISSING:
            sys.modules.pop("webview", None)
        else:
            sys.modules["webview"] = _saved_webview
    return module


dm = _load_desktop_main()


@pytest.fixture(autouse=True)
def _isolated_home(monkeypatch, tmp_path):
    """把 HOME 指到 tmp_path，防止任何路径落到真实用户目录。"""
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    return home


@pytest.fixture()
def fake_window():
    class FakeWindow:
        def __init__(self):
            self.js_calls = []
            self.dialog_result = None
            self.dialog_kwargs = None

        def evaluate_js(self, js):
            self.js_calls.append(js)

        def create_file_dialog(self, **kwargs):
            self.dialog_kwargs = kwargs
            return self.dialog_result

    return FakeWindow()


# ---------------------------------------------------------------------------
# 导入安全
# ---------------------------------------------------------------------------

def test_import_did_not_start_gui_or_window():
    """导入阶段不得创建窗口或启动 GUI 事件循环。"""
    assert fake_webview.create_window_calls == []
    assert fake_webview.start_calls == []
    assert callable(dm.main)


def test_webview_is_the_imported_stub():
    assert dm.webview is fake_webview


# ---------------------------------------------------------------------------
# resource_path / get_web_root / widget_data_dir
# ---------------------------------------------------------------------------

def test_resource_path_dev_env_returns_absolute_repo_path(repo_root):
    if hasattr(sys, "_MEIPASS"):
        pytest.skip("该解释器本身处于 PyInstaller 冻结环境")
    resolved = Path(dm.resource_path("web/index.html"))
    assert resolved.is_absolute()
    assert resolved == repo_root / "web" / "index.html"
    assert resolved.is_file()


def test_resource_path_prefers_meipass_when_frozen(monkeypatch, tmp_path):
    monkeypatch.setattr(sys, "_MEIPASS", str(tmp_path), raising=False)
    assert dm.resource_path("web/index.html") == str(tmp_path / "web/index.html")


def test_get_web_root_points_to_existing_web_directory(repo_root):
    root = dm.get_web_root()
    assert isinstance(root, Path)
    assert root == repo_root / "web"
    assert root.is_dir()
    assert (root / "index.html").is_file()


def test_widget_data_dir_is_dot_jimbdhub_under_home(tmp_path):
    expected = tmp_path / "home" / ".JimBDHub"
    assert dm.widget_data_dir() == expected


# ---------------------------------------------------------------------------
# _is_frozen / _widget_launch_command
# ---------------------------------------------------------------------------

def test_is_frozen_false_in_dev():
    if hasattr(sys, "_MEIPASS"):
        pytest.skip("该解释器本身处于 PyInstaller 冻结环境")
    assert dm._is_frozen() is False


def test_is_frozen_true_with_meipass(monkeypatch, tmp_path):
    monkeypatch.setattr(sys, "_MEIPASS", str(tmp_path), raising=False)
    assert dm._is_frozen() is True


def test_widget_launch_command_dev_points_to_this_script():
    cmd = dm._widget_launch_command()
    assert cmd[0] == sys.executable
    assert cmd[1] == str(Path(dm.__file__).resolve())
    assert cmd[-1] == "--sleep-log-toggle"


def test_widget_launch_command_frozen_has_no_script_argument(monkeypatch, tmp_path):
    monkeypatch.setattr(sys, "_MEIPASS", str(tmp_path), raising=False)
    assert dm._widget_launch_command() == [sys.executable, "--sleep-log-toggle"]


# ---------------------------------------------------------------------------
# load_json_file / save_json_file
# ---------------------------------------------------------------------------

def test_load_json_file_missing_returns_default(tmp_path):
    assert dm.load_json_file(tmp_path / "nope.json", {"d": 1}) == {"d": 1}


def test_load_json_file_reads_utf8_payload(tmp_path):
    path = tmp_path / "state.json"
    path.write_text('{"药": "碳酸锂"}', encoding="utf-8")
    assert dm.load_json_file(path, None) == {"药": "碳酸锂"}


def test_load_json_file_bad_json_returns_default_and_reports_stderr(tmp_path, capsys):
    path = tmp_path / "broken.json"
    path.write_text("{not json", encoding="utf-8")

    assert dm.load_json_file(path, ["fallback"]) == ["fallback"]
    err = capsys.readouterr().err
    assert "失败" in err
    assert str(path) in err


def test_save_json_file_roundtrip_creates_parents(tmp_path):
    path = tmp_path / "a" / "b" / "state.json"
    data = {"药": "丙戊酸钠", "n": [1, 2]}

    assert dm.save_json_file(path, data) is True
    assert path.is_file()
    assert json.loads(path.read_text(encoding="utf-8")) == data
    assert dm.load_json_file(path, None) == data


def test_save_json_file_failure_returns_false(tmp_path, capsys):
    blocker = tmp_path / "blocker"
    blocker.write_text("i am a file", encoding="utf-8")
    impossible = blocker / "state.json"

    assert dm.save_json_file(impossible, {"x": 1}) is False
    err = capsys.readouterr().err
    assert "失败" in err


# ---------------------------------------------------------------------------
# start_http_server：真起本地服务
# ---------------------------------------------------------------------------

def test_start_http_server_serves_index_and_sets_no_cache(monkeypatch):
    root = dm.get_web_root()
    server = dm.start_http_server(root, port=0)
    try:
        port = server.server_address[1]
        assert 0 < port < 65536
        with urllib.request.urlopen(
            f"http://127.0.0.1:{port}/index.html", timeout=5
        ) as resp:
            body = resp.read().decode("utf-8")
            assert resp.status == 200
            assert "JimBDHub" in body
            assert resp.headers.get("Cache-Control") == "no-cache"
    finally:
        server.shutdown()
        server.server_close()


def test_start_http_server_returns_404_for_unknown_path():
    server = dm.start_http_server(dm.get_web_root(), port=0)
    try:
        port = server.server_address[1]
        with pytest.raises(urllib.error.HTTPError) as excinfo:
            urllib.request.urlopen(
                f"http://127.0.0.1:{port}/definitely-not-here.html", timeout=5
            )
        assert excinfo.value.code == 404
    finally:
        server.shutdown()
        server.server_close()


def test_start_http_server_serves_nested_static_asset():
    root = dm.get_web_root()
    server = dm.start_http_server(root, port=0)
    try:
        port = server.server_address[1]
        with urllib.request.urlopen(
            f"http://127.0.0.1:{port}/css/styles.css", timeout=5
        ) as resp:
            assert resp.status == 200
            assert resp.read()
    finally:
        server.shutdown()
        server.server_close()


# ---------------------------------------------------------------------------
# _list_auto_backups
# ---------------------------------------------------------------------------

def test_list_auto_backups_empty_for_missing_or_non_dir(tmp_path):
    assert dm._list_auto_backups(tmp_path / "missing") == []
    not_dir = tmp_path / "file.txt"
    not_dir.write_text("x", encoding="utf-8")
    assert dm._list_auto_backups(not_dir) == []


def test_list_auto_backups_sorted_newest_first_and_filtered(tmp_path):
    prefix = dm.AUTO_BACKUP_PREFIX
    for name, content in [
        (f"{prefix}AddSleep_20260101_000000000.json", "old"),
        (f"{prefix}TakeMed_20260102_000000000.json", "newer"),
        ("unrelated.json", "ignore"),
    ]:
        (tmp_path / name).write_text(content, encoding="utf-8")

    rows = dm._list_auto_backups(tmp_path)
    assert [r["name"] for r in rows] == [
        f"{prefix}TakeMed_20260102_000000000.json",
        f"{prefix}AddSleep_20260101_000000000.json",
    ]
    assert all(set(r) == {"name", "size", "modified"} for r in rows)
    assert rows[0]["size"] == len("newer")
    assert isinstance(rows[0]["modified"], int)


# ---------------------------------------------------------------------------
# handle_sleep_toggle / inject_pending_sleeps
# ---------------------------------------------------------------------------

def test_handle_sleep_toggle_start_then_stop_writes_pending(capsys):
    assert dm.handle_sleep_toggle() is True
    state_path = dm.widget_data_dir() / dm.WIDGET_STATE_FILE
    state = json.loads(state_path.read_text(encoding="utf-8"))
    assert isinstance(state["active_start_ms"], int)
    assert state["active_start_ms"] > 0

    assert dm.handle_sleep_toggle() is True
    pending_path = dm.widget_data_dir() / dm.WIDGET_PENDING_FILE
    records = json.loads(pending_path.read_text(encoding="utf-8"))
    assert len(records) == 1
    rec = records[0]
    assert rec["startMs"] == state["active_start_ms"]
    assert rec["endMs"] >= rec["startMs"] + dm.WIDGET_MIN_DURATION_MS

    # 停止后计时状态被清空，可再次开始
    assert json.loads(state_path.read_text(encoding="utf-8")) == {}
    out = capsys.readouterr().out
    assert "睡眠计时已开始" in out
    assert "已记录睡眠" in out


def test_handle_sleep_toggle_second_stop_appends_record():
    assert dm.handle_sleep_toggle() is True
    assert dm.handle_sleep_toggle() is True
    assert dm.handle_sleep_toggle() is True
    assert dm.handle_sleep_toggle() is True

    pending_path = dm.widget_data_dir() / dm.WIDGET_PENDING_FILE
    records = json.loads(pending_path.read_text(encoding="utf-8"))
    assert len(records) == 2
    for rec in records:
        assert rec["endMs"] - rec["startMs"] >= dm.WIDGET_MIN_DURATION_MS


def test_handle_sleep_toggle_returns_false_when_save_fails(monkeypatch, tmp_path):
    blocker = tmp_path / "blocker"
    blocker.write_text("x", encoding="utf-8")
    monkeypatch.setattr(dm, "widget_data_dir", lambda: blocker)

    assert dm.handle_sleep_toggle() is False


def test_inject_pending_sleeps_passes_records_then_deletes_file(fake_window):
    pending_path = dm.widget_data_dir() / dm.WIDGET_PENDING_FILE
    pending_path.parent.mkdir(parents=True, exist_ok=True)
    pending_path.write_text(
        json.dumps([{"startMs": 1000, "endMs": 2000}]), encoding="utf-8"
    )

    dm.inject_pending_sleeps(fake_window)

    assert len(fake_window.js_calls) == 1
    js = fake_window.js_calls[0]
    assert "__widgetAddSleep" in js
    assert "startTime: 1000" in js
    assert "endTime: 2000" in js
    assert not pending_path.exists()


def test_inject_pending_sleeps_noop_when_no_pending(fake_window):
    dm.inject_pending_sleeps(fake_window)
    assert fake_window.js_calls == []


def test_inject_pending_sleeps_keeps_file_when_js_fails(fake_window, capsys):
    pending_path = dm.widget_data_dir() / dm.WIDGET_PENDING_FILE
    pending_path.parent.mkdir(parents=True, exist_ok=True)
    pending_path.write_text(
        json.dumps([{"startMs": 1, "endMs": 2}]), encoding="utf-8"
    )

    def boom(js):
        raise RuntimeError("webview gone")

    fake_window.evaluate_js = boom
    dm.inject_pending_sleeps(fake_window)

    assert pending_path.exists()
    assert "注入睡眠记录失败" in capsys.readouterr().err


# ---------------------------------------------------------------------------
# SyncManager
# ---------------------------------------------------------------------------

def test_sync_manager_start_creates_parent_and_sets_mtime(fake_window, tmp_path):
    sync_path = tmp_path / "deep" / "nested" / "JimBDHub.sync.json"
    sync_path.parent.mkdir(parents=True)
    sync_path.write_text("{}", encoding="utf-8")
    expected_mtime = sync_path.stat().st_mtime

    mgr = dm.SyncManager(fake_window, sync_path)
    assert mgr.running is False
    mgr.start()
    try:
        assert mgr.running is True
        assert mgr.thread is not None and mgr.thread.is_alive()
        assert mgr.last_mtime == expected_mtime
        # 重复 start 不应再开新线程
        first = mgr.thread
        mgr.start()
        assert mgr.thread is first
    finally:
        mgr.stop()
        mgr.thread.join(timeout=5)
    assert mgr.running is False


def test_sync_manager_write_creates_file_and_updates_mtime(fake_window, tmp_path):
    sync_path = tmp_path / "sync" / "JimBDHub.sync.json"
    mgr = dm.SyncManager(fake_window, sync_path)

    assert mgr.write('{"a": 1}') is True
    assert sync_path.read_text(encoding="utf-8") == '{"a": 1}'
    assert mgr.last_mtime == sync_path.stat().st_mtime


def test_sync_manager_write_returns_false_on_error(fake_window, tmp_path):
    blocker = tmp_path / "blocker"
    blocker.write_text("x", encoding="utf-8")
    mgr = dm.SyncManager(fake_window, blocker / "sync.json")

    assert mgr.write("{}") is False


def test_sync_manager_notify_calls_js_with_file_text_as_json_string(fake_window, tmp_path):
    sync_path = tmp_path / "JimBDHub.sync.json"
    text = '{"药":"碳酸锂","n":1}'
    sync_path.write_text(text, encoding="utf-8")
    mgr = dm.SyncManager(fake_window, sync_path)

    mgr._notify()

    assert len(fake_window.js_calls) == 1
    js = fake_window.js_calls[0]
    assert "__syncthingCallback" in js
    assert json.dumps(text) in js


def test_sync_manager_notify_missing_file_reports_stderr(fake_window, tmp_path, capsys):
    mgr = dm.SyncManager(fake_window, tmp_path / "absent.json")
    mgr._notify()

    assert fake_window.js_calls == []
    assert "通知前端同步变更失败" in capsys.readouterr().err


# ---------------------------------------------------------------------------
# DesktopBridge
# ---------------------------------------------------------------------------

def test_bridge_is_desktop_true():
    assert dm.DesktopBridge().isDesktop() is True


def test_bridge_write_sync_file_before_enable_errors():
    bridge = dm.DesktopBridge()
    assert bridge.writeSyncFile("{}") == {"ok": False, "error": "Sync not enabled"}


def test_bridge_enable_sync_returns_path_and_existing_content(fake_window, tmp_path):
    sync_path = tmp_path / "sync" / "JimBDHub.sync.json"
    sync_path.parent.mkdir(parents=True)
    sync_path.write_text('{"existing": true}', encoding="utf-8")
    bridge = dm.DesktopBridge()
    bridge._window = fake_window

    result = bridge.enableSync(str(sync_path))
    try:
        assert result["ok"] is True
        assert result["path"] == str(sync_path)
        assert result["content"] == '{"existing": true}'
        assert bridge.sync_manager is not None
        assert bridge.sync_manager.running is True
    finally:
        bridge.disableSync()

    assert bridge.sync_manager is None


def test_bridge_enable_sync_reenable_stops_previous(fake_window, tmp_path):
    bridge = dm.DesktopBridge()
    bridge._window = fake_window
    first = bridge.enableSync(str(tmp_path / "one.json"))
    mgr1 = bridge.sync_manager
    try:
        assert mgr1.running is True
        second = bridge.enableSync(str(tmp_path / "two.json"))
        assert second["ok"] is True
        assert mgr1.running is False
        assert bridge.sync_manager is not mgr1
    finally:
        bridge.disableSync()


def test_bridge_disable_sync_without_manager_is_true():
    assert dm.DesktopBridge().disableSync() is True


def test_bridge_write_sync_file_writes_and_reports(fake_window, tmp_path):
    sync_path = tmp_path / "sync.json"
    bridge = dm.DesktopBridge()
    bridge._window = fake_window
    bridge.enableSync(str(sync_path))
    try:
        assert bridge.writeSyncFile('{"x": 2}') == {"ok": True}
        assert sync_path.read_text(encoding="utf-8") == '{"x": 2}'
    finally:
        bridge.disableSync()


def test_bridge_save_backup_without_window_returns_false():
    assert dm.DesktopBridge().saveBackup("{}", "b.json") is False


def test_bridge_save_backup_writes_dialog_result(fake_window, tmp_path):
    target = tmp_path / "chosen" / "b.json"
    target.parent.mkdir()
    fake_window.dialog_result = str(target)
    bridge = dm.DesktopBridge()
    bridge._window = fake_window

    assert bridge.saveBackup('{"k": 1}', "b.json") is True
    assert target.read_text(encoding="utf-8") == '{"k": 1}'
    assert fake_window.dialog_kwargs["dialog_type"] == fake_webview.SAVE_DIALOG
    assert fake_window.dialog_kwargs["save_filename"] == "b.json"


def test_bridge_save_backup_accepts_list_result_and_cancellation(fake_window, tmp_path):
    target = tmp_path / "b.json"
    fake_window.dialog_result = [str(target)]
    bridge = dm.DesktopBridge()
    bridge._window = fake_window
    assert bridge.saveBackup("payload", "b.json") is True
    assert target.read_text(encoding="utf-8") == "payload"

    fake_window.dialog_result = None
    assert bridge.saveBackup("payload", "b.json") is False

    fake_window.dialog_result = [None]
    assert bridge.saveBackup("payload", "b.json") is False


def test_bridge_save_backup_returns_false_on_io_error(fake_window, tmp_path, capsys):
    target = tmp_path / "missing-dir" / "b.json"
    fake_window.dialog_result = str(target)
    bridge = dm.DesktopBridge()
    bridge._window = fake_window

    assert bridge.saveBackup("{}", "b.json") is False
    assert "保存备份失败" in capsys.readouterr().err


def test_bridge_save_text_file_writes_markdown(fake_window, tmp_path):
    target = tmp_path / "note.md"
    fake_window.dialog_result = str(target)
    bridge = dm.DesktopBridge()
    bridge._window = fake_window

    assert bridge.saveTextFile("# 标题", "note.md") is True
    assert target.read_text(encoding="utf-8") == "# 标题"
    assert fake_window.dialog_kwargs["file_types"] == ("Markdown files (*.md)",)


def test_bridge_save_text_file_without_window_returns_false():
    assert dm.DesktopBridge().saveTextFile("x", "n.md") is False


def test_bridge_pick_backup_returns_file_content(fake_window, tmp_path):
    source = tmp_path / "b.json"
    source.write_text('{"药": "碳酸锂"}', encoding="utf-8")
    fake_window.dialog_result = str(source)
    bridge = dm.DesktopBridge()
    bridge._window = fake_window

    assert bridge.pickBackup() == '{"药": "碳酸锂"}'
    assert fake_window.dialog_kwargs["dialog_type"] == fake_webview.OPEN_DIALOG


def test_bridge_pick_backup_cancel_and_no_window(fake_window):
    bridge = dm.DesktopBridge()
    assert bridge.pickBackup() is None

    fake_window.dialog_result = None
    bridge._window = fake_window
    assert bridge.pickBackup() is None


def test_bridge_choose_backup_folder_modes(fake_window, tmp_path):
    bridge = dm.DesktopBridge()
    assert bridge.chooseBackupFolder() == {
        "ok": False,
        "error": "window not ready",
    }

    bridge._window = fake_window
    fake_window.dialog_result = None
    assert bridge.chooseBackupFolder() == {"ok": False, "cancelled": True}

    fake_window.dialog_result = [str(tmp_path)]
    assert bridge.chooseBackupFolder() == {"ok": True, "path": str(tmp_path)}


def test_bridge_list_auto_backups(fake_window, tmp_path):
    (tmp_path / f"{dm.AUTO_BACKUP_PREFIX}AddSleep_20260101000000000.json").write_text(
        "{}", encoding="utf-8"
    )
    bridge = dm.DesktopBridge()
    bridge._window = fake_window

    result = bridge.listAutoBackups(str(tmp_path))
    assert result["ok"] is True
    assert [b["name"] for b in result["backups"]] == [
        f"{dm.AUTO_BACKUP_PREFIX}AddSleep_20260101000000000.json"
    ]


def test_list_auto_backups_orders_by_timestamp_across_reasons(tmp_path):
    """跨触发原因时按文件名末尾时间戳倒序，而不是整串字典序。

    三个名字的字典序是 DataChange < Old < SyncEnabled，
    时间序则是 SyncEnabled(2026) > DataChange(2024) > Old(2020)。
    """
    prefix = dm.AUTO_BACKUP_PREFIX
    for reason, stamp in [
        ("Old", "20200101000000000"),
        ("DataChange", "20240101000000000"),
        ("SyncEnabled", "20260101000000000"),
    ]:
        (tmp_path / f"{prefix}{reason}_{stamp}.json").write_text("x", encoding="utf-8")

    names = [b["name"] for b in dm._list_auto_backups(tmp_path)]

    assert names == [
        f"{prefix}SyncEnabled_20260101000000000.json",
        f"{prefix}DataChange_20240101000000000.json",
        f"{prefix}Old_20200101000000000.json",
    ]


def test_auto_backup_sort_key_accepts_underscore_date_time_format():
    """日期与时间之间带下划线的旧式时间戳（YYYYMMDD_HHMMSSmmm）也要能解析。"""
    prefix = dm.AUTO_BACKUP_PREFIX
    compact = dm._auto_backup_sort_key(f"{prefix}Old_20240101000000000.json")
    dashed = dm._auto_backup_sort_key(f"{prefix}Old_20240101_000000000.json")

    assert compact[1] == "20240101000000000"
    assert dashed[1] == "20240101000000000"
    assert dashed[0] == compact[0]


def test_auto_backup_sort_key_extracts_trailing_timestamp():
    """可解析名字的键携带末尾 17 位时间戳，且可与异常名区分开。"""
    prefix = dm.AUTO_BACKUP_PREFIX
    good = dm._auto_backup_sort_key(f"{prefix}DataChange_20240101000000000.json")
    weird = dm._auto_backup_sort_key(f"{prefix}Weird.json")

    assert good[1] == "20240101000000000"
    assert weird[1] == ""
    assert good[0] != weird[0]
    assert good[-1] == f"{prefix}DataChange_20240101000000000.json"
    assert weird[-1] == f"{prefix}Weird.json"


def test_list_auto_backups_places_unparsable_names_last_without_crashing(tmp_path):
    """时间戳无法解析的文件名不得让排序崩溃，且应排在可解析项之后。"""
    prefix = dm.AUTO_BACKUP_PREFIX
    for reason, stamp in [
        ("Old", "20200101000000000"),
        ("SyncEnabled", "20260101000000000"),
    ]:
        (tmp_path / f"{prefix}{reason}_{stamp}.json").write_text("x", encoding="utf-8")
    weird = f"{prefix}Weird.json"
    (tmp_path / weird).write_text("x", encoding="utf-8")

    names = [b["name"] for b in dm._list_auto_backups(tmp_path)]

    assert names == [
        f"{prefix}SyncEnabled_20260101000000000.json",
        f"{prefix}Old_20200101000000000.json",
        weird,
    ]


def test_bridge_write_auto_backup_creates_and_trims_oldest(tmp_path):
    prefix = dm.AUTO_BACKUP_PREFIX
    # 同一触发原因下，名字字典序与时间序一致，裁剪行为符合契约
    for stamp in ("20260101000000000", "20260102000000000", "20260103000000000"):
        (tmp_path / f"{prefix}DataChange_{stamp}.json").write_text("old", encoding="utf-8")
    bridge = dm.DesktopBridge()

    result = bridge.writeAutoBackup(str(tmp_path), '{"new": 1}', max_count=2)
    assert result["ok"] is True
    assert result["name"].startswith(prefix)
    assert result["name"].endswith(".json")
    assert "DataChange" in result["name"]
    assert (tmp_path / result["name"]).read_text(encoding="utf-8") == '{"new": 1}'

    remaining = sorted(p.name for p in tmp_path.glob(f"{prefix}*.json"))
    assert len(remaining) == 2
    assert result["name"] in remaining
    # 被裁剪的是时间最早的两个
    assert f"{prefix}DataChange_20260101000000000.json" in result["trimmed"]
    assert f"{prefix}DataChange_20260102000000000.json" in result["trimmed"]
    assert f"{prefix}DataChange_20260103000000000.json" in remaining


def test_bridge_write_auto_backup_keeps_new_file_across_reasons(tmp_path):
    """跨 reason 裁剪：目录里已有两个更旧的、reason 字母序更靠后的文件时，
    新写入的文件必须保留，trimmed 只能是那两个更旧的文件。"""
    prefix = dm.AUTO_BACKUP_PREFIX
    old_file = f"{prefix}Old_20200101000000000.json"
    (tmp_path / old_file).write_text("old", encoding="utf-8")
    sync_file = f"{prefix}SyncEnabled_20200102000000000.json"
    (tmp_path / sync_file).write_text("older", encoding="utf-8")
    bridge = dm.DesktopBridge()

    result = bridge.writeAutoBackup(
        str(tmp_path), '{"new": 1}', max_count=2, reason="DataChange"
    )

    assert result["ok"] is True
    # 新文件真正落盘且没有被裁掉
    assert (tmp_path / result["name"]).is_file()
    assert (tmp_path / result["name"]).read_text(encoding="utf-8") == '{"new": 1}'
    assert result["name"] not in result["trimmed"]
    # 3 个文件、上限 2，只裁掉时间最早的那 1 个（Old_2020），保留较新的旧文件
    assert result["trimmed"] == [old_file]
    remaining = sorted(p.name for p in tmp_path.glob(f"{prefix}*.json"))
    assert remaining == sorted([sync_file, result["name"]])


def test_bridge_write_auto_backup_clamps_max_count_to_one(tmp_path):
    bridge = dm.DesktopBridge()
    first = bridge.writeAutoBackup(str(tmp_path), "{}", max_count=0)
    second = bridge.writeAutoBackup(str(tmp_path), "{}", max_count=0)

    assert first["ok"] is True and second["ok"] is True
    names = [p.name for p in tmp_path.glob(f"{dm.AUTO_BACKUP_PREFIX}*.json")]
    assert len(names) == 1


def test_bridge_write_auto_backup_error_on_bad_folder(tmp_path, capsys):
    blocker = tmp_path / "blocker"
    blocker.write_text("x", encoding="utf-8")
    result = dm.DesktopBridge().writeAutoBackup(str(blocker / "sub"), "{}")

    assert result["ok"] is False
    assert "error" in result
    assert "写入自动备份失败" in capsys.readouterr().err


def test_bridge_read_auto_backup_ok_missing_and_traversal(tmp_path):
    folder = tmp_path / "backups"
    folder.mkdir()
    (folder / "a.json").write_text("content", encoding="utf-8")
    outside = tmp_path / "outside.json"
    outside.write_text("secret", encoding="utf-8")
    bridge = dm.DesktopBridge()

    assert bridge.readAutoBackup(str(folder), "a.json") == {
        "ok": True,
        "content": "content",
    }
    assert bridge.readAutoBackup(str(folder), "absent.json") == {
        "ok": False,
        "error": "备份文件不存在",
    }
    # 目录穿越被剥离为纯文件名，不得读出 folder 之外的内容
    traversed = bridge.readAutoBackup(str(folder), "../outside.json")
    assert traversed["ok"] is False


def test_bridge_delete_auto_backup_existing_and_missing(tmp_path):
    folder = tmp_path / "backups"
    folder.mkdir()
    target = folder / "a.json"
    target.write_text("x", encoding="utf-8")
    bridge = dm.DesktopBridge()

    assert bridge.deleteAutoBackup(str(folder), "a.json") == {"ok": True}
    assert not target.exists()
    assert bridge.deleteAutoBackup(str(folder), "a.json") == {"ok": True}


def test_bridge_open_url_uses_webbrowser(monkeypatch):
    opened = []
    monkeypatch.setattr(dm.webbrowser, "open", lambda url: opened.append(url))
    bridge = dm.DesktopBridge()

    assert bridge.openUrl("https://example.invalid/x") is True
    assert opened == ["https://example.invalid/x"]


def test_bridge_open_url_failure_returns_false(monkeypatch, capsys):
    def boom(url):
        raise RuntimeError("no browser")

    monkeypatch.setattr(dm.webbrowser, "open", boom)
    bridge = dm.DesktopBridge()

    assert bridge.openUrl("https://example.invalid") is False
    assert "打开链接失败" in capsys.readouterr().err


def test_bridge_on_widget_ready_delegates_only_with_window(monkeypatch, fake_window):
    calls = []
    monkeypatch.setattr(dm, "inject_pending_sleeps", lambda win: calls.append(win))

    bridge = dm.DesktopBridge()
    bridge.onWidgetReady()
    assert calls == []

    bridge._window = fake_window
    bridge.onWidgetReady()
    assert calls == [fake_window]


def test_bridge_get_system_theme_returns_none_when_qt_unavailable(monkeypatch):
    monkeypatch.setitem(sys.modules, "PyQt6.QtGui", None)
    assert dm.DesktopBridge().getSystemTheme() is None


# ---------------------------------------------------------------------------
# 自动备份命名契约（与 docs / 前端 autobackup.js 一致）
# ---------------------------------------------------------------------------

def test_auto_backup_prefix_matches_frontend_contract():
    assert dm.AUTO_BACKUP_PREFIX == "JimBDHub_AutoBackup_"

    name = (
        f"{dm.AUTO_BACKUP_PREFIX}AddSleep_"
        f"{datetime.now().strftime('%Y%m%d%H%M%S%f')[:-3]}.json"
    )
    # 前缀 + 英文触发原因 + 毫秒时间戳
    assert name.startswith("JimBDHub_AutoBackup_AddSleep_")
    assert name.endswith(".json")