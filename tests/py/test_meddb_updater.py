"""meddb_updater.py 的单元测试。

覆盖：PK_REFERENCE 常量、apply_updates 的离线/在线/失败/非法结构分支、
pubchem_molecular_weight 的桩化查询、default_meddb_path 以及 main() 的 CLI 行为。

所有联网点一律通过 monkeypatch 替换模块内的 _http_json，绝不访问真实网络；
写文件一律用 tmp_path，不触碰仓库内的 web/MedDB.json。
"""

import copy
import json
import sys
from datetime import date
from pathlib import Path

import pytest

import meddb_updater as updater


# ---------------------------------------------------------------------------
# 测试数据
# ---------------------------------------------------------------------------

def _small_meddb():
    """一份最小的 MedDB 数据，只含需要用到的药品。"""
    return {
        "version": 1,
        "medicines": [
            # 精选表中有 molar_mass，且是唯一带 active_ratio 的药品
            {"name": "碳酸锂", "category": "心境稳定剂", "vd": 55.3},
            # 精选表中有 Vd/F，但没有 active_ratio / molar_mass
            {"name": "丙戊酸钠", "category": "心境稳定剂", "vd": 14.0},
            # 精选表中不存在的药品，必须原样保留
            {
                "name": "安非他酮",
                "category": "抗抑郁药",
                "vd": 0,
                "custom": {"nested": [1, 2, 3]},
            },
        ],
    }


@pytest.fixture()
def real_meddb_copy(tmp_path, repo_root):
    """把仓库真实的 web/MedDB.json 复制到 tmp_path，避免写坏真实文件。"""
    src = repo_root / "web" / "MedDB.json"
    dst = tmp_path / "MedDB.json"
    dst.write_bytes(src.read_bytes())
    return dst


def _run_main(monkeypatch, argv):
    monkeypatch.setattr(sys, "argv", argv)
    return updater.main()


# ---------------------------------------------------------------------------
# 常量与路径
# ---------------------------------------------------------------------------

def test_pk_reference_shape():
    """PK_REFERENCE 是中文药名到 PK 参数的字典，且每条记录字段合法。"""
    assert isinstance(updater.PK_REFERENCE, dict)
    assert updater.PK_REFERENCE, "精选表不应为空"

    for name, ref in updater.PK_REFERENCE.items():
        assert isinstance(name, str) and name
        assert isinstance(ref, dict)
        assert isinstance(ref["vd_l_per_kg"], float)
        assert ref["vd_l_per_kg"] > 0
        assert isinstance(ref["bioavailability"], float)
        assert 0.0 <= ref["bioavailability"] <= 1.0
        assert isinstance(ref["pubchem_name"], str) and ref["pubchem_name"]
        assert ref["reference"].startswith("https://")

    # mmol/L 换算所需的字段只应出现在确有需要的药品上
    assert "active_ratio" in updater.PK_REFERENCE["碳酸锂"]
    assert "molar_mass" in updater.PK_REFERENCE["碳酸锂"]
    assert "active_ratio" not in updater.PK_REFERENCE["丙戊酸钠"]


def test_pubchem_base_is_rest_endpoint():
    assert updater.PUBCHEM_BASE == "https://pubchem.ncbi.nlm.nih.gov/rest/pug"


def test_default_meddb_path_points_to_repo_web(repo_root):
    path = updater.default_meddb_path()
    assert isinstance(path, Path)
    assert path.is_absolute()
    assert path == repo_root / "web" / "MedDB.json"
    assert path.is_file()


# ---------------------------------------------------------------------------
# apply_updates
# ---------------------------------------------------------------------------

def test_apply_updates_offline_writes_vd_f_and_table_molar_mass():
    """离线：Vd/F 必写；molarMass 仅来自精选表（碳酸锂有，丙戊酸钠没有）。"""
    data = _small_meddb()
    updated, fetch_failed = updater.apply_updates(data, fetch_online=False)

    assert updated == 2
    assert fetch_failed == 0

    lithium = data["medicines"][0]
    assert lithium["vdPerKg"] == 0.79
    assert lithium["bioavailability"] == 1.0
    assert lithium["activeRatio"] == 2
    assert lithium["molarMass"] == 73.89

    valproate = data["medicines"][1]
    assert valproate["vdPerKg"] == 0.2
    assert valproate["bioavailability"] == 0.9
    assert "activeRatio" not in valproate
    assert "molarMass" not in valproate


def test_apply_updates_offline_never_touches_network(monkeypatch):
    """fetch_online=False 时即使精选表里有 pubchem_name 也绝不联网。"""
    calls = []

    def forbidden(url, timeout=15):
        calls.append(url)
        raise AssertionError("离线模式不应发起网络请求")

    monkeypatch.setattr(updater, "_http_json", forbidden)
    data = _small_meddb()
    updated, fetch_failed = updater.apply_updates(data, fetch_online=False)

    assert calls == []
    assert (updated, fetch_failed) == (2, 0)


def test_apply_updates_leaves_non_reference_medicine_untouched():
    """不在 PK_REFERENCE 里的药品一个字段都不能改动。"""
    data = _small_meddb()
    before = copy.deepcopy(data["medicines"][2])

    updater.apply_updates(data, fetch_online=False)

    assert data["medicines"][2] == before


def test_apply_updates_online_success_uses_fetched_weight(monkeypatch):
    """fetch_online=True 且查询成功：molarMass 采用在线值并四舍五入到两位小数。"""
    calls = []

    def fake_http_json(url, timeout=15):
        calls.append(url)
        if "/cids/JSON" in url:
            return {"IdentifierList": {"CID": [11125]}}
        return {"PropertyTable": {"Properties": [{"MolecularWeight": "90.0812"}]}}

    monkeypatch.setattr(updater, "_http_json", fake_http_json)
    data = _small_meddb()
    updated, fetch_failed = updater.apply_updates(data, fetch_online=True)

    assert (updated, fetch_failed) == (2, 0)
    lithium = data["medicines"][0]
    assert lithium["molarMass"] == 90.08
    assert lithium["molarMass"] != 73.89  # 证明用的是在线值而非表内兜底值
    assert lithium["vdPerKg"] == 0.79
    assert lithium["bioavailability"] == 1.0

    # 只有 mmol/L 药品会查询 PubChem：两次请求，且名称被 URL 编码
    assert len(calls) == 2
    assert "/compound/name/lithium%20carbonate/cids/JSON" in calls[0]
    assert "/compound/cid/11125/property/MolecularWeight/JSON" in calls[1]


def test_apply_updates_online_failure_falls_back_to_table_and_counts(monkeypatch):
    """在线失败：计入 fetch_failed，但 Vd/F 仍写入，molarMass 回退表内值。"""
    calls = []

    def failing_http_json(url, timeout=15):
        calls.append(url)
        raise OSError("simulated network down")

    monkeypatch.setattr(updater, "_http_json", failing_http_json)
    data = _small_meddb()
    updated, fetch_failed = updater.apply_updates(data, fetch_online=True)

    assert updated == 2
    assert fetch_failed == 1
    lithium = data["medicines"][0]
    assert lithium["vdPerKg"] == 0.79
    assert lithium["bioavailability"] == 1.0
    assert lithium["activeRatio"] == 2
    assert lithium["molarMass"] == 73.89
    assert len(calls) == 1


def test_apply_updates_online_failure_without_table_mass_writes_no_molar_mass(monkeypatch):
    """精选表没有 molar_mass 且在线失败时，不应凭空写入 molarMass。"""
    monkeypatch.setitem(
        updater.PK_REFERENCE,
        "测试药",
        {
            "vd_l_per_kg": 1.0,
            "bioavailability": 0.5,
            "active_ratio": 2,
            "pubchem_name": "test drug",
            "reference": "https://example.invalid",
        },
    )

    def failing_http_json(url, timeout=15):
        raise RuntimeError("boom")

    monkeypatch.setattr(updater, "_http_json", failing_http_json)
    data = {"medicines": [{"name": "测试药"}]}
    updated, fetch_failed = updater.apply_updates(data, fetch_online=True)

    assert (updated, fetch_failed) == (1, 1)
    med = data["medicines"][0]
    assert med["vdPerKg"] == 1.0
    assert med["bioavailability"] == 0.5
    assert med["activeRatio"] == 2
    assert "molarMass" not in med


def test_apply_updates_online_does_not_query_non_mmol_drugs(monkeypatch):
    """没有 active_ratio 的药品不需要分子量，在线模式下也不应查询。"""
    calls = []

    data = {
        "medicines": [
            {"name": "丙戊酸钠"},
            {"name": "碳酸锂"},
        ]
    }

    # 碳酸锂会查询，因此让桩对碳酸锂返回合法结果，只断言丙戊酸钠没触发查询
    def selective(url, timeout=15):
        calls.append(url)
        if "/cids/JSON" in url:
            return {"IdentifierList": {"CID": [1]}}
        return {"PropertyTable": {"Properties": [{"MolecularWeight": "73.89"}]}}

    monkeypatch.setattr(updater, "_http_json", selective)
    updated, fetch_failed = updater.apply_updates(data, fetch_online=True)

    assert (updated, fetch_failed) == (2, 0)
    # 只有碳酸锂产生两次请求，丙戊酸钠不产生请求
    assert len(calls) == 2
    assert all("valproic" not in url for url in calls)


@pytest.mark.parametrize(
    "data",
    [
        {},  # 完全缺 medicines
        {"medicines": None},
        {"medicines": {}},
        {"medicines": "碳酸锂"},
        {"medicines": 3},
    ],
)
def test_apply_updates_rejects_non_list_medicines(data):
    with pytest.raises(ValueError, match="medicines"):
        updater.apply_updates(data, fetch_online=False)


# ---------------------------------------------------------------------------
# pubchem_molecular_weight（全部打桩）
# ---------------------------------------------------------------------------

def test_pubchem_molecular_weight_two_step_success(monkeypatch):
    calls = []

    def fake_http_json(url, timeout=15):
        calls.append(url)
        if "/cids/JSON" in url:
            return {"IdentifierList": {"CID": [11125, 999]}}
        return {"PropertyTable": {"Properties": [{"MolecularWeight": "73.89"}]}}

    monkeypatch.setattr(updater, "_http_json", fake_http_json)

    assert updater.pubchem_molecular_weight("lithium carbonate") == 73.89
    assert len(calls) == 2
    # 取第一个 CID
    assert "/compound/cid/11125/property/MolecularWeight/JSON" in calls[1]


def test_pubchem_molecular_weight_returns_none_when_cid_lookup_fails(monkeypatch):
    def fake_http_json(url, timeout=15):
        raise OSError("network down")

    monkeypatch.setattr(updater, "_http_json", fake_http_json)
    assert updater.pubchem_molecular_weight("lithium carbonate") is None


def test_pubchem_molecular_weight_returns_none_when_property_lookup_fails(monkeypatch):
    def fake_http_json(url, timeout=15):
        if "/cids/JSON" in url:
            return {"IdentifierList": {"CID": [1]}}
        raise ValueError("bad payload")

    monkeypatch.setattr(updater, "_http_json", fake_http_json)
    assert updater.pubchem_molecular_weight("lithium carbonate") is None


@pytest.mark.parametrize(
    "payload",
    [
        {},  # 缺 IdentifierList
        {"IdentifierList": {}},  # 缺 CID
        {"IdentifierList": {"CID": []}},  # 空 CID
    ],
)
def test_pubchem_molecular_weight_returns_none_on_malformed_cids(monkeypatch, payload):
    monkeypatch.setattr(updater, "_http_json", lambda url, timeout=15: payload)
    assert updater.pubchem_molecular_weight("lithium carbonate") is None


# ---------------------------------------------------------------------------
# CLI: main()
# ---------------------------------------------------------------------------

def test_main_offline_dry_run_does_not_modify_file(monkeypatch, capsys, real_meddb_copy):
    original_bytes = real_meddb_copy.read_bytes()
    original_data = json.loads(original_bytes)
    expected_updated = sum(
        1 for med in original_data["medicines"] if med.get("name") in updater.PK_REFERENCE
    )
    assert expected_updated > 0

    def forbidden(url, timeout=15):
        raise AssertionError("--offline 下不应联网")

    monkeypatch.setattr(updater, "_http_json", forbidden)
    rc = _run_main(
        monkeypatch,
        ["meddb_updater.py", "--offline", "--dry-run", "--meddb", str(real_meddb_copy)],
    )

    out = capsys.readouterr()
    assert rc == 0
    assert f"已更新药物：{expected_updated} 种" in out.out
    assert "完成（dry-run，未写文件）" in out.out
    assert real_meddb_copy.read_bytes() == original_bytes
    # dry-run 不应追加 lastVerified/dataSource
    assert json.loads(real_meddb_copy.read_text(encoding="utf-8")) == original_data


def test_main_missing_file_returns_one(monkeypatch, capsys, tmp_path):
    missing = tmp_path / "nope.json"
    rc = _run_main(monkeypatch, ["meddb_updater.py", "--meddb", str(missing)])

    out = capsys.readouterr()
    assert rc == 1
    assert "错误：找不到数据库文件" in out.out
    assert str(missing) in out.out


def test_main_invalid_json_returns_one(monkeypatch, capsys, tmp_path):
    bad = tmp_path / "MedDB.json"
    bad.write_text("{not valid json", encoding="utf-8")
    rc = _run_main(monkeypatch, ["meddb_updater.py", "--offline", "--meddb", str(bad)])

    out = capsys.readouterr()
    assert rc == 1
    assert "错误：无法读取" in out.out
    assert bad.read_text(encoding="utf-8") == "{not valid json"


def test_main_online_failure_warns_but_still_writes(monkeypatch, capsys, real_meddb_copy):
    """在线失败只警告，Vd/F 仍落盘；成功路径非 dry-run 会写 lastVerified/dataSource。"""
    def failing_http_json(url, timeout=15):
        raise OSError("simulated network down")

    monkeypatch.setattr(updater, "_http_json", failing_http_json)
    rc = _run_main(monkeypatch, ["meddb_updater.py", "--meddb", str(real_meddb_copy)])

    out = capsys.readouterr()
    assert rc == 0
    assert "1 个药品的分子量在线获取失败" in out.out
    assert "不影响 Vd/F 写入" in out.out
    assert "已写入：" in out.out

    written = json.loads(real_meddb_copy.read_text(encoding="utf-8"))
    assert written["lastVerified"] == date.today().isoformat()
    assert "PK_REFERENCE" in written["dataSource"]
    assert "PubChem" in written["dataSource"]

    lithium = next(m for m in written["medicines"] if m["name"] == "碳酸锂")
    assert lithium["vdPerKg"] == 0.79
    assert lithium["bioavailability"] == 1.0
    assert lithium["molarMass"] == 73.89  # 在线失败时保留表内值