"""sync2backupfile.py 的单元测试。

覆盖：validate_backup 的全部校验分支、main() 的成功转换语义
（移除 syncedAt、刷新带时区的 exportedAt、其余字段原样保留、输出文件名前缀）
以及各失败分支的退出码。

main() 通过 monkeypatch.setattr(sys, "argv", [...]) 驱动，输出用 capsys 捕获；
所有文件操作都落在 tmp_path，绝不触碰 ~/.JimBDHub 或仓库内文件。
"""

import json
import sys
from datetime import datetime
from pathlib import Path

import pytest

import sync2backupfile as s2b


# ---------------------------------------------------------------------------
# 辅助
# ---------------------------------------------------------------------------

def _valid_minimal():
    return {"records": [], "meds": [], "logs": []}


def _write_sync(tmp_path, data, name="JimBDHub.sync.json"):
    path = tmp_path / name
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    return path


def _run_main(monkeypatch, argv):
    monkeypatch.setattr(sys, "argv", argv)
    return s2b.main()


# ---------------------------------------------------------------------------
# validate_backup：合法输入
# ---------------------------------------------------------------------------

def test_validate_accepts_minimal_required_fields():
    assert s2b.validate_backup(_valid_minimal()) is True


def test_validate_accepts_full_backup(sample_backup):
    assert s2b.validate_backup(sample_backup) is True


def test_validate_accepts_optional_fields_absent():
    """sleeps/events/medHistory/language/theme 都是可选的。"""
    data = {"records": [], "meds": [], "logs": []}
    assert s2b.validate_backup(data) is True


# ---------------------------------------------------------------------------
# validate_backup：非法输入（逐条真实契约）
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    "data",
    [
        None,
        [],
        "backup",
        42,
        {},
        {"records": [], "meds": []},
        {"records": [], "logs": []},
        {"meds": [], "logs": []},
    ],
)
def test_validate_rejects_non_dict_and_missing_required_lists(data):
    assert s2b.validate_backup(data) is False


@pytest.mark.parametrize("key", ["records", "meds", "logs"])
@pytest.mark.parametrize("bad_value", [None, {}, "x", 3, ("a",)])
def test_validate_rejects_non_list_required_fields(key, bad_value):
    data = _valid_minimal()
    data[key] = bad_value
    assert s2b.validate_backup(data) is False


@pytest.mark.parametrize("key", ["sleeps", "events", "medHistory"])
@pytest.mark.parametrize("bad_value", [None, {}, "x", 0])
def test_validate_rejects_non_list_optional_list_fields(key, bad_value):
    data = _valid_minimal()
    data[key] = bad_value
    assert s2b.validate_backup(data) is False


@pytest.mark.parametrize("key", ["sleeps", "events", "medHistory"])
def test_validate_accepts_present_optional_list_fields(key):
    data = _valid_minimal()
    data[key] = [{"anything": 1}]
    assert s2b.validate_backup(data) is True


@pytest.mark.parametrize("bad_value", [None, 1, ["zh-CN"], {"lang": "zh"}])
def test_validate_rejects_non_string_language(bad_value):
    data = _valid_minimal()
    data["language"] = bad_value
    assert s2b.validate_backup(data) is False


def test_validate_accepts_string_language():
    data = _valid_minimal()
    data["language"] = "en-US"
    assert s2b.validate_backup(data) is True


@pytest.mark.parametrize("bad_value", [None, "dark", ["theme"], 1, []])
def test_validate_rejects_non_dict_theme(bad_value):
    data = _valid_minimal()
    data["theme"] = bad_value
    assert s2b.validate_backup(data) is False


def test_validate_accepts_dict_theme():
    data = _valid_minimal()
    data["theme"] = {"primary": "#000"}
    assert s2b.validate_backup(data) is True


@pytest.mark.parametrize(
    "bad_value",
    [
        pytest.param("bad", id="string"),
        pytest.param(None, id="none"),
        pytest.param({}, id="dict"),
        pytest.param(3, id="int"),
    ],
)
def test_validate_rejects_non_list_medgroups(bad_value):
    """回归：曾在 medGroups 校验上漏掉 store.js 的规则，非列表值会被放行。"""
    data = _valid_minimal()
    data["medGroups"] = bad_value
    assert s2b.validate_backup(data) is False


# ---------------------------------------------------------------------------
# main()：成功路径
# ---------------------------------------------------------------------------

def test_main_success_removes_synced_at_and_refreshes_exported_at(
    monkeypatch, capsys, tmp_path, sample_backup
):
    data = dict(sample_backup)
    data["syncedAt"] = "2026-01-02T03:04:05+08:00"
    data["version"] = 7
    data["records"] = [{"id": "r1", "medId": "m1"}]
    data["meds"] = [{"id": "m1", "name": "碳酸锂"}]

    sync_file = _write_sync(tmp_path, data)
    out_dir = tmp_path / "out"
    before = datetime.now().astimezone()

    rc = _run_main(monkeypatch, ["sync2backupfile.py", str(sync_file), str(out_dir)])
    after = datetime.now().astimezone()

    out = capsys.readouterr()
    assert rc == 0
    assert "已生成备份文件：" in out.out

    written_files = sorted(out_dir.glob("*.json"))
    assert len(written_files) == 1
    out_path = written_files[0]
    assert out_path.name.startswith("jimbdhub_backup_")
    assert out_path.name.endswith(".json")
    assert out_path.name in out.out

    written = json.loads(out_path.read_text(encoding="utf-8"))
    assert "syncedAt" not in written

    exported_at = written["exportedAt"]
    parsed = datetime.fromisoformat(exported_at)
    assert parsed.tzinfo is not None
    assert before.replace(microsecond=0) <= parsed <= after

    # 其余字段原样保留
    assert written["records"] == data["records"]
    assert written["meds"] == data["meds"]
    assert written["logs"] == data["logs"]
    assert written["sleeps"] == data["sleeps"]
    assert written["events"] == data["events"]
    assert written["medHistory"] == data["medHistory"]
    assert written["language"] == data["language"]
    assert written["theme"] == data["theme"]
    assert written["version"] == 7


def test_main_success_file_name_timestamp_format(monkeypatch, tmp_path):
    sync_file = _write_sync(tmp_path, _valid_minimal())
    out_dir = tmp_path / "out"

    rc = _run_main(monkeypatch, ["prog", str(sync_file), str(out_dir)])

    assert rc == 0
    (out_path,) = out_dir.glob("jimbdhub_backup_*.json")
    stamp = out_path.stem[len("jimbdhub_backup_"):]
    # %Y%m%d_%H%M%S
    assert len(stamp) == 15
    assert stamp[8] == "_"
    assert all(ch.isdigit() for ch in stamp[:8] + stamp[9:])
    # 用解析器反证时间戳合法
    datetime.strptime(stamp, "%Y%m%d_%H%M%S")


def test_main_success_creates_missing_output_directory(monkeypatch, tmp_path):
    sync_file = _write_sync(tmp_path, _valid_minimal())
    out_dir = tmp_path / "a" / "b" / "c"
    assert not out_dir.exists()

    rc = _run_main(monkeypatch, ["prog", str(sync_file), str(out_dir)])

    assert rc == 0
    assert out_dir.is_dir()
    assert list(out_dir.glob("jimbdhub_backup_*.json"))


def test_main_success_does_not_modify_source_sync_file(monkeypatch, tmp_path, sample_backup):
    data = dict(sample_backup)
    data["syncedAt"] = "2026-01-02T03:04:05+08:00"
    sync_file = _write_sync(tmp_path, data)
    original = sync_file.read_text(encoding="utf-8")

    rc = _run_main(monkeypatch, ["prog", str(sync_file), str(tmp_path / "out")])

    assert rc == 0
    assert sync_file.read_text(encoding="utf-8") == original


# ---------------------------------------------------------------------------
# main()：失败路径
# ---------------------------------------------------------------------------

def test_main_missing_sync_file_returns_one(monkeypatch, capsys, tmp_path):
    missing = tmp_path / "absent.sync.json"
    rc = _run_main(monkeypatch, ["prog", str(missing), str(tmp_path / "out")])

    out = capsys.readouterr()
    assert rc == 1
    assert "错误：找不到同步文件" in out.out
    assert str(missing) in out.out
    assert not (tmp_path / "out").exists()


def test_main_invalid_json_returns_one(monkeypatch, capsys, tmp_path):
    bad = tmp_path / "bad.sync.json"
    bad.write_text("{oops", encoding="utf-8")
    out_dir = tmp_path / "out"

    rc = _run_main(monkeypatch, ["prog", str(bad), str(out_dir)])

    out = capsys.readouterr()
    assert rc == 1
    assert "错误：无法读取同步文件" in out.out
    assert not out_dir.exists()
    assert bad.read_text(encoding="utf-8") == "{oops"


@pytest.mark.parametrize(
    "payload",
    [
        [],
        "hello",
        {},
        {"records": "nope", "meds": [], "logs": []},
        {"records": [], "meds": [], "logs": [], "theme": "dark"},
        {"records": [], "meds": [], "logs": [], "language": 42},
    ],
)
def test_main_invalid_structure_returns_one_without_writing(
    monkeypatch, capsys, tmp_path, payload
):
    sync_file = _write_sync(tmp_path, payload)
    out_dir = tmp_path / "out"

    rc = _run_main(monkeypatch, ["prog", str(sync_file), str(out_dir)])

    out = capsys.readouterr()
    assert rc == 1
    assert "错误：同步文件不是有效的 JimBDHub 备份数据" in out.out
    assert not out_dir.exists()


def test_main_default_output_dir_is_cwd(monkeypatch, tmp_path):
    """只给同步文件时，输出目录默认为当前工作目录。"""
    sync_file = _write_sync(tmp_path, _valid_minimal())
    work = tmp_path / "cwd"
    work.mkdir()
    monkeypatch.chdir(work)

    rc = _run_main(monkeypatch, ["prog", str(sync_file)])

    assert rc == 0
    assert list(work.glob("jimbdhub_backup_*.json"))