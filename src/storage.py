"""Small validated configuration and crash-safe JSON persistence helpers.

Layout differs between a source checkout and a PyInstaller one-file/one-dir
build:

* ``BUNDLE_ROOT`` — read-only files unpacked from the EXE (``sys._MEIPASS``);
  defaults to the repository root when running from source.
* ``ROOT`` — writable user data (charts, models, config, feature cache). In a
  frozen build the folder next to ``TempuraRhythmLab.exe`` is used when it is
  writable; otherwise ``%APPDATA%/TempuraRhythmLab`` (or the platform's
  equivalent) so a read-only install location never crashes the game.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import shutil
import sys
import tempfile
import time
from typing import Any

APP_DIR_NAME = "TempuraRhythmLab"
SOURCE_ROOT = Path(__file__).resolve().parents[1]
FROZEN = bool(getattr(sys, "frozen", False))
BUNDLE_ROOT = Path(getattr(sys, "_MEIPASS", SOURCE_ROOT))
LOG_DIR_NAME = "logs"
LOG_FILE_NAME = "tempura.log"


def user_data_dir() -> Path:
    """Platform per-user data directory used when the install folder is read-only."""
    if os.name == "nt":
        base = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
    elif sys.platform == "darwin":
        base = str(Path.home() / "Library" / "Application Support")
    else:
        base = os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local" / "share")
    return Path(base) / APP_DIR_NAME


def writable_dir(candidate: str | Path) -> bool:
    """True when a directory can be created and written to by this process."""
    candidate = Path(candidate)
    try:
        candidate.mkdir(parents=True, exist_ok=True)
        probe = candidate / ".write_probe"
        probe.write_text("", encoding="utf-8")
        probe.unlink()
        return True
    except OSError:
        return False


def resolve_data_root(*, frozen: bool | None = None, executable: str | Path | None = None) -> Path:
    """Pick the writable data root. Pure enough for tests; no global state.

    Source checkout → repository root. Frozen EXE → the folder beside the
    executable when writable, otherwise ``user_data_dir()``.
    """
    frozen = FROZEN if frozen is None else frozen
    if not frozen:
        return SOURCE_ROOT
    install_dir = Path(executable if executable is not None else sys.executable).resolve().parent
    return install_dir if writable_dir(install_dir) else user_data_dir()


ROOT = resolve_data_root()
CONFIG_PATH = ROOT / "config.json"
CHART_DIR = ROOT / "data" / "charts"
MODEL_DIR = ROOT / "data" / "models"
AUDIO_DIR = ROOT / "data" / "audio"


def log_path(root: str | Path | None = None) -> Path:
    base = Path(root) if root is not None else ROOT
    return base / LOG_DIR_NAME / LOG_FILE_NAME


def log_line(message: str, *, root: str | Path | None = None) -> Path | None:
    """Append one line to ROOT/logs/tempura.log; never raise at a call site."""
    destination = log_path(root)
    try:
        destination.parent.mkdir(parents=True, exist_ok=True)
        with destination.open("a", encoding="utf-8") as file:
            file.write(f"{datetime.now(timezone.utc).isoformat(timespec='seconds')} {message}\n")
        return destination
    except OSError:
        return None


def safe_print(*values, sep: str = " ", end: str = "\n", file=None, flush: bool = True) -> bool:
    """print() that survives a windowed/frozen build where stdout is None.

    ``unittest.mock`` and ``pythonw``/``--noconsole`` builds can leave
    ``sys.stdout`` unset; a plain print() then either raises or silently
    discards output. Here the text still reaches ROOT/logs/tempura.log so a
    ``--diagnose`` run from a windowed EXE leaves a trace.
    """
    text = sep.join(str(value) for value in values) + end
    stream = file if file is not None else sys.stdout
    try:
        if stream is None:
            raise OSError("stdout is None")
        stream.write(text)
        if flush and hasattr(stream, "flush"):
            stream.flush()
        return True
    except (OSError, ValueError, AttributeError):
        log_line(text.rstrip("\n"))
        return False


def ensure_dirs(root: str | Path | None = None, bundle_root: str | Path | None = None) -> None:
    """Create writable data folders, then copy any bundled seed files once."""
    base = Path(root) if root is not None else ROOT
    for directory in (base / "data" / "charts", base / "data" / "models",
                      base / "data" / "audio", base / ".cache" / "ml" / "features"):
        directory.mkdir(parents=True, exist_ok=True)
    seed_from_bundle(root, bundle_root)


def seed_from_bundle(root: str | Path | None = None, bundle_root: str | Path | None = None) -> list[Path]:
    """Copy bundled ``data/charts``/``data/models`` files and fill config defaults.

    Missing user files are added; existing user files are NEVER overwritten, so
    a new game build cannot silently replace recorded charts or trained models.
    ``config.json`` is merged key-by-key with the bundled defaults; the user's
    own values and calibration always win. Returns the list of written paths.
    """
    base = Path(root) if root is not None else ROOT
    bundle = Path(bundle_root) if bundle_root is not None else BUNDLE_ROOT
    if bundle.resolve() == base.resolve():
        return []  # Source checkout: the bundle IS the data directory.
    written: list[Path] = []
    for name in ("charts", "models"):
        source_dir = bundle / "data" / name
        if not source_dir.is_dir():
            continue
        for source in sorted(source_dir.rglob("*")):
            if not source.is_file() or source.name.startswith("."):
                continue
            target = base / "data" / name / source.relative_to(source_dir)
            if target.exists():
                continue  # Never overwrite user charts/models/weights.
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)
            written.append(target)
    config_at = base / "config.json"
    defaults = Config.defaults()
    bundled_config = bundle / "config.json"
    if bundled_config.is_file():
        try:
            defaults.update(read_json(bundled_config))
        except (OSError, ValueError):
            pass  # A corrupt bundled default must not block the first run.
    before = config_at.read_bytes() if config_at.is_file() else None
    try:
        current = read_json(config_at) if config_at.is_file() else {}
    except (OSError, ValueError):
        current = {}  # A corrupt file is quarantined by write_config below.
    if before is None or merge_defaults(defaults, current) != current:
        # Seeding: the existing user config is the base, defaults only add
        # missing keys (including nested calibration fields).
        write_config(config_at, current if current else defaults, defaults=defaults)
        written.append(config_at)
    return written


def write_json(path: str | Path, value: Any) -> Path:
    """Write beside the destination, then atomically replace it (never partial JSON)."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary: str | None = None
    try:
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=path.parent,
                                         suffix=".tmp", delete=False) as file:
            temporary = file.name
            json.dump(value, file, ensure_ascii=False, indent=2, allow_nan=False)
            file.write("\n")
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, path)
    finally:
        if temporary and os.path.exists(temporary):
            os.unlink(temporary)
    return path


def read_json(path: str | Path) -> dict:
    with Path(path).open(encoding="utf-8") as file:
        data = json.load(file)
    if not isinstance(data, dict):
        raise ValueError("JSON должен содержать объект, а не список или число.")
    return data


def merge_defaults(defaults: dict, current: dict) -> dict:
    """Add only missing keys; nested dicts merge recursively, never overwrite.

    ``current`` always wins for existing values (offsets, calibration, device),
    and a nested dict in ``defaults`` is merged into a nested dict in
    ``current`` instead of replacing it.
    """
    merged = dict(current)
    for key, value in defaults.items():
        if key not in merged:
            merged[key] = value
        elif isinstance(value, dict) and isinstance(merged[key], dict):
            merged[key] = merge_defaults(value, merged[key])
    return merged


def _quarantine_corrupt(path: Path) -> Path | None:
    """Move a corrupt config aside; never destroys the last good ``.bak``."""
    target = path.with_name(f"{path.name}.corrupt-{int(time.time())}")
    try:
        path.rename(target)
        log_line(f"corrupt config quarantined -> {target.name}")
        return target
    except OSError as error:
        log_line(f"cannot quarantine corrupt config {path.name}: {error}")
        return None


def write_config(path: str | Path, data: dict, defaults: dict | None = None) -> Path:
    """Crash-safe config.json write with backup and corrupt-file recovery.

    1. Back up only a *valid* current file to ``config.json.bak``; a corrupt
       file is renamed to ``config.json.corrupt-<epoch>`` so the last good
       backup is not overwritten.
    2. ``data`` is authoritative: it is written as given. Passing ``defaults``
       additionally fills in *missing* keys recursively (seeding a new build);
       omit ``defaults`` for a deliberate user save so no field is second-guessed.
    3. Write ``config.json.tmp`` beside the target, fsync, then ``os.replace``.
    """
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        try:
            read_json(path)  # validate before trusting it as a backup source
            shutil.copy2(path, path.with_name(path.name + ".bak"))
        except (OSError, ValueError):
            _quarantine_corrupt(path)
    merged = data if defaults is None else merge_defaults(defaults, data)
    temporary = path.with_name(path.name + ".tmp")
    try:
        with temporary.open("w", encoding="utf-8") as file:
            json.dump(merged, file, ensure_ascii=False, indent=2, allow_nan=False)
            file.write("\n")
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, path)
    finally:
        if temporary.exists():
            temporary.unlink()
    return path


@dataclass
class Config:
    schema_version: int = 1
    audio_offset_ms: float = 0.0
    visual_offset_ms: float = 0.0
    calibrated: bool = False
    sample_rate: int = 48000
    output_device: int | str | None = None
    latency: str | float = "low"
    blocksize: int = 0
    volume: float = 0.65
    fps: int = 300
    scroll_seconds: float = 2.0
    orientation: str = "vertical"
    hold_threshold_ms: float = 150.0
    calibration: dict = field(default_factory=dict)

    def validate(self) -> None:
        if self.schema_version != 1:
            raise ValueError("Неизвестная версия config.json.")
        for name in ("audio_offset_ms", "visual_offset_ms", "volume", "scroll_seconds",
                     "hold_threshold_ms"):
            if not isinstance(getattr(self, name), (int, float)) or not math.isfinite(getattr(self, name)):
                raise ValueError(f"Некорректное значение {name}.")
        if not -500 <= self.audio_offset_ms <= 500 or not -500 <= self.visual_offset_ms <= 500:
            raise ValueError("Смещения должны быть в пределах ±500 ms.")
        if not 0 <= self.volume <= 1 or not 0.5 <= self.scroll_seconds <= 6:
            raise ValueError("Некорректная громкость или скорость прокрутки.")
        if self.orientation not in ("vertical", "horizontal"):
            raise ValueError("orientation: vertical или horizontal.")
        if self.sample_rate not in (22050, 24000, 44100, 48000, 88200, 96000):
            raise ValueError("Неподдерживаемый sample_rate в config.json.")
        if not isinstance(self.blocksize, int) or not 0 <= self.blocksize <= 8192:
            raise ValueError("blocksize должен быть целым числом от 0 до 8192.")
        if not isinstance(self.fps, int) or not 240 <= self.fps <= 1000:
            raise ValueError("fps должен быть от 240 до 1000.")
        if not 50 <= self.hold_threshold_ms <= 1000:
            raise ValueError("hold_threshold_ms должен быть от 50 до 1000.")
        if isinstance(self.latency, str):
            if self.latency not in ("low", "high"):
                raise ValueError("latency: low, high или секунды.")
        elif not isinstance(self.latency, (int, float)) or not 0 < self.latency <= 1:
            raise ValueError("Некорректное значение latency.")
        if not isinstance(self.calibration, dict):
            raise ValueError("calibration должна быть объектом.")

    @classmethod
    def load(cls, path: str | Path = CONFIG_PATH) -> "Config":
        path = Path(path)
        if not path.exists():
            return cls()
        try:
            raw = read_json(path)
        except (OSError, ValueError):
            # A corrupt config must not brick the game: keep it as
            # config.json.corrupt-<epoch> (never over the valid .bak) and start
            # from the documented defaults. The user is told via the log.
            _quarantine_corrupt(path)
            return cls()
        config = cls(**{k: v for k, v in raw.items() if k in cls.__dataclass_fields__})
        config.validate()
        return config

    def save(self, path: str | Path = CONFIG_PATH) -> Path:
        self.validate()
        return write_config(path, asdict(self))

    @classmethod
    def defaults(cls) -> dict:
        """Plain JSON-able defaults, derived from the dataclass (no drift)."""
        return asdict(cls())

    def input_time(self, raw_song_time: float) -> float:
        """Positive audio offset means the player taps late: subtract it once."""
        return raw_song_time - self.audio_offset_ms / 1000.0

    def display_time(self, raw_song_time: float) -> float:
        """Positive visual offset advances the chart, not the audio or judgment."""
        return raw_song_time + self.visual_offset_ms / 1000.0


# Derived, not hand-maintained: adding a Config field cannot desync the seed.
DEFAULT_CONFIG_KEYS = Config.defaults()
