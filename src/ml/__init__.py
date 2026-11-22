"""Offline chart learning. Importing this package never opens audio or loads Torch.

The game remains usable without ML dependencies. Training/inference must not run
in the audio callback; AI Studio runs one cancellable background job at a time.
"""
from __future__ import annotations

from pathlib import Path
from typing import Callable

from ..storage import MODEL_DIR, ROOT

MAX_LANES = 8
FRAME_RATE = 100
FEATURE_VERSION = 1
CHECKPOINT_VERSION = 1
MODEL_PATH = MODEL_DIR / "rhythm_model.pt"
FEATURE_CACHE = ROOT / ".cache" / "ml" / "features"
ProgressCallback = Callable[[dict], None]


class Cancelled(RuntimeError):
    """A user cancelled an offline job; the previous checkpoint stays intact."""


def check_cancel(cancel=None) -> None:
    if cancel is not None and cancel.is_set():
        raise Cancelled("Операция отменена. Предыдущая модель не изменена.")


def report(progress: ProgressCallback | None = None, **event) -> None:
    if progress is not None:
        progress(event)


TORCH_HINT = ("Для AI Studio нужен PyTorch. Установите requirements-ml.txt; "
              "CPU: python -m pip install torch==2.6.0 "
              "--index-url https://download.pytorch.org/whl/cpu")


def torch_available() -> bool:
    """Cheap presence check for UI/status code; never imports Torch eagerly."""
    import importlib.util

    try:
        return importlib.util.find_spec("torch") is not None
    except (ImportError, AttributeError, ValueError, OSError):
        # find_spec() surfaces exceptions raised by meta_path finders; a UI
        # status query must never raise just because Torch is unusable.
        return False


def _probe_ml() -> tuple[bool, str, str | None]:
    """(available, human reason, installed version). Imports Torch at most once."""
    try:
        import torch  # noqa: F401  deliberate: this is the capability probe
    except (ImportError, OSError) as error:
        return False, f"{TORCH_HINT}. Подробности: {error}", None
    return True, "", str(getattr(torch, "__version__", "?"))


# Single source of truth for the UI: "can this build train/generate at all?".
# A frozen game build without Torch is a supported configuration, not an error.
ML_AVAILABLE, ML_UNAVAILABLE_REASON, ML_TORCH_VERSION = _probe_ml()


def require_torch():
    """Return the Torch module, or raise one actionable RuntimeError.

    Call this inside functions/classes that really need tensors. Importing
    ``src.ml.dataset`` (dataset catalog / training_exclusion) must not fail
    just because Torch is absent: the frozen game build excludes it.
    """
    if not ML_AVAILABLE:
        raise RuntimeError(ML_UNAVAILABLE_REASON)
    try:
        import torch
    except (ImportError, OSError) as error:  # pragma: no cover - probed above
        raise RuntimeError(f"{TORCH_HINT}. Подробности: {error}") from error
    return torch


class LazyTorch:
    """Module-level stand-in for ``torch`` that imports it on first attribute use.

    ``src.ml.trainer``/``generator`` refer to ``torch.optim.AdamW``,
    ``torch.inference_mode`` etc. Binding this proxy keeps those modules
    importable in a Torch-free frozen build; the first real tensor operation
    raises the actionable install hint instead of an ImportError at import time.
    """

    __slots__ = ()

    def __getattr__(self, name):
        return getattr(require_torch(), name)

    def __repr__(self):  # pragma: no cover - diagnostics only
        return "<lazy torch>" if ML_AVAILABLE else "<unavailable torch>"


def metadata_path(checkpoint: str | Path) -> Path:
    return Path(checkpoint).with_suffix(".json")
