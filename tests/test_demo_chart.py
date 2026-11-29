"""Demo chart generation: deterministic, valid, excluded from AI training."""
from __future__ import annotations

import os

os.environ.setdefault("SDL_VIDEODRIVER", "dummy")
os.environ.setdefault("SDL_AUDIODRIVER", "dummy")
os.environ.setdefault("PYGAME_HIDE_SUPPORT_PROMPT", "1")

from src.audio_engine import generate_test_track
from src.chart import Chart
from src.demo_chart import DEMO_CHART_NAME, generate_demo_chart


def test_demo_chart_is_deterministic_and_valid():
    track = generate_test_track()
    first = generate_demo_chart(track)
    second = generate_demo_chart(track)
    assert first.to_dict() == second.to_dict()
    first.validate()  # must not raise
    assert first.lanes == 4
    assert first.keys == ["d", "f", "j", "k"]
    assert first.metadata["example_only"] is True
    assert 120 <= len(first.notes) <= 140
    assert all(note.type in ("Tap", "Hold") for note in first.notes)


def test_demo_chart_holds_are_bounded_and_unobtrusive():
    track = generate_test_track()
    chart = generate_demo_chart(track)
    holds = [n for n in chart.notes if n.type == "Hold"]
    assert len(holds) == 12
    assert all(0.150 < n.duration <= 1.5 for n in holds)
    # every beat of the 48 s / 120 BPM track is covered by a note (Tap or Hold)
    beat_times = {round(2.0 + i * 0.5, 6) for i in range(92)}
    note_times = {round(n.time, 6) for n in chart.notes}
    assert beat_times <= note_times


def test_demo_chart_notes_do_not_overlap_per_lane():
    track = generate_test_track()
    chart = generate_demo_chart(track)
    for lane in range(chart.lanes):
        lane_notes = sorted((n for n in chart.notes if n.lane == lane), key=lambda n: n.time)
        for previous, following in zip(lane_notes, lane_notes[1:]):
            assert following.time >= previous.end - 1e-9


def test_demo_chart_is_excluded_from_training():
    from src.ml.dataset import training_exclusion

    track = generate_test_track()
    chart = generate_demo_chart(track)
    reason = training_exclusion(chart)
    assert reason is not None
    assert "example_only" in reason or "демонстрационный" in reason


def test_menu_exposes_demo_button():
    import pygame

    from main import draw_menu
    from src.storage import Config
    from src.ui import App

    pygame.display.init()
    pygame.font.init()
    app = App(Config())
    try:
        track = generate_test_track(duration=8)
        buttons = draw_menu(app, track)
        assert "demo" in buttons
        assert "snap" in buttons
    finally:
        pygame.quit()


def test_demo_chart_round_trips_through_json(tmp_path):
    track = generate_test_track()
    chart = generate_demo_chart(track)
    path = tmp_path / DEMO_CHART_NAME
    chart.save(path)
    restored = Chart.load(path)
    assert restored.to_dict() == chart.to_dict()
    assert restored.track["id"] == track.track_id
