"""把 tests/js 的 Node 套件纳入 pytest 统一入口。

JS 套件本身是「每文件独立子进程」的 ESM 运行器（tests/js/run-all.mjs）。
这里只用 subprocess 调用它，并把输出原样透传，使 `pytest` 一条命令即可跑完
Python 与 JS 全部测试。

单独跑 JS：`node tests/js/run-all.mjs`
只跑 JS 层：`pytest tests/py/test_js_suite.py`
"""

from __future__ import annotations

import shutil
import subprocess

import pytest

from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
JS_RUNNER = REPO_ROOT / "tests" / "js" / "run-all.mjs"


def _node_binary() -> str | None:
    """返回可用的 node 可执行文件；找不到时返回 None（CI 或本机未装 Node 时跳过）。"""
    return shutil.which("node")


@pytest.mark.skipif(_node_binary() is None, reason="未安装 Node.js，跳过 JS 套件")
def test_js_suite():
    """执行 tests/js 全部套件，任何一条失败都让本用例失败。"""
    node = _node_binary()
    assert node is not None

    proc = subprocess.run(
        [node, str(JS_RUNNER)],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        timeout=600,
    )
    # 把 JS 运行器的输出带到 pytest 报告里，失败时便于定位
    if proc.stdout:
        print(proc.stdout)

    assert proc.returncode == 0, (
        "JS 测试套件失败\n"
        f"stdout:\n{proc.stdout[-4000:]}\n"
        f"stderr:\n{proc.stderr[-4000:]}"
    )
    assert "失败 0，" in proc.stdout, f"JS 运行器汇总异常：{proc.stdout[-2000:]}"


@pytest.mark.skipif(_node_binary() is None, reason="未安装 Node.js，跳过 JS 套件")
def test_js_runner_exists():
    """保证 JS 运行器与测试目录存在，防止 CI 里静默跳过。"""
    assert JS_RUNNER.is_file(), f"缺少 JS 运行器：{JS_RUNNER}"
    js_files = sorted((REPO_ROOT / "tests" / "js").glob("*.test.mjs"))
    assert js_files, "tests/js 下没有任何 *.test.mjs"
