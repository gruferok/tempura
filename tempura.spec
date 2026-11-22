# PyInstaller 6 spec for Tempura Rhythm Lab (portable one-dir build).
#
# Design goals:
#   * The game must run with NO PyTorch: torch/torchaudio/torchvision are
#     explicitly excluded and the CI workflow fails if they leak into dist/.
#     src/ml imports Torch lazily, so base gameplay never needs it.
#   * AI Studio stays available when requirements-ml.txt is installed into the
#     build environment; the spec does not special-case it either way.
#   * Native audio runtimes are collected explicitly. libsndfile ships as a
#     *binary* inside the _soundfile_data package (collect_data_files skips
#     .so/.dll/.dylib), so collect_dynamic_libs is required for soundfile to
#     work in the frozen build. pyinstaller-hooks-contrib's hook-sounddevice /
#     hook-soundfile / hook-librosa handle those single-file modules and pull
#     PortAudio on platforms where it ships in the wheel; calling any
#     collect_* helper on them only prints "not a package" warnings.
#
# Build:  pyinstaller --noconfirm --clean tempura.spec

from PyInstaller.utils.hooks import collect_data_files, collect_dynamic_libs, collect_submodules


def _data(package):
    """Optional collection: a missing package must not abort the whole build."""
    try:
        return collect_data_files(package)
    except Exception as error:  # pragma: no cover - depends on the build env
        print(f"WARNING: collect_data_files({package!r}) failed: {error}")
        return []


def _libs(package):
    try:
        return collect_dynamic_libs(package)
    except Exception as error:  # pragma: no cover - depends on the build env
        print(f"WARNING: collect_dynamic_libs({package!r}) failed: {error}")
        return []


# Bundled seed data: config defaults, example chart, and empty model/audio dirs.
# ensure_dirs()/seed_from_bundle() copy these out to the writable ROOT on first
# run, so a read-only install still starts with a working config.
datas = [("config.json", "."),
         ("data/charts/schema-example.json", "data/charts"),
         ("data/models/.gitkeep", "data/models"),
         ("data/audio/.gitkeep", "data/audio")]
for _package in ("librosa", "soundfile", "_soundfile_data", "sounddevice",
                 "_sounddevice_data", "audioread", "soxr"):
    datas += _data(_package)

binaries = []
for _package in ("librosa", "soundfile", "_soundfile_data", "sounddevice",
                 "_sounddevice_data", "audioread", "soxr"):
    binaries += _libs(_package)

hiddenimports = [
    # SciPy/sklearn extension modules that are imported lazily and are easy for
    # the static analysis to miss.
    "scipy.special._cdflib",
    "scipy.linalg.cython_blas",
    "scipy.linalg.cython_lapack",
    "sklearn.utils._typedefs",
    "sklearn.utils._heap",
    "sklearn.utils._sorting",
    "sklearn.utils._vector_sentinel",
    # Audio backends and their native data packages.
    "sounddevice",
    "_sounddevice_data",
    "soundfile",
    "_soundfile_data",
    "librosa",
    "audioread",
    "soxr",
    "numba",
    "llvmlite",
]
# Our own package is imported dynamically by the menu/screens.
hiddenimports += collect_submodules("src")

# Torch and friends are optional. Excluding them keeps the archive small and
# guarantees the "PyTorch not installed" degradation path is real, not luck.
excludes = [
    "torch",
    "torchaudio",
    "torchvision",
    "pytest",
    "matplotlib",
    "tkinter",
    "IPython",
    "notebook",
    "jupyter",
    "pandas",
]

a = Analysis(
    ["main.py"],
    pathex=[],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=excludes,
    noarchive=False,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="TempuraRhythmLab",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="TempuraRhythmLab",
)
