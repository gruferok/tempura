import type {
  KaraokeChart,
  KaraokeDifficulty,
  KaraokeNote,
  SnapGrid,
  TrackSpec,
  VocalRadarData,
} from './types';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export const BUILTIN_KARAOKE_LYRICS: Record<string, string[]> = {
  tempura_demo: [
    'Свет', 'в но', 'чи', 'зо', 'вёт', 'впе', 'рёд', 'сквозь',
    'ритм', 'ог', 'ней', 'тво', 'я', 'стро', 'ка', 'зве',
    'нит', 'ле', 'тит', 'вол', 'на', 'на', 'кры', 'льях',
    'но', 'ты', 'ды', 'ши', 'в такт', 'ме', 'ло', 'дий',
  ],
  neon_drift: [
    'Не', 'он', 'го', 'рит', 'под', 'на', 'ми', 'трас',
    'са', 'в даль', 'у', 'но', 'сит', 'ско', 'рость', 'вспы',
    'шек', 'каж', 'дый', 'вздох', 'как', 'ис', 'кра', 'в ночь',
    'пульс', 'го', 'ро', 'да', 'по', 'ёт', 'со', 'бой',
  ],
  kyoto_rain: [
    'Тёп', 'лый', 'дождь', 'по', 'кры', 'шам', 'ти', 'хо',
    'льёт', 'ог', 'ни', 'ви', 'трин', 'дро', 'жат', 'в во',
    'де', 'ша', 'ги', 'в ти', 'ши', 'меч', 'та', 'зву',
    'чит', 'в ноч', 'ном', 'ок', 'не', 'как', 'блюз', 'без', 'слов',
  ],
};

export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function hzToMidi(hz: number): number {
  if (!Number.isFinite(hz) || hz <= 0) return 0;
  return 69 + 12 * Math.log2(hz / 440);
}

export function midiToNoteName(midi: number): string {
  if (!Number.isFinite(midi) || midi <= 0) return '—';
  const rounded = Math.round(midi);
  const name = NOTE_NAMES[((rounded % 12) + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1;
  return `${name}${octave}`;
}

/**
 * Signed pitch deviation in cents (100 cents = 1 semitone).
 * When octaveFree=true, folds difference into [-600, +600] cents across octaves.
 */
export function centsBetween(sungHz: number, targetMidi: number, octaveFree = true): number {
  if (!Number.isFinite(sungHz) || sungHz <= 0) return 9999;
  const sungMidi = hzToMidi(sungHz);
  let diffSemitones = sungMidi - targetMidi;
  if (octaveFree) {
    diffSemitones = ((((diffSemitones + 6) % 12) + 12) % 12) - 6;
  }
  return diffSemitones * 100;
}

/**
 * Pure TypeScript YIN fundamental pitch estimator (75..1050 Hz human vocal range).
 * Returns { hz, midi, confidence, rms } with zero per-call heap churn when `workBuffer` is supplied.
 */
export function detectPitchYIN(
  frame: Float32Array,
  sampleRate: number,
  workBuffer?: Float32Array,
  minHz = 75,
  maxHz = 1050
): { hz: number; midi: number; confidence: number; rms: number } {
  const n = frame.length;
  if (n < 128 || sampleRate <= 0) {
    return { hz: 0, midi: 0, confidence: 0, rms: 0 };
  }

  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const s = frame[i];
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / n);
  if (rms < 0.004) {
    return { hz: 0, midi: 0, confidence: 0, rms };
  }

  const halfN = n >> 1;
  const minTau = Math.max(2, Math.floor(sampleRate / maxHz));
  const maxTau = Math.min(halfN - 2, Math.ceil(sampleRate / minHz));
  if (maxTau <= minTau + 2) {
    return { hz: 0, midi: 0, confidence: 0, rms };
  }

  const cmnd =
    workBuffer && workBuffer.length >= maxTau + 2
      ? workBuffer
      : new Float32Array(maxTau + 2);
  cmnd[0] = 1;

  let runningSum = 0;
  for (let tau = 1; tau <= maxTau; tau++) {
    let diff = 0;
    for (let j = 0; j < halfN; j++) {
      const d = frame[j] - frame[j + tau];
      diff += d * d;
    }
    runningSum += diff;
    cmnd[tau] = runningSum > 1e-12 ? (diff * tau) / runningSum : 1;
  }

  // Absolute threshold 0.16 finds fundamental rather than sub-harmonic
  const threshold = 0.16;
  let bestTau = -1;
  for (let tau = minTau; tau < maxTau; tau++) {
    if (cmnd[tau] < threshold) {
      while (tau + 1 < maxTau && cmnd[tau + 1] < cmnd[tau]) {
        tau++;
      }
      bestTau = tau;
      break;
    }
  }

  if (bestTau === -1) {
    let minVal = 1;
    for (let tau = minTau; tau <= maxTau; tau++) {
      if (cmnd[tau] < minVal) {
        minVal = cmnd[tau];
        bestTau = tau;
      }
    }
    if (minVal > 0.42 || bestTau <= 0) {
      return { hz: 0, midi: 0, confidence: Math.max(0, 1 - minVal), rms };
    }
  }

  // Parabolic interpolation around bestTau
  let refinedTau = bestTau;
  if (bestTau > minTau && bestTau < maxTau) {
    const s0 = cmnd[bestTau - 1];
    const s1 = cmnd[bestTau];
    const s2 = cmnd[bestTau + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-9) {
      refinedTau = bestTau + (s2 - s0) / denom;
    }
  }

  const hz = sampleRate / Math.max(1, refinedTau);
  const confidence = Math.max(0, Math.min(1, 1 - cmnd[bestTau]));
  if (hz < minHz || hz > maxHz || confidence < 0.45) {
    return { hz: 0, midi: 0, confidence, rms };
  }

  return {
    hz,
    midi: hzToMidi(hz),
    confidence,
    rms,
  };
}

/**
 * Extracts 20ms frame-level vocal contour (RMS, MIDI pitch, YIN harmonic confidence, attack flux).
 */
export function buildVocalRadar(
  mono: Float32Array,
  sampleRate: number,
  stepSec = 0.02
): VocalRadarData {
  const stepFrames = Math.max(128, Math.round(sampleRate * stepSec));
  const winFrames = Math.min(mono.length, Math.max(1024, Math.round(sampleRate * 0.046)));
  const count = Math.max(1, Math.floor(mono.length / stepFrames));
  const duration = mono.length / Math.max(1, sampleRate);

  const times = new Float32Array(count);
  const rms = new Float32Array(count);
  const midi = new Float32Array(count);
  const confidence = new Float32Array(count);
  const flux = new Float32Array(count);

  const slice = new Float32Array(winFrames);
  const work = new Float32Array(Math.ceil(sampleRate / 75) + 4);
  let maxRms = 1e-6;
  let prevRms = 0;

  for (let i = 0; i < count; i++) {
    const start = Math.min(Math.max(0, mono.length - winFrames), i * stepFrames);
    times[i] = (i * stepFrames) / sampleRate;
    for (let j = 0; j < winFrames; j++) {
      slice[j] = mono[start + j] ?? 0;
    }
    const res = detectPitchYIN(slice, sampleRate, work, 80, 950);
    rms[i] = res.rms;
    if (res.rms > maxRms) maxRms = res.rms;
    midi[i] = res.midi > 0 ? res.midi : 0;
    confidence[i] = res.confidence;
    flux[i] = Math.max(0, res.rms - prevRms);
    prevRms = res.rms;
  }

  // Normalize rms & flux into [0, 1]
  let maxFlux = 1e-6;
  for (let i = 0; i < count; i++) {
    rms[i] /= maxRms;
    if (flux[i] > maxFlux) maxFlux = flux[i];
  }
  for (let i = 0; i < count; i++) {
    flux[i] = Math.min(1, flux[i] / maxFlux);
  }

  return {
    times,
    rms,
    midi,
    confidence,
    flux,
    step: stepFrames / sampleRate,
    duration,
  };
}

export function validateKaraokeChart(chart: KaraokeChart): void {
  if (!chart || chart.kind !== 'karaoke' || chart.schema_version !== 1) {
    throw new Error('Некорректный формат караоке-карты.');
  }
  if (!Array.isArray(chart.notes)) {
    throw new Error('Отсутствует массив вокальных нот.');
  }
  for (let i = 0; i < chart.notes.length; i++) {
    const n = chart.notes[i];
    if (!Number.isFinite(n.time) || n.time < 0) {
      throw new Error(`Неверное время вокальной ноты #${i + 1}`);
    }
    if (!Number.isFinite(n.duration) || n.duration < 0.06) {
      throw new Error(`Слишком короткая длительность вокальной ноты #${i + 1}`);
    }
    if (!Number.isFinite(n.midi) || n.midi < 30 || n.midi > 90) {
      throw new Error(`Некорректная высота MIDI вокальной ноты #${i + 1}`);
    }
    if (i > 0 && chart.notes[i - 1].time > n.time + 1e-6) {
      throw new Error('Вокальные ноты должны быть отсортированы по времени.');
    }
  }
}

export function sortKaraokeNotes(notes: KaraokeNote[]): KaraokeNote[] {
  return [...notes].sort((a, b) => a.time - b.time);
}

/**
 * Generates a clean, singable KaraokeChart from detected pitch contour + RMS + lyric syllables.
 */
export function autoGenerateKaraokeChart(
  track: TrackSpec,
  radar: VocalRadarData,
  sensitivity = 0.6,
  customLyrics?: string[]
): KaraokeChart {
  const clampedSens = Math.max(0.1, Math.min(1.0, sensitivity));
  const confThresh = 0.72 - clampedSens * 0.30; // 0.42..0.69
  const minRms = 0.28 - clampedSens * 0.16;
  // Smooth vs granular melody segmentation
  const maxStepSemitones = 3.2 - clampedSens * 1.95; // 1.25 (expert) .. 3.0 (easy)
  const minPhraseDur = 0.40 - clampedSens * 0.24; // 0.16s .. 0.38s
  const maxPhraseDur = 2.05 - clampedSens * 0.72; // 1.33s .. 1.98s
  const minGapSec = Math.max(0, (0.65 - clampedSens) * 0.55); // Easy leaves breathing space

  const lyricsPool =
    customLyrics && customLyrics.length > 0
      ? customLyrics
      : (track.preset && BUILTIN_KARAOKE_LYRICS[track.preset]) || [
          'Ла', 'ла', 'ла', 'эй', 'пой', 'в такт', 'вол', 'не',
          'свет', 'звук', 'ле', 'тит', 'вверх', 'дер', 'жи', 'но', 'ту',
        ];

  const notes: KaraokeNote[] = [];
  const n = radar.times.length;
  let activeStartIdx = -1;
  let pitchBuffer: number[] = [];
  let lastAddedEnd = -1;

  const flushPhrase = (endIdx: number) => {
    if (activeStartIdx < 0 || pitchBuffer.length === 0) {
      activeStartIdx = -1;
      pitchBuffer = [];
      return;
    }
    const startT = radar.times[activeStartIdx];
    const endT = Math.min(track.duration - 0.08, radar.times[endIdx] + radar.step);
    const dur = endT - startT;
    if (
      dur >= minPhraseDur &&
      startT >= (track.leadIn ?? 0) * 0.5 &&
      startT - lastAddedEnd >= minGapSec
    ) {
      const sortedPitch = [...pitchBuffer].sort((a, b) => a - b);
      const medianMidi = Math.round(sortedPitch[Math.floor(sortedPitch.length / 2)]);
      const clampedMidi = Math.max(45, Math.min(79, medianMidi));
      const idx = notes.length;
      const finalDur = Math.min(2.6, dur);
      notes.push({
        time: Math.round(startT * 1000) / 1000,
        duration: Math.round(finalDur * 1000) / 1000,
        midi: clampedMidi,
        lyric: lyricsPool[idx % lyricsPool.length],
        isGolden: finalDur >= 0.78 || idx % 9 === 4,
      });
      lastAddedEnd = startT + finalDur;
    }
    activeStartIdx = -1;
    pitchBuffer = [];
  };

  for (let i = 0; i < n; i++) {
    const t = radar.times[i];
    if (t < 0.4 || t > track.duration - 0.15) {
      flushPhrase(i - 1);
      continue;
    }
    const voiced =
      radar.midi[i] > 0 &&
      radar.confidence[i] >= confThresh &&
      radar.rms[i] >= minRms;

    if (!voiced) {
      flushPhrase(i - 1);
      continue;
    }

    if (activeStartIdx < 0) {
      activeStartIdx = i;
      pitchBuffer = [radar.midi[i]];
    } else {
      const curMedian = pitchBuffer[Math.floor(pitchBuffer.length / 2)];
      const curDur = t - radar.times[activeStartIdx];
      if (Math.abs(radar.midi[i] - curMedian) > maxStepSemitones || curDur >= maxPhraseDur) {
        flushPhrase(i - 1);
        activeStartIdx = i;
        pitchBuffer = [radar.midi[i]];
      } else {
        pitchBuffer.push(radar.midi[i]);
      }
    }
  }
  flushPhrase(n - 1);

  // Fallback musical vocal melody phrases if an instrumental/sparse audio produced < 4 phrases
  if (notes.length < 4 && track.duration >= 4) {
    notes.length = 0;
    const scale = [60, 64, 67, 72, 69, 67, 64, 62];
    const beatSec = 60 / Math.max(60, track.bpm || 120);
    const step = beatSec * (clampedSens > 0.65 ? 1 : 2);
    let idx = 0;
    for (let t = Math.max(1.0, track.leadIn ?? 1.0); t < track.duration - 0.6; t += step * 1.35) {
      const dur = Math.min(1.1, step * 1.05);
      notes.push({
        time: Math.round(t * 1000) / 1000,
        duration: Math.round(dur * 1000) / 1000,
        midi: scale[idx % scale.length],
        lyric: lyricsPool[idx % lyricsPool.length],
        isGolden: idx % 7 === 3,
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
      generated_by: 'tempura-vocal-auto-v1',
      octave_free: true,
      transpose_semitones: 0,
      note: 'Авторазметка вокальной линии по основному тону (YIN) и энергии.',
    },
  };
  validateKaraokeChart(chart);
  return chart;
}

export function snapKaraokeChart(
  chart: KaraokeChart,
  grid: SnapGrid,
  maxShiftMs = 35
): { chart: KaraokeChart; movedCount: number } {
  validateKaraokeChart(chart);
  const maxShiftSec = maxShiftMs / 1000;
  const sorted = sortKaraokeNotes(chart.notes);
  let movedCount = 0;
  const nextNotes: KaraokeNote[] = sorted.map((n, i) => {
    let bestT = n.time;
    let bestDist = Infinity;
    for (const onset of grid.onsets) {
      const d = Math.abs(onset - n.time);
      if (d < bestDist && d <= maxShiftSec) {
        bestDist = d;
        bestT = onset;
      }
    }
    const prevEnd = i > 0 ? sorted[i - 1].time + sorted[i - 1].duration : 0;
    if (bestT !== n.time && bestT >= prevEnd + 0.02 && bestT + n.duration <= chart.track.duration) {
      movedCount++;
      return { ...n, time: Math.round(bestT * 1000) / 1000 };
    }
    return { ...n };
  });

  return {
    chart: {
      ...chart,
      notes: nextNotes,
      metadata: {
        ...chart.metadata,
        note: `Вокальный Beat-Snap (±${maxShiftMs}ms, сдвинуто ${movedCount} фраз)`,
      },
    },
    movedCount,
  };
}

export function parseKaraokeLyricsText(rawText: string): string[] {
  return rawText
    .split(/[\s/|]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function applyLyricsToKaraokeChart(chart: KaraokeChart, rawText: string): KaraokeChart {
  const tokens = parseKaraokeLyricsText(rawText);
  if (tokens.length === 0) return chart;
  return {
    ...chart,
    notes: chart.notes.map((n, idx) => ({
      ...n,
      lyric: tokens[idx % tokens.length],
    })),
  };
}

export function computeKaraokeDifficulty(chart: KaraokeChart): KaraokeDifficulty {
  const count = chart.notes.length;
  const dur = Math.max(1, chart.track.duration);
  const notesPerMin = (count / dur) * 60;
  let durSum = 0;
  let goldenCount = 0;
  let minMidi = 127;
  let maxMidi = 0;
  let leapSum = 0;

  for (let i = 0; i < count; i++) {
    const n = chart.notes[i];
    durSum += n.duration;
    if (n.isGolden) goldenCount++;
    if (n.midi < minMidi) minMidi = n.midi;
    if (n.midi > maxMidi) maxMidi = n.midi;
    if (i > 0) {
      leapSum += Math.abs(n.midi - chart.notes[i - 1].midi);
    }
  }

  const avgLeap = count > 1 ? leapSum / (count - 1) : 0;
  const span = count > 0 ? maxMidi - minMidi : 0;
  const rawStars = 0.8 + Math.min(3.5, notesPerMin / 28) + Math.min(2.2, avgLeap / 3.2) + Math.min(1.6, span / 14);
  const stars = Math.round(Math.max(0.5, Math.min(8.5, rawStars)) * 100) / 100;

  let tier: KaraokeDifficulty['tier'] = 'Normal';
  let tierColor = '#51DED1';
  if (stars < 1.8) {
    tier = 'Easy';
    tierColor = '#9AE489';
  } else if (stars < 3.1) {
    tier = 'Normal';
    tierColor = '#51DED1';
  } else if (stars < 4.5) {
    tier = 'Hard';
    tierColor = '#FFCD6F';
  } else if (stars < 6.0) {
    tier = 'Insane';
    tierColor = '#FF9EB4';
  } else {
    tier = 'Expert';
    tierColor = '#A88DFF';
  }

  return {
    stars,
    tier,
    tierColor,
    phraseCount: count,
    goldenCount,
    avgDurationSec: count > 0 ? durSum / count : 0,
    minMidi: count > 0 ? minMidi : 60,
    maxMidi: count > 0 ? maxMidi : 72,
    notesPerMin,
  };
}
