"""Frame-level profile of the gameplay render/judge path (no display needed).

Measures the same work the play loop does per frame:
  * judge.update(t)          — overdue-note sweep
  * judge.key_down/key_up    — a hit every 4th frame, on the upcoming note
  * gameplay.draw_gameplay() — full screen redraw into a real Surface
  * app.frame(fast=False)   — flip + clock tick

Usage:  python bench_frame.py [frames] [notes]
"""
from __future__ import annotations

import os
import statistics
import sys
import time
import tracemalloc

os.environ.setdefault("SDL_VIDEODRIVER", "dummy")
os.environ.setdefault("PYGAME_HIDE_SUPPORT_PROMPT", "1")

import pygame  # noqa: E402

from src.chart import Chart, Note  # noqa: E402
from src.gameplay import Judge, draw_gameplay  # noqa: E402
from src.storage import Config  # noqa: E402
from src.ui import App  # noqa: E402


def build_chart(track_duration: float, count: int) -> tuple[Chart, list[Note]]:
    lanes, keys = 4, ["d", "f", "j", "k"]
    notes = []
    # Use the whole track, with headroom so a Hold never runs past EOF.
    # Keep >=0.4 s between notes on the same lane so Holds never overlap.
    span = track_duration - 2.0
    step = span / count
    for i in range(count):
        lane = i % lanes
        at = round(0.5 + (i + 1) * step, 4)
        if i % 17 == 3 and step * lanes > 0.4:
            notes.append(Note(at, lane, 0.3, "Hold"))
        else:
            notes.append(Note(at, lane))
    from src.audio_engine import generate_test_track
    track = generate_test_track(duration=track_duration, sample_rate=8000)
    return Chart(track.reference(), keys, notes), notes


def run(frames: int, notes: int, track_duration: float = 60.0, paced: bool = True) -> dict:
    chart, _ = build_chart(track_duration, notes)
    app = App(Config())
    if not paced:
        # app.frame(fast=False) deliberately sleeps to 90 FPS via clock.tick();
        # unpaced measures the real CPU cost of one frame instead of the sleep.
        app.frame = lambda **_: pygame.display.flip()
    judge = Judge(chart)
    timings = {"update": [], "input": [], "draw": [], "frame": []}
    try:
        pygame.display.flip()
        per_frame = track_duration / frames
        for index in range(frames):
            now = 1.0 + index * per_frame
            start = time.perf_counter()
            judge.update(now)
            timings["update"].append(time.perf_counter() - start)

            start = time.perf_counter()
            if index % 4 == 0:
                lane = index % chart.lanes
                judge.key_down(lane, now)
                judge.key_up(lane, now + 0.02)
            timings["input"].append(time.perf_counter() - start)

            start = time.perf_counter()
            draw_gameplay(app, chart, judge, now, set())
            timings["draw"].append(time.perf_counter() - start)

            start = time.perf_counter()
            app.frame(fast=False)
            timings["frame"].append(time.perf_counter() - start)
    finally:
        pygame.quit()

    total = [sum(values) for values in zip(timings["update"], timings["input"],
                                           timings["draw"], timings["frame"])]
    return {name: round(statistics.median(values) * 1000, 4)
            for name, values in [*timings.items(), ("total", total)]}


def allocations(frames: int, notes: int) -> tuple[int, float]:
    """Peak Python-level allocations of the per-note render loop, in bytes."""
    chart, _ = build_chart(60.0, notes)
    app = App(Config())
    judge = Judge(chart)
    try:
        pygame.display.flip()
        tracemalloc.start()
        for index in range(frames):
            draw_gameplay(app, chart, judge, 1.0 + index * 0.05, set())
        current, peak = tracemalloc.get_traced_memory()
        tracemalloc.stop()
        return peak, rounds_per_frame(peak, frames)
    finally:
        pygame.quit()


def rounds_per_frame(peak: int, frames: int) -> float:
    return round(peak / max(1, frames) / 1024, 2)


if __name__ == "__main__":
    frame_count = int(sys.argv[1]) if len(sys.argv) > 1 else 600
    note_count = int(sys.argv[2]) if len(sys.argv) > 2 else 400
    paced = "--paced" in sys.argv
    result = run(frame_count, note_count, paced=paced)
    peak, per_frame = allocations(frame_count, note_count)
    print(f"frames={frame_count} notes={note_count} paced={paced}")
    for name, value in result.items():
        print(f"  {name:>6}: {value:7.3f} ms")
    print(f"  draw allocs: peak {peak / 1024:.1f} KiB total, {per_frame} KiB/frame")
