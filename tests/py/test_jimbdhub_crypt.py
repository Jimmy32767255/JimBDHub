"""Tools/Script/jimbdhub_crypt.py 的 pytest 测试。

被测契约直接取自脚本自身的模块文档（与 web/js/store.js 共享文件加密格式）：
  - 密钥：PBKDF2-HMAC-SHA256，固定盐 b"jimbdhub-file-salt-v1"，600000 次迭代，32 字节；
  - 加密：AES-256-GCM，随机 12 字节 IV，128 位认证标签；
  - 信封：{"magic": "jimbdhub-encrypted-v1", "iv": <b64>, "ciphertext": <b64>}；
  - process_file 状态机 ok/skip/error，run_batch 有失败返回 1。

断言一律基于上述真实契约；发现的产品缺陷用 xfail(strict=True) 记录，
修复产品后这些标记会变成 XPASS 失败，提醒同步更新测试。
"""

import argparse
import base64
import json
import subprocess
import sys
from pathlib import Path

import pytest

import jimbdhub_crypt as crypt


PASSWORD = "测试主密码-2026"
WRONG_PASSWORD = "错误的密码-9999"

# 最小合法备份（与 conftest.sample_backup 结构一致，供模块级夹具使用）
MINIMAL_BACKUP = {"records": [], "meds": [], "logs": []}
DEFAULT_BACKUP = {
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


def make_args(output=None, out_dir=None, overwrite=False):
    """构造与 main() 中 argparse.Namespace 等价的 args 对象。"""
    return argparse.Namespace(output=output, out_dir=out_dir, overwrite=overwrite)


def backup_text(data=None):
    return json.dumps(DEFAULT_BACKUP if data is None else data, ensure_ascii=False, indent=2)


def write_text(path: Path, text: str) -> Path:
    path.write_text(text, encoding="utf-8")
    return path


@pytest.fixture(scope="module")
def plaintext() -> str:
    """一份含中文/多行/特殊字符的备份明文 JSON 文本（模块内复用，省 PBKDF2）。"""
    data = {
        "records": [{"id": "r1", "note": '多行\n第二行\t制表 "引号" \\反斜杠 ✅ emoji 🎉'}],
        "meds": [{"id": "m1", "name": "维生素 D3（中文药名）"}],
        "logs": [],
        "sleeps": [],
        "events": [{"id": "e1", "text": "起床 07:30"}],
        "medHistory": [],
        "language": "zh-CN",
        "theme": {"primary": "#4a90d9", "custom": {"k": "v", "n": [1, 2.5, None]}},
    }
    return json.dumps(data, ensure_ascii=False, indent=2)


@pytest.fixture(scope="module")
def envelope(plaintext) -> str:
    return crypt.encrypt_payload(plaintext, PASSWORD)


@pytest.fixture(scope="module")
def file_key() -> bytes:
    return crypt.derive_key(PASSWORD)


# ===== 1. 加解密往返 =====

@pytest.mark.parametrize(
    "text",
    [
        "纯中文内容：服药记录、睡眠、心情全部正常。",
        '{"records": [],\n"meds": [],\n"logs": []}',  # 多行
        '特殊字符 <>&"\'\\/`~!@#$%^&*()_+ ✅🎉 \u00e9\u00fc',  # 引号/反斜杠/emoji
        "",  # 空字符串（脚本只要求 utf-8 可编码，未要求非空）
    ],
)
def test_encrypt_decrypt_roundtrip(text):
    """encrypt→is_envelope 为真、decrypt 还原原文（逐字符相等）。"""
    enc = crypt.encrypt_payload(text, PASSWORD)
    assert crypt.is_envelope(enc) is True
    assert crypt.decrypt_payload(enc, PASSWORD) == text


def test_encrypt_envelope_structure(plaintext):
    """信封是含 magic/iv/ciphertext 的 JSON，IV 12 字节、密文=明文+16 字节标签。"""
    enc = crypt.encrypt_payload(plaintext, PASSWORD)
    data = json.loads(enc)
    assert data["magic"] == "jimbdhub-encrypted-v1"
    assert len(base64.b64decode(data["iv"])) == 12
    ct = base64.b64decode(data["ciphertext"])
    assert len(ct) == len(plaintext.encode("utf-8")) + 16


def test_encrypt_random_iv_yields_different_envelopes(plaintext):
    """同一明文两次加密因随机 IV 而不同，但都能解回同一明文。"""
    first = crypt.encrypt_payload(plaintext, PASSWORD)
    second = crypt.encrypt_payload(plaintext, PASSWORD)
    assert json.loads(first)["iv"] != json.loads(second)["iv"]
    assert json.loads(first)["ciphertext"] != json.loads(second)["ciphertext"]
    assert first != second
    assert crypt.decrypt_payload(first, PASSWORD) == plaintext
    assert crypt.decrypt_payload(second, PASSWORD) == plaintext


# ===== 2. 错误密码与篡改检测 =====

def test_decrypt_wrong_password_raises_value_error(envelope):
    """密码错误必须抛 ValueError（且不是 NotEncryptedError，便于调用方区分）。"""
    with pytest.raises(ValueError) as excinfo:
        crypt.decrypt_payload(envelope, WRONG_PASSWORD)
    assert not isinstance(excinfo.value, crypt.NotEncryptedError)


def test_decrypt_empty_password_raises_value_error(envelope):
    """空密码同样是“密钥不匹配”，抛 ValueError 而不是静默失败。"""
    with pytest.raises(ValueError):
        crypt.decrypt_payload(envelope, "")


def _tamper(field: str) -> str:
    """取一份真实信封，翻动指定字段 base64 解码后的一个字节。"""
    enc = json.loads(crypt.encrypt_payload(backup_text(), PASSWORD))
    raw = bytearray(base64.b64decode(enc[field]))
    raw[0] ^= 0x01  # 只改 1 个字节
    enc[field] = base64.b64encode(bytes(raw)).decode("ascii")
    return json.dumps(enc, ensure_ascii=False)


def test_decrypt_tampered_ciphertext_raises_value_error():
    """篡改密文 1 个字节 → GCM 认证失败 → ValueError。"""
    with pytest.raises(ValueError):
        crypt.decrypt_payload(_tamper("ciphertext"), PASSWORD)


def test_decrypt_tampered_iv_raises_value_error():
    """篡改 IV → 派生计数器错误 → 认证失败 → ValueError。"""
    with pytest.raises(ValueError):
        crypt.decrypt_payload(_tamper("iv"), PASSWORD)


def test_decrypt_truncated_ciphertext_raises_value_error():
    """密文被截断（不足 16 字节标签）→ ValueError，而非返回垃圾明文。"""
    enc = json.loads(crypt.encrypt_payload(backup_text(), PASSWORD))
    enc["ciphertext"] = base64.b64encode(b"\x00" * 5).decode("ascii")
    with pytest.raises(ValueError):
        crypt.decrypt_payload(json.dumps(enc), PASSWORD)


@pytest.mark.parametrize(
    "text",
    [
        backup_text(),                       # 明文 JSON
        "这只是一段普通字符串",               # 普通字符串（非法 JSON）
        "{这不是 JSON",                      # 非法 JSON
        '{"magic": "other-magic", "iv": "", "ciphertext": ""}',  # magic 不符
        '{"iv": "", "ciphertext": ""}',       # 缺 magic
        '["jimbdhub-encrypted-v1"]',          # 合法 JSON 但不是 dict
    ],
)
def test_decrypt_non_envelope_raises_not_encrypted_error(text):
    """非信封输入抛 NotEncryptedError（ValueError 子类）。"""
    with pytest.raises(crypt.NotEncryptedError):
        crypt.decrypt_payload(text, PASSWORD)


def test_not_encrypted_error_is_value_error_subclass():
    assert issubclass(crypt.NotEncryptedError, ValueError)


@pytest.mark.parametrize(
    "field",
    ["iv", "ciphertext"],
)
def test_decrypt_envelope_with_missing_field_raises_not_encrypted(field):
    """magic 对但字段缺失 → NotEncryptedError（信封不完整），不是 ValueError 认证错误。"""
    enc = json.loads(crypt.encrypt_payload(backup_text(), PASSWORD))
    del enc[field]
    with pytest.raises(crypt.NotEncryptedError):
        crypt.decrypt_payload(json.dumps(enc), PASSWORD)


def test_decrypt_envelope_with_bad_base64_raises_not_encrypted():
    """字段非法 base64 → NotEncryptedError 而非崩溃。"""
    enc = {"magic": "jimbdhub-encrypted-v1", "iv": "!!!not-base64!!!", "ciphertext": "AAAA"}
    with pytest.raises(crypt.NotEncryptedError):
        crypt.decrypt_payload(json.dumps(enc), PASSWORD)


# ===== 3. is_envelope 判定 =====

@pytest.mark.parametrize(
    "text",
    [
        backup_text(),                    # 明文 JSON
        "just a plain string",            # 普通字符串
        "{broken json",                   # 非法 JSON
        json.dumps({"iv": "x", "ciphertext": "y"}),        # 缺 magic 的 dict
        json.dumps({"magic": "jimbdhub-encrypted-v2"}),    # magic 版本不符
        json.dumps([1, 2, 3]),            # 数组
        "null",
        "",
    ],
)
def test_is_envelope_false(text):
    assert crypt.is_envelope(text) is False


def test_is_envelope_true_for_encrypted_payload(envelope):
    assert crypt.is_envelope(envelope) is True


def test_is_envelope_only_checks_magic():
    """实现只校验 magic 标记：magic 正确但字段缺失时 is_envelope 为 True，
    后续字段完整性由 decrypt_payload 负责（见上一条 NotEncryptedError 测试）。"""
    assert crypt.is_envelope(json.dumps({"magic": "jimbdhub-encrypted-v1"})) is True


# ===== 4. derive_key =====

def test_derive_key_length_and_type():
    key = crypt.derive_key(PASSWORD)
    assert isinstance(key, bytes)
    assert len(key) == 32  # AES-256


def test_derive_key_is_deterministic():
    assert crypt.derive_key(PASSWORD) == crypt.derive_key(PASSWORD)


@pytest.mark.parametrize("other", ["测试主密码-2027", "测试主密码-202", "", "TEST"])
def test_derive_key_differs_for_different_password(other):
    assert crypt.derive_key(PASSWORD) != crypt.derive_key(other)
    assert len(crypt.derive_key(other)) == 32


def test_derive_key_matches_documented_pbkdf2_parameters():
    """盐/迭代次数/哈希必须与模块文档（及 store.js 常量）一致。"""
    import hashlib

    expected = hashlib.pbkdf2_hmac(
        "sha256", PASSWORD.encode("utf-8"), b"jimbdhub-file-salt-v1", 600000, 32
    )
    assert crypt.derive_key(PASSWORD) == expected
    assert crypt.FILE_ENC_SALT == b"jimbdhub-file-salt-v1"
    assert crypt.PBKDF2_ITERATIONS == 600000
    assert crypt.PBKDF2_HASH == "sha256"


# ===== 5. validate_backup =====

@pytest.mark.parametrize(
    "data",
    [
        MINIMAL_BACKUP,                                             # 只有必填三字段
        DEFAULT_BACKUP,                                             # 完整备份
        {**MINIMAL_BACKUP, "sleeps": []},                           # 可选字段为 list
        {**MINIMAL_BACKUP, "events": [], "medHistory": []},
        {**MINIMAL_BACKUP, "language": "en-US", "theme": {}},       # 类型正确
        {**MINIMAL_BACKUP, "exportedAt": "2026-01-01", "version": 3},  # 未知字段忽略
    ],
)
def test_validate_backup_accepts_valid(data):
    assert crypt.validate_backup(data) is True


def test_validate_backup_accepts_conftest_sample(sample_backup):
    """与 conftest 的 sample_backup 契约对齐：它必须被判为合法备份。"""
    assert crypt.validate_backup(sample_backup) is True
    assert crypt.validate_backup(json.loads(json.dumps(sample_backup))) is True


@pytest.mark.parametrize(
    "data",
    [
        None,
        [],
        "string",
        42,
        True,
        {},                                                          # 缺全部必填
        {"meds": [], "logs": []},                                     # 缺 records
        {"records": [], "logs": []},                                  # 缺 meds
        {"records": [], "meds": []},                                  # 缺 logs
        {"records": (), "meds": [], "logs": []},                      # tuple 不是 list
        {"records": {}, "meds": [], "logs": []},
        {"records": [], "meds": "x", "logs": []},
        {"records": [], "meds": [], "logs": "x"},
        {**MINIMAL_BACKUP, "sleeps": {}},                             # 可选字段类型错误
        {**MINIMAL_BACKUP, "events": "x"},
        {**MINIMAL_BACKUP, "medHistory": 1},
        {**MINIMAL_BACKUP, "language": 1},
        {**MINIMAL_BACKUP, "language": ["zh-CN"]},
        {**MINIMAL_BACKUP, "theme": "dark"},
        {**MINIMAL_BACKUP, "theme": None},
    ],
)
def test_validate_backup_rejects_invalid(data):
    assert crypt.validate_backup(data) is False


def test_validate_backup_rejects_non_list_medgroups():
    """回归：medGroups 若存在必须是数组，与 web/js/store.js 的 validateBackup 一致。"""
    assert crypt.validate_backup({**MINIMAL_BACKUP, "medGroups": {"bad": 1}}) is False


# ===== 6. resolve_output =====

def test_resolve_output_encrypt_appends_enc(tmp_path):
    src = tmp_path / "backup.json"
    assert crypt.resolve_output(src, "encrypt", make_args()) == tmp_path / "backup.json.enc"


def test_resolve_output_decrypt_strips_enc(tmp_path):
    src = tmp_path / "backup.json.enc"
    assert crypt.resolve_output(src, "decrypt", make_args()) == tmp_path / "backup.json"


def test_resolve_output_decrypt_strips_uppercase_enc(tmp_path):
    """扩展名大小写不敏感：.ENC 也按 .enc 处理（去掉 4 个字符）。"""
    src = tmp_path / "backup.ENC"
    assert crypt.resolve_output(src, "decrypt", make_args()) == tmp_path / "backup"


def test_resolve_output_decrypt_adds_decrypted_suffix(tmp_path):
    """解密非 .enc 文件（同步文件场景）→ <stem>.decrypted<后缀>。"""
    src = tmp_path / "JimBDHub.sync.json"
    assert (
        crypt.resolve_output(src, "decrypt", make_args())
        == tmp_path / "JimBDHub.sync.decrypted.json"
    )


def test_resolve_output_encrypt_with_out_dir(tmp_path):
    src = tmp_path / "src" / "backup.json"
    out_dir = tmp_path / "out"
    assert (
        crypt.resolve_output(src, "encrypt", make_args(out_dir=str(out_dir)))
        == out_dir / "backup.json.enc"
    )


def test_resolve_output_decrypt_with_out_dir(tmp_path):
    src = tmp_path / "src" / "backup.json.enc"
    out_dir = tmp_path / "out"
    assert (
        crypt.resolve_output(src, "decrypt", make_args(out_dir=str(out_dir)))
        == out_dir / "backup.json"
    )


@pytest.mark.parametrize("mode", ["encrypt", "decrypt"])
def test_resolve_output_output_wins_over_out_dir(tmp_path, mode):
    """args.output 优先级最高：忽略 out_dir 与默认命名规则。"""
    src = tmp_path / "src" / "backup.json.enc"
    args = make_args(output=str(tmp_path / "explicit.out"), out_dir=str(tmp_path / "odir"))
    assert crypt.resolve_output(src, mode, args) == tmp_path / "explicit.out"


# ===== 7. process_file =====

def test_process_file_encrypt_ok(tmp_path, sample_backup):
    src = write_text(tmp_path / "backup.json", json.dumps(sample_backup, ensure_ascii=False))
    status, msg = crypt.process_file(src, "encrypt", PASSWORD, make_args())
    assert status == "ok"
    out = Path(msg)
    assert out == tmp_path / "backup.json.enc"
    assert out.is_file()
    assert crypt.is_envelope(out.read_text(encoding="utf-8"))
    assert crypt.decrypt_payload(out.read_text(encoding="utf-8"), PASSWORD) == src.read_text(
        encoding="utf-8"
    )


def test_process_file_encrypt_skip_already_enveloped(tmp_path):
    src = write_text(tmp_path / "backup.json", crypt.encrypt_payload(backup_text(), PASSWORD))
    status, msg = crypt.process_file(src, "encrypt", PASSWORD, make_args())
    assert status == "skip"
    assert "已是加密文件" in msg
    assert not (tmp_path / "backup.json.enc").exists()


def test_process_file_encrypt_error_not_json(tmp_path):
    src = write_text(tmp_path / "backup.json", "这不是 JSON {{{")
    status, msg = crypt.process_file(src, "encrypt", PASSWORD, make_args())
    assert status == "error"
    assert "不是有效的 JSON" in msg


@pytest.mark.parametrize(
    "payload",
    ['{"a": 1}', '{"records": [], "meds": []}', "[]", '"字符串"'],
)
def test_process_file_encrypt_error_not_backup(tmp_path, payload):
    """是合法 JSON 但不符合备份结构 → error，不产生输出文件。"""
    src = write_text(tmp_path / "backup.json", payload)
    status, msg = crypt.process_file(src, "encrypt", PASSWORD, make_args())
    assert status == "error"
    assert "不是有效的 JimBDHub 备份数据" in msg
    assert not (tmp_path / "backup.json.enc").exists()


def test_process_file_encrypt_skip_output_exists(tmp_path, sample_backup):
    src = write_text(tmp_path / "backup.json", json.dumps(sample_backup, ensure_ascii=False))
    existing = write_text(tmp_path / "backup.json.enc", "占位")
    status, msg = crypt.process_file(src, "encrypt", PASSWORD, make_args())
    assert status == "skip"
    assert "输出已存在" in msg
    assert existing.read_text(encoding="utf-8") == "占位"


def test_process_file_encrypt_overwrite(tmp_path, sample_backup):
    src = write_text(tmp_path / "backup.json", json.dumps(sample_backup, ensure_ascii=False))
    existing = write_text(tmp_path / "backup.json.enc", "占位")
    status, msg = crypt.process_file(src, "encrypt", PASSWORD, make_args(overwrite=True))
    assert status == "ok"
    assert Path(msg) == existing
    assert crypt.is_envelope(existing.read_text(encoding="utf-8"))


def test_process_file_encrypt_into_out_dir(tmp_path, sample_backup):
    src = write_text(tmp_path / "backup.json", json.dumps(sample_backup, ensure_ascii=False))
    out_dir = tmp_path / "out" / "nested"
    status, msg = crypt.process_file(src, "encrypt", PASSWORD, make_args(out_dir=str(out_dir)))
    assert status == "ok"
    assert Path(msg) == out_dir / "backup.json.enc"
    assert Path(msg).is_file()  # 目录被自动创建


def test_process_file_decrypt_ok_preserves_bytes(tmp_path):
    """解密往返必须逐字节还原（含 CRLF 行尾），输出名去掉 .enc。"""
    original = '{\r\n  "records": [],\r\n  "meds": [],\r\n  "logs": []\r\n}'
    src = write_text(tmp_path / "backup.json.enc", crypt.encrypt_payload(original, PASSWORD))
    status, msg = crypt.process_file(src, "decrypt", PASSWORD, make_args())
    assert status == "ok"
    out = Path(msg)
    assert out == tmp_path / "backup.json"
    assert out.read_bytes() == original.encode("utf-8")


def test_process_file_decrypt_skip_plaintext(tmp_path):
    src = write_text(tmp_path / "backup.json", backup_text())
    status, msg = crypt.process_file(src, "decrypt", PASSWORD, make_args())
    assert status == "skip"
    assert "不是加密文件" in msg
    assert not (tmp_path / "backup.json.decrypted.json").exists()


def test_process_file_decrypt_error_wrong_password(tmp_path):
    src = write_text(
        tmp_path / "backup.json.enc", crypt.encrypt_payload(backup_text(), PASSWORD)
    )
    status, msg = crypt.process_file(src, "decrypt", WRONG_PASSWORD, make_args())
    assert status == "error"
    assert "密码错误或数据已损坏" in msg
    assert not (tmp_path / "backup.json").exists()


def test_process_file_decrypt_error_result_not_backup(tmp_path):
    """信封本身合法、明文也是 JSON，但不是备份结构 → error。"""
    src = write_text(
        tmp_path / "backup.json.enc", crypt.encrypt_payload('{"a": 1}', PASSWORD)
    )
    status, msg = crypt.process_file(src, "decrypt", PASSWORD, make_args())
    assert status == "error"
    assert "解密结果不是有效的 JimBDHub 备份数据" in msg


def test_process_file_decrypt_error_result_not_json(tmp_path):
    src = write_text(
        tmp_path / "backup.json.enc", crypt.encrypt_payload("不是 JSON 的明文", PASSWORD)
    )
    status, msg = crypt.process_file(src, "decrypt", PASSWORD, make_args())
    assert status == "error"
    assert "解密结果不是有效 JSON" in msg


def test_process_file_read_error_missing_file(tmp_path):
    status, msg = crypt.process_file(tmp_path / "不存在.json", "encrypt", PASSWORD, make_args())
    assert status == "error"
    assert "读取失败" in msg


def test_process_file_write_error_output_is_directory(tmp_path, sample_backup):
    """输出路径已是目录 → 写入失败 → error，而不是抛异常。"""
    src = write_text(tmp_path / "backup.json", json.dumps(sample_backup, ensure_ascii=False))
    (tmp_path / "backup.json.enc").mkdir()
    status, msg = crypt.process_file(src, "encrypt", PASSWORD, make_args(overwrite=True))
    assert status == "error"
    assert "写入失败" in msg


def test_process_file_write_error_parent_is_file(tmp_path, sample_backup):
    """输出父路径是普通文件 → 建目录失败 → error。"""
    src = write_text(tmp_path / "backup.json", json.dumps(sample_backup, ensure_ascii=False))
    blocker = write_text(tmp_path / "blocker", "x")
    args = make_args(out_dir=str(blocker / "sub"))
    status, msg = crypt.process_file(src, "encrypt", PASSWORD, args)
    assert status == "error"
    assert "写入失败" in msg


# ===== 8. expand_inputs =====

def test_expand_inputs_dir_encrypt_only_json(tmp_path):
    for name in ("b.json", "a.json", "c.txt", "d.enc"):
        write_text(tmp_path / name, "{}")
    got = crypt.expand_inputs([str(tmp_path)], "encrypt")
    assert got == [tmp_path / "a.json", tmp_path / "b.json"]  # 排序且只取 *.json


def test_expand_inputs_dir_decrypt_picks_json_and_enc(tmp_path):
    for name in ("a.json", "b.json.enc", "c.txt"):
        write_text(tmp_path / name, "{}")
    got = crypt.expand_inputs([str(tmp_path)], "decrypt")
    assert got == [tmp_path / "a.json", tmp_path / "b.json.enc"]


def test_expand_inputs_missing_path_warns_and_skips(tmp_path, capsys):
    existed = write_text(tmp_path / "a.json", "{}")
    got = crypt.expand_inputs([str(tmp_path / "缺失"), str(existed)], "encrypt")
    assert got == [existed]
    assert "路径不存在" in capsys.readouterr().err


def test_expand_inputs_dedupes_repeated_same_argument(tmp_path):
    a = write_text(tmp_path / "a.json", "{}")
    got = crypt.expand_inputs([str(a), str(a), "a.json"], "encrypt")
    assert got == [a]


def test_expand_inputs_keeps_order_across_arguments(tmp_path):
    f1 = write_text(tmp_path / "z.json", "{}")
    f2 = write_text(tmp_path / "a.json", "{}")
    assert crypt.expand_inputs([str(f1), str(f2)], "encrypt") == [f1, f2]


def test_expand_inputs_dedupes_file_listed_via_dir_and_directly(tmp_path, monkeypatch):
    """回归：目录分支与文件分支必须用同一形式的去重键，否则同一文件被处理两次。"""
    # 必须用相对路径复现：目录分支产出相对路径 "a.json"，文件分支产出绝对路径。
    a = write_text(tmp_path / "a.json", "{}")
    monkeypatch.chdir(tmp_path)
    got = crypt.expand_inputs([".", "a.json"], "encrypt")
    assert len(got) == 1
    assert Path(got[0]).resolve() == a.resolve()


# ===== 9. run_batch =====

def test_run_batch_all_ok_returns_zero(tmp_path, capsys, sample_backup):
    text = json.dumps(sample_backup, ensure_ascii=False)
    for name in ("a.json", "b.json"):
        write_text(tmp_path / name, text)
    code = crypt.run_batch([str(tmp_path)], "encrypt", PASSWORD, make_args())
    out = capsys.readouterr().out
    assert code == 0
    assert "成功 2" in out
    assert (tmp_path / "a.json.enc").is_file() and (tmp_path / "b.json.enc").is_file()


def test_run_batch_any_error_returns_one(tmp_path, capsys, sample_backup):
    write_text(tmp_path / "good.json", json.dumps(sample_backup, ensure_ascii=False))
    write_text(tmp_path / "bad.json", "非 JSON")
    code = crypt.run_batch([str(tmp_path)], "encrypt", PASSWORD, make_args())
    captured = capsys.readouterr()
    assert code == 1
    assert "成功 1" in captured.out and "失败 1" in captured.out
    assert "[失败]" in captured.err


def test_run_batch_all_skipped_returns_zero(tmp_path, capsys):
    """全部跳过（无 error）时退出码为 0；密文已存在不算失败。"""
    text = crypt.encrypt_payload(backup_text(), PASSWORD)
    write_text(tmp_path / "a.json", text)
    code = crypt.run_batch([str(tmp_path)], "encrypt", PASSWORD, make_args())
    assert code == 0
    assert "跳过 1" in capsys.readouterr().out


def test_run_batch_no_processable_files_returns_one(tmp_path, capsys):
    code = crypt.run_batch([str(tmp_path / "空目录不存在")], "encrypt", PASSWORD, make_args())
    assert code == 1
    assert "没有可处理的文件" in capsys.readouterr().err


def test_run_batch_empty_dir_returns_one(tmp_path, capsys):
    code = crypt.run_batch([str(tmp_path)], "encrypt", PASSWORD, make_args())
    assert code == 1
    assert "没有可处理的文件" in capsys.readouterr().err


# ===== 10. 内置纯 Python 实现与 cryptography 互通 =====

LIB_REQUIRED = pytest.mark.skipif(
    not crypt.HAVE_LIB_CRYPTO, reason="未安装 cryptography，没有第二实现可互验"
)


@LIB_REQUIRED
def test_pure_gcm_encrypt_decryptable_by_cryptography(file_key):
    """内置 _gcm_encrypt 产出的密文必须能被标准 AES-GCM 解开。"""
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    iv = bytes(range(12))
    pt = "互通：中文 + emoji ✅\n".encode("utf-8") * 3
    ct = crypt._gcm_encrypt(file_key, iv, pt)
    assert AESGCM(file_key).decrypt(iv, ct, None) == pt


@LIB_REQUIRED
def test_cryptography_ciphertext_decryptable_by_pure_gcm(file_key):
    """标准 AES-GCM 产出的密文必须能被内置 _gcm_decrypt 解开。"""
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    iv = b"\x01" * 12
    pt = b'{"records": [], "meds": [], "logs": []}'
    ct = AESGCM(file_key).encrypt(iv, pt, None)
    assert crypt._gcm_decrypt(file_key, iv, ct) == pt


@LIB_REQUIRED
def test_pure_gcm_and_library_agree_with_aad(file_key):
    """带 AAD 时两种实现也必须一致（GHASH 覆盖 AAD）。"""
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    iv = b"\xaa" * 12
    aad = b"jimbdhub-header"
    pt = b"payload-with-aad-0123456789"
    pure = crypt._gcm_encrypt(file_key, iv, pt, aad=aad)
    lib = AESGCM(file_key).encrypt(iv, pt, aad)
    assert pure == lib  # 同一 key/iv/nonce 下 GCM 输出唯一
    assert crypt._gcm_decrypt(file_key, iv, lib, aad=aad) == pt


@LIB_REQUIRED
def test_encrypt_bytes_and_decrypt_bytes_roundtrip_both_paths(file_key):
    """公共封装 _encrypt_bytes/_decrypt_bytes 与私有实现互解。"""
    iv = b"\x02" * 12
    pt = "封装层往返 ✅".encode("utf-8")
    ct = crypt._encrypt_bytes(file_key, iv, pt)
    assert crypt._decrypt_bytes(file_key, iv, ct) == pt
    assert crypt._gcm_decrypt(file_key, iv, ct) == pt


def test_pure_gcm_rejects_tampered_tag(file_key):
    iv = b"\x03" * 12
    ct = bytearray(crypt._gcm_encrypt(file_key, iv, b"hello gcm"))
    ct[-1] ^= 0xFF
    with pytest.raises(ValueError):
        crypt._gcm_decrypt(file_key, iv, bytes(ct))


def test_pure_gcm_rejects_short_ciphertext(file_key):
    with pytest.raises(ValueError):
        crypt._gcm_decrypt(file_key, b"\x04" * 12, b"\x00" * 8)


def test_pure_python_aes_block_known_answer():
    """FIPS-197 附录 C.1 标准答案（AES-128 单块），确保回退实现本身正确。"""
    key = bytes.fromhex("000102030405060708090a0b0c0d0e0f")
    block = bytes.fromhex("00112233445566778899aabbccddeeff")
    expected = "69c4e0d86a7b0430d8cdb78070b4c55a"
    assert crypt._aes_encrypt_block(key, block).hex() == expected
    # _aes_decrypt_block 的入参是「密文块」，对加密结果解密应还原明文块。
    assert crypt._aes_decrypt_block(key, bytes.fromhex(expected)) == block


# ===== 11. 命令行（子进程级）=====

SCRIPT = "jimbdhub_crypt.py"


def run_cli(scripts_dir, repo_root, *argv, timeout=180):
    """以子进程运行脚本；stdin 默认 /dev/null（绝不挂在交互输入上）。"""
    return subprocess.run(
        [sys.executable, str(scripts_dir / SCRIPT), *argv],
        cwd=str(repo_root),
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=timeout,
    )


def test_cli_encrypt_single_file(scripts_dir, repo_root, tmp_path, sample_backup):
    src = write_text(tmp_path / "backup.json", json.dumps(sample_backup, ensure_ascii=False))
    out = tmp_path / "out.enc"
    proc = run_cli(scripts_dir, repo_root, "-e", "-p", PASSWORD, str(src), "-o", str(out))
    assert proc.returncode == 0, proc.stderr
    assert out.is_file()
    envelope_text = out.read_text(encoding="utf-8")
    assert crypt.is_envelope(envelope_text)
    assert crypt.decrypt_payload(envelope_text, PASSWORD) == src.read_text(encoding="utf-8")


def test_cli_decrypt_roundtrip(scripts_dir, repo_root, tmp_path, sample_backup):
    original = json.dumps(sample_backup, ensure_ascii=False, indent=2)
    enc = write_text(tmp_path / "backup.json.enc", crypt.encrypt_payload(original, PASSWORD))
    out = tmp_path / "restored.json"
    proc = run_cli(scripts_dir, repo_root, "-d", "-p", PASSWORD, str(enc), "-o", str(out))
    assert proc.returncode == 0, proc.stderr
    assert out.read_text(encoding="utf-8") == original


def test_cli_decrypt_wrong_password_nonzero(scripts_dir, repo_root, tmp_path):
    enc = write_text(
        tmp_path / "backup.json.enc", crypt.encrypt_payload(backup_text(), PASSWORD)
    )
    proc = run_cli(scripts_dir, repo_root, "-d", "-p", WRONG_PASSWORD, str(enc))
    assert proc.returncode != 0
    assert "失败" in proc.stderr
    assert not (tmp_path / "backup.json").exists()


def test_cli_encrypt_password_too_short_returns_one(scripts_dir, repo_root, tmp_path, sample_backup):
    src = write_text(tmp_path / "backup.json", json.dumps(sample_backup, ensure_ascii=False))
    proc = run_cli(scripts_dir, repo_root, "-e", "-p", "abc", str(src))
    assert proc.returncode == 1
    assert "至少需要 4 个字符" in proc.stderr
    assert not (tmp_path / "backup.json.enc").exists()


def test_cli_four_char_password_is_accepted(scripts_dir, repo_root, tmp_path, sample_backup):
    """边界：恰好 4 个字符的密码合法（与软件要求一致）。"""
    src = write_text(tmp_path / "backup.json", json.dumps(sample_backup, ensure_ascii=False))
    proc = run_cli(scripts_dir, repo_root, "-e", "-p", "abcd", str(src))
    assert proc.returncode == 0, proc.stderr
    assert (tmp_path / "backup.json.enc").is_file()


def test_cli_no_args_enters_interactive_and_exits(scripts_dir, repo_root):
    """无参数 + stdin=/dev/null：进入交互模式后遇 EOF 正常退出，不挂起。"""
    proc = run_cli(scripts_dir, repo_root)
    assert proc.returncode == 0, proc.stderr
    assert "交互模式" in proc.stdout
    assert "再见。" in proc.stdout


def test_cli_interactive_flag_exits_on_eof(scripts_dir, repo_root):
    proc = run_cli(scripts_dir, repo_root, "-i")
    assert proc.returncode == 0, proc.stderr
    assert "再见。" in proc.stdout


def test_cli_no_mode_with_files_is_argparse_error(scripts_dir, repo_root, tmp_path):
    src = write_text(tmp_path / "backup.json", backup_text())
    proc = run_cli(scripts_dir, repo_root, str(src))
    assert proc.returncode == 2  # parser.error -> SystemExit(2)
    assert "请指定" in proc.stderr


def test_cli_encrypt_and_decrypt_are_mutually_exclusive(scripts_dir, repo_root, tmp_path):
    src = write_text(tmp_path / "backup.json", backup_text())
    proc = run_cli(scripts_dir, repo_root, "-e", "-d", str(src))
    assert proc.returncode == 2
    assert "not allowed with" in proc.stderr


def test_cli_output_with_multiple_inputs_is_error(scripts_dir, repo_root, tmp_path):
    text = backup_text()
    f1 = write_text(tmp_path / "a.json", text)
    f2 = write_text(tmp_path / "b.json", text)
    proc = run_cli(
        scripts_dir, repo_root, "-e", "-p", PASSWORD, str(f1), str(f2), "-o", str(tmp_path / "x.enc")
    )
    assert proc.returncode == 2
    assert "单个输入文件" in proc.stderr


def test_cli_directory_batch_with_out_dir(scripts_dir, repo_root, tmp_path, sample_backup):
    """目录批量加密 + --out-dir：目录下多个 json 全部输出到指定目录。"""
    src_dir = tmp_path / "backups"
    src_dir.mkdir()
    texts = {}
    for name in ("a.json", "b.json"):
        texts[name] = json.dumps({**sample_backup, "exportedAt": name}, ensure_ascii=False)
        write_text(src_dir / name, texts[name])
    write_text(src_dir / "忽略.txt", "not json")
    out_dir = tmp_path / "encrypted"

    proc = run_cli(
        scripts_dir, repo_root, "-e", "-p", PASSWORD, str(src_dir), "--out-dir", str(out_dir)
    )
    assert proc.returncode == 0, proc.stderr
    produced = sorted(p.name for p in out_dir.iterdir())
    assert produced == ["a.json.enc", "b.json.enc"]
    for name in ("a.json", "b.json"):
        assert crypt.decrypt_payload(
            (out_dir / (name + ".enc")).read_text(encoding="utf-8"), PASSWORD
        ) == texts[name]
    assert "成功 2" in proc.stdout


def test_cli_batch_skip_existing_reports_zero(scripts_dir, repo_root, tmp_path, sample_backup):
    """批处理中输出已存在 → 跳过，不算失败，退出码 0。"""
    src_dir = tmp_path / "backups"
    src_dir.mkdir()
    write_text(src_dir / "a.json", json.dumps(sample_backup, ensure_ascii=False))
    write_text(src_dir / "a.json.enc", "占位")
    proc = run_cli(scripts_dir, repo_root, "-e", "-p", PASSWORD, str(src_dir))
    assert proc.returncode == 0, proc.stderr
    assert "跳过 1" in proc.stdout
    assert (src_dir / "a.json.enc").read_text(encoding="utf-8") == "占位"


def test_cli_batch_with_overwrite(scripts_dir, repo_root, tmp_path, sample_backup):
    src_dir = tmp_path / "backups"
    src_dir.mkdir()
    write_text(src_dir / "a.json", json.dumps(sample_backup, ensure_ascii=False))
    stale = write_text(src_dir / "a.json.enc", "占位")
    proc = run_cli(
        scripts_dir, repo_root, "-e", "-p", PASSWORD, str(src_dir), "--overwrite"
    )
    assert proc.returncode == 0, proc.stderr
    assert "成功 1" in proc.stdout
    assert crypt.is_envelope(stale.read_text(encoding="utf-8"))


# ===== 12. main() 的进程内行为（避免额外子进程开销）=====

def test_main_returns_zero_for_single_file(monkeypatch, tmp_path, sample_backup):
    src = write_text(tmp_path / "backup.json", json.dumps(sample_backup, ensure_ascii=False))
    out = tmp_path / "o.enc"
    monkeypatch.setattr(sys, "argv", ["jimbdhub_crypt.py", "-e", "-p", PASSWORD, str(src), "-o", str(out)])
    assert crypt.main() == 0
    assert crypt.is_envelope(out.read_text(encoding="utf-8"))


def test_main_short_password_returns_one(monkeypatch, tmp_path, sample_backup):
    src = write_text(tmp_path / "backup.json", json.dumps(sample_backup, ensure_ascii=False))
    monkeypatch.setattr(sys, "argv", ["jimbdhub_crypt.py", "-e", "-p", "x", str(src)])
    assert crypt.main() == 1


def test_main_empty_password_returns_one(monkeypatch, tmp_path, capsys, sample_backup):
    src = write_text(tmp_path / "backup.json", json.dumps(sample_backup, ensure_ascii=False))
    monkeypatch.setattr(sys, "argv", ["jimbdhub_crypt.py", "-e", "-p", "", str(src)])
    assert crypt.main() == 1
    assert "密码不能为空" in capsys.readouterr().err


def test_main_without_mode_raises_systemexit(monkeypatch, tmp_path):
    src = write_text(tmp_path / "backup.json", backup_text())
    monkeypatch.setattr(sys, "argv", ["jimbdhub_crypt.py", str(src)])
    with pytest.raises(SystemExit) as excinfo:
        crypt.main()
    assert excinfo.value.code == 2


def test_main_without_files_raises_systemexit(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["jimbdhub_crypt.py", "-e"])
    with pytest.raises(SystemExit) as excinfo:
        crypt.main()
    assert excinfo.value.code == 2


def test_interactive_quit(monkeypatch, capsys):
    monkeypatch.setattr("builtins.input", lambda *a: "Q")
    assert crypt.interactive_main(make_args()) is None
    assert "再见。" in capsys.readouterr().out


def test_interactive_invalid_choice_then_quit(monkeypatch, capsys):
    answers = iter(["x", "q"])
    monkeypatch.setattr("builtins.input", lambda *a: next(answers))
    crypt.interactive_main(make_args())
    out = capsys.readouterr().out
    assert "无效输入" in out
    assert "再见。" in out


def test_interactive_encrypt_then_quit(monkeypatch, tmp_path, capsys, sample_backup):
    """交互模式 e 分支：询问路径与密码后真实加密（getpass 被替换为固定密码）。"""
    src = write_text(tmp_path / "backup.json", json.dumps(sample_backup, ensure_ascii=False))
    answers = iter(["e", str(src), "Q"])
    monkeypatch.setattr("builtins.input", lambda *a: next(answers))
    monkeypatch.setattr(crypt.getpass, "getpass", lambda *a, **k: PASSWORD)
    crypt.interactive_main(make_args())
    assert (tmp_path / "backup.json.enc").is_file()
    assert "加密完成" in capsys.readouterr().out


def test_interactive_eof_breaks_cleanly(monkeypatch, capsys):
    def raise_eof(*_a, **_k):
        raise EOFError

    monkeypatch.setattr("builtins.input", raise_eof)
    assert crypt.interactive_main(make_args()) is None
    assert "再见。" in capsys.readouterr().out