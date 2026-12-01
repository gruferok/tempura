import { sortKaraokeNotes, validateKaraokeChart } from './karaokePitch';
import type { KaraokeChart, KaraokeNote, TrackSpec } from './types';

interface ActiveVocalTake {
  startTime: number;
  pitchSamples: number[];
  isGolden: boolean;
}

/**
 * Live Vocal Recorder supporting both real-time microphone pitch capture
 * and keyboard piano-strip note placement, with undo & rewind-to-time.
 */
export class KaraokeRecorder {
  public notes: KaraokeNote[] = [];
  public rewindCount = 0;
  private readonly duration: number;
  private readonly minPhraseSec: number;
  private activeTake: ActiveVocalTake | null = null;
  private lyricQueue: string[];
  private lastPhraseEnd = -10;

  constructor(
    duration: number,
    initialNotes: KaraokeNote[] = [],
    lyrics: string[] = ['Ла', 'эй', 'а', 'о', 'да', 'по', 'ём'],
    minPhraseSec = 0.14
  ) {
    this.duration = duration;
    this.minPhraseSec = minPhraseSec;
    this.lyricQueue = lyrics.length > 0 ? [...lyrics] : ['Ла'];
    this.notes = sortKaraokeNotes(initialNotes.map((n) => ({ ...n })));
  }

  private nextLyric(): string {
    return this.lyricQueue[this.notes.length % this.lyricQueue.length];
  }

  private commitActive(endTime: number): KaraokeNote | null {
    if (!this.activeTake) return null;
    const take = this.activeTake;
    this.activeTake = null;

    const clampedEnd = Math.min(this.duration, Math.max(take.startTime, endTime));
    const dur = clampedEnd - take.startTime;
    if (dur < this.minPhraseSec || take.pitchSamples.length === 0) {
      return null;
    }
    const sorted = [...take.pitchSamples].sort((a, b) => a - b);
    const midi = Math.max(36, Math.min(84, Math.round(sorted[Math.floor(sorted.length / 2)])));

    const note: KaraokeNote = {
      time: Math.round(take.startTime * 1000) / 1000,
      duration: Math.round(dur * 1000) / 1000,
      midi,
      lyric: this.nextLyric(),
      isGolden: take.isGolden || dur >= 0.85,
    };

    // Prevent overlapping notes cleanly
    this.notes = this.notes.filter(
      (existing) =>
        existing.time + existing.duration <= note.time + 0.01 ||
        existing.time >= note.time + note.duration - 0.01
    );
    this.notes.push(note);
    this.notes = sortKaraokeNotes(this.notes);
    this.lastPhraseEnd = clampedEnd;
    return note;
  }

  /**
   * Feeds real-time microphone/synth frame during live vocal recording.
   * Automatically splits phrases on silence or pitch jumps >= 1.8 semitones.
   */
  feedVoiceFrame(timeSec: number, midiPitch: number, confidence: number): KaraokeNote | null {
    const t = Math.max(0, Math.min(this.duration, timeSec));
    const isVoiced = midiPitch >= 36 && midiPitch <= 84 && confidence >= 0.5;

    if (!isVoiced) {
      // Allow short 90ms vibrato/consonant dips inside an active phrase
      if (this.activeTake && t - this.lastPhraseEnd > 0.12) {
        return this.commitActive(t);
      }
      return null;
    }

    this.lastPhraseEnd = t;
    if (!this.activeTake) {
      this.activeTake = {
        startTime: t,
        pitchSamples: [midiPitch],
        isGolden: false,
      };
      return null;
    }

    const recentMidi =
      this.activeTake.pitchSamples[this.activeTake.pitchSamples.length - 1] ?? midiPitch;
    if (Math.abs(midiPitch - recentMidi) >= 1.8 || t - this.activeTake.startTime >= 1.9) {
      const committed = this.commitActive(t - 0.02);
      this.activeTake = {
        startTime: t,
        pitchSamples: [midiPitch],
        isGolden: false,
      };
      return committed;
    }

    this.activeTake.pitchSamples.push(midiPitch);
    return null;
  }

  /**
   * Manual piano-key / button down for quiet no-mic vocal mapping.
   */
  manualNoteDown(timeSec: number, midi: number, isGolden = false): void {
    const t = Math.max(0, Math.min(this.duration, timeSec));
    if (this.activeTake) {
      this.commitActive(t);
    }
    this.activeTake = {
      startTime: t,
      pitchSamples: [midi],
      isGolden,
    };
  }

  manualNoteUp(timeSec: number): KaraokeNote | null {
    if (!this.activeTake) return null;
    const t = Math.max(this.activeTake.startTime + this.minPhraseSec, timeSec);
    return this.commitActive(t);
  }

  releaseAll(timeSec: number): KaraokeNote | null {
    return this.commitActive(timeSec);
  }

  undoLast(): KaraokeNote | null {
    this.activeTake = null;
    if (this.notes.length === 0) return null;
    return this.notes.pop() ?? null;
  }

  rewindTo(targetSec: number): number {
    this.activeTake = null;
    const before = this.notes.length;
    this.notes = this.notes.filter((n) => n.time < targetSec);
    // Clamp trailing phrase crossing targetSec
    this.notes = this.notes
      .map((n) => {
        if (n.time + n.duration > targetSec) {
          const newDur = Math.max(0, targetSec - n.time);
          return { ...n, duration: Math.round(newDur * 1000) / 1000 };
        }
        return n;
      })
      .filter((n) => n.duration >= this.minPhraseSec);
    this.rewindCount++;
    return before - this.notes.length;
  }

  toChart(track: TrackSpec, noteText?: string): KaraokeChart {
    const chart: KaraokeChart = {
      schema_version: 1,
      kind: 'karaoke',
      time_unit: 'seconds',
      track,
      notes: sortKaraokeNotes(this.notes),
      metadata: {
        generated_by: 'tempura-karaoke-live-v1',
        octave_free: true,
        transpose_semitones: 0,
        created_utc: new Date().toISOString(),
        note: noteText ?? `Live-вокал (${this.notes.length} фраз)`,
      },
    };
    validateKaraokeChart(chart);
    return chart;
  }
}
