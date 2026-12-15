"""pytest 公共配置：定位仓库根目录，并把 Tools/Script 加入导入路径。

这样各测试文件可以直接 `import jimbdhub_crypt` / `import meddb_updater`，
不必重复拼 sys.path。
"""

import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "Tools" / "Script"

# Tools/Script 下的工具脚本没有包结构，直接把目录放进 sys.path。
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))


@pytest.fixture(scope="session")
def repo_root() -> Path:
    """仓库根目录（tests/py/conftest.py 上两级）。"""
    return REPO_ROOT


@pytest.fixture(scope="session")
def scripts_dir() -> Path:
    """Tools/Script 目录，内含 4 个命令行工具。"""
    return SCRIPTS_DIR


@pytest.fixture()
def sample_backup() -> dict:
    """一份结构合法的最小 JimBDHub 备份数据，供多组测试复用。"""
    return {
        "records": [],
        "meds": [],
        "logs": [],
        "sleeps": [],
        "events": [],
        "medHistory": [],
        "exportedAt": "2026-01-01T00:00:00+08:00",
        "language": "zh-CN",
        "theme": {"primary": "#4a90d9"},
    }
