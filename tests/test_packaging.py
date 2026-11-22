"""Frozen-build layout: writable ROOT, bundled seed data, lazy Torch imports.

These tests exercise the packaging contract without PyInstaller itself: they
simulate ``sys.frozen``/``sys._MEIPASS`` and a Torch-free interpreter. They do
not prove that a real Windows EXE was built or that its audio works.
"""
from __future__ import annotations

import json
from pathlib import Path
import subprocess
import sys

import pytest

from src.audio_engine import generate_test_track
from src.storage import DEFAULT_CONFIG_KEYS, ROOT, Config, seed_from_bundle


def make_bundle(tmp_path: Path) -> Path:
    """Bundle-shaped tree: config defaults + seed charts/models."""
    bundle = tmp_path / "bundle"
    (bundle / "data" / "charts" / "nested").mkdir(parents=True)
    (bundle / "data" / "models").mkdir(parents=True)
    (bundle / "config.json").write_text(json.dumps(DEFAULT_CONFIG_KEYS), encoding="utf-8")
    (bundle / "data" / "charts" / "schema-example.json").write_text('{"schema_version": 1}', encoding="utf-8")
    (bundle / "data" / "charts" / "nested" / "seed_live_4K.json").write_text('{"seed": true}', encoding="utf-8")
    (bundle / "data" / "models" / "rhythm_model.pt").write_bytes(b"seed-weights")
    return bundle


def test_seed_from_bundle_recursive_and_no_overwrite(tmp_path):
    bundle = make_bundle(tmp_path)
    user_root = tmp_path / "user"
    user_root.mkdir()
    # A file the user already owns must survive seeding, byte for byte.
    (user_root / "data" / "charts").mkdir(parents=True)
    mine = user_root / "data" / "charts" / "schema-example.json"
    mine.write_text('{"user_chart": true}', encoding="utf-8")
    # A partial user config must be completed, not replaced.
    (user_root / "config.json").write_text(
        json.dumps({"schema_version": 1, "audio_offset_ms": 12.5, "calibrated": True}), encoding="utf-8")

    written = seed_from_bundle(root=user_root, bundle_root=bundle)

    # Nested bundle charts are copied; models too.
    assert (user_root / "data" / "charts" / "nested" / "seed_live_4K.json").is_file()
    assert (user_root / "data" / "models" / "rhythm_model.pt").read_bytes() == b"seed-weights"
    # Never overwrite the user's own chart.
    assert mine.read_text(encoding="utf-8") == '{"user_chart": true}'
    assert mine not in written
    # Config: user values win, new default keys are added.
    merged = json.loads((user_root / "config.json").read_text(encoding="utf-8"))
    assert merged["audio_offset_ms"] == 12.5 and merged["calibrated"] is True
    assert merged["volume"] == DEFAULT_CONFIG_KEYS["volume"]
    assert set(DEFAULT_CONFIG_KEYS) <= set(merged)

    # Second run is a no-op: nothing is overwritten or duplicated.
    again = seed_from_bundle(root=user_root, bundle_root=bundle)
    assert again == []
    assert mine.read_text(encoding="utf-8") == '{"user_chart": true}'


def test_seed_from_bundle_is_noop_when_bundle_is_the_data_root(tmp_path):
    bundle = make_bundle(tmp_path)
    assert seed_from_bundle(root=bundle, bundle_root=bundle) == []


def test_ensure_dirs_creates_writable_layout_and_seeds(tmp_path):
    from src.storage import ensure_dirs

    bundle = make_bundle(tmp_path)
    user_root = tmp_path / "fresh"
    ensure_dirs(user_root, bundle)
    for folder in ("data/charts", "data/models", "data/audio", ".cache/ml/features"):
        assert (user_root / folder).is_dir()
    assert (user_root / "config.json").is_file()
    assert (user_root / "data" / "charts" / "nested" / "seed_live_4K.json").is_file()


def test_source_checkout_root_points_at_repository():
    # Running from source must not silently move user data elsewhere.
    assert (ROOT / "config.json").is_file()
    assert (ROOT / "data" / "charts").is_dir()


def test_resolve_data_root_uses_source_tree_when_not_frozen():
    from src.storage import resolve_data_root

    assert resolve_data_root(frozen=False, executable="/anything/TempuraRhythmLab.exe") == ROOT


def test_resolve_data_root_uses_folder_next_to_frozen_executable(tmp_path):
    from src.storage import resolve_data_root

    install_dir = tmp_path / "install" / "Tempura"
    install_dir.mkdir(parents=True)
    exe = install_dir / "TempuraRhythmLab.exe"
    assert resolve_data_root(frozen=True, executable=exe) == install_dir


def test_resolve_data_root_falls_back_to_user_dir_when_install_is_read_only(tmp_path, monkeypatch):
    import src.storage as storage

    readonly = tmp_path / "readonly"
    readonly.mkdir()
    expected = tmp_path / "user-data" / "TempuraRhythmLab"
    monkeypatch.setattr(storage, "writable_dir", lambda candidate: False)
    monkeypatch.setattr(storage, "user_data_dir", lambda: expected)
    root = storage.resolve_data_root(frozen=True, executable=readonly / "TempuraRhythmLab.exe")
    assert root == expected
    # writable_dir really detects an unwritable target rather than trusting input.
    blocked = tmp_path / "blocked"
    blocked.mkdir()
    monkeypatch.undo()
    original = Path.write_text

    def deny(self, *args, **kwargs):
        raise PermissionError("read-only install")

    monkeypatch.setattr(Path, "write_text", deny)
    try:
        assert storage.writable_dir(blocked) is False
    finally:
        monkeypatch.setattr(Path, "write_text", original)


def test_ml_package_imports_without_torch_and_dataset_helpers_work():
    """A frozen build excludes Torch: dataset helpers must still be importable."""
    code = '''
import sys, importlib.abc
class HideTorch(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname == "torch" or fullname.startswith("torch."):
            raise ImportError("Torch hidden for frozen-build test")
sys.meta_path.insert(0, HideTorch())

import src.ml as ml
import src.ml.dataset as dataset
import src.ml.features as features
import src.ml.generator_keys as generator_keys
assert "torch" not in sys.modules
assert ml.torch_available() is False
# training_exclusion / catalog / keys must not need Torch at all.
from src.audio_engine import generate_test_track
from src.chart import Chart, Note
track = generate_test_track(duration=2, sample_rate=8000)
chart = Chart(track.reference(), ["f", "j"], [Note(2.0, 0)], {})
assert dataset.training_exclusion(chart) is None
chart.metadata["ai_generated"] = True
assert dataset.training_exclusion(chart) is not None
assert generator_keys.keys_for_lanes(4) == ["d", "f", "j", "k"]
assert features.frame_count(1.0) == 100
# Asking for tensors still fails with the actionable install hint, not ImportError.
try:
    dataset.SequenceDataset([], 10.0).__getitem__(0)
except (IndexError, RuntimeError) as error:
    pass
try:
    ml.require_torch()
except RuntimeError as error:
    assert "PyTorch" in str(error)
else:
    raise AssertionError("require_torch() must fail without Torch")
assert "torch" not in sys.modules
print("torch-free ML import path OK")
'''
    result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120)
    assert result.returncode == 0, result.stderr


def test_sequence_dataset_windows_are_torch_free_metadata():
    """Window bookkeeping is pure Python/numpy; tensors appear only in __getitem__."""
    from src.ml.dataset import SequenceDataset, TrainingExample

    import numpy as np

    example = TrainingExample(np.zeros((250, 130), "float32"),
                              np.zeros((250, 8), "float32"),
                              np.zeros((250, 8), "float32"),
                              2, "track-a", "unit")
    dataset = SequenceDataset([example], window_seconds=1.0, stride_seconds=0.5)
    assert len(dataset) == 4  # starts 0, 50, 100, 150 (last is not duplicated)
    pytest.importorskip("torch")  # __getitem__ is the only Torch-dependent part
    item = dataset[0]
    assert set(item) == {"features", "onset_target", "hold_target", "mask", "num_lanes", "length"}
    assert item["features"].shape == (100, 130) and item["num_lanes"].item() == 2


def test_menu_keyboard_action_survives_a_click_outside_buttons(monkeypatch):
    """A stray mouse click must not cancel the keyboard shortcut in the menu."""
    import main
    import pygame
    import src.live_mapper as mapper
    import src.snap_screen as screen
    import src.ui as ui

    pygame.display.init()
    pygame.font.init()
    try:
        app = ui.App(Config())
        recorded = []
        monkeypatch.setattr(ui, "App", lambda _: app)
        monkeypatch.setattr(ui, "choose_keys", lambda _: ["f", "j"])
        monkeypatch.setattr(main, "generate_test_track",
                            lambda **_: generate_test_track(duration=2, sample_rate=8000))
        monkeypatch.setattr(main, "environment_report", lambda: {"audio": {"output_devices": []}})
        monkeypatch.setattr(mapper, "run_live_mapper", lambda *args: recorded.append(args))
        monkeypatch.setattr(screen, "run_snap_screen", lambda *args: None)

        # KEYDOWN '2' selects Live-recording, then a click in empty screen area,
        # then Esc quits. The click must not wipe out the pending action.
        sequence = [
            pygame.event.Event(pygame.KEYDOWN, key=pygame.K_2),
            pygame.event.Event(pygame.MOUSEBUTTONDOWN, button=1, pos=(5, 740)),
        ]

        def events():
            return [sequence.pop(0)] if sequence else [pygame.event.Event(pygame.KEYDOWN, key=pygame.K_ESCAPE)]

        monkeypatch.setattr(app, "events", events)
        monkeypatch.setattr(app, "frame", lambda **_: None)
        main.run_menu(app.config)
        assert len(recorded) == 1, "keyboard action was cancelled by an unrelated click"
    finally:
        pygame.quit()


def test_visible_slice_drops_offscreen_notes_and_keeps_alignment():
    from src.chart import Note
    from src.gameplay import visible_slice

    notes = [Note(0.0, 0), Note(1.0, 1), Note(1.85, 0, 1.2, "Hold"), Note(9.0, 1)]
    states = ["hit", "pending", "holding", "pending"]
    kept_notes, kept_states = visible_slice(notes, states, 2.0, 2.0)
    # At t=2.0 (scroll 2.0 s): the scored note is already hidden, the Tap at
    # 1.0 s is past the 0.3 s grace, the Hold still sounds into the window and
    # the 9.0 s note is beyond the lookahead. States stay aligned with notes.
    assert [n.time for n in kept_notes] == [1.85]
    assert kept_states == ["holding"]
    assert [n.time for n in kept_notes] == [n.time for n in notes[2:3]]
    # A note just behind the playhead but still sounding is NOT culled.
    holding = Note(1.6, 0, 0.9, "Hold")
    assert visible_slice([holding], ["holding"], 2.0, 2.0)[0] == [holding]
    # In a chart fully inside the window nothing is copied/dropped.
    assert visible_slice(notes[:1], ["pending"], 0.0, 5.0) == (notes[:1], ["pending"])


def test_missing_portaudio_is_actionable_not_a_silent_fake_clock():
    """No PortAudio must raise AudioError with a install hint — never fake time."""
    import ctypes.util
    from src.audio_engine import AudioEngine, AudioError, get_sounddevice, generate_test_track

    if ctypes.util.find_library("portaudio"):
        pytest.skip("PortAudio is installed here; covered by the device tests")
    with pytest.raises(AudioError) as error:
        get_sounddevice()
    message = str(error.value)
    assert "PortAudio" in message and "libportaudio2" in message
    engine = AudioEngine(generate_test_track(duration=1, sample_rate=8000))
    with pytest.raises(AudioError):
        engine.play()          # opening the stream fails loudly
    assert engine.underruns == 0 and engine._stream is None
    engine.close()             # cleanup stays safe without a stream


def test_diagnostics_report_missing_optional_torch_without_crashing():
    from src.diagnostics import environment_report

    report = environment_report()
    # Shape is stable whether or not packages/devices exist on this machine.
    assert {"os", "python", "packages", "gpu", "audio"} <= set(report)
    assert "torch" in report["packages"]
    assert isinstance(report["gpu"]["pytorch_installed"], bool)
    if report["audio"]["error"]:
        assert report["audio"]["devices"] == []  # headless is a normal state, not a crash


def test_pyinstaller_spec_bundles_native_audio_and_excludes_torch():
    """Execute the spec's collection statements and inspect the real results.

    Regression guard: libsndfile ships as a .so inside _soundfile_data and
    collect_data_files() skips it, so it MUST come from collect_dynamic_libs.
    Source-text grepping is not enough: the spec collects via a loop.
    """
    import ast
    import types as _types

    from PyInstaller.utils.hooks import (collect_data_files, collect_dynamic_libs,
                                         collect_submodules)

    spec_path = Path(__file__).resolve().parents[1] / "tempura.spec"
    tree = ast.parse(spec_path.read_text(encoding="utf-8"))
    wanted = {"datas", "binaries", "hiddenimports", "excludes"}
    body = []
    for node in tree.body:
        names = []
        if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name):
            names = [node.targets[0].id]
        elif isinstance(node, ast.AugAssign) and isinstance(node.target, ast.Name):
            names = [node.target.id]
        if set(names) & wanted or isinstance(node, (ast.FunctionDef, ast.For)):
            body.append(node)
    namespace = _types.SimpleNamespace()
    exec(compile(ast.Module(body=body, type_ignores=[]), "tempura.spec", "exec"), {
        "collect_data_files": collect_data_files,
        "collect_dynamic_libs": collect_dynamic_libs,
        "collect_submodules": collect_submodules,
        "print": lambda *args, **kwargs: None,
        "__builtins__": __builtins__,
    })
    # Re-exec into a plain dict so the names are easy to read back.
    scope = {"collect_data_files": collect_data_files,
             "collect_dynamic_libs": collect_dynamic_libs,
             "collect_submodules": collect_submodules,
             "print": lambda *args, **kwargs: None}
    exec(compile(ast.Module(body=body, type_ignores=[]), "tempura.spec", "exec"), scope)
    del namespace

    binaries = [Path(entry[0]).name for entry in scope["binaries"]]
    datas = [Path(entry[0]).name for entry in scope["datas"]]
    assert any("sndfile" in name for name in binaries), binaries
    assert "config.json" in datas and "schema-example.json" in datas
    assert {"torch", "torchaudio", "torchvision"} <= set(scope["excludes"])
    assert any(module.startswith("src.") for module in scope["hiddenimports"])
    assert "upx=False" in spec_path.read_text(encoding="utf-8").replace(" ", "")




def test_rewind_trims_crossing_hold_and_leaves_no_phantom_key():
    """Rewind boundary: drop future onsets, trim a crossing Hold, keep order."""
    from src.live_mapper import LiveRecorder

    recorder = LiveRecorder(["f", "j"], 30.0)
    recorder.key_down(0, 1.0)
    recorder.key_up(0, 1.05)                     # tap before the boundary
    recorder.key_down(1, 2.0)
    recorder.key_up(1, 4.0)                      # hold 2.0..4.0 crosses 3.2
    recorder.key_down(0, 5.0)
    recorder.key_up(0, 5.1)                      # after the boundary
    recorder.key_down(1, 8.0)                    # still held
    assert recorder.rewind_to(3.2) == 3.2
    assert [(n.time, round(n.duration, 3), n.type) for n in recorder.notes] == [
        (1.0, 0.0, "Tap"), (2.0, 1.2, "Hold")]
    assert recorder.pressed == {}          # a held key must not survive the seek
    # A trimmed remainder shorter than the hold threshold becomes a Tap.
    short = LiveRecorder(["f"], 30.0)
    short.key_down(0, 1.0)
    short.key_up(0, 2.0)
    short.rewind_to(1.1)
    assert [(n.time, n.duration, n.type) for n in short.notes] == [(1.0, 0.0, "Tap")]


def test_frozen_first_run_then_update_preserves_user_data(tmp_path):
    """Full lifecycle: seed a fresh install, then upgrade with a newer bundle."""
    from src.storage import Config, ensure_dirs, seed_from_bundle

    bundle = make_bundle(tmp_path)
    root = tmp_path / "install"
    root.mkdir()
    ensure_dirs(root, bundle)
    config = Config.load(root / "config.json")     # seeded file must validate
    assert config.sample_rate == 48000 and config.calibrated is False

    config.audio_offset_ms = 23.0
    config.calibrated = True
    config.save(root / "config.json")
    (root / "data" / "charts" / "my_song_4K.json").write_text('{"mine":1}', encoding="utf-8")
    # A later game build ships one extra chart.
    (bundle / "data" / "charts" / "new_extra.json").write_text('{"new":1}', encoding="utf-8")

    seed_from_bundle(root, bundle)

    upgraded = Config.load(root / "config.json")
    assert upgraded.audio_offset_ms == 23.0 and upgraded.calibrated is True
    assert (root / "data" / "charts" / "my_song_4K.json").read_text(encoding="utf-8") == '{"mine":1}'
    assert (root / "data" / "charts" / "new_extra.json").is_file()


def test_no_duplicate_test_function_names_in_this_suite():
    """A duplicated def silently stops the first copy from ever running."""
    import ast
    import collections

    tree = ast.parse(Path(__file__).read_text(encoding="utf-8"))
    names = [n.name for n in tree.body if isinstance(n, ast.FunctionDef)]
    duplicates = [name for name, count in collections.Counter(names).items() if count > 1]
    assert not duplicates, f"duplicated test definitions: {duplicates}"


def test_audio_callback_does_not_allocate_in_steady_state():
    """The real-time callback must not allocate, log, or lock.

    A NamedTuple per buffer used to allocate on the audio thread; segments now
    go into a preallocated ring. tracemalloc must report zero growth and
    gc.get_objects() zero new objects over thousands of buffers, including the
    worst case (metronome click + a hit voice every buffer).
    """
    import gc
    import tracemalloc
    from types import SimpleNamespace

    import numpy as np
    from test_core import FakeStream, silence

    from src.audio_engine import AudioEngine

    engine = AudioEngine(silence(2, 48000), stream_factory=FakeStream)
    engine.play()
    engine.set_metronome(True, 120.0, 0.0)
    out = np.zeros((512, 2), np.float32)
    info = SimpleNamespace(outputBufferDacTime=100.0, currentTime=100.0)
    status = SimpleNamespace(output_underflow=False)

    def burst(count, dac0):
        for i in range(count):
            engine.trigger_hit()
            info.outputBufferDacTime = dac0 + (i * 512) / 48000
            engine._callback(out, 512, info, status)

    burst(256, 100.0)                      # warm caches, fill the ring
    gc.collect()
    tracemalloc.start()
    before_bytes = tracemalloc.get_traced_memory()[0]
    before_objects = len(gc.get_objects())
    burst(4096, 300.0)
    after_bytes = tracemalloc.get_traced_memory()[0]
    after_objects = len(gc.get_objects())
    tracemalloc.stop()

    assert engine.callback_error in ("", None), engine.callback_error
    assert np.isfinite(out).all()
    assert after_objects == before_objects, f"{after_objects - before_objects} objects allocated per burst"
    # A few bytes of one-time bookkeeping are tolerable; a per-buffer tuple is not.
    per_callback = (after_bytes - before_bytes) / 4096
    assert per_callback < 1.0, f"{per_callback:.3f} B allocated per callback"


def test_anchor_ring_matches_the_chronological_contract():
    """The ring adapter must behave exactly like the old deque of ClockAnchors."""
    from src.audio_engine import ClockAnchor, position_at

    anchors = [ClockAnchor(1, 0, "playing", 1), ClockAnchor(2, 1, "paused", 2),
               ClockAnchor(3, 5, "playing", 3)]
    assert position_at(anchors, 1.5, 10) == (0.5, "playing")
    assert position_at(anchors, 2.5, 10) == (1, "paused")
    assert position_at(anchors, 3.5, 10) == (5.5, "playing")
    assert position_at(anchors, 99, 10) == (10, "playing")   # clamped to duration


def test_visible_slice_accepts_a_precomputed_max_hold():
    """The per-frame fallback scan is skippable: Judge.max_hold is chart-static."""
    from src.chart import Note
    from src.gameplay import visible_slice

    # A Tap at 0.9 and a Hold spanning 1.0-1.5. At song time 1.45 the Tap is
    # too old to draw (its body is 0.55 s behind the window), while the Hold is
    # still live — the Hold's length is what max_hold exists for.
    notes = [Note(time=0.9, lane=0), Note(time=1.0, lane=1, duration=0.5, type="Hold")]
    states = ["pending", "pending"]
    kept, kept_states = visible_slice(notes, states, 1.45, 0.6, max_hold=0.5)
    assert kept == notes[1:] and kept_states == ["pending"]
    # The caller-supplied value must not change the answer versus the fallback.
    assert visible_slice(notes, states, 1.45, 0.6)[0] == kept
    # A shorter lookback keeps both: the Tap is still inside the window.
    assert visible_slice(notes, states, 1.05, 0.2, max_hold=0.5)[0] == notes


def test_judge_exposes_the_chart_static_max_hold():
    from src.chart import Chart, Note
    from src.gameplay import Judge

    notes = [Note(time=0.1, lane=0), Note(time=0.2, lane=1, duration=0.75, type="Hold"),
             Note(time=0.3, lane=2, duration=0.25, type="Hold")]
    track = {"kind": "synthetic", "id": "t", "duration": 5.0, "name": "t"}
    judge = Judge(Chart(track=track, keys=["D", "F", "J"], notes=notes))
    assert judge.max_hold == 0.75


def test_anchor_ring_wraps_correctly_and_bisects_like_a_scan(monkeypatch):
    """The ring must stay chronological across wraps and match a brute-force scan."""
    from test_core import FakeStream, silence

    from src.audio_engine import AudioEngine

    monkeypatch.setattr(AudioEngine, "ANCHOR_CAPACITY", 8)   # before construction
    engine = AudioEngine(silence(2, 48000), stream_factory=FakeStream)
    engine.play()
    stream = engine._stream
    for i in range(60):
        stream.render(512, 100.0 + (i * 512) / 48000)

    view = engine._anchor_view()
    assert len(view) == 8
    times = [view._dac_at(i) for i in range(len(view))]
    assert all(a < b for a, b in zip(times, times[1:])), "ring is not chronological"
    assert engine._anchor_head == 4, "expected the ring to have wrapped"

    mismatches = 0
    for k in range(-40, 300):
        now = 100.0 + k * 0.01
        found = view.find_le(now)
        earlier = [t for t in times if t <= now]
        expected = earlier[-1] if earlier else None
        got = None if found is None else found.dac_time
        if (expected is None) != (got is None) or (expected is not None and abs(expected - got) > 1e-12):
            mismatches += 1
    assert mismatches == 0, f"{mismatches} bisect results disagree with a linear scan"


def test_snapshot_is_cheap_enough_for_a_300_fps_frame():
    """snapshot() is called every frame; it must not scan the anchor ring."""
    import time

    from test_core import FakeStream, silence

    from src.audio_engine import AudioEngine

    engine = AudioEngine(silence(2, 48000), stream_factory=FakeStream)
    engine.play()
    stream = engine._stream
    for i in range(256):
        stream.render(512, 100.0 + (i * 512) / 48000)
    assert len(engine._anchor_view()) > 150          # a scan would cost >50 us

    calls = 20000
    start = time.perf_counter()
    for _ in range(calls):
        engine.snapshot()
    per_call_us = (time.perf_counter() - start) / calls * 1e6
    # A linear scan measured 122 us here; the bisect measured ~2 us.
    assert per_call_us < 25, f"snapshot() took {per_call_us:.1f} us"
