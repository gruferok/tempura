import {
  AUDIO_FORMATS_LABEL,
  decodeAiffPcm,
  decodeWavPcm,
  detectAudioFormatLabel,
} from './audioFormats';
import { saveAudioBlob } from './audioStore';
import { buildRhythmRadar, analyzePcmOnsets } from './beatSnap';
import { midiToHz } from './karaokePitch';
import type { RhythmRadarData, SnapGrid, TrackSpec } from './types';

export interface LoadedAudioTrack {
  spec: TrackSpec;
  buffer: AudioBuffer | null;
  mono: Float32Array;
  radar: RhythmRadarData;
  grid: SnapGrid;
}

export const BUILTIN_TRACKS: TrackSpec[] = [
  {
    kind: 'synthetic',
    id: 'synthetic-v1-48000-2304000-120-2',
    name: 'Tempura Classic · 120 BPM',
    audioPath: null,
    sampleRate: 48000,
    duration: 48.0,
    bpm: 120.0,
    leadIn: 2.0,
    generatorVersion: 1,
    preset: 'tempura_demo',
  },
  {
    kind: 'synthetic',
    id: 'synthetic-v1-neon-drift-128-45',
    name: 'Neon Drift · 128 BPM',
    audioPath: null,
    sampleRate: 48000,
    duration: 45.0,
    bpm: 128.0,
    leadIn: 2.0,
    generatorVersion: 1,
    preset: 'neon_drift',
  },
  {
    kind: 'synthetic',
    id: 'synthetic-v1-kyoto-rain-96-44',
    name: 'Kyoto Rain · 96 BPM',
    audioPath: null,
    sampleRate: 48000,
    duration: 44.0,
    bpm: 96.0,
    leadIn: 2.0,
    generatorVersion: 1,
    preset: 'kyoto_rain',
  },
];

function synthesizeMonoPcm(spec: TrackSpec, sampleRate = 24000): Float32Array {
  const frames = Math.max(1, Math.round(spec.duration * sampleRate));
  const mono = new Float32Array(frames);
  const interval = 60.0 / Math.max(40, spec.bpm || 120);
  const leadIn = spec.leadIn ?? 2.0;

  if (spec.preset === 'neon_drift') {
    const bassFreqs = [65.41, 65.41, 77.78, 58.27];
    const arpFreqs = [261.63, 311.13, 392.0, 523.25, 392.0, 311.13, 349.23, 466.16];
    let beat = 0;
    while (true) {
      const beatTime = leadIn + beat * interval;
      if (beatTime >= spec.duration) break;
      const start = Math.round(beatTime * sampleRate);

      const kickLen = Math.min(Math.round(0.14 * sampleRate), frames - start);
      for (let i = 0; i < kickLen; i++) {
        const t = i / sampleRate;
        const freq = 135 * Math.exp(-t * 28) + 46;
        mono[start + i] += Math.sin(2 * Math.PI * freq * t) * Math.exp(-t * 14) * 0.42;
      }
      if (beat % 2 === 1) {
        const snLen = Math.min(Math.round(0.12 * sampleRate), frames - start);
        for (let i = 0; i < snLen; i++) {
          const t = i / sampleRate;
          const noise = Math.sin(i * 12.9898) * 0.5 + Math.cos(i * 78.233) * 0.5;
          mono[start + i] += noise * Math.exp(-t * 24) * 0.24;
        }
      }
      const bassF = bassFreqs[Math.floor(beat / 4) % bassFreqs.length];
      const bassLen = Math.min(Math.round(interval * 0.85 * sampleRate), frames - start);
      for (let i = 0; i < bassLen; i++) {
        const t = i / sampleRate;
        const env = Math.min(1, t / 0.008) * Math.exp(-t * 4.5);
        const saw = 2 * ((t * bassF) % 1) - 1;
        mono[start + i] += saw * env * 0.14;
      }
      for (let sub = 0; sub < 2; sub++) {
        const subStart = Math.round((beatTime + sub * (interval / 2)) * sampleRate);
        const arpF = arpFreqs[(beat * 2 + sub) % arpFreqs.length];
        const arpLen = Math.min(Math.round(interval * 0.42 * sampleRate), frames - subStart);
        for (let i = 0; i < arpLen; i++) {
          const t = i / sampleRate;
          const env = Math.min(1, t / 0.006) * Math.exp(-t * 9);
          mono[subStart + i] += Math.sin(2 * Math.PI * arpF * t) * env * 0.15;
        }
      }
      beat++;
    }
  } else if (spec.preset === 'kyoto_rain') {
    const chords = [
      [261.63, 329.63, 392.0, 493.88],
      [220.0, 261.63, 329.63, 392.0],
      [174.61, 220.0, 261.63, 329.63],
      [196.0, 246.94, 293.66, 349.23],
    ];
    let beat = 0;
    while (true) {
      const beatTime = leadIn + beat * interval;
      if (beatTime >= spec.duration) break;
      const start = Math.round(beatTime * sampleRate);

      const tickLen = Math.min(Math.round(0.08 * sampleRate), frames - start);
      const isDown = beat % 2 === 0;
      for (let i = 0; i < tickLen; i++) {
        const t = i / sampleRate;
        const f = isDown ? 95 * Math.exp(-t * 20) + 48 : 880;
        const amp = isDown ? 0.34 * Math.exp(-t * 18) : 0.22 * Math.exp(-t * 55);
        mono[start + i] += Math.sin(2 * Math.PI * f * t) * amp;
      }

      if (beat % 4 === 0) {
        const chord = chords[Math.floor(beat / 4) % chords.length];
        const chordLen = Math.min(Math.round(interval * 3.6 * sampleRate), frames - start);
        for (let i = 0; i < chordLen; i++) {
          const t = i / sampleRate;
          const env = Math.min(1, t / 0.03) * Math.exp(-t * 1.4);
          let sum = 0;
          for (const freq of chord) {
            sum += Math.sin(2 * Math.PI * freq * t);
          }
          mono[start + i] += (sum / chord.length) * env * 0.24;
        }
      }
      beat++;
    }
  } else {
    const scale = [261.6256, 329.6276, 391.9954, 523.2511, 440.0, 391.9954, 329.6276, 293.6648];
    const clickLen = Math.round(0.045 * sampleRate);
    let beat = 0;
    while (true) {
      const beatTime = leadIn + beat * interval;
      if (beatTime >= spec.duration) break;
      const start = Math.round(beatTime * sampleRate);
      const tickGain = beat % 4 === 0 ? 0.45 : 0.3;
      for (let i = 0; i < clickLen && start + i < frames; i++) {
        const t = i / sampleRate;
        const sig =
          (Math.sin(2 * Math.PI * 1100 * t) + 0.3 * Math.sin(2 * Math.PI * 2310 * t)) *
          Math.exp(-t * 130) *
          Math.min(1, (t * sampleRate) / 8);
        mono[start + i] += sig * tickGain;
      }
      const melLen = Math.min(Math.round(interval * 0.8 * sampleRate), frames - start);
      const freq = scale[beat % scale.length];
      for (let i = 0; i < melLen; i++) {
        const t = i / sampleRate;
        const env = Math.min(1, t / 0.012) * Math.exp(-t * 5);
        mono[start + i] += 0.14 * Math.sin(2 * Math.PI * freq * t) * env;
      }
      beat++;
    }
  }

  const fade = Math.min(frames, Math.round(sampleRate * 0.04));
  for (let i = 0; i < fade; i++) {
    mono[frames - fade + i] *= 1 - i / fade;
  }
  return mono;
}

function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  const win = window as unknown as { __tempuraAudioCtx?: AudioContext };
  if (!win.__tempuraAudioCtx) {
    try {
      win.__tempuraAudioCtx = new Ctor({ latencyHint: 'interactive' });
    } catch {
      win.__tempuraAudioCtx = new Ctor();
    }
  }
  return win.__tempuraAudioCtx;
}

export function buildLoadedSyntheticTrack(spec: TrackSpec): LoadedAudioTrack {
  const sampleRate = 24000;
  const mono = synthesizeMonoPcm(spec, sampleRate);
  const ctx = getSharedAudioContext();
  let buffer: AudioBuffer | null = null;
  if (ctx) {
    buffer = ctx.createBuffer(1, mono.length, sampleRate);
    buffer.getChannelData(0).set(mono);
  }
  const radar = buildRhythmRadar(mono, sampleRate, 0.02);
  const grid = analyzePcmOnsets(mono, sampleRate, spec.id, spec.duration);
  return {
    spec: { ...spec, sampleRate },
    buffer,
    mono,
    radar,
    grid,
  };
}

async function decodeBufferWithFallback(
  ctx: AudioContext,
  arrayBuffer: ArrayBuffer,
  labelName: string
): Promise<AudioBuffer> {
  let decoded: AudioBuffer | null = null;
  try {
    decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
  } catch {
    const fallbackPcm = decodeAiffPcm(arrayBuffer) ?? decodeWavPcm(arrayBuffer);
    if (fallbackPcm && fallbackPcm.channels.length > 0) {
      const frameCount = fallbackPcm.channels[0].length;
      const buf = ctx.createBuffer(
        fallbackPcm.channels.length,
        frameCount,
        fallbackPcm.sampleRate
      );
      for (let ch = 0; ch < fallbackPcm.channels.length; ch++) {
        buf.copyToChannel(new Float32Array(fallbackPcm.channels[ch]), ch);
      }
      decoded = buf;
    }
  }

  if (!decoded) {
    throw new Error(
      `Не удалось декодировать «${labelName}». Поддерживаются: ${AUDIO_FORMATS_LABEL}.`
    );
  }
  return decoded;
}

function buildLoadedFromDecodedBuffer(
  decoded: AudioBuffer,
  id: string,
  name: string,
  audioPath: string | null,
  formatLabel?: string
): LoadedAudioTrack {
  const length = decoded.length;
  const channels = decoded.numberOfChannels;
  const mono = new Float32Array(length);
  for (let ch = 0; ch < channels; ch++) {
    const data = decoded.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      mono[i] += data[i] / channels;
    }
  }

  const radar = buildRhythmRadar(mono, decoded.sampleRate, 0.02);
  const grid = analyzePcmOnsets(mono, decoded.sampleRate, id, decoded.duration);

  const spec: TrackSpec = {
    kind: 'file',
    id,
    name,
    audioPath,
    sampleRate: decoded.sampleRate,
    duration: decoded.duration,
    bpm: grid.tempoBpm ?? 120,
    leadIn: 0,
    formatLabel,
  };

  return {
    spec,
    buffer: decoded,
    mono,
    radar,
    grid,
  };
}

export async function decodeUserAudioFile(file: File): Promise<LoadedAudioTrack> {
  const ctx = getSharedAudioContext();
  if (!ctx) {
    throw new Error('Web Audio API недоступен в этом браузере.');
  }
  const arrayBuffer = await file.arrayBuffer();

  let hashHex = `${file.name}-${file.size}-${file.lastModified}`;
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', arrayBuffer);
    hashHex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  const decoded = await decodeBufferWithFallback(ctx, arrayBuffer, file.name);
  const cleanName = file.name.replace(/\.[^.]+$/, '') || 'Custom Track';
  const formatLabel = detectAudioFormatLabel(file.name, file.type);
  const id = `file-${hashHex.slice(0, 16)}`;

  const loaded = buildLoadedFromDecodedBuffer(decoded, id, cleanName, file.name, formatLabel);
  // Persist audio blob into IndexedDB asynchronously so user tracks survive reload
  void saveAudioBlob(id, loaded.spec, file, file.type || 'audio/mpeg');
  return loaded;
}

export async function decodeStoredAudioBlob(
  blob: Blob,
  spec: TrackSpec
): Promise<LoadedAudioTrack> {
  const ctx = getSharedAudioContext();
  if (!ctx) {
    throw new Error('Web Audio API недоступен в этом браузере.');
  }
  const arrayBuffer = await blob.arrayBuffer();
  const decoded = await decodeBufferWithFallback(ctx, arrayBuffer, spec.name);
  const loaded = buildLoadedFromDecodedBuffer(
    decoded,
    spec.id,
    spec.name,
    spec.audioPath,
    spec.formatLabel
  );
  // Preserve original spec metadata (bpm override etc.) if compatible
  loaded.spec = {
    ...loaded.spec,
    bpm: spec.bpm || loaded.spec.bpm,
    leadIn: spec.leadIn ?? loaded.spec.leadIn,
  };
  return loaded;
}

/**
 * Hardware-clocked Web Audio playback transport with variable playbackRate (0.5..1.5),
 * stereo vocal center-cut suppressor, guide melody synth, and monotonic clock fallback.
 */
export class WebAudioTransport {
  private ctx: AudioContext | null;
  private gainNode: GainNode | null = null;
  private directGainNode: GainNode | null = null;
  private vocalCutGainNode: GainNode | null = null;
  private vocalSplitter: ChannelSplitterNode | null = null;
  private vocalInvertR: GainNode | null = null;
  private vocalSideFilter: BiquadFilterNode | null = null;
  private vocalBassFilter: BiquadFilterNode | null = null;
  private sourceNode: AudioBufferSourceNode | null = null;
  private buffer: AudioBuffer | null;
  public readonly duration: number;

  private state: 'stopped' | 'playing' | 'paused' | 'finished' = 'stopped';
  private anchorCtxTime = 0;
  private anchorPerfTime = 0;
  private anchorSongTime = 0;
  private lastPerfTime = 0;
  private smoothedSongTime = 0;
  private volume = 0.65;
  private muted = false;
  private playbackRate = 1.0;
  private vocalCut = false;
  private fadeTimerId: number | null = null;

  constructor(
    buffer: AudioBuffer | null,
    duration: number,
    volume = 0.65,
    muted = false,
    playbackRate = 1.0,
    vocalCut = false
  ) {
    this.ctx = getSharedAudioContext();
    this.buffer = buffer;
    this.duration = duration;
    this.volume = Math.max(0, Math.min(1, volume));
    this.muted = muted;
    this.playbackRate = Math.max(0.5, Math.min(1.5, Number.isFinite(playbackRate) ? playbackRate : 1.0));
    this.vocalCut = Boolean(vocalCut);

    if (this.ctx) {
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = muted ? 0 : this.volume;
      this.gainNode.connect(this.ctx.destination);

      this.directGainNode = this.ctx.createGain();
      this.vocalCutGainNode = this.ctx.createGain();
      this.directGainNode.connect(this.gainNode);
      this.vocalCutGainNode.connect(this.gainNode);

      // Stereo center-cut vocal suppressor (L - R highpassed >180Hz + summed bass <180Hz)
      this.vocalSplitter = this.ctx.createChannelSplitter(2);
      this.vocalInvertR = this.ctx.createGain();
      this.vocalInvertR.gain.value = -1;

      this.vocalSideFilter = this.ctx.createBiquadFilter();
      this.vocalSideFilter.type = 'highpass';
      this.vocalSideFilter.frequency.value = 185;
      this.vocalSideFilter.Q.value = 0.7;

      this.vocalBassFilter = this.ctx.createBiquadFilter();
      this.vocalBassFilter.type = 'lowpass';
      this.vocalBassFilter.frequency.value = 185;
      this.vocalBassFilter.Q.value = 0.7;

      this.vocalSplitter.connect(this.vocalSideFilter, 0);
      this.vocalSplitter.connect(this.vocalInvertR, 1);
      this.vocalInvertR.connect(this.vocalSideFilter);
      this.vocalSideFilter.connect(this.vocalCutGainNode);

      // Preserve mono sub-bass / kick body
      this.vocalSplitter.connect(this.vocalBassFilter, 0);
      this.vocalBassFilter.connect(this.vocalCutGainNode);

      this.applyVocalCutGains(0);
    }
  }

  private applyVocalCutGains(rampSec = 0.04): void {
    if (!this.ctx || !this.directGainNode || !this.vocalCutGainNode) return;
    const stereoAvailable = Boolean(this.buffer && this.buffer.numberOfChannels >= 2);
    const activeCut = this.vocalCut && stereoAvailable;
    const now = this.ctx.currentTime;

    this.directGainNode.gain.cancelScheduledValues(now);
    this.vocalCutGainNode.gain.cancelScheduledValues(now);

    if (rampSec > 0.005) {
      this.directGainNode.gain.setValueAtTime(this.directGainNode.gain.value, now);
      this.vocalCutGainNode.gain.setValueAtTime(this.vocalCutGainNode.gain.value, now);
      this.directGainNode.gain.linearRampToValueAtTime(activeCut ? 0 : 1, now + rampSec);
      this.vocalCutGainNode.gain.linearRampToValueAtTime(activeCut ? 1.15 : 0, now + rampSec);
    } else {
      this.directGainNode.gain.setValueAtTime(activeCut ? 0 : 1, now);
      this.vocalCutGainNode.gain.setValueAtTime(activeCut ? 1.15 : 0, now);
    }
  }

  private clearFadeTimer(): void {
    if (this.fadeTimerId !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.fadeTimerId);
      this.fadeTimerId = null;
    }
  }

  getVolume(): number {
    return this.volume;
  }

  isMuted(): boolean {
    return this.muted;
  }

  getEffectiveGain(): number {
    return this.muted ? 0 : this.volume;
  }

  getPlaybackRate(): number {
    return this.playbackRate;
  }

  isVocalCut(): boolean {
    return this.vocalCut;
  }

  hasStereoVocalCutSupport(): boolean {
    return Boolean(this.buffer && this.buffer.numberOfChannels >= 2);
  }

  setVocalCut(enabled: boolean): void {
    this.vocalCut = Boolean(enabled);
    this.applyVocalCutGains(0.05);
  }

  setPlaybackRate(rate: number): void {
    const clamped = Math.max(0.5, Math.min(1.5, Number.isFinite(rate) ? rate : 1.0));
    if (Math.abs(clamped - this.playbackRate) < 1e-4) return;
    if (this.state === 'playing') {
      const { songTime } = this.snapshot();
      const nowPerf = performance.now() / 1000;
      this.anchorSongTime = songTime;
      this.smoothedSongTime = songTime;
      this.anchorPerfTime = nowPerf;
      this.lastPerfTime = nowPerf;
      this.anchorCtxTime = this.ctx?.currentTime ?? nowPerf;
      if (this.sourceNode && this.ctx) {
        try {
          this.sourceNode.playbackRate.setValueAtTime(clamped, this.ctx.currentTime);
        } catch {
          // ignore
        }
      }
    }
    this.playbackRate = clamped;
  }

  setVolume(volume: number, muted: boolean): void {
    this.volume = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 0.65));
    this.muted = muted;
    if (this.gainNode && this.ctx) {
      const now = this.ctx.currentTime;
      const target = this.muted ? 0 : this.volume;
      this.gainNode.gain.cancelScheduledValues(now);
      this.gainNode.gain.setValueAtTime(this.gainNode.gain.value, now);
      this.gainNode.gain.linearRampToValueAtTime(target, now + 0.03);
      if (this.state === 'playing' && this.ctx.state === 'suspended') {
        this.ensureAudioStarted();
      }
    }
  }

  private stopSource(): void {
    if (this.sourceNode) {
      try {
        this.sourceNode.stop();
        this.sourceNode.disconnect();
      } catch {
        // ignore if already stopped
      }
      this.sourceNode = null;
    }
  }

  private startSourceAt(offsetSec: number, fadeInSec = 0): void {
    this.stopSource();
    if (!this.ctx || !this.gainNode || !this.buffer) return;
    if (this.ctx.state === 'suspended') {
      void this.ctx
        .resume()
        .then(() => {
          if (this.state === 'playing' && !this.sourceNode) {
            const { songTime } = this.snapshot();
            this.startSourceAt(songTime, fadeInSec);
          }
        })
        .catch(() => {});
      return;
    }
    const targetGain = this.muted ? 0 : this.volume;
    const now = this.ctx.currentTime;
    this.gainNode.gain.cancelScheduledValues(now);
    if (fadeInSec > 0.01 && targetGain > 0) {
      this.gainNode.gain.setValueAtTime(0.0001, now);
      this.gainNode.gain.linearRampToValueAtTime(targetGain, now + fadeInSec);
    } else {
      this.gainNode.gain.setValueAtTime(targetGain, now);
    }

    this.applyVocalCutGains(0);
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.setValueAtTime(this.playbackRate, now);
    if (this.directGainNode) {
      src.connect(this.directGainNode);
    }
    if (this.vocalSplitter && this.buffer.numberOfChannels >= 2) {
      src.connect(this.vocalSplitter);
    }
    const safeOffset = Math.max(0, Math.min(this.duration, offsetSec));
    src.start(0, safeOffset);
    this.sourceNode = src;
  }

  ensureAudioStarted(): void {
    if (this.state !== 'playing' || !this.ctx) return;
    if (this.ctx.state === 'suspended') {
      void this.ctx
        .resume()
        .then(() => {
          if (this.state === 'playing' && !this.sourceNode) {
            const { songTime } = this.snapshot();
            const nowPerf = performance.now() / 1000;
            this.anchorSongTime = songTime;
            this.anchorPerfTime = nowPerf;
            this.lastPerfTime = nowPerf;
            this.smoothedSongTime = songTime;
            this.anchorCtxTime = this.ctx?.currentTime ?? nowPerf;
            this.startSourceAt(songTime, 0.12);
          }
        })
        .catch(() => {});
    } else if (!this.sourceNode) {
      const { songTime } = this.snapshot();
      this.startSourceAt(songTime, 0.1);
    }
  }

  play(fadeInSec = 0): void {
    this.clearFadeTimer();
    if (this.state === 'playing') return;
    const pos = this.state === 'finished' ? 0 : this.anchorSongTime;
    const nowPerf = performance.now() / 1000;
    this.anchorSongTime = pos;
    this.anchorPerfTime = nowPerf;
    this.lastPerfTime = nowPerf;
    this.smoothedSongTime = pos;
    this.anchorCtxTime = this.ctx?.currentTime ?? nowPerf;
    this.state = 'playing';
    this.startSourceAt(pos, fadeInSec);
  }

  pause(): void {
    this.clearFadeTimer();
    if (this.state !== 'playing') return;
    const { songTime } = this.snapshot();
    this.anchorSongTime = songTime;
    this.smoothedSongTime = songTime;
    this.state = 'paused';
    this.stopSource();
  }

  fadeOutAndPause(fadeOutSec = 0.24): void {
    this.clearFadeTimer();
    if (this.state !== 'playing') return;
    if (this.gainNode && this.ctx && this.ctx.state === 'running' && fadeOutSec > 0.02) {
      const now = this.ctx.currentTime;
      this.gainNode.gain.cancelScheduledValues(now);
      this.gainNode.gain.setValueAtTime(this.gainNode.gain.value, now);
      this.gainNode.gain.linearRampToValueAtTime(0.0001, now + fadeOutSec);
      if (typeof window !== 'undefined') {
        this.fadeTimerId = window.setTimeout(() => {
          this.fadeTimerId = null;
          this.pause();
          if (this.gainNode && this.ctx) {
            this.gainNode.gain.setValueAtTime(this.getEffectiveGain(), this.ctx.currentTime);
          }
        }, Math.round(fadeOutSec * 1000));
        return;
      }
    }
    this.pause();
  }

  fadeOutAndDispose(fadeOutSec = 0.24): void {
    this.clearFadeTimer();
    if (
      this.state === 'playing' &&
      this.gainNode &&
      this.ctx &&
      this.ctx.state === 'running' &&
      fadeOutSec > 0.02 &&
      typeof window !== 'undefined'
    ) {
      const now = this.ctx.currentTime;
      this.gainNode.gain.cancelScheduledValues(now);
      this.gainNode.gain.setValueAtTime(this.gainNode.gain.value, now);
      this.gainNode.gain.linearRampToValueAtTime(0.0001, now + fadeOutSec);
      this.fadeTimerId = window.setTimeout(() => {
        this.fadeTimerId = null;
        this.dispose();
      }, Math.round(fadeOutSec * 1000));
      return;
    }
    this.dispose();
  }

  seek(timeSec: number): number {
    const clamped = Math.max(0, Math.min(this.duration, timeSec));
    const wasPlaying = this.state === 'playing';
    const nowPerf = performance.now() / 1000;
    this.stopSource();
    this.anchorSongTime = clamped;
    this.anchorPerfTime = nowPerf;
    this.lastPerfTime = nowPerf;
    this.smoothedSongTime = clamped;
    this.anchorCtxTime = this.ctx?.currentTime ?? nowPerf;
    if (wasPlaying) {
      this.state = 'playing';
      this.startSourceAt(clamped, 0.08);
    } else if (this.state === 'finished' && clamped < this.duration) {
      this.state = 'paused';
    }
    return clamped;
  }

  rewind(seconds = 5.0): number {
    const { songTime } = this.snapshot();
    return this.seek(Math.max(0, songTime - seconds));
  }

  snapshot(): { songTime: number; state: 'stopped' | 'playing' | 'paused' | 'finished' } {
    if (this.state !== 'playing') {
      return { songTime: this.anchorSongTime, state: this.state };
    }
    const nowPerf = performance.now() / 1000;
    const stepDt = Math.max(0, Math.min(0.1, nowPerf - this.lastPerfTime)) * this.playbackRate;
    this.lastPerfTime = nowPerf;

    const prevSmoothed = this.smoothedSongTime;
    let candidate = prevSmoothed + stepDt;

    if (this.ctx && this.ctx.state === 'running') {
      const ctxElapsed = (this.ctx.currentTime - this.anchorCtxTime) * this.playbackRate;
      if (ctxElapsed > 0.006) {
        const ctxPos = this.anchorSongTime + ctxElapsed;
        const drift = ctxPos - candidate;
        if (Math.abs(drift) > 0.085) {
          candidate = ctxPos;
        } else {
          candidate += drift * Math.min(0.25, stepDt * 4.0);
        }
      }
    }

    const pos = Math.max(prevSmoothed, candidate);
    this.smoothedSongTime = pos;

    if (pos >= this.duration) {
      this.anchorSongTime = this.duration;
      this.smoothedSongTime = this.duration;
      this.state = 'finished';
      this.stopSource();
      return { songTime: this.duration, state: 'finished' };
    }
    return { songTime: pos, state: 'playing' };
  }

  /**
   * Soft guide melody synth note (for Karaoke melody learning / timeline editor preview).
   */
  triggerGuideMidi(midi: number, durationSec = 0.22, gainScale = 0.3): void {
    if (this.muted || gainScale <= 0.01 || !this.ctx || this.ctx.state !== 'running') return;
    const freq = midiToHz(midi);
    if (!Number.isFinite(freq) || freq < 55 || freq > 1800) return;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, now);

    const peak = Math.max(0.0001, Math.min(0.32, 0.24 * gainScale * Math.max(0.2, this.volume)));
    const dur = Math.max(0.07, Math.min(0.85, durationSec));
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(peak, now + 0.018);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.onended = () => {
      osc.disconnect();
      g.disconnect();
    };
    osc.start(now);
    osc.stop(now + dur + 0.015);
  }

  triggerHitTick(
    grade: 'Perfect' | 'Great' | 'Good' | 'Tap' = 'Tap',
    instrument: 'percussion' | 'melody' = 'percussion'
  ): void {
    if (this.muted || !this.ctx || !this.gainNode || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    const jitter = 0.97 + Math.random() * 0.06;

    if (instrument === 'melody') {
      const baseFreq =
        grade === 'Perfect' ? 880 : grade === 'Great' ? 784 : grade === 'Good' ? 659.25 : 740;
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(baseFreq * jitter, now);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.25 * jitter, now + 0.045);
      g.gain.setValueAtTime(Math.max(0.0001, 0.15 * this.volume), now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
      osc.start(now);
      osc.stop(now + 0.08);
    } else {
      const baseFreq =
        grade === 'Perfect' ? 1640 : grade === 'Great' ? 1380 : grade === 'Good' ? 1120 : 1480;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(baseFreq * jitter, now);
      osc.frequency.exponentialRampToValueAtTime(420, now + 0.028);
      g.gain.setValueAtTime(Math.max(0.0001, 0.16 * this.volume), now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.036);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
      osc.start(now);
      osc.stop(now + 0.04);
    }
  }

  triggerMetronomeTick(accent = false): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 1320 : 980, now);
    g.gain.setValueAtTime(Math.max(0.0001, (accent ? 0.24 : 0.16) * this.volume), now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.048);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.onended = () => {
      osc.disconnect();
      g.disconnect();
    };
    osc.start(now);
    osc.stop(now + 0.052);
  }

  dispose(): void {
    this.clearFadeTimer();
    this.stopSource();
    for (const node of [
      this.directGainNode,
      this.vocalCutGainNode,
      this.vocalSplitter,
      this.vocalInvertR,
      this.vocalSideFilter,
      this.vocalBassFilter,
      this.gainNode,
    ]) {
      if (node) {
        try {
          node.disconnect();
        } catch {
          // ignore
        }
      }
    }
    this.directGainNode = null;
    this.vocalCutGainNode = null;
    this.vocalSplitter = null;
    this.vocalInvertR = null;
    this.vocalSideFilter = null;
    this.vocalBassFilter = null;
    this.gainNode = null;
  }
}
