"""Deterministic demo chart for the built-in synthetic track.

This is shipped gameplay content, NOT user data: ``metadata.example_only``
keeps the chart out of AI training (see ``src.ml.dataset.training_exclusion``).
"""
from __future__ import annotations

from src.audio_engine import AudioTrack
from src.chart import DEFAULT_LAYOUTS, Chart, Note

DEMO_CHART_NAME = "demo_48s_120bpm_4K.json"


def generate_demo_chart(track: AudioTrack) -> Chart:
    """Full playable 4K demo for the 48 s / 120 BPM synthetic test track.

    Tap on every beat cycling lanes 0→1→2→3, a hold on every second
    downbeat, and a few 8th-note taps between beats for density. The result
    is deterministic and validated on generation; holds stay clear of the
    next note on the same lane.
    """
    keys = list(DEFAULT_LAYOUTS[4])
    beat_interval = 60.0 / track.bpm if track.bpm else 0.5
    start = track.lead_in
    beats = int((track.duration - start) / beat_interval)
    notes: list[Note] = []
    for i in range(beats):
        time = start + i * beat_interval
        if time >= track.duration - 1e-9:
            break
        lane = i % len(keys)
        if i % 8 == 0:  # downbeat hold; next note on this lane is 4 beats later
            notes.append(Note(time, lane, min(1.0, beat_interval * 2 - 0.05), "Hold"))
        else:
            notes.append(Note(time, lane))
    for i in range(0, beats, 3):  # 8th-note taps between beats for density
        extra = start + i * beat_interval + beat_interval / 2
        if extra < track.duration - 1e-9:
            notes.append(Note(extra, (i + 1) % len(keys)))
    notes.sort(key=lambda n: (n.time, n.lane))
    metadata = {"example_only": True, "demo": True, "generated_by": "demo_chart",
                "note": "Deterministic demo for the built-in synthetic track; excluded from AI training."}
    chart = Chart(track.reference(), keys, notes, metadata)
    chart.validate()
    return chart
