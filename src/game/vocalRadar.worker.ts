import { detectPitchYIN } from './karaokePitch';

export interface VocalWorkerRequest {
  id: number;
  mono: Float32Array;
  sampleRate: number;
  stepSec: number;
}

export type VocalWorkerMessage =
  | { id: number; type: 'progress'; progress: number }
  | {
      id: number;
      type: 'done';
      times: Float32Array;
      rms: Float32Array;
      midi: Float32Array;
      confidence: Float32Array;
      flux: Float32Array;
      step: number;
      duration: number;
    };

self.onmessage = (e: MessageEvent<VocalWorkerRequest>) => {
  const { id, mono, sampleRate, stepSec } = e.data;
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

  const progressChunk = Math.max(40, Math.floor(count / 12));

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

    if (i > 0 && i % progressChunk === 0) {
      self.postMessage({
        id,
        type: 'progress',
        progress: Math.min(0.95, i / count),
      } satisfies VocalWorkerMessage);
    }
  }

  let maxFlux = 1e-6;
  for (let i = 0; i < count; i++) {
    rms[i] /= maxRms;
    if (flux[i] > maxFlux) maxFlux = flux[i];
  }
  for (let i = 0; i < count; i++) {
    flux[i] = Math.min(1, flux[i] / maxFlux);
  }

  const msg: VocalWorkerMessage = {
    id,
    type: 'done',
    times,
    rms,
    midi,
    confidence,
    flux,
    step: stepFrames / sampleRate,
    duration,
  };

  (self as unknown as { postMessage: (m: unknown, transfer?: Transferable[]) => void }).postMessage(
    msg,
    [times.buffer, rms.buffer, midi.buffer, confidence.buffer, flux.buffer]
  );
};
