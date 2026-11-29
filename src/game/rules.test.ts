import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  DEFAULT_LAYOUTS,
  PunchInEditor,
  eventToKeyName,
  generateDemoChart,
  getNoteInstrument,
  parseChartJson,
  validateChart,
  validateKeys,
} from './chart';
import { Judge, computeErrorStatistics, grade } from './judge';
import { TapCollector, estimateOffsets, robustSummary, toDisplayTime, toInputTime } from './calibration';
import { LiveRecorder } from './liveRecorder';
import { analyzePcmOnsets, autoGenerateChartFromOnsets, buildRhythmRadar, snapChart } from './beatSnap';
import { buildRunnerRig } from './characterRig';
import { buildTrackSplineTable, laneToRibbonOffset, sampleTrackFrame, type TrackFrame } from './splineTrack';
import { loadConfig, DEFAULT_CONFIG } from './storage';
import type { Chart, TrackSpec } from './types';

function makeTrack(duration = 48): TrackSpec {
  return {
    kind: 'synthetic',
    id: `synthetic-test-${duration}`,
    name: 'test_track',
    audioPath: null,
    sampleRate: 48000,
    duration,
    bpm: 120,
    leadIn: 2.0,
    generatorVersion: 1,
    preset: 'tempura_demo',
  };
}

test('validateKeys enforces unique non-reserved 1..8 keys', () => {
  validateKeys(DEFAULT_LAYOUTS[4]);
  assert.throws(() => validateKeys([]), /1 до 8/);
  assert.throws(() => validateKeys(['d', 'd']), /уникальными/);
  assert.throws(() => validateKeys(['d', 'p']), /зарезервированы/);
});

test('generateDemoChart creates valid 1K..8K charts across all presets and parses round-trip', () => {
  for (const preset of ['tempura_demo', 'neon_drift', 'kyoto_rain'] as const) {
    for (const lanes of [1, 2, 4, 6, 8]) {
      const track = { ...makeTrack(48), preset };
      const chart = generateDemoChart(track, lanes);
      assert.equal(chart.lanes, lanes);
      assert.ok(chart.notes.length > 40);
      const parsed = parseChartJson(JSON.parse(JSON.stringify(chart)));
      assert.equal(parsed.notes.length, chart.notes.length);
      validateChart(parsed);
    }
  }
});

test('Judge grades Tap and Hold notes accurately and excludes failed Holds from hitErrorsMs', () => {
  assert.equal(grade(0), 'Perfect');
  assert.equal(grade(-25), 'Perfect');
  assert.equal(grade(49.5), 'Great');
  assert.equal(grade(-89.9), 'Good');
  assert.equal(grade(91), 'Miss');

  const chart: Chart = {
    schema_version: 1,
    time_unit: 'seconds',
    track: makeTrack(10),
    lanes: 2,
    keys: ['f', 'j'],
    notes: [
      { time: 1.0, lane: 0, duration: 0, type: 'Tap' },
      { time: 2.0, lane: 1, duration: 1.0, type: 'Hold' },
      { time: 4.0, lane: 0, duration: 1.0, type: 'Hold' },
    ],
    metadata: {},
  };

  const judge = new Judge(chart);
  const j1 = judge.keyDown(0, 1.01); // +10ms -> Perfect
  assert.equal(j1.label, 'Perfect');
  assert.equal(judge.combo, 1);

  // Hold 1: good start (+10ms), early release (-200ms -> Miss)
  const j2Start = judge.keyDown(1, 2.01);
  assert.equal(j2Start.label, 'Perfect');
  const j2End = judge.keyUp(1, 2.8);
  assert.equal(j2End?.label, 'Miss');
  assert.equal(judge.combo, 0);
  // Start delta of failed hold should NOT pollute hitErrorsMs!
  assert.equal(judge.hitErrorsMs.length, 1);

  // Hold 2: Great start (+30ms), Perfect end (+5ms) -> combined Great
  judge.keyDown(0, 4.03);
  const j3End = judge.keyUp(0, 5.005);
  assert.equal(j3End?.label, 'Great');
  assert.equal(judge.counts.Great, 1);
  assert.equal(judge.hitErrorsMs.length, 2);

  const stats = computeErrorStatistics(judge.hitErrorsMs);
  assert.equal(stats.count, 2);
  assert.ok(stats.unstableRate !== null && stats.unstableRate >= 0);
});

test('PunchInEditor replaces interval and converts short truncated holds to Tap', () => {
  const chart: Chart = {
    schema_version: 1,
    time_unit: 'seconds',
    track: makeTrack(12),
    lanes: 2,
    keys: ['f', 'j'],
    notes: [
      { time: 1.0, lane: 0, duration: 1.5, type: 'Hold' }, // crosses 2.0 boundary
      { time: 2.5, lane: 0, duration: 0, type: 'Tap' },
      { time: 5.0, lane: 1, duration: 0, type: 'Tap' },
    ],
    metadata: {},
  };
  const editor = new PunchInEditor(chart);
  editor.replace(2.0, 3.0, [{ time: 2.2, lane: 0, duration: 0, type: 'Tap' }]);
  assert.equal(editor.changed, true);
  // First note was truncated from 1.0..2.5 to 1.0..2.0 (1.0s > 0.15s) -> still Hold
  assert.equal(editor.chart.notes[0].type, 'Hold');
  assert.ok(Math.abs(editor.chart.notes[0].duration - 1.0) < 1e-6);

  // Now punch starting at 1.1s -> prefix 0.1s <= 0.15s -> becomes Tap instead of getting dropped!
  editor.replace(1.1, 1.8, []);
  assert.equal(editor.chart.notes[0].type, 'Tap');
  assert.equal(editor.chart.notes[0].duration, 0);
});

test('Calibration TapCollector and MAD robustSummary reject outliers accurately', () => {
  const collector = new TapCollector(120, 2.0);
  // 16 taps ~ +12ms late, plus 1 duplicate and 1 far tap
  for (let b = 0; b < 16; b++) {
    const res = collector.add(2.0 + b * 0.5 + 0.012);
    assert.equal(res.accepted, true);
  }
  assert.equal(collector.complete, true);
  assert.equal(collector.add(2.005).accepted, false); // duplicate beat
  assert.equal(collector.rejected, 1);

  const audioWithOutlier = [...collector.errorsMs.slice(0, 15), 140]; // 1 outlier
  const visualTaps = new Array<number>(16).fill(28.0);
  const est = estimateOffsets(audioWithOutlier, visualTaps);
  assert.ok(Math.abs(est.audioOffsetMs - 12.0) < 0.05);
  assert.ok(Math.abs(est.visualOffsetMs - 16.0) < 0.05);

  const s = robustSummary(audioWithOutlier);
  assert.equal(s.inliers, 15);

  assert.ok(Math.abs(toInputTime(10.0, { audioOffsetMs: 20 }) - 9.98) < 1e-9);
  assert.ok(Math.abs(toDisplayTime(10.0, { visualOffsetMs: 15 }) - 10.015) < 1e-9);
});

test('LiveRecorder records Tap/Hold and rewinds cleanly without phantom keys', () => {
  const rec = new LiveRecorder(['f', 'j'], 10.0, 0.15);
  assert.equal(rec.keyDown(0, 1.0), true);
  const tap = rec.keyUp(0, 1.08);
  assert.equal(tap?.type, 'Tap');

  assert.equal(rec.keyDown(1, 2.0), true);
  const hold = rec.keyUp(1, 2.6);
  assert.equal(hold?.type, 'Hold');

  // Rewind to 2.1s: cuts the 2.0..2.6 Hold down to 0.1s <= 0.15s -> Tap!
  rec.rewindTo(2.1);
  assert.equal(rec.rewindCount, 1);
  assert.equal(rec.notes.length, 2);
  assert.equal(rec.notes[1].type, 'Tap');
});

test('DSP onset analyzer, Beat-Snap, and auto-chart generator work deterministically on PCM', () => {
  const sampleRate = 24000;
  const duration = 6.0;
  const mono = new Float32Array(sampleRate * duration);
  // Synthesize crisp clicks at 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5s (120 BPM)
  for (let b = 0; b < 8; b++) {
    const start = Math.round((1.0 + b * 0.5) * sampleRate);
    for (let i = 0; i < 600 && start + i < mono.length; i++) {
      mono[start + i] = Math.sin((2 * Math.PI * 1000 * i) / sampleRate) * Math.exp(-i / 120);
    }
  }
  const track = makeTrack(duration);
  const radar = buildRhythmRadar(mono, sampleRate, 0.02);
  const grid = analyzePcmOnsets(mono, sampleRate, track.id, duration);
  assert.ok(grid.onsets.length >= 6);

  // Create a slightly off-beat chart and snap it
  const offChart: Chart = {
    schema_version: 1,
    time_unit: 'seconds',
    track,
    lanes: 2,
    keys: ['f', 'j'],
    notes: [
      { time: 1.015, lane: 0, duration: 0, type: 'Tap' },
      { time: 1.488, lane: 1, duration: 0, type: 'Tap' },
    ],
    metadata: {},
  };
  const snapped = snapChart(offChart, grid, 25);
  assert.ok(snapped.changes.length >= 1);
  assert.ok(Math.abs(snapped.chart.notes[0].time - 1.0) <= 0.025);

  const generated = autoGenerateChartFromOnsets(track, grid, radar, ['d', 'f', 'j', 'k'], 0.7);
  assert.equal(generated.lanes, 4);
  assert.ok(generated.notes.length >= 4);
  validateChart(generated);
});

test('eventToKeyName resolves physical keys accurately even under Russian OS layout', () => {
  assert.equal(eventToKeyName({ key: 'в', code: 'KeyD' }), 'd');
  assert.equal(eventToKeyName({ key: 'а', code: 'KeyF' }), 'f');
  assert.equal(eventToKeyName({ key: 'о', code: 'KeyJ' }), 'j');
  assert.equal(eventToKeyName({ key: 'л', code: 'KeyK' }), 'k');
  assert.equal(eventToKeyName({ key: 'з', code: 'KeyP' }), 'p');
  assert.equal(eventToKeyName({ key: ' ', code: 'Space' }), 'space');
  assert.equal(eventToKeyName({ key: 'd' }), 'd');
});

test('Judge in any_key dual-instrument mode matches any key chronologically and supports simultaneous Hold + Tap', () => {
  const chart: Chart = {
    schema_version: 1,
    time_unit: 'seconds',
    track: makeTrack(12),
    lanes: 4,
    keys: ['d', 'f', 'j', 'k'],
    notes: [
      { time: 1.0, lane: 0, duration: 0, type: 'Tap' }, // percussion
      { time: 1.25, lane: 3, duration: 0, type: 'Tap' }, // melody
      { time: 2.0, lane: 1, duration: 0.8, type: 'Hold' }, // melody hold (2.0..2.8)
      { time: 2.4, lane: 2, duration: 0, type: 'Tap' }, // percussion tap during hold
    ],
    metadata: {},
  };

  assert.equal(getNoteInstrument(0), 'percussion');
  assert.equal(getNoteInstrument(1), 'melody');
  assert.equal(getNoteInstrument(2), 'percussion');
  assert.equal(getNoteInstrument(3), 'melody');

  const judge = new Judge(chart, 'any_key');
  // Press completely unrelated keys ('space' and 'z') in rhythm
  const r1 = judge.keyDown('space', 1.005);
  assert.equal(r1.label, 'Perfect');
  assert.equal(r1.noteIndex, 0);

  const r2 = judge.keyDown('z', 1.255);
  assert.equal(r2.label, 'Perfect');
  assert.equal(r2.noteIndex, 1);

  // Hold melody note with 'a' while tapping percussion with 'ptr-1'
  const hStart = judge.keyDown('a', 2.01);
  assert.equal(hStart.label, 'Perfect');
  assert.equal(hStart.noteIndex, 2);

  const rTap = judge.keyDown('ptr-1', 2.41);
  assert.equal(rTap.label, 'Perfect');
  assert.equal(rTap.noteIndex, 3);

  const hEnd = judge.keyUp('a', 2.805);
  assert.equal(hEnd?.label, 'Perfect');
  assert.equal(judge.combo, 4);
  assert.equal(judge.counts.Perfect, 4);
});

test('3D track spline generates non-linear winding curves, orthonormal frames, and dual streams', () => {
  const table = buildTrackSplineTable(40, 'tempura-demo');
  const frame: TrackFrame = {
    position: new THREE.Vector3(),
    tangent: new THREE.Vector3(),
    right: new THREE.Vector3(),
    up: new THREE.Vector3(),
    bankRad: 0,
  };

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let maxAbsBank = 0;

  for (let t = 0; t <= 30; t += 0.5) {
    sampleTrackFrame(table, t, frame);
    assert.ok(Number.isFinite(frame.position.x) && Number.isFinite(frame.position.y) && Number.isFinite(frame.position.z));
    // Orthonormal unit basis check
    assert.ok(Math.abs(frame.tangent.length() - 1) < 1e-4);
    assert.ok(Math.abs(frame.right.length() - 1) < 1e-4);
    assert.ok(Math.abs(frame.up.length() - 1) < 1e-4);
    assert.ok(Math.abs(frame.tangent.dot(frame.right)) < 1e-3);
    assert.ok(Math.abs(frame.tangent.dot(frame.up)) < 1e-3);
    assert.ok(Math.abs(frame.right.dot(frame.up)) < 1e-3);

    minX = Math.min(minX, frame.position.x);
    maxX = Math.max(maxX, frame.position.x);
    minY = Math.min(minY, frame.position.y);
    maxY = Math.max(maxY, frame.position.y);
    maxAbsBank = Math.max(maxAbsBank, Math.abs(frame.bankRad));
  }

  // Non-linear winding curves & elevation shifts
  assert.ok(maxX - minX > 15, `Expected wide horizontal S-curves, got span ${maxX - minX}`);
  assert.ok(maxY - minY > 5, `Expected vertical hills/drops, got span ${maxY - minY}`);
  assert.ok(maxAbsBank > 0.02, `Expected banking on curves, got ${maxAbsBank}`);

  // Dual-instrument stream separation in any_key mode (percussion < 0, melody > 0)
  assert.ok(laneToRibbonOffset(0, 4, true) < 0);
  assert.ok(laneToRibbonOffset(1, 4, true) > 0);
});

test('Cyberpunk character rig instantiates grounded articulated hierarchy and tracks disposable assets', () => {
  const dummyTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];

  const rig = buildRunnerRig(dummyTex as unknown as THREE.CanvasTexture, geos, mats);
  assert.ok(rig.root.children.length >= 2);
  assert.ok(rig.pelvis.children.length >= 6);
  assert.ok(rig.bodyTilt.children.length >= 14);
  assert.ok(rig.leftElbow.children.length >= 3);
  assert.ok(rig.rightElbow.children.length >= 4);
  assert.ok(rig.leftKnee.children.length >= 9);
  assert.ok(rig.rightKnee.children.length >= 9);
  assert.equal(rig.scarfSegs.length, 2);
  assert.ok(geos.length >= 25);
  assert.ok(mats.length >= 12);

  // Verify standing boot soles touch y = 0 cleanly (not sunken underground or floating)
  rig.root.updateMatrixWorld(true);
  const leftFootBox = new THREE.Box3().setFromObject(rig.leftKnee);
  const rightFootBox = new THREE.Box3().setFromObject(rig.rightKnee);
  assert.ok(Math.abs(leftFootBox.min.y) < 0.02, `Expected left boot min.y ~ 0, got ${leftFootBox.min.y}`);
  assert.ok(Math.abs(rightFootBox.min.y) < 0.02, `Expected right boot min.y ~ 0, got ${rightFootBox.min.y}`);

  // Clean up
  for (const g of geos) g.dispose();
  for (const m of mats) m.dispose();
  dummyTex.dispose();
});

test('GameConfig defaults support both 3d and classic_2d visual modes', () => {
  assert.equal(DEFAULT_CONFIG.visualMode, '3d');
  assert.equal(DEFAULT_CONFIG.inputMode, 'any_key');
  const loaded = loadConfig();
  assert.ok(loaded.visualMode === '3d' || loaded.visualMode === 'classic_2d');
});
