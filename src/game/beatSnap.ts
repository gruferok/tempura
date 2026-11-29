import { noteEnd, sortNotes, validateChart, validateKeys } from './chart';
import type { Chart, Note, RhythmRadarData, SnapChange, SnapGrid, SnapResult, TrackSpec } from './types';

export const BEAT_SNAP_ALGORITHM = 'dsp-flux-onset-snap-v1';

export function buildRhythmRadar(
  mono: Float32Array,
  sampleRate: number,
  stepSec = 0.02
): RhythmRadarData {
  if (!Number.isFinite(stepSec) || stepSec < 0.01 || stepSec > 0.05) {
    throw new Error('Radar step must be 10–50 ms');
  }
  const width = Math.max(1, Math.round(sampleRate * stepSec));
  const count = Math.ceil(mono.length / width);
  const rms = new Float32Array(count);
  const peaks = new Float32Array(count);

  let maxRms = 1e-8;
  let maxPeak = 1e-8;
  let prevSample = mono.length > 0 ? mono[0] : 0;

  for (let i = 0; i < count; i++) {
    const start = i * width;
    const end = Math.min(mono.length, start + width);
    let sumSq = 0;
    let maxFlux = 0;
    for (let j = start; j < end; j++) {
      const s = mono[j];
      sumSq += s * s;
      const flux = Math.abs(s - prevSample);
      if (flux > maxFlux) maxFlux = flux;
      prevSample = s;
    }
    const len = end - start;
    const r = len > 0 ? Math.sqrt(sumSq / len) : 0;
    rms[i] = r;
    peaks[i] = maxFlux;
    if (r > maxRms) maxRms = r;
    if (maxFlux > maxPeak) maxPeak = maxFlux;
  }

  const rmsScale = Math.max(maxRms, maxPeak, 1e-8);
  for (let i = 0; i < count; i++) {
    rms[i] /= rmsScale;
    peaks[i] /= maxPeak;
  }

  return {
    rms,
    peaks,
    step: width / sampleRate,
    duration: mono.length / sampleRate,
  };
}

/**
 * Pure TypeScript onset & tempo analyzer using positive energy flux
 * with adaptive local baseline and attack-edge refinement.
 */
export function analyzePcmOnsets(
  mono: Float32Array,
  sampleRate: number,
  trackId: string,
  duration: number
): SnapGrid {
  const hop = Math.max(64, Math.round(sampleRate * 0.01)); // 10 ms bins
  const numFrames = Math.floor(mono.length / hop);
  if (numFrames < 4 || duration < 0.1) {
    return { trackId, duration, onsets: [], beats: [], tempoBpm: null };
  }

  const energy = new Float32Array(numFrames);
  const highFlux = new Float32Array(numFrames);
  let prevS = mono[0] ?? 0;

  for (let f = 0; f < numFrames; f++) {
    const start = f * hop;
    const end = Math.min(mono.length, start + hop);
    let sumSq = 0;
    let diffSum = 0;
    for (let i = start; i < end; i++) {
      const s = mono[i];
      sumSq += s * s;
      diffSum += Math.abs(s - prevS);
      prevS = s;
    }
    energy[f] = Math.sqrt(sumSq / (end - start));
    highFlux[f] = diffSum / (end - start);
  }

  // Positive first-order flux on log-compressed energy + transient difference
  const odf = new Float32Array(numFrames);
  for (let f = 1; f < numFrames; f++) {
    const dEnergy = Math.max(0, Math.log1p(energy[f] * 32) - Math.log1p(energy[f - 1] * 32));
    const dFlux = Math.max(0, highFlux[f] - highFlux[f - 1] * 0.75);
    odf[f] = dEnergy * 0.65 + dFlux * 4.5;
  }

  // Adaptive local mean + peak picking with 55ms refractory period
  const winRadius = 10; // ±100ms
  const refractoryFrames = Math.max(2, Math.round(0.055 / (hop / sampleRate)));
  let globalMax = 0;
  for (let f = 0; f < numFrames; f++) {
    if (odf[f] > globalMax) globalMax = odf[f];
  }

  const onsets: number[] = [];
  let lastPicked = -refractoryFrames;

  if (globalMax > 1e-5) {
    for (let f = 1; f < numFrames - 1; f++) {
      if (f - lastPicked < refractoryFrames) continue;
      const val = odf[f];
      if (val < odf[f - 1] || val < odf[f + 1]) continue;

      let localSum = 0;
      let count = 0;
      for (let k = Math.max(0, f - winRadius); k <= Math.min(numFrames - 1, f + winRadius); k++) {
        localSum += odf[k];
        count++;
      }
      const localMean = localSum / Math.max(1, count);
      const minThreshold = Math.max(localMean * 1.45, globalMax * 0.09);
      if (val >= minThreshold) {
        // Refine attack edge slightly backward up to 2 frames if sharp rise started earlier
        let edge = f;
        while (edge > 0 && energy[edge - 1] > energy[f] * 0.25 && f - edge < 2) {
          edge--;
        }
        const t = (edge * hop) / sampleRate;
        if (t >= 0 && t < duration - 0.02) {
          onsets.push(Math.round(t * 10000) / 10000);
          lastPicked = f;
        }
      }
    }
  }

  // Estimate BPM from inter-onset intervals (IOI histogram in 60–190 BPM)
  let tempoBpm: number | null = null;
  if (onsets.length >= 6) {
    const bpmScores = new Map<number, number>();
    for (let i = 0; i < onsets.length - 1; i++) {
      for (let j = i + 1; j < Math.min(onsets.length, i + 5); j++) {
        const dt = onsets[j] - onsets[i];
        if (dt < 0.22 || dt > 1.2) continue;
        let bpm = 60 / dt;
        while (bpm < 72) bpm *= 2;
        while (bpm > 175) bpm /= 2;
        const bucket = Math.round(bpm);
        bpmScores.set(bucket, (bpmScores.get(bucket) ?? 0) + 1);
      }
    }
    let bestBpm = 0;
    let bestScore = 0;
    for (const [b, s] of bpmScores.entries()) {
      if (s > bestScore) {
        bestScore = s;
        bestBpm = b;
      }
    }
    if (bestScore >= 2) {
      tempoBpm = bestBpm;
    }
  }

  return {
    trackId,
    duration,
    onsets,
    beats: onsets.filter((_, idx) => idx % 2 === 0),
    tempoBpm,
  };
}

export function findNearestTime(time: number, sortedTargets: number[]): number | null {
  if (sortedTargets.length === 0) return null;
  let lo = 0;
  let hi = sortedTargets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sortedTargets[mid] < time) lo = mid + 1;
    else hi = mid;
  }
  const candidates: number[] = [];
  if (lo > 0) candidates.push(sortedTargets[lo - 1]);
  candidates.push(sortedTargets[lo]);
  let best = candidates[0];
  let bestDist = Math.abs(best - time);
  for (let i = 1; i < candidates.length; i++) {
    const d = Math.abs(candidates[i] - time);
    if (d < bestDist || (d === bestDist && candidates[i] < best)) {
      best = candidates[i];
      bestDist = d;
    }
  }
  return best;
}

/**
 * Chord-preserving, fixed-point conflict rollback Beat-Snap.
 * Directly ported from gruferok/tempura's src/beat_snap.py.
 */
export function snapChart(chart: Chart, grid: SnapGrid, maxShiftMs = 25.0): SnapResult {
  validateChart(chart);
  if (!Number.isFinite(maxShiftMs) || maxShiftMs <= 0 || maxShiftMs > 50) {
    throw new Error('Окно Beat-Snap должно быть > 0 и <= 50 ms.');
  }
  if (chart.track.id !== grid.trackId || Math.abs(chart.track.duration - grid.duration) > 0.05) {
    throw new Error('Аудио Beat-Snap не совпадает с картой.');
  }

  const original = sortNotes(chart.notes);
  const moved = original.map((n) => ({ ...n }));
  const chords = new Map<number, number[]>();
  const lanes = new Map<number, number[]>();

  original.forEach((note, i) => {
    const cList = chords.get(note.time) ?? [];
    cList.push(i);
    chords.set(note.time, cList);

    const lList = lanes.get(note.lane) ?? [];
    lList.push(i);
    lanes.set(note.lane, lList);
  });

  const blocked = new Set<number>();
  const maxShiftSec = maxShiftMs / 1000 + 1e-10;

  for (const [time, indices] of chords.entries()) {
    const target = findNearestTime(time, grid.onsets);
    if (target === null || Math.abs(target - time) > maxShiftSec || Math.abs(target - time) <= 1e-10) {
      continue;
    }
    const overflows = indices.some((idx) => target + original[idx].duration > chart.track.duration + 1e-10);
    if (target >= chart.track.duration || overflows) {
      indices.forEach((idx) => blocked.add(idx));
      continue;
    }
    for (const idx of indices) {
      moved[idx] = { ...original[idx], time: target };
    }
  }

  const edges: Array<[number, number]> = [];
  const neighbours = new Map<number, Array<[number, number]>>();
  for (const indices of lanes.values()) {
    indices.sort((a, b) => original[a].time - original[b].time || a - b);
    for (let k = 0; k < indices.length - 1; k++) {
      const pair: [number, number] = [indices[k], indices[k + 1]];
      edges.push(pair);
      const nLeft = neighbours.get(pair[0]) ?? [];
      nLeft.push(pair);
      neighbours.set(pair[0], nLeft);
      const nRight = neighbours.get(pair[1]) ?? [];
      nRight.push(pair);
      neighbours.set(pair[1], nRight);
    }
  }

  let head = 0;
  while (head < edges.length) {
    const [left, right] = edges[head++];
    const crossing = noteEnd(moved[left]) > moved[right].time + 1e-10;
    const collapsed = original[left].time < original[right].time && moved[left].time >= moved[right].time - 1e-10;
    if (!crossing && !collapsed) continue;

    for (const index of [left, right]) {
      const members = chords.get(original[index].time) ?? [];
      for (const member of members) {
        if (moved[member].time !== original[member].time) {
          moved[member] = { ...original[member] };
          blocked.add(member);
          const nbrs = neighbours.get(member);
          if (nbrs) edges.push(...nbrs);
        }
      }
    }
  }

  const changes: SnapChange[] = [];
  moved.forEach((note, i) => {
    if (note.time !== original[i].time) {
      changes.push({
        noteIndex: i,
        lane: note.lane,
        beforeTime: original[i].time,
        afterTime: note.time,
      });
    }
  });

  const resultChart: Chart = {
    ...chart,
    notes: sortNotes(moved),
    metadata: {
      ...chart.metadata,
      auto_quantized: true,
      human_reviewed: false,
      beat_snap: {
        version: 1,
        algorithm: BEAT_SNAP_ALGORITHM,
        max_shift_ms: maxShiftMs,
        moved_notes: changes.length,
        blocked_notes: blocked.size,
        detected_onsets: grid.onsets.length,
        tempo_bpm: grid.tempoBpm,
      },
    },
  };
  validateChart(resultChart);

  return {
    chart: resultChart,
    grid,
    changes,
    maxShiftMs,
    blockedNotes: blocked.size,
  };
}

/**
 * Auto-generate a playable 1–8K chart from detected spectral onsets + radar RMS energy.
 * Uses the same threshold formula as gruferok/tempura's AI Studio:
 *   threshold = 0.8 - 0.6 * sensitivity
 */
export function autoGenerateChartFromOnsets(
  track: TrackSpec,
  grid: SnapGrid,
  radar: RhythmRadarData,
  keys: string[],
  sensitivity = 0.55
): Chart {
  validateKeys(keys);
  const clampedSens = Math.max(0.05, Math.min(1.0, sensitivity));
  const threshold = 0.8 - 0.6 * clampedSens;
  const lanes = keys.length;

  // Minimum spacing scales cleanly with sensitivity
  const minGapSec = 0.085 + (1 - clampedSens) * 0.24;
  const notes: Note[] = [];
  const laneLastEnd = new Array<number>(lanes).fill(-1);

  // Filter onsets by radar peak energy vs threshold
  const filteredOnsets: number[] = [];
  let lastAccepted = -10;
  for (const t of grid.onsets) {
    if (t < 0.3 || t > track.duration - 0.25) continue;
    const bin = Math.min(radar.peaks.length - 1, Math.max(0, Math.floor(t / radar.step)));
    const peak = radar.peaks[bin] ?? 0;
    const rms = radar.rms[bin] ?? 0;
    const score = peak * 0.72 + rms * 0.45;
    if (score >= threshold * 0.48 && t - lastAccepted >= minGapSec) {
      filteredOnsets.push(t);
      lastAccepted = t;
    }
  }

  //Fallback if a super quiet or sparse track yielded < 4 notes: sample BPM grid
  if (filteredOnsets.length < 4 && track.duration >= 4) {
    const step = 60 / Math.max(80, grid.tempoBpm ?? track.bpm ?? 120);
    for (let t = track.leadIn || 1.0; t < track.duration - 0.3; t += step * (1.4 - clampedSens * 0.7)) {
      filteredOnsets.push(Math.round(t * 1000) / 1000);
    }
  }

  let prevLane = 0;
  for (let i = 0; i < filteredOnsets.length; i++) {
    const t = filteredOnsets[i];
    const nextT = filteredOnsets[i + 1] ?? track.duration;
    const gap = nextT - t;

    // Pick a flowing, ergonomic lane (prefer stepping across lanes rather than rapid same-lane jacks)
    let lane = (prevLane + 1 + (i % 3 === 0 ? 1 : 0)) % lanes;
    if (lanes > 1 && lane === prevLane) {
      lane = (prevLane + 1) % lanes;
    }
    // Ensure non-overlap on chosen lane
    if (t <= laneLastEnd[lane] + 0.06) {
      let found = -1;
      for (let l = 0; l < lanes; l++) {
        if (t > laneLastEnd[l] + 0.06) {
          found = l;
          break;
        }
      }
      if (found === -1) continue;
      lane = found;
    }

    // Check if sustained RMS after onset warrants a Hold note
    const startBin = Math.min(radar.rms.length - 1, Math.floor(t / radar.step));
    const midBin = Math.min(radar.rms.length - 1, Math.floor((t + 0.25) / radar.step));
    const sustained = (radar.rms[midBin] ?? 0) > 0.22 && gap > 0.55 && i % 4 === 0;

    if (sustained) {
      const holdDur = Math.min(1.1, Math.max(0.28, gap * 0.65));
      if (t + holdDur < track.duration - 0.1) {
        notes.push({ time: t, lane, duration: Math.round(holdDur * 1000) / 1000, type: 'Hold' });
        laneLastEnd[lane] = t + holdDur;
      } else {
        notes.push({ time: t, lane, duration: 0, type: 'Tap' });
        laneLastEnd[lane] = t;
      }
    } else {
      notes.push({ time: t, lane, duration: 0, type: 'Tap' });
      laneLastEnd[lane] = t;

      // Occasional 2-note chord on strong peaks when sensitivity is high
      const peakVal = radar.peaks[startBin] ?? 0;
      if (lanes >= 4 && clampedSens >= 0.65 && peakVal > 0.68 && i % 5 === 2) {
        const chordLane = (lane + 2) % lanes;
        if (t > laneLastEnd[chordLane] + 0.06) {
          notes.push({ time: t, lane: chordLane, duration: 0, type: 'Tap' });
          laneLastEnd[chordLane] = t;
        }
      }
    }
    prevLane = lane;
  }

  const chart: Chart = {
    schema_version: 1,
    time_unit: 'seconds',
    track,
    lanes,
    keys: [...keys],
    notes: sortNotes(notes),
    metadata: {
      generated_by: 'tempura-auto-chart-v1',
      auto_quantized: true,
      human_reviewed: false,
      include_in_training: false,
      ai_generation: {
        sensitivity: clampedSens,
        threshold: Math.round(threshold * 1000) / 1000,
        detected_onsets: grid.onsets.length,
        tempo_bpm: grid.tempoBpm,
      },
      note: 'Автоматически сгенерировано по спектральным атакам аудио.',
    },
  };
  validateChart(chart);
  return chart;
}
