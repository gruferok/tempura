"""Golden test: judgment windows and scoring must not drift during refactors.

These numbers are the documented contract from the README (Perfect ±25 ms,
Great ±50 ms, Good ±90 ms, Miss outside) and the chart/label constants that the
trained model depends on. If a refactor changes them, this test fails loudly
instead of silently making old charts feel different.
"""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from src.gameplay import POINTS, RANK, WINDOWS, grade


def test_judgment_windows_and_scores_are_frozen():
    assert WINDOWS == ((25.0, "Perfect"), (50.0, "Great"), (90.0, "Good"))
    assert POINTS == {"Perfect": 1000, "Great": 700, "Good": 400, "Miss": 0}
    assert RANK == {"Perfect": 0, "Great": 1, "Good": 2, "Miss": 3}


@pytest.mark.parametrize("delta_ms, expected", [
    (0.0, "Perfect"),
    (25.0, "Perfect"),
    (-25.0, "Perfect"),
    (25.0001, "Great"),      # window edges are inclusive (±25 exactly)
    (-25.0001, "Great"),
    (50.0, "Great"),
    (50.0001, "Good"),
    (90.0, "Good"),
    (90.0001, "Miss"),
    (-5000.0, "Miss"),
])
def test_grade_boundaries_are_inclusive(delta_ms, expected):
    assert grade(delta_ms) == expected


def test_chart_and_label_constants_are_frozen():
    """Trained checkpoints and saved charts depend on these exact values."""
    from src.ml import FRAME_RATE, MAX_LANES
    from src.ml.dataset import encode_targets
    from src.ml.features import FEATURE_CONFIG, FEATURE_DIM

    assert FRAME_RATE == 100 and MAX_LANES == 8
    assert FEATURE_DIM == 130
    assert FEATURE_CONFIG.sample_rate == 16000
    assert FEATURE_CONFIG.hop_length == 160
    # 100 Hz Gaussian labels: sigma is 1.5 frames = 15 ms, peak exactly at onset.
    import numpy as np
    from src.audio_engine import generate_test_track
    from src.chart import Chart, Note

    track = generate_test_track(duration=2, sample_rate=8000)
    chart = Chart(track.reference(), ["f", "j"], [Note(1.0, 0)], {})
    onset, hold = encode_targets(chart, frames=200)
    assert onset.shape == (200, 8) and hold.shape == (200, 8)
    peak = int(np.argmax(onset[:, 0]))
    assert peak == 100 and onset[100, 0] == pytest.approx(1.0, abs=1e-6)
    assert onset[:, 1:].max() == 0          # other lanes are silent


def test_unstable_rate_and_histogram_keep_their_definition():
    from src.gameplay import Judge, error_statistics

    judge = Judge.__new__(Judge)             # statistics only, no chart needed
    judge.hit_errors_ms = [-90.0, 0.0, 90.0]
    stats = error_statistics(judge)
    assert stats["count"] == 3
    assert stats["mean_error_ms"] == pytest.approx(0.0)
    assert stats["std_error_ms"] == pytest.approx(90.0 * (2 / 3) ** 0.5)
    assert stats["unstable_rate"] == pytest.approx(stats["std_error_ms"] * 10)
    assert len(stats["histogram"]) == 18 and sum(stats["histogram"]) == 3


def test_offset_adjustment_is_clamped_and_signed():
    from src.gameplay import save_offset_adjustment

    saved = []
    config = SimpleNamespace(audio_offset_ms=490.0, save=lambda: saved.append(True))
    app = SimpleNamespace(config=config)
    assert save_offset_adjustment(app, 25.0) == 500.0     # clamped, not overflowed
    assert saved == [True]


def test_a_time_jump_misses_stale_notes_in_one_pass_without_stalling():
    """Frame-time clamp equivalent: an audio-clock jump must not loop per note.

    The play loop is audio-clock driven (no dt accumulator), so a stall shows up
    as one large forward jump in song time. Judge.update() must settle that jump
    in a single monotonic pass over the miss cursor — O(notes it crosses), never
    an O(n^2) rescan — and still grade every crossed note as a Miss.
    """
    from src.chart import Chart, Note
    from src.gameplay import Judge

    notes = [Note(time=0.02 + i * 0.01, lane=i % 4) for i in range(2000)]
    track = {"kind": "synthetic", "id": "jump", "duration": 21.0, "name": "jump"}
    chart = Chart(track=track, keys=["D", "F", "J", "K"], notes=notes)
    judge = Judge(chart)

    assert judge.update(0.0) is None
    assert judge.counts["Miss"] == 0

    # One frame sees a 2-second jump. Notes are at 0.02 + i*0.01, and only
    # those earlier than 2.0 - 0.090 (the Miss window) are late yet: i <= 188.
    judge.update(2.0)
    assert judge.counts["Miss"] == 189, judge.counts
    assert judge._miss_cursor == 189

    # Repeating the same timestamp changes nothing and does no extra work.
    judge.update(2.0)
    assert judge.counts["Miss"] == 189

    # A large jump that swallows the whole chart still resolves in one call.
    judge.update(100.0)
    assert judge.counts["Miss"] == 2000
    assert judge._miss_cursor == 2000
    assert judge.states.count("pending") == 0
