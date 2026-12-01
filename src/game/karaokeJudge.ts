import { centsBetween } from './karaokePitch';
import { computeErrorStatistics, letterGradeFromAccuracy } from './judge';
import type { JudgmentGrade, KaraokeChart, KaraokeNote, RunSummary } from './types';

export interface KaraokePhraseState {
  note: KaraokeNote;
  matchedSec: number;
  totalSampledSec: number;
  finalized: boolean;
  grade: JudgmentGrade | null;
}

export interface KaraokeLiveFeedback {
  activeNoteIndex: number | null;
  lastGrade: JudgmentGrade | 'Ready';
  lastCents: number | null;
  currentMidi: number;
  onPitch: boolean;
  score: number;
  accuracy: number;
  combo: number;
  maxCombo: number;
}

/**
 * Evaluates live vocal pitch frame-by-frame against a KaraokeChart.
 * Supports octave-free matching, key transposition, and Golden phrase 2x bonus.
 */
export class KaraokeJudge {
  public readonly chart: KaraokeChart;
  public readonly phrases: KaraokePhraseState[];
  public readonly octaveFree: boolean;
  public transposeSemitones: number;

  public score = 0;
  public combo = 0;
  public maxCombo = 0;
  public counts: Record<JudgmentGrade, number> = {
    Perfect: 0,
    Great: 0,
    Good: 0,
    Miss: 0,
  };
  public pitchErrorsCents: number[] = [];
  public lastGrade: JudgmentGrade | 'Ready' = 'Ready';
  public lastCents: number | null = null;

  constructor(chart: KaraokeChart, octaveFree = true, transposeSemitones = 0) {
    this.chart = chart;
    this.octaveFree = octaveFree;
    this.transposeSemitones = transposeSemitones;
    this.phrases = chart.notes.map((n) => ({
      note: n,
      matchedSec: 0,
      totalSampledSec: 0,
      finalized: false,
      grade: null,
    }));
  }

  get accuracy(): number {
    const done =
      this.counts.Perfect + this.counts.Great + this.counts.Good + this.counts.Miss;
    if (done === 0) return 100;
    const weighted =
      this.counts.Perfect * 1.0 + this.counts.Great * 0.72 + this.counts.Good * 0.42;
    return Math.round((weighted / done) * 10000) / 100;
  }

  private finalizePhrase(p: KaraokePhraseState): JudgmentGrade {
    p.finalized = true;
    const ratio =
      p.totalSampledSec > 0 ? p.matchedSec / p.totalSampledSec : 0;

    let grade: JudgmentGrade;
    if (ratio >= 0.72) grade = 'Perfect';
    else if (ratio >= 0.48) grade = 'Great';
    else if (ratio >= 0.25) grade = 'Good';
    else grade = 'Miss';

    p.grade = grade;
    this.counts[grade]++;
    if (grade === 'Miss') {
      this.combo = 0;
    } else {
      this.combo++;
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;
      const mult = p.note.isGolden ? 2 : 1;
      const basePts = grade === 'Perfect' ? 500 : grade === 'Great' ? 320 : 180;
      this.score += Math.round(basePts * mult * (1 + Math.min(20, this.combo) * 0.04));
    }
    this.lastGrade = grade;
    return grade;
  }

  updateFrame(
    songTime: number,
    sungHz: number,
    confidence: number,
    dtSec: number
  ): KaraokeLiveFeedback {
    const clampedDt = Math.max(0.004, Math.min(0.1, dtSec));
    let activeNoteIndex: number | null = null;
    let onPitch = false;
    let currentCents: number | null = null;

    for (let i = 0; i < this.phrases.length; i++) {
      const p = this.phrases[i];
      if (p.finalized) continue;
      const endT = p.note.time + p.note.duration;

      if (songTime > endT + 0.04) {
        this.finalizePhrase(p);
        continue;
      }

      if (songTime >= p.note.time - 0.03 && songTime <= endT + 0.04) {
        activeNoteIndex = i;
        p.totalSampledSec += clampedDt;
        const targetMidi = p.note.midi + this.transposeSemitones;

        if (sungHz > 0 && confidence >= 0.45) {
          const cents = centsBetween(sungHz, targetMidi, this.octaveFree);
          currentCents = cents;
          this.lastCents = cents;
          const absCents = Math.abs(cents);
          if (absCents <= 125) {
            onPitch = true;
            const weight = absCents <= 40 ? 1.0 : absCents <= 80 ? 0.78 : 0.5;
            p.matchedSec += clampedDt * weight;
            const mult = p.note.isGolden ? 2 : 1;
            this.score += Math.round(240 * weight * mult * clampedDt);
            if (this.pitchErrorsCents.length < 4000) {
              this.pitchErrorsCents.push(cents);
            }
          }
        }
        break;
      }
    }

    return {
      activeNoteIndex,
      lastGrade: this.lastGrade,
      lastCents: currentCents ?? this.lastCents,
      currentMidi: sungHz > 0 ? 69 + 12 * Math.log2(sungHz / 440) : 0,
      onPitch,
      score: this.score,
      accuracy: this.accuracy,
      combo: this.combo,
      maxCombo: this.maxCombo,
    };
  }

  finish(): void {
    for (const p of this.phrases) {
      if (!p.finalized) {
        this.finalizePhrase(p);
      }
    }
  }

  seekTo(timeSec: number): void {
    this.counts = { Perfect: 0, Great: 0, Good: 0, Miss: 0 };
    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.pitchErrorsCents = [];
    this.lastGrade = 'Ready';
    this.lastCents = null;
    for (const p of this.phrases) {
      p.matchedSec = 0;
      p.totalSampledSec = 0;
      if (p.note.time + p.note.duration < timeSec - 0.04) {
        p.finalized = true;
        p.grade = null;
      } else {
        p.finalized = false;
        p.grade = null;
      }
    }
  }

  buildSummary(chartTitle: string, bestScore: number): RunSummary {
    this.finish();
    const acc = this.accuracy;
    return {
      chartName: chartTitle,
      trackName: this.chart.track.name,
      lanes: 1,
      score: this.score,
      accuracy: acc,
      maxCombo: this.maxCombo,
      counts: { ...this.counts },
      ghosts: 0,
      stats: computeErrorStatistics(this.pitchErrorsCents.map((c) => c * 0.6)),
      letterGrade: letterGradeFromAccuracy(acc),
      isNewBest: this.score > bestScore,
      mode: 'karaoke',
    };
  }
}
