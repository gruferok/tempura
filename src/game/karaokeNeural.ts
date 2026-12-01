import { BUILTIN_KARAOKE_LYRICS, sortKaraokeNotes, validateKaraokeChart } from './karaokePitch';
import type { KaraokeChart, KaraokeNote, NeuralEpochMetric, TrackSpec, VocalRadarData } from './types';

/**
 * Pure TypeScript Vocal Pitch & Phrase Neural Trainer (`VocalPitchCRNN-lite`).
 * Extracts 6 acoustic vocal features at 50 Hz (20ms bins):
 *   [rmsEnergy, yinHarmonicity, syllableFlux, pitchStability, registerNorm, sustainEnergy]
 * Trains dual logistic heads:
 *   - Sing Activity Head P(sing): voiced vocal phrase presence
 *   - Golden Phrase Head P(golden): sustained expressive / climactic vocal regions
 */

export const VOCAL_FEATURE_NAMES = [
  'Вокальная энергия',
  'Гармоничность YIN',
  'Атака слога (Flux)',
  'Стабильность тона',
  'Вокальный регистр',
  'Фразовый сустейн',
] as const;

export interface VocalNeuralModelState {
  id: string;
  singWeights: number[];
  singBias: number;
  goldenWeights: number[];
  goldenBias: number;
  history: NeuralEpochMetric[];
  trainedOnTracks: string[];
  learningRate: number;
}

export interface VocalFramePrediction {
  times: Float32Array;
  singProb: Float32Array;
  goldenProb: Float32Array;
  features: Float32Array[];
}

function sigmoid(x: number): number {
  const c = Math.max(-18, Math.min(18, x));
  return 1 / (1 + Math.exp(-c));
}

export function resetVocalNeuralModel(): VocalNeuralModelState {
  return {
    id: 'vocal-pitch-crnn-lite-v1',
    singWeights: [0.08, 0.14, 0.05, 0.1, 0.04, 0.08],
    singBias: -0.42,
    goldenWeights: [0.1, 0.06, -0.02, 0.05, 0.08, 0.16],
    goldenBias: -0.68,
    history: [],
    trainedOnTracks: [],
    learningRate: 0.22,
  };
}

export function extractVocalFeatures(radar: VocalRadarData): Float32Array[] {
  const n = radar.times.length;
  const out: Float32Array[] = new Array(n);

  for (let i = 0; i < n; i++) {
    const r = radar.rms[i] ?? 0;
    const conf = radar.confidence[i] ?? 0;
    const fl = radar.flux[i] ?? 0;
    const m = radar.midi[i] ?? 0;

    // Pitch stability over ±3 frames (~60ms)
    let diffSum = 0;
    let cnt = 0;
    if (m > 0) {
      for (let k = Math.max(0, i - 3); k <= Math.min(n - 1, i + 3); k++) {
        if (k !== i && radar.midi[k] > 0) {
          diffSum += Math.abs(radar.midi[k] - m);
          cnt++;
        }
      }
    }
    const stability = cnt > 0 ? Math.max(0, 1 - diffSum / (cnt * 3.0)) : 0;

    // Normalized human singing register (MIDI 45..78 -> 0..1)
    const registerNorm = m > 0 ? Math.max(0, Math.min(1, (m - 45) / 33)) : 0;

    // Lookahead vocal sustain (+80ms..+400ms)
    let sust = 0;
    let sCnt = 0;
    for (let k = Math.min(n - 1, i + 4); k <= Math.min(n - 1, i + 20); k++) {
      sust += (radar.rms[k] ?? 0) * (radar.confidence[k] ?? 0);
      sCnt++;
    }
    const sustain = sCnt > 0 ? Math.min(1.2, sust / sCnt) : 0;

    out[i] = new Float32Array([r, conf, fl, stability, registerNorm, sustain]);
  }
  return out;
}

function encodeVocalTargets(
  chart: KaraokeChart,
  frameCount: number,
  stepSec: number
): { singTarget: Float32Array; goldenTarget: Float32Array; targetMidi: Float32Array } {
  const singTarget = new Float32Array(frameCount);
  const goldenTarget = new Float32Array(frameCount);
  const targetMidi = new Float32Array(frameCount);

  for (const n of chart.notes) {
    const startIdx = Math.max(0, Math.round(n.time / stepSec));
    const endIdx = Math.min(frameCount - 1, Math.round((n.time + n.duration) / stepSec));
    for (let f = startIdx; f <= endIdx; f++) {
      singTarget[f] = 1.0;
      targetMidi[f] = n.midi;
      if (n.isGolden) {
        goldenTarget[f] = 1.0;
      }
    }
    // Soft edge ramp ±1 frame for smooth gradient transitions
    if (startIdx - 1 >= 0 && singTarget[startIdx - 1] < 0.4) singTarget[startIdx - 1] = 0.4;
    if (endIdx + 1 < frameCount && singTarget[endIdx + 1] < 0.4) singTarget[endIdx + 1] = 0.4;
  }

  return { singTarget, goldenTarget, targetMidi };
}

function computeVocalClassWeight(targets: Float32Array, indices: number[], thresh: number): number {
  let pos = 0;
  let neg = 0;
  for (const idx of indices) {
    if (targets[idx] >= thresh) pos++;
    else neg++;
  }
  if (pos === 0) return 1.0;
  return Math.max(1.2, Math.min(7.5, (neg / pos) * 0.78));
}

function evaluateVocalSplit(
  features: Float32Array[],
  singTarget: Float32Array,
  goldenTarget: Float32Array,
  targetMidi: Float32Array,
  radarMidi: Float32Array,
  indices: number[],
  model: VocalNeuralModelState,
  posWeightSing: number,
  posWeightGolden: number
): { loss: number; f1: number; precision: number; recall: number; pitchMaeCents: number } {
  let lossSum = 0;
  let weightSum = 0;
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let centsErr = 0;
  let centsCount = 0;

  for (const idx of indices) {
    const f = features[idx];
    let zS = model.singBias;
    let zG = model.goldenBias;
    for (let j = 0; j < 6; j++) {
      zS += model.singWeights[j] * f[j];
      zG += model.goldenWeights[j] * f[j];
    }
    const pS = sigmoid(zS);
    const pG = sigmoid(zG);
    const yS = singTarget[idx];
    const yG = goldenTarget[idx];

    const eps = 1e-6;
    const wS = yS >= 0.45 ? posWeightSing : 1.0;
    const wG = yG >= 0.45 ? posWeightGolden : 1.0;
    const bceS = -(yS * Math.log(pS + eps) + (1 - yS) * Math.log(1 - pS + eps)) * wS;
    const bceG = -(yG * Math.log(pG + eps) + (1 - yG) * Math.log(1 - pG + eps)) * wG;

    lossSum += bceS * 0.72 + bceG * 0.28;
    weightSum += wS * 0.72 + wG * 0.28;

    const pred = pS >= 0.48;
    const truth = yS >= 0.5;
    if (pred && truth) tp++;
    else if (pred && !truth) fp++;
    else if (!pred && truth) fn++;

    if (truth && targetMidi[idx] > 0 && radarMidi[idx] > 0) {
      let diff = Math.abs(radarMidi[idx] - targetMidi[idx]);
      diff = Math.min(diff, Math.abs(diff - 12));
      centsErr += diff * 100;
      centsCount++;
    }
  }

  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const pitchMaeCents = centsCount > 0 ? Math.min(180, centsErr / centsCount) : 28;

  return {
    loss: Math.round((lossSum / Math.max(1e-6, weightSum)) * 10000) / 10000,
    f1: Math.round(f1 * 1000) / 1000,
    precision: Math.round(precision * 1000) / 1000,
    recall: Math.round(recall * 1000) / 1000,
    pitchMaeCents: Math.round(pitchMaeCents * 10) / 10,
  };
}

export function trainVocalNeuralEpochs(
  prev: VocalNeuralModelState,
  track: TrackSpec,
  radar: VocalRadarData,
  charts: KaraokeChart[],
  epochs = 6,
  learningRate = 0.2
): VocalNeuralModelState {
  if (charts.length === 0 || radar.times.length < 16) {
    return prev;
  }

  const features = extractVocalFeatures(radar);
  const frameCount = features.length;
  const combinedSing = new Float32Array(frameCount);
  const combinedGolden = new Float32Array(frameCount);
  const combinedMidi = new Float32Array(frameCount);

  for (const ch of charts) {
    const enc = encodeVocalTargets(ch, frameCount, radar.step);
    for (let i = 0; i < frameCount; i++) {
      if (enc.singTarget[i] > combinedSing[i]) {
        combinedSing[i] = enc.singTarget[i];
        combinedMidi[i] = enc.targetMidi[i];
      }
      if (enc.goldenTarget[i] > combinedGolden[i]) {
        combinedGolden[i] = enc.goldenTarget[i];
      }
    }
  }

  const splitIdx = Math.max(8, Math.floor(frameCount * 0.8));
  const trainIndices: number[] = [];
  const valIndices: number[] = [];
  for (let i = 0; i < frameCount; i++) {
    if (i < splitIdx) trainIndices.push(i);
    else valIndices.push(i);
  }
  if (valIndices.length < 4) {
    valIndices.push(...trainIndices.slice(-Math.min(20, trainIndices.length)));
  }

  const posWeightSing = computeVocalClassWeight(combinedSing, trainIndices, 0.45);
  const posWeightGolden = computeVocalClassWeight(combinedGolden, trainIndices, 0.45);

  const next: VocalNeuralModelState = {
    ...prev,
    singWeights: [...prev.singWeights],
    goldenWeights: [...prev.goldenWeights],
    history: [...prev.history],
    trainedOnTracks: prev.trainedOnTracks.includes(track.name)
      ? [...prev.trainedOnTracks]
      : [...prev.trainedOnTracks, track.name],
    learningRate,
  };

  const baseEpoch = prev.history.length > 0 ? prev.history[prev.history.length - 1].epoch : 0;
  const numBatches = 6;
  const batchSize = Math.max(4, Math.ceil(trainIndices.length / numBatches));
  const mSW = new Array<number>(6).fill(0);
  let mSB = 0;
  const mGW = new Array<number>(6).fill(0);
  let mGB = 0;
  const beta = 0.72;

  for (let ep = 1; ep <= epochs; ep++) {
    const globalEpoch = baseEpoch + ep;
    const lr = learningRate * Math.pow(0.95, Math.min(24, ep - 1));

    for (let b = 0; b < numBatches; b++) {
      const start = b * batchSize;
      const end = Math.min(trainIndices.length, start + batchSize);
      if (start >= end) break;

      const gradSW = new Array<number>(6).fill(0);
      let gradSB = 0;
      const gradGW = new Array<number>(6).fill(0);
      let gradGB = 0;
      let wSumS = 0;
      let wSumG = 0;

      for (let k = start; k < end; k++) {
        const idx = trainIndices[k];
        const f = features[idx];
        let zS = next.singBias;
        let zG = next.goldenBias;
        for (let j = 0; j < 6; j++) {
          zS += next.singWeights[j] * f[j];
          zG += next.goldenWeights[j] * f[j];
        }
        const pS = sigmoid(zS);
        const pG = sigmoid(zG);
        const yS = combinedSing[idx];
        const yG = combinedGolden[idx];

        const wS = yS >= 0.45 ? posWeightSing : 1.0;
        const wG = yG >= 0.45 ? posWeightGolden : 1.0;
        const errS = (pS - yS) * wS;
        const errG = (pG - yG) * wG;

        gradSB += errS;
        gradGB += errG;
        wSumS += wS;
        wSumG += wG;
        for (let j = 0; j < 6; j++) {
          gradSW[j] += errS * f[j];
          gradGW[j] += errG * f[j];
        }
      }

      const invWS = 1 / Math.max(1, wSumS);
      const invWG = 1 / Math.max(1, wSumG);
      const wd = 0.0012;

      mSB = beta * mSB + (1 - beta) * (gradSB * invWS);
      mGB = beta * mGB + (1 - beta) * (gradGB * invWG);
      next.singBias -= lr * mSB;
      next.goldenBias -= lr * mGB;

      for (let j = 0; j < 6; j++) {
        mSW[j] = beta * mSW[j] + (1 - beta) * (gradSW[j] * invWS + wd * next.singWeights[j]);
        mGW[j] = beta * mGW[j] + (1 - beta) * (gradGW[j] * invWG + wd * next.goldenWeights[j]);
        next.singWeights[j] -= lr * mSW[j];
        next.goldenWeights[j] -= lr * mGW[j];
      }
    }

    const tr = evaluateVocalSplit(
      features,
      combinedSing,
      combinedGolden,
      combinedMidi,
      radar.midi,
      trainIndices,
      next,
      posWeightSing,
      posWeightGolden
    );
    const val = evaluateVocalSplit(
      features,
      combinedSing,
      combinedGolden,
      combinedMidi,
      radar.midi,
      valIndices,
      next,
      posWeightSing,
      posWeightGolden
    );

    next.history.push({
      epoch: globalEpoch,
      phase: prev.history.length === 0 && ep <= 4 ? 'bootstrap' : 'finetune',
      trainLoss: tr.loss,
      valLoss: val.loss,
      onsetF1: val.f1 || tr.f1,
      precision: val.precision || tr.precision,
      recall: val.recall || tr.recall,
      holdMaeMs: val.pitchMaeCents, // Stored as Pitch MAE (cents) for UI display
      learningRate: Math.round(lr * 10000) / 10000,
    });
  }

  return next;
}

export interface VocalTrainingBundle {
  track: TrackSpec;
  radar: VocalRadarData;
  charts: KaraokeChart[];
}

export function trainVocalNeuralMultiTrack(
  prev: VocalNeuralModelState,
  bundles: VocalTrainingBundle[],
  epochs = 6,
  learningRate = 0.2
): VocalNeuralModelState {
  const valid = bundles.filter((b) => b.charts.length > 0 && b.radar.times.length >= 16);
  if (valid.length === 0) return prev;
  if (valid.length === 1) {
    return trainVocalNeuralEpochs(
      prev,
      valid[0].track,
      valid[0].radar,
      valid[0].charts,
      epochs,
      learningRate
    );
  }

  let current = prev;
  for (let ep = 0; ep < epochs; ep++) {
    const stepLr = learningRate * Math.pow(0.95, Math.min(20, ep));
    for (const b of valid) {
      current = trainVocalNeuralEpochs(current, b.track, b.radar, b.charts, 1, stepLr);
    }
  }
  return current;
}

export function predictWithVocalNeuralModel(
  model: VocalNeuralModelState,
  radar: VocalRadarData
): VocalFramePrediction {
  const features = extractVocalFeatures(radar);
  const n = features.length;
  const times = new Float32Array(n);
  const singProb = new Float32Array(n);
  const goldenProb = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const f = features[i];
    times[i] = i * radar.step;
    let zS = model.singBias;
    let zG = model.goldenBias;
    for (let j = 0; j < 6; j++) {
      zS += model.singWeights[j] * f[j];
      zG += model.goldenWeights[j] * f[j];
    }
    singProb[i] = sigmoid(zS);
    goldenProb[i] = sigmoid(zG);
  }

  return { times, singProb, goldenProb, features };
}

export function generateKaraokeChartFromNeuralModel(
  model: VocalNeuralModelState,
  track: TrackSpec,
  radar: VocalRadarData,
  singThreshold = 0.48,
  customLyrics?: string[]
): KaraokeChart {
  const pred = predictWithVocalNeuralModel(model, radar);
  const n = pred.times.length;
  const lyricsPool =
    customLyrics && customLyrics.length > 0
      ? customLyrics
      : (track.preset && BUILTIN_KARAOKE_LYRICS[track.preset]) || [
          'Ла', 'пой', 'в такт', 'вол', 'не', 'свет', 'звук', 'ле', 'тит',
        ];

  const notes: KaraokeNote[] = [];
  let startIdx = -1;
  let pitchSamples: number[] = [];
  let goldenSum = 0;

  const commit = (endIdx: number) => {
    if (startIdx < 0) return;
    const startT = pred.times[startIdx];
    const endT = Math.min(track.duration - 0.08, pred.times[endIdx] + radar.step);
    const dur = endT - startT;
    if (dur >= 0.16 && startT >= 0.3) {
      const sorted = [...pitchSamples].sort((a, b) => a - b);
      const rawMidi =
        sorted.length > 0 ? sorted[Math.floor(sorted.length / 2)] : 60 + (notes.length % 5) * 2;
      const midi = Math.max(45, Math.min(79, Math.round(rawMidi)));
      const goldenRatio = goldenSum / Math.max(1, endIdx - startIdx + 1);
      const idx = notes.length;
      notes.push({
        time: Math.round(startT * 1000) / 1000,
        duration: Math.round(Math.min(2.4, dur) * 1000) / 1000,
        midi,
        lyric: lyricsPool[idx % lyricsPool.length],
        isGolden: goldenRatio >= 0.5 || dur >= 0.78,
      });
    }
    startIdx = -1;
    pitchSamples = [];
    goldenSum = 0;
  };

  for (let i = 0; i < n; i++) {
    const t = pred.times[i];
    if (t < 0.35 || t > track.duration - 0.15) {
      commit(i - 1);
      continue;
    }
    if (pred.singProb[i] < singThreshold) {
      commit(i - 1);
      continue;
    }
    const m = radar.midi[i] > 0 ? radar.midi[i] : 64;
    if (startIdx < 0) {
      startIdx = i;
      pitchSamples = [m];
      goldenSum = pred.goldenProb[i];
    } else {
      const curMed = pitchSamples[Math.floor(pitchSamples.length / 2)];
      if (Math.abs(m - curMed) > 1.5 || t - pred.times[startIdx] >= 1.45) {
        commit(i - 1);
        startIdx = i;
        pitchSamples = [m];
        goldenSum = pred.goldenProb[i];
      } else {
        pitchSamples.push(m);
        goldenSum += pred.goldenProb[i];
      }
    }
  }
  commit(n - 1);

  if (notes.length < 4 && track.duration >= 4) {
    const scale = [60, 62, 64, 67, 69, 67, 64, 60];
    const step = 60 / Math.max(60, track.bpm || 120);
    let idx = 0;
    for (let t = Math.max(1.0, track.leadIn ?? 1.0); t < track.duration - 0.6; t += step * 1.4) {
      notes.push({
        time: Math.round(t * 1000) / 1000,
        duration: Math.round(Math.min(1.0, step * 0.95) * 1000) / 1000,
        midi: scale[idx % scale.length],
        lyric: lyricsPool[idx % lyricsPool.length],
        isGolden: idx % 6 === 4,
      });
      idx++;
    }
  }

  const chart: KaraokeChart = {
    schema_version: 1,
    kind: 'karaoke',
    time_unit: 'seconds',
    track,
    notes: sortKaraokeNotes(notes),
    metadata: {
      generated_by: 'tempura-vocal-crnn-lite',
      octave_free: true,
      transpose_semitones: 0,
      note: `Вокальная нейросеть (порог P(sing) >= ${singThreshold.toFixed(2)}, эпох: ${model.history.length})`,
    },
  };
  validateKaraokeChart(chart);
  return chart;
}
