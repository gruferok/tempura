"""ML must degrade, not crash, when PyTorch is missing (frozen game build).

The frozen EXE excludes torch entirely, so every import path the game touches
(`src.ml`, `src.ml.dataset`, AI Studio status) has to work without it. The
model/trainer/generator modules are allowed to raise RuntimeError when *called*,
but importing them must give a clear message instead of an ImportError.
"""
from __future__ import annotations

import importlib
import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]

# A meta-path finder that refuses torch/torchaudio/torchvision and its
# ``find_spec`` variant, mirroring a build where the packages are absent.
HIDE_TORCH = '''
import sys, importlib.abc
class HideTorch(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname.split(".")[0] in ("torch", "torchaudio", "torchvision"):
            raise ImportError("Torch hidden for the no-Torch test")
sys.meta_path.insert(0, HideTorch())
'''


def run_without_torch(code: str, timeout: int = 120) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, "-c", HIDE_TORCH + code],
                          capture_output=True, text=True, timeout=timeout, cwd=REPO_ROOT)


def test_import_ml_without_torch():
    """argon's required case: ML_AVAILABLE is False, base helpers still work."""
    import sys as _sys

    saved = _sys.modules.get("torch", "missing")
    try:
        _sys.modules["torch"] = None          # import torch -> ImportError
        import src.ml
        importlib.reload(src.ml)
        assert src.ml.ML_AVAILABLE is False
        assert "PyTorch" in src.ml.ML_UNAVAILABLE_REASON
        assert src.ml.ML_TORCH_VERSION is None
        from src.ml.dataset import training_exclusion
        assert callable(training_exclusion)
        with pytest.raises(RuntimeError, match="PyTorch"):
            src.ml.require_torch()
    finally:
        if saved == "missing":
            _sys.modules.pop("torch", None)
        else:
            _sys.modules["torch"] = saved
        importlib.reload(src.ml)


def test_full_no_torch_import_path_in_a_clean_interpreter():
    """Every module the game can import must survive a Torch-free start."""
    result = run_without_torch('''
import src.ml
assert src.ml.ML_AVAILABLE is False and src.ml.ML_UNAVAILABLE_REASON
from src.ml import Cancelled, check_cancel, report, metadata_path, torch_available
from src.ml.dataset import (SequenceDataset, TrainingExample, catalog_charts,
                            encode_targets, load_chart_track, training_exclusion)
from src.ml.features import FEATURE_DIM, FeatureConfig, frame_count
from src.ml.generator_keys import keys_for_lanes
from src.diagnostics import environment_report
from src.ai_screen import StudioState

assert torch_available() is False
assert frame_count(1.0) == 100 and FEATURE_DIM == 130
assert keys_for_lanes(4) == ["d", "f", "j", "k"]
assert isinstance(environment_report()["gpu"]["pytorch_installed"], bool)
StudioState()   # the screen state must be constructible without Torch
for module in ("torch", "torchaudio", "torchvision"):
    assert module not in sys.modules, f"{module} was imported"
print("no-torch import path OK")
''')
    assert result.returncode == 0, result.stderr


def test_torch_dependent_modules_fail_lazily_with_a_clear_message():
    """model/trainer/generator imports either work lazily or say what to install."""
    result = run_without_torch('''
import src.ml.dataset as dataset
from src.audio_engine import generate_test_track
from src.chart import Chart, Note
track = generate_test_track(duration=2, sample_rate=8000)
chart = Chart(track.reference(), ["f", "j"], [Note(2.0, 0)], {})
assert dataset.training_exclusion(chart) is None
chart.metadata["ai_generated"] = True
assert dataset.training_exclusion(chart) is not None
# Window bookkeeping is pure Python: constructing the dataset must not need Torch.
dataset.SequenceDataset([], 1.0)
import src.ml.trainer as trainer
assert callable(trainer.train_model)
assert "torch" not in sys.modules
print("lazy module imports OK")
''')
    assert result.returncode == 0, result.stderr


def test_requirements_files_keep_torch_out_of_the_game_requirements():
    game = (REPO_ROOT / "requirements.txt").read_text(encoding="utf-8").lower()
    for package in ("torch", "torchaudio", "torchvision"):
        assert package not in game, f"{package} must not be a game requirement"
    ml = (REPO_ROOT / "requirements-ml.txt").read_text(encoding="utf-8")
    assert "torch" in ml and "requirements.txt" in ml
