"""Storage contract: seeding, recursive config merge, corruption, ROOT fallback.

These cover the frozen-EXE data layout and the "never lose the user's
calibration/charts" rules. They do not build an EXE; see test_packaging.py for
the spec and Torch-free import checks.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from src.storage import (Config, DEFAULT_CONFIG_KEYS, ensure_dirs, merge_defaults,
                         read_json, resolve_data_root, safe_print, seed_from_bundle,
                         writable_dir, write_config)


def make_bundle(tmp_path: Path) -> Path:
    bundle = tmp_path / "bundle"
    (bundle / "data" / "charts" / "nested" / "deeper").mkdir(parents=True)
    (bundle / "data" / "models").mkdir(parents=True)
    (bundle / "data" / "charts" / "schema-example.json").write_text("{}", encoding="utf-8")
    (bundle / "data" / "charts" / "nested" / "a_4K.json").write_text("{}", encoding="utf-8")
    (bundle / "data" / "charts" / "nested" / "deeper" / "b_2K.json").write_text("{}", encoding="utf-8")
    (bundle / "data" / "models" / "rhythm_model.pt").write_bytes(b"weights")
    (bundle / "config.json").write_text(json.dumps(Config.defaults()), encoding="utf-8")
    return bundle


def test_seed_from_bundle_recursive_and_no_overwrite(tmp_path):
    bundle = make_bundle(tmp_path)
    root = tmp_path / "user"
    (root / "data" / "charts" / "nested").mkdir(parents=True)
    mine = root / "data" / "charts" / "nested" / "a_4K.json"
    mine.write_text('{"mine": 1}', encoding="utf-8")

    written = seed_from_bundle(root, bundle)

    # Deeply nested bundle files are copied with their relative paths.
    assert (root / "data" / "charts" / "nested" / "deeper" / "b_2K.json").is_file()
    assert (root / "data" / "models" / "rhythm_model.pt").read_bytes() == b"weights"
    # An existing user file is never replaced.
    assert mine.read_text(encoding="utf-8") == '{"mine": 1}'
    assert mine not in written


def test_config_merge_recursive(tmp_path):
    defaults = {"schema_version": 1, "volume": 0.65,
                "calibration": {"audio": {"median_ms": 0.0, "mad_ms": 1.0}, "method": "default"}}
    current = {"schema_version": 1, "audio_offset_ms": 12.5,
               "calibration": {"audio": {"median_ms": 7.0}, "method": "two-pass"}}
    merged = merge_defaults(defaults, current)
    assert merged["audio_offset_ms"] == 12.5           # user value survives
    assert merged["volume"] == 0.65                     # missing top-level key added
    assert merged["calibration"]["audio"]["median_ms"] == 7.0   # nested user value wins
    assert merged["calibration"]["audio"]["mad_ms"] == 1.0      # nested default added
    assert merged["calibration"]["method"] == "two-pass"


def test_config_corrupt_json_fallback(tmp_path):
    path = tmp_path / "config.json"
    path.write_text("{not json", encoding="utf-8")
    good_bak = tmp_path / "config.json.bak"
    good_bak.write_text(json.dumps(Config.defaults()), encoding="utf-8")

    config = Config.load(path)                  # must not raise
    assert config == Config()                   # documented defaults
    corrupt = list(tmp_path.glob("config.json.corrupt-*"))
    assert len(corrupt) == 1 and corrupt[0].read_text(encoding="utf-8") == "{not json"
    # The corrupt file is renamed, never copied over the last good backup.
    assert json.loads(good_bak.read_text(encoding="utf-8")) == Config.defaults()


def test_root_fallback_readonly(tmp_path, monkeypatch):
    import src.storage as storage

    install = tmp_path / "Program Files" / "Tempura"
    install.mkdir(parents=True)
    expected = tmp_path / "AppData" / "TempuraRhythmLab"
    monkeypatch.setattr(storage, "writable_dir", lambda candidate: False)
    monkeypatch.setattr(storage, "user_data_dir", lambda: expected)
    assert resolve_data_root(frozen=True, executable=install / "TempuraRhythmLab.exe") == expected

    monkeypatch.undo()
    original = Path.write_text

    def deny(self, *args, **kwargs):
        raise OSError("read-only install location")

    monkeypatch.setattr(Path, "write_text", deny)
    try:
        assert writable_dir(install) is False
    finally:
        monkeypatch.setattr(Path, "write_text", original)


def test_seed_idempotent(tmp_path):
    bundle = make_bundle(tmp_path)
    root = tmp_path / "install"
    root.mkdir()
    ensure_dirs(root, bundle)
    snapshot = {p.relative_to(root): p.read_bytes() for p in root.rglob("*") if p.is_file()}
    assert seed_from_bundle(root, bundle) == []          # nothing left to add
    after = {p.relative_to(root): p.read_bytes() for p in root.rglob("*") if p.is_file()}
    assert after == snapshot                             # byte-identical


def test_user_save_is_not_second_guessed_by_defaults(tmp_path):
    """Regression: write_config(data) must write data as-is, not defaults."""
    path = tmp_path / "config.json"
    write_config(path, {**Config.defaults(), "audio_offset_ms": 0.0})
    config = Config.load(path)
    config.audio_offset_ms = 23.0
    config.calibrated = True
    config.save(path)
    assert Config.load(path).audio_offset_ms == 23.0
    assert Config.load(path).calibrated is True
    # A .bak of the previous valid file exists and is valid JSON.
    assert read_json(tmp_path / "config.json.bak")["audio_offset_ms"] == 0.0


def test_write_config_fills_missing_keys_only_when_asked(tmp_path):
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"schema_version": 1, "audio_offset_ms": 5.0}), encoding="utf-8")
    # `defaults` only fills keys missing from the written data; existing keys
    # in the file are not resurrected and the data stays authoritative.
    write_config(path, {"schema_version": 1, "audio_offset_ms": 0.0},
                 defaults={**Config.defaults(), "audio_offset_ms": 5.0})
    merged = read_json(path)
    assert merged["audio_offset_ms"] == 0.0          # data wins over defaults
    assert read_json(tmp_path / "config.json.bak")["audio_offset_ms"] == 5.0  # old value backed up
    assert merged["volume"] == Config.defaults()["volume"]
    assert set(DEFAULT_CONFIG_KEYS) <= set(merged)


def test_safe_print_survives_none_stdout_and_logs(tmp_path, monkeypatch):
    import src.storage as storage

    monkeypatch.setattr(storage, "ROOT", tmp_path)
    monkeypatch.setattr("sys.stdout", None)
    assert safe_print("windowed --diagnose output", " second") is False
    log = tmp_path / "logs" / "tempura.log"
    assert log.is_file()
    assert "windowed --diagnose output  second" in log.read_text(encoding="utf-8")


@pytest.mark.parametrize("name", ["config.json", "data/charts", "data/models", "data/audio"])
def test_ensure_dirs_creates_the_writable_layout(tmp_path, name):
    root = tmp_path / "fresh"
    ensure_dirs(root, make_bundle(tmp_path))
    assert (root / name).exists()


def test_windowed_diagnose_writes_report_when_stdout_is_none(tmp_path, monkeypatch):
    """--diagnose from a windowed EXE (stdout=None) must still leave a report."""
    import sys
    import main
    import src.storage as storage

    monkeypatch.setattr(storage, "ROOT", tmp_path)
    monkeypatch.setattr(main, "log_path", lambda: tmp_path / "logs" / "tempura.log")
    monkeypatch.setattr(sys, "stdout", None)
    assert main.main(["--diagnose"]) == 0
    report = tmp_path / "logs" / "diagnose.json"
    assert report.is_file()
    data = read_json(report)
    assert {"os", "python", "packages", "gpu", "audio"} <= set(data)


def test_headless_smoke_reports_zero_devices_and_exits_zero(tmp_path, monkeypatch):
    import main
    import src.storage as storage

    monkeypatch.setattr(storage, "ROOT", tmp_path)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(main, "ROOT", tmp_path)
    captured = {}
    monkeypatch.setattr(main, "safe_print", lambda text, **_: captured.setdefault("json", text) or True)
    assert main.main(["--headless-smoke"]) == 0
    result = json.loads(captured["json"])
    assert result["output_devices"] == 0        # this sandbox really has none
    assert result["audio_stream_opened"] is False
    assert "Аудиоустройства не найдены" in result["note"]
