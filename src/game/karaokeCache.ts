import type { LoadedAudioTrack } from './audioEngine';
import { buildVocalRadar } from './karaokePitch';
import type { VocalRadarData } from './types';
import { extractVocalRadarOffThread } from './vocalWorkerClient';

const vocalRadarCache = new WeakMap<LoadedAudioTrack, VocalRadarData>();
const inFlightRadar = new WeakMap<LoadedAudioTrack, Promise<VocalRadarData>>();

/**
 * Synchronous cached lookup (used in unit tests or when contour is already computed).
 */
export function getTrackVocalRadar(track: LoadedAudioTrack): VocalRadarData {
  const existing = vocalRadarCache.get(track);
  if (existing) return existing;
  const computed = buildVocalRadar(track.mono, track.spec.sampleRate, 0.02);
  vocalRadarCache.set(track, computed);
  return computed;
}

export function hasCachedVocalRadar(track: LoadedAudioTrack): boolean {
  return vocalRadarCache.has(track);
}

/**
 * Off-thread Web Worker vocal pitch contour extraction with progress reporting and deduplication.
 */
export function getTrackVocalRadarAsync(
  track: LoadedAudioTrack,
  onProgress?: (progress: number) => void
): Promise<VocalRadarData> {
  const cached = vocalRadarCache.get(track);
  if (cached) {
    onProgress?.(1);
    return Promise.resolve(cached);
  }
  const existingPromise = inFlightRadar.get(track);
  if (existingPromise) {
    return existingPromise.then((res) => {
      onProgress?.(1);
      return res;
    });
  }
  const job = extractVocalRadarOffThread(track.mono, track.spec.sampleRate, 0.02, onProgress).then(
    (data) => {
      vocalRadarCache.set(track, data);
      inFlightRadar.delete(track);
      return data;
    }
  );
  inFlightRadar.set(track, job);
  return job;
}
