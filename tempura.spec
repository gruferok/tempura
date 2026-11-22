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

from PyInstaller.utils.hooks import collect_data_files, collect_dynamic_libs

datas = [("data/charts/schema-example.json", "data/charts")]
datas += collect_data_files("_soundfile_data")
datas += collect_data_files("soxr")

binaries = []
binaries += collect_dynamic_libs("_soundfile_data")  # bundled libsndfile
binaries += collect_dynamic_libs("soxr")

hiddenimports = [
    "sounddevice",
    "soundfile",
    "_soundfile_data",
    "librosa",
    "audioread",
    "soxr",
]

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
