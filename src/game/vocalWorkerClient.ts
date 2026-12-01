import { buildVocalRadar } from './karaokePitch';
import type { VocalRadarData } from './types';
import type { VocalWorkerMessage } from './vocalRadar.worker';

let sharedWorker: Worker | null = null;
let nextRequestId = 1;

interface PendingJob {
  resolve: (data: VocalRadarData) => void;
  reject: (err: Error) => void;
  onProgress?: (progress: number) => void;
}

const pending = new Map<number, PendingJob>();

function getWorker(): Worker | null {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') {
    return null;
  }
  if (!sharedWorker) {
    try {
      sharedWorker = new Worker(new URL('./vocalRadar.worker.ts', import.meta.url), {
        type: 'module',
      });
      sharedWorker.onmessage = (e: MessageEvent<VocalWorkerMessage>) => {
        const msg = e.data;
        const job = pending.get(msg.id);
        if (!job) return;
        if (msg.type === 'progress') {
          job.onProgress?.(msg.progress);
        } else if (msg.type === 'done') {
          pending.delete(msg.id);
          job.onProgress?.(1);
          job.resolve({
            times: msg.times,
            rms: msg.rms,
            midi: msg.midi,
            confidence: msg.confidence,
            flux: msg.flux,
            step: msg.step,
            duration: msg.duration,
          });
        }
      };
      sharedWorker.onerror = () => {
        for (const [id, job] of pending.entries()) {
          pending.delete(id);
          job.reject(new Error('Vocal worker error'));
        }
        sharedWorker?.terminate();
        sharedWorker = null;
      };
    } catch {
      sharedWorker = null;
    }
  }
  return sharedWorker;
}

export function extractVocalRadarOffThread(
  mono: Float32Array,
  sampleRate: number,
  stepSec = 0.02,
  onProgress?: (progress: number) => void
): Promise<VocalRadarData> {
  const worker = getWorker();
  if (!worker) {
    onProgress?.(0.5);
    const syncRes = buildVocalRadar(mono, sampleRate, stepSec);
    onProgress?.(1);
    return Promise.resolve(syncRes);
  }

  const id = nextRequestId++;
  // Copy mono buffer so caller's `track.mono` stays intact without detaching!
  const copy = new Float32Array(mono);

  return new Promise<VocalRadarData>((resolve) => {
    pending.set(id, {
      resolve,
      reject: () => {
        // Fallback to synchronous YIN if worker fails
        const fallback = buildVocalRadar(mono, sampleRate, stepSec);
        onProgress?.(1);
        resolve(fallback);
      },
      onProgress,
    });
    try {
      worker.postMessage({ id, mono: copy, sampleRate, stepSec }, [copy.buffer]);
    } catch {
      pending.delete(id);
      const fallback = buildVocalRadar(mono, sampleRate, stepSec);
      onProgress?.(1);
      resolve(fallback);
    }
  });
}
