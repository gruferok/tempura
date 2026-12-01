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
import {
  DEFAULT_CONFIG,
  deleteChartRecord,
  duplicateChartRecord,
  exportLibraryBackupJson,
  importLibraryBackupJson,
  loadActiveRhythmModel,
  loadActiveVocalModel,
  loadConfig,
  loadSavedCharts,
  loadSavedKaraokeCharts,
  renameChartRecord,
  saveActiveRhythmModel,
  saveActiveVocalModel,
  saveChartRecord,
  saveKaraokeChartRecord,
} from './storage';
import { WebAudioTransport } from './audioEngine';
import { deleteAudioBlob, listStoredAudioMeta, loadAudioBlob } from './audioStore';
import { averageCharts } from './chartConsensus';
import {
  addKaraokeNote,
  addRhythmNote,
  createEditorHistory,
  deleteKaraokeNote,
  deleteRhythmNote,
  pushEditorHistory,
  redoEditorHistory,
  snapTimeToBeatGrid,
  undoEditorHistory,
  updateKaraokeNote,
  updateRhythmNote,
} from './chartEditor';
import { computeChartDifficulty, getHoldTrickTier } from './difficulty';
import {
  generateChartFromNeuralModel,
  predictWithNeuralModel,
  resetNeuralModel,
  trainNeuralModelEpochs,
  trainNeuralModelMultiTrack,
} from './mlTrainer';
import { classifyPerfTier, createPerfSampleState, recordPerfSample } from './perfMetrics';
import {
  decodeAiffPcm,
  decodeWavPcm,
  detectAudioFormatLabel,
  isSupportedAudioFile,
} from './audioFormats';
import { getFullscreenElement, isFullscreenSupported, toggleFullscreen } from './fullscreen';
import {
  autoGenerateKaraokeChart,
  buildVocalRadar,
  centsBetween,
  detectPitchYIN,
  midiToHz,
  snapKaraokeChart,
  validateKaraokeChart,
} from './karaokePitch';
import { KaraokeJudge } from './karaokeJudge';
import { KaraokeRecorder } from './karaokeRecorder';
import { averageKaraokeCharts } from './karaokeConsensus';
import {
  generateKaraokeChartFromNeuralModel,
  resetVocalNeuralModel,
  trainVocalNeuralEpochs,
  trainVocalNeuralMultiTrack,
} from './karaokeNeural';
import { extractVocalRadarOffThread } from './vocalWorkerClient';
import type { Chart, KaraokeChart, TrackSpec } from './types';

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
  assert.ok(rig.leftKnee.children.length >= 7);
  assert.ok(rig.rightKnee.children.length >= 7);
  assert.equal(rig.scarfSegs.length, 2);
  assert.equal(rig.hairSegs.length, 2);
  assert.ok(rig.leapWings.children.length >= 3);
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

test('getHoldTrickTier and computeChartDifficulty compute accurate trick tiers and Star Rating', () => {
  assert.equal(getHoldTrickTier(0), 'none');
  assert.equal(getHoldTrickTier(0.32), 'slide');
  assert.equal(getHoldTrickTier(0.65), 'spin');
  assert.equal(getHoldTrickTier(1.15), 'leap_of_faith');

  const track = makeTrack(48);
  const easyChart = generateDemoChart(track, 1);
  const hardChart = generateDemoChart(track, 8);
  const easyDiff = computeChartDifficulty(easyChart);
  const hardDiff = computeChartDifficulty(hardChart);

  assert.ok(easyDiff.stars >= 0.4 && hardDiff.stars <= 8.9);
  assert.ok(hardDiff.stars > easyDiff.stars, `Expected 8K stars (${hardDiff.stars}) > 1K stars (${easyDiff.stars})`);
  assert.ok(hardDiff.longestHoldSec >= 0.95, `Expected 8K demo chart to include Leap-of-Faith Hold >= 0.95s, got ${hardDiff.longestHoldSec}`);
});

test('Judge.getActiveHoldTrick reports active Hold tier and clamped progress', () => {
  const chart: Chart = {
    schema_version: 1,
    time_unit: 'seconds',
    track: makeTrack(10),
    lanes: 4,
    keys: ['d', 'f', 'j', 'k'],
    notes: [{ time: 2.0, lane: 1, duration: 1.2, type: 'Hold' }],
    metadata: {},
  };
  const judge = new Judge(chart, 'strict_lanes');
  assert.equal(judge.getActiveHoldTrick(2.2), null);
  judge.keyDown(1, 2.01);
  const active = judge.getActiveHoldTrick(2.6);
  assert.ok(active !== null);
  assert.equal(active.tier, 'leap_of_faith');
  assert.ok(Math.abs(active.progress - 0.5) < 0.02);
  judge.keyUp(1, 3.2);
  assert.equal(judge.getActiveHoldTrick(3.3), null);
});

test('averageCharts merges multiple charts by quorum, averages timing/Hold durations, and validates', () => {
  const track = makeTrack(16);
  const c1: Chart = {
    schema_version: 1,
    time_unit: 'seconds',
    track,
    lanes: 4,
    keys: ['d', 'f', 'j', 'k'],
    notes: [
      { time: 1.0, lane: 0, duration: 0, type: 'Tap' },
      { time: 2.0, lane: 1, duration: 1.0, type: 'Hold' },
      { time: 4.0, lane: 2, duration: 0, type: 'Tap' },
    ],
    metadata: {},
  };
  const c2: Chart = {
    schema_version: 1,
    time_unit: 'seconds',
    track,
    lanes: 4,
    keys: ['d', 'f', 'j', 'k'],
    notes: [
      { time: 1.02, lane: 0, duration: 0, type: 'Tap' },
      { time: 2.03, lane: 1, duration: 1.2, type: 'Hold' },
      { time: 6.0, lane: 3, duration: 0, type: 'Tap' }, // singleton, only in c2
    ],
    metadata: {},
  };
  const c3: Chart = {
    schema_version: 1,
    time_unit: 'seconds',
    track,
    lanes: 4,
    keys: ['d', 'f', 'j', 'k'],
    notes: [
      { time: 0.98, lane: 0, duration: 0, type: 'Tap' },
      { time: 1.97, lane: 1, duration: 1.1, type: 'Hold' },
    ],
    metadata: {},
  };

  const res = averageCharts([c1, c2, c3], { mergeWindowMs: 60, minAgreement: 2 });
  assert.equal(res.inputCount, 3);
  assert.equal(res.keptNotes, 2); // t~1.0 and t~2.0 meet 2/3 quorum; singletons dropped
  assert.ok(Math.abs(res.chart.notes[0].time - 1.0) < 0.01);
  assert.equal(res.chart.notes[1].type, 'Hold');
  assert.ok(Math.abs(res.chart.notes[1].duration - 1.1) < 0.01);
  validateChart(res.chart);
});

test('mlTrainer decreases training loss over epochs and outputs bounded probabilities & valid Chart', () => {
  const sampleRate = 24000;
  const duration = 6.0;
  const mono = new Float32Array(sampleRate * duration);
  for (let b = 0; b < 8; b++) {
    const start = Math.round((1.0 + b * 0.5) * sampleRate);
    for (let i = 0; i < 600 && start + i < mono.length; i++) {
      mono[start + i] = Math.sin((2 * Math.PI * 950 * i) / sampleRate) * Math.exp(-i / 110);
    }
  }
  const track = makeTrack(duration);
  const radar = buildRhythmRadar(mono, sampleRate, 0.02);
  const refChart = generateDemoChart(track, 4);

  const initial = resetNeuralModel();
  const trained = trainNeuralModelEpochs(initial, track, radar, [refChart], 8, 0.2);
  assert.equal(trained.history.length, 8);
  assert.ok(
    trained.history[7].trainLoss < trained.history[0].trainLoss,
    `Expected trainLoss to drop: ${trained.history[0].trainLoss} -> ${trained.history[7].trainLoss}`
  );

  const pred = predictWithNeuralModel(trained, radar, track.bpm);
  for (let i = 0; i < pred.onsetProb.length; i++) {
    assert.ok(pred.onsetProb[i] >= 0 && pred.onsetProb[i] <= 1);
    assert.ok(pred.holdProb[i] >= 0 && pred.holdProb[i] <= 1);
  }

  const generated = generateChartFromNeuralModel(trained, track, radar, 4, 0.35);
  validateChart(generated);
});

test('WebAudioTransport clamps volume and tracks muted effective gain cleanly', () => {
  const t = new WebAudioTransport(null, 10, 0.75, false);
  assert.equal(t.getVolume(), 0.75);
  assert.equal(t.getEffectiveGain(), 0.75);
  t.setVolume(1.5, false);
  assert.equal(t.getVolume(), 1);
  t.setVolume(0.4, true);
  assert.equal(t.isMuted(), true);
  assert.equal(t.getEffectiveGain(), 0);
  t.setVolume(-0.2, false);
  assert.equal(t.getVolume(), 0);
  t.dispose();
});

test('perfMetrics sampler tracks FPS, frame latency (ms), UI refresh throttling, and tier classification', () => {
  const perf = createPerfSampleState();
  assert.equal(perf.fps, 60);
  assert.equal(perf.tier, 'good');

  // First sample immediately emits UI update at 60 fps / 2.2 ms
  assert.equal(recordPerfSample(perf, 100, 16.67, 2.2, 240), true);
  assert.equal(perf.fps, 60);
  assert.equal(perf.latencyMs, 2.2);
  assert.equal(perf.tier, 'good');

  // Sample inside 240ms throttle window updates EMA without triggering UI flush
  assert.equal(recordPerfSample(perf, 180, 16.67, 2.4, 240), false);

  // Sustained slow frames move tier cleanly to warn / bad
  for (let i = 1; i <= 12; i++) {
    recordPerfSample(perf, 200 + i * 250, 45, 38, 240);
  }
  assert.ok(perf.fps < 30, `Expected FPS < 30 after slow frames, got ${perf.fps}`);
  assert.equal(perf.tier, 'bad');
  assert.equal(classifyPerfTier(45, 18), 'warn');
});

test('audioFormats recognizes multi-format music files and decodes fallback WAV/AIFF PCM', () => {
  for (const name of [
    'track.mp3',
    'lossless.flac',
    'loop.ogg',
    'voice.opus',
    'itunes.m4a',
    'stream.aac',
    'clip.webm',
    'studio.aiff',
    'master.wav',
  ]) {
    assert.equal(isSupportedAudioFile(name), true, `Expected ${name} to be supported`);
  }
  assert.equal(isSupportedAudioFile('chart.json', 'application/json'), false);
  assert.equal(detectAudioFormatLabel('song.flac'), 'FLAC');
  assert.equal(detectAudioFormatLabel('song.opus'), 'Opus');
  assert.equal(detectAudioFormatLabel('song.m4a'), 'M4A / AAC');
  assert.equal(detectAudioFormatLabel('song.aif'), 'AIFF');

  // Synthesize minimal 16-bit mono WAV (48000 Hz, 2 samples: +16384, -16384)
  const wavBuf = new ArrayBuffer(44 + 4);
  const wavView = new DataView(wavBuf);
  const writeAscii = (v: DataView, off: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
  };
  writeAscii(wavView, 0, 'RIFF');
  wavView.setUint32(4, 36 + 4, true);
  writeAscii(wavView, 8, 'WAVE');
  writeAscii(wavView, 12, 'fmt ');
  wavView.setUint32(16, 16, true);
  wavView.setUint16(20, 1, true);
  wavView.setUint16(22, 1, true);
  wavView.setUint32(24, 48000, true);
  wavView.setUint32(28, 96000, true);
  wavView.setUint16(32, 2, true);
  wavView.setUint16(34, 16, true);
  writeAscii(wavView, 36, 'data');
  wavView.setUint32(40, 4, true);
  wavView.setInt16(44, 16384, true);
  wavView.setInt16(46, -16384, true);

  const decodedWav = decodeWavPcm(wavBuf);
  assert.ok(decodedWav !== null);
  assert.equal(decodedWav.sampleRate, 48000);
  assert.equal(decodedWav.channels.length, 1);
  assert.ok(Math.abs(decodedWav.channels[0][0] - 0.5) < 1e-3);
  assert.ok(Math.abs(decodedWav.channels[0][1] + 0.5) < 1e-3);

  // Synthesize minimal 16-bit mono AIFF (48000 Hz = 0x400E 0xBB800000 0x00000000 in 80-bit extended)
  const aiffBuf = new ArrayBuffer(12 + 26 + 16 + 4);
  const aiffView = new DataView(aiffBuf);
  writeAscii(aiffView, 0, 'FORM');
  aiffView.setUint32(4, aiffBuf.byteLength - 8, false);
  writeAscii(aiffView, 8, 'AIFF');
  writeAscii(aiffView, 12, 'COMM');
  aiffView.setUint32(16, 18, false);
  aiffView.setInt16(20, 1, false);
  aiffView.setUint32(22, 2, false);
  aiffView.setInt16(26, 16, false);
  aiffView.setUint16(28, 0x400e, false);
  aiffView.setUint32(30, 0xbb800000, false);
  aiffView.setUint32(34, 0, false);
  writeAscii(aiffView, 38, 'SSND');
  aiffView.setUint32(42, 12, false);
  aiffView.setUint32(46, 0, false);
  aiffView.setUint32(50, 0, false);
  aiffView.setInt16(54, 16384, false);
  aiffView.setInt16(56, -16384, false);

  const decodedAiff = decodeAiffPcm(aiffBuf);
  assert.ok(decodedAiff !== null);
  assert.equal(decodedAiff.sampleRate, 48000);
  assert.equal(decodedAiff.channels.length, 1);
  assert.ok(Math.abs(decodedAiff.channels[0][0] - 0.5) < 1e-3);
  assert.ok(Math.abs(decodedAiff.channels[0][1] + 0.5) < 1e-3);
});

test('LiveRecorder supports multi-pass per-button recording, lane-scoped rewind/undo/clear, and preloaded charts', () => {
  const track = makeTrack(20);
  const rec = new LiveRecorder(['f', 'j'], 20, 0.15);

  // Pass 1: record button 1 (lane 0)
  assert.equal(rec.keyDown(0, 1.0), true);
  rec.keyUp(0, 1.05); // Tap
  assert.equal(rec.keyDown(0, 8.0), true);
  rec.keyUp(0, 9.2); // Hold

  // Pass 2: record button 2 (lane 1)
  assert.equal(rec.keyDown(1, 2.0), true);
  rec.keyUp(1, 2.06);
  assert.equal(rec.keyDown(1, 7.5), true);
  rec.keyUp(1, 7.55);
  assert.equal(rec.keyDown(1, 10.0), true);
  rec.keyUp(1, 10.04);

  assert.deepEqual(rec.countByLane(), [2, 3]);

  // Undo on lane 1 only removes lane 1's 10.0s note, leaving lane 0 untouched
  const undone = rec.undoLast(1);
  assert.equal(undone?.lane, 1);
  assert.deepEqual(rec.countByLane(), [2, 2]);

  // Rewind to 6.0s scoped to lane 1 drops lane 1's 7.5s note, preserves lane 0's 8.0s Hold!
  rec.rewindTo(6.0, 1);
  assert.deepEqual(rec.countByLane(), [2, 1]);
  assert.ok(rec.notes.some((n) => n.lane === 0 && n.time === 8.0 && n.type === 'Hold'));

  // Clear lane 1 wipes only lane 1
  const cleared = rec.clearLane(1);
  assert.equal(cleared, 1);
  assert.deepEqual(rec.countByLane(), [2, 0]);

  // Re-open saved chart into a new LiveRecorder session and append button 2 pass
  const savedChart = rec.toChart(track);
  const pass2 = new LiveRecorder(savedChart.keys, track.duration, 0.15, savedChart.notes);
  assert.deepEqual(pass2.countByLane(), [2, 0]);
  pass2.keyDown(1, 3.0);
  pass2.keyUp(1, 3.5);
  assert.deepEqual(pass2.countByLane(), [2, 1]);
  const finalChart = pass2.toChart(track);
  validateChart(finalChart);
  assert.equal(finalChart.notes.length, 3);
});

test('fullscreen helpers handle enter/exit transitions and blocked iframe permissions gracefully', async () => {
  // Undefined document safely reports unsupported without throwing
  assert.equal(isFullscreenSupported(undefined), false);
  assert.equal(getFullscreenElement(undefined), null);
  const noDocRes = await toggleFullscreen(null, undefined);
  assert.equal(noDocRes.ok, false);

  // Simulated browser document supporting enter & exit
  let fsEl: Element | null = null;
  const mockRoot = {
    requestFullscreen: async () => {
      fsEl = mockRoot as unknown as Element;
    },
  } as unknown as HTMLElement;

  const mockDoc = {
    fullscreenEnabled: true,
    get fullscreenElement() {
      return fsEl;
    },
    documentElement: mockRoot,
    exitFullscreen: async () => {
      fsEl = null;
    },
  } as unknown as Document;

  assert.equal(isFullscreenSupported(mockDoc), true);
  const enterRes = await toggleFullscreen(mockRoot, mockDoc);
  assert.deepEqual(enterRes, { ok: true, active: true });
  assert.equal(getFullscreenElement(mockDoc), mockRoot);

  const exitRes = await toggleFullscreen(mockRoot, mockDoc);
  assert.deepEqual(exitRes, { ok: true, active: false });
  assert.equal(getFullscreenElement(mockDoc), null);

  // Blocked iframe / rejected requestFullscreen returns ok: false with friendly reason
  const blockedRoot = {
    requestFullscreen: async () => {
      throw new Error('Permissions-Policy violation');
    },
  } as unknown as HTMLElement;
  const blockedDoc = {
    fullscreenEnabled: true,
    fullscreenElement: null,
    documentElement: blockedRoot,
  } as unknown as Document;
  const blockedRes = await toggleFullscreen(blockedRoot, blockedDoc);
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.active, false);
  assert.ok(blockedRes.reason && blockedRes.reason.length > 0);
});

test('karaokePitch YIN detects vocal pitch contour, builds VocalRadar, auto-generates and Beat-Snaps KaraokeChart', () => {
  const sampleRate = 24000;
  const duration = 5.0;
  const mono = new Float32Array(sampleRate * duration);

  // Sing A4 (440 Hz) from 1.0s to 2.2s, and C5 (523.25 Hz) from 2.6s to 3.8s
  for (let i = Math.round(1.0 * sampleRate); i < Math.round(2.2 * sampleRate); i++) {
    mono[i] = 0.65 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
  }
  for (let i = Math.round(2.6 * sampleRate); i < Math.round(3.8 * sampleRate); i++) {
    mono[i] = 0.65 * Math.sin((2 * Math.PI * 523.25 * i) / sampleRate);
  }

  // Single frame YIN test at 1.4s -> 440 Hz (MIDI 69)
  const frame = mono.subarray(Math.round(1.4 * sampleRate), Math.round(1.4 * sampleRate) + 1024);
  const est = detectPitchYIN(frame, sampleRate);
  assert.ok(Math.abs(est.hz - 440) < 4, `Expected ~440 Hz, got ${est.hz}`);
  assert.ok(Math.abs(est.midi - 69) < 0.2);
  assert.ok(Math.abs(centsBetween(220, 69, true)) < 5); // Octave-free A3 -> A4 ~ 0 cents
  assert.ok(Math.abs(centsBetween(220, 69, false) + 1200) < 5); // Strict octave = -1200 cents

  const track = makeTrack(duration);
  const radar = buildVocalRadar(mono, sampleRate, 0.02);
  const chart = autoGenerateKaraokeChart(track, radar, 0.7, ['Свет', 'Звук']);
  validateKaraokeChart(chart);
  assert.ok(chart.notes.length >= 2);

  const grid = analyzePcmOnsets(mono, sampleRate, track.id, duration);
  const snapped = snapKaraokeChart(chart, grid, 35);
  validateKaraokeChart(snapped.chart);
});

test('KaraokeJudge scores octave-free singing, Golden 2x multiplier, transpose, and builds Karaoke summary', () => {
  const chart: KaraokeChart = {
    schema_version: 1,
    kind: 'karaoke',
    time_unit: 'seconds',
    track: makeTrack(6),
    notes: [
      { time: 1.0, duration: 1.0, midi: 69, lyric: 'А', isGolden: false },
      { time: 2.5, duration: 1.0, midi: 72, lyric: 'О', isGolden: true },
    ],
    metadata: { octave_free: true },
  };

  const judge = new KaraokeJudge(chart, true, 0);
  // Sing phrase 1 an octave lower (220 Hz = A3 for A4 target) in 50ms steps -> Perfect
  for (let t = 1.0; t <= 2.02; t += 0.05) {
    judge.updateFrame(t, 220, 0.92, 0.05);
  }
  judge.updateFrame(2.1, 0, 0, 0.05); // finalize phrase 1
  assert.equal(judge.counts.Perfect, 1);
  assert.equal(judge.combo, 1);

  // Transpose +2 semitones for phrase 2 (target C5=72 becomes D5=74) and sing D5 accurately
  judge.transposeSemitones = 2;
  const d5Hz = midiToHz(74);
  for (let t = 2.5; t <= 3.52; t += 0.05) {
    judge.updateFrame(t, d5Hz, 0.95, 0.05);
  }
  const summary = judge.buildSummary('Test Karaoke', 0);
  assert.equal(summary.mode, 'karaoke');
  assert.equal(summary.counts.Perfect, 2);
  assert.equal(summary.letterGrade, 'S+');
  assert.ok(summary.score > 2000);
});

test('KaraokeRecorder records mic/manual vocal takes with rewind & averageKaraokeCharts consensus quorum', () => {
  const track = makeTrack(12);
  const rec1 = new KaraokeRecorder(12);
  // Simulate steady voiced mic take at MIDI 64 (E4)
  for (let t = 1.0; t <= 1.8; t += 0.05) {
    rec1.feedVoiceFrame(t, 64, 0.9);
  }
  rec1.feedVoiceFrame(2.0, 0, 0); // gap commits phrase 1
  rec1.manualNoteDown(3.0, 67, true);
  rec1.manualNoteUp(3.9);
  assert.equal(rec1.notes.length, 2);

  // Rewind to 2.5s drops phrase 2 cleanly
  rec1.rewindTo(2.5);
  assert.equal(rec1.notes.length, 1);

  const c1 = rec1.toChart(track);
  const c2: KaraokeChart = {
    schema_version: 1,
    kind: 'karaoke',
    time_unit: 'seconds',
    track,
    notes: [
      { time: 1.03, duration: 0.92, midi: 65, lyric: 'Свет', isGolden: true },
      { time: 6.0, duration: 0.6, midi: 71, lyric: 'Лишний', isGolden: false },
    ],
    metadata: {},
  };
  const c3: KaraokeChart = {
    schema_version: 1,
    kind: 'karaoke',
    time_unit: 'seconds',
    track,
    notes: [{ time: 0.98, duration: 0.9, midi: 64, lyric: 'Свет', isGolden: true }],
    metadata: {},
  };

  const consensus = averageKaraokeCharts([c1, c2, c3], { mergeWindowMs: 120, minAgreement: 2 });
  assert.equal(consensus.keptNotes, 1); // singleton at 6.0s filtered out by quorum 2/3
  assert.equal(consensus.chart.notes[0].midi, 64); // median of [64, 65, 64]
  assert.equal(consensus.chart.notes[0].isGolden, true);
  validateKaraokeChart(consensus.chart);
});

test('VocalPitchCRNN-lite neural trainer reduces loss across epochs and generates valid KaraokeChart', () => {
  const sampleRate = 24000;
  const duration = 5.0;
  const mono = new Float32Array(sampleRate * duration);
  for (let i = Math.round(0.8 * sampleRate); i < Math.round(2.4 * sampleRate); i++) {
    mono[i] = 0.6 * Math.sin((2 * Math.PI * 392 * i) / sampleRate);
  }
  const track = makeTrack(duration);
  const radar = buildVocalRadar(mono, sampleRate, 0.02);
  const ref = autoGenerateKaraokeChart(track, radar, 0.7);

  const init = resetVocalNeuralModel();
  const trained = trainVocalNeuralEpochs(init, track, radar, [ref], 8, 0.24);
  assert.equal(trained.history.length, 8);
  assert.ok(
    trained.history[7].trainLoss < trained.history[0].trainLoss,
    `Expected vocal trainLoss to decrease: ${trained.history[0].trainLoss} -> ${trained.history[7].trainLoss}`
  );

  const generated = generateKaraokeChartFromNeuralModel(trained, track, radar, 0.42);
  validateKaraokeChart(generated);
});

test('WebAudioTransport tracks playbackRate, vocalCut state, and seek clamping accurately', () => {
  const t = new WebAudioTransport(null, 20, 0.65, false, 0.75, true);
  assert.equal(t.getPlaybackRate(), 0.75);
  assert.equal(t.isVocalCut(), true);

  t.setPlaybackRate(1.25);
  assert.equal(t.getPlaybackRate(), 1.25);
  t.setPlaybackRate(4.0);
  assert.equal(t.getPlaybackRate(), 1.5);
  t.setVocalCut(false);
  assert.equal(t.isVocalCut(), false);

  assert.equal(t.seek(12.5), 12.5);
  assert.equal(t.snapshot().songTime, 12.5);
  assert.equal(t.seek(99), 20);
  t.dispose();
});

test('chartEditor supports Rhythm & Karaoke editing, overlap repair, beat snap, and undo/redo', () => {
  const track = makeTrack(12);
  const baseChart: Chart = {
    schema_version: 1,
    time_unit: 'seconds',
    track,
    lanes: 4,
    keys: ['d', 'f', 'j', 'k'],
    notes: [
      { time: 1.0, lane: 0, duration: 0, type: 'Tap' },
      { time: 2.0, lane: 0, duration: 0, type: 'Tap' },
    ],
    metadata: {},
  };

  assert.equal(snapTimeToBeatGrid(2.49, 120, 2.0, 4, 12), 2.5);

  let hist = createEditorHistory(baseChart);
  const added = addRhythmNote(hist.present, 3.0, 1, 0.5);
  assert.equal(added.chart.notes.length, 3);
  assert.equal(added.chart.notes[added.index].type, 'Hold');
  hist = pushEditorHistory(hist, added.chart);

  // Extending note 0 into note 1 trims note 0 so it never overlaps on lane 0
  const resized = updateRhythmNote(hist.present, 0, { type: 'Hold', duration: 1.4 });
  assert.ok(resized.chart.notes[0].duration < 1.0);
  hist = pushEditorHistory(hist, resized.chart);

  const deleted = deleteRhythmNote(hist.present, 2);
  assert.equal(deleted.notes.length, 2);
  hist = pushEditorHistory(hist, deleted);

  hist = undoEditorHistory(hist);
  assert.equal(hist.present.notes.length, 3);
  hist = redoEditorHistory(hist);
  assert.equal(hist.present.notes.length, 2);

  // Karaoke piano-roll edits
  const kChart: KaraokeChart = {
    schema_version: 1,
    kind: 'karaoke',
    time_unit: 'seconds',
    track,
    notes: [{ time: 1.0, duration: 0.6, midi: 60, lyric: 'Свет', isGolden: false }],
    metadata: {},
  };
  const kAdd = addKaraokeNote(kChart, 2.2, 64, 0.8, 'Ночь', true);
  assert.equal(kAdd.chart.notes.length, 2);
  const kUpd = updateKaraokeNote(kAdd.chart, 0, { midi: 67, isGolden: true, lyric: 'Луч' });
  assert.equal(kUpd.chart.notes[0].midi, 67);
  assert.equal(kUpd.chart.notes[0].isGolden, true);
  assert.equal(kUpd.chart.notes[0].lyric, 'Луч');
  const kDel = deleteKaraokeNote(kUpd.chart, 1);
  assert.equal(kDel.notes.length, 1);
});

test('Judge.seekTo and KaraokeJudge.seekTo reset skipped items without spurious misses', () => {
  const track = makeTrack(10);
  const rChart: Chart = {
    schema_version: 1,
    time_unit: 'seconds',
    track,
    lanes: 2,
    keys: ['f', 'j'],
    notes: [
      { time: 1.0, lane: 0, duration: 0, type: 'Tap' },
      { time: 4.0, lane: 1, duration: 0, type: 'Tap' },
    ],
    metadata: {},
  };
  const rJudge = new Judge(rChart, 'strict_lanes');
  rJudge.seekTo(3.5);
  assert.equal(rJudge.states[0], 'hit');
  assert.equal(rJudge.states[1], 'pending');
  assert.equal(rJudge.keyDown(1, 4.005).label, 'Perfect');

  const kChart: KaraokeChart = {
    schema_version: 1,
    kind: 'karaoke',
    time_unit: 'seconds',
    track,
    notes: [
      { time: 1.0, duration: 0.8, midi: 69, lyric: 'А', isGolden: false },
      { time: 4.0, duration: 0.8, midi: 72, lyric: 'О', isGolden: true },
    ],
    metadata: {},
  };
  const kJudge = new KaraokeJudge(kChart, true, 0);
  kJudge.seekTo(3.8);
  assert.equal(kJudge.phrases[0].finalized, true);
  assert.equal(kJudge.phrases[1].finalized, false);
});

test('Multi-track neural trainers and persistent storage helpers (rename/duplicate/backup) work end-to-end', async () => {
  // Minimal in-memory localStorage mock for Node test runner
  const map = new Map<string, string>();
  const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
  (globalThis as { localStorage: Storage }).localStorage = {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (idx: number) => Array.from(map.keys())[idx] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };

  try {
    const t1 = makeTrack(6);
    const t2 = { ...makeTrack(6), id: 'synthetic-test-2', name: 'track_two', bpm: 128 };
    const sr = 24000;
    const mono = new Float32Array(sr * 6);
    for (let i = sr; i < sr * 4; i += 12000) {
      for (let j = 0; j < 400; j++) mono[i + j] = Math.sin((2 * Math.PI * 440 * j) / sr);
    }
    const rRadar = buildRhythmRadar(mono, sr, 0.02);
    const c1 = generateDemoChart(t1, 4);
    const c2 = generateDemoChart(t2, 2);

    const m = trainNeuralModelMultiTrack(
      resetNeuralModel(),
      [
        { track: t1, radar: rRadar, charts: [c1] },
        { track: t2, radar: rRadar, charts: [c2] },
      ],
      3,
      0.16
    );
    assert.equal(m.history.length, 6);
    assert.equal(m.trainedOnTracks.length, 2);
    saveActiveRhythmModel(m);
    assert.equal(loadActiveRhythmModel()?.history.length, 6);

    const vRadar = await extractVocalRadarOffThread(mono, sr, 0.02);
    const k1 = autoGenerateKaraokeChart(t1, vRadar, 0.6);
    const vm = trainVocalNeuralMultiTrack(
      resetVocalNeuralModel(),
      [
        { track: t1, radar: vRadar, charts: [k1] },
        { track: t2, radar: vRadar, charts: [k1] },
      ],
      2,
      0.2
    );
    assert.equal(vm.history.length, 4);
    saveActiveVocalModel(vm);
    assert.equal(loadActiveVocalModel()?.history.length, 4);

    // Chart CRUD + duplicate + rename + backup roundtrip
    let saved = saveChartRecord('Моя 4K карта', c1);
    assert.equal(saved.length, 1);
    saved = renameChartRecord(saved[0].id, 'Финальная 4K');
    assert.equal(saved[0].name, 'Финальная 4K');
    saved = duplicateChartRecord(saved[0].id);
    assert.equal(saved.length, 2);

    saveKaraokeChartRecord('Вокал #1', k1);
    const backup = exportLibraryBackupJson();

    map.clear();
    assert.equal(loadSavedCharts().length, 0);
    const restored = importLibraryBackupJson(backup);
    assert.equal(restored.addedCharts, 2);
    assert.equal(restored.addedKaraoke, 1);
    assert.equal(loadSavedKaraokeCharts().length, 1);

    saved = deleteChartRecord(restored.charts[0].id);
    assert.equal(saved.length, 1);

    // AudioStore non-browser safe no-ops
    assert.deepEqual(await listStoredAudioMeta(), []);
    assert.equal(await loadAudioBlob('missing'), null);
    assert.equal(await deleteAudioBlob('missing'), false);
  } finally {
    if (prevStorage) {
      (globalThis as { localStorage: Storage }).localStorage = prevStorage;
    } else {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    }
  }
});




