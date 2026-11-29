import * as THREE from 'three';

export const TRACK_SPEED = 20.0; // world units per second
export const TRACK_WIDTH = 4.8;

export interface TrackFrame {
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  bankRad: number;
}

export interface TrackSplineTable {
  minTime: number;
  maxTime: number;
  step: number;
  count: number;
  positions: Float32Array;
  tangents: Float32Array;
  rights: Float32Array;
  ups: Float32Array;
  banks: Float32Array;
}

function hashSeed(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

/**
 * Generates a winding, non-linear 3D spline ribbon with sweeping S-curves,
 * elevation climbs/drops, and natural corner banking (like Melody's Escape 2).
 */
export function buildTrackSplineTable(
  duration: number,
  trackId = 'default',
  step = 0.05
): TrackSplineTable {
  const minTime = -4.0;
  const maxTime = Math.max(12, duration + 10.0);
  const phase = hashSeed(trackId) * Math.PI * 2;

  // Coarse Catmull-Rom control points every 0.8s for organic sweeping curves
  const ctrlPts: THREE.Vector3[] = [];
  const ctrlStep = 0.8;
  for (let t = minTime; t <= maxTime + ctrlStep; t += ctrlStep) {
    // Smooth curve ramp so the sweeping S-curve and hills are immediately visible ahead from t=0
    const ramp = THREE.MathUtils.smoothstep(t, -0.5, 2.0);
    const x =
      ramp *
      (16.0 * Math.sin(t * 0.14 + phase) +
        8.5 * Math.sin(t * 0.31 + phase * 1.7 + 1.1) +
        4.2 * Math.cos(t * 0.075 - phase * 0.5));
    const y =
      6.5 +
      ramp *
        (4.8 * Math.sin(t * 0.19 + phase * 0.6 + 0.35) +
          2.6 * Math.cos(t * 0.36 - phase * 1.1) +
          1.4 * Math.sin(t * 0.53));
    const z = -t * TRACK_SPEED;
    ctrlPts.push(new THREE.Vector3(x, y, z));
  }

  const curve = new THREE.CatmullRomCurve3(ctrlPts, false, 'centripetal', 0.5);
  const span = maxTime - minTime;
  const count = Math.ceil(span / step) + 1;

  const positions = new Float32Array(count * 3);
  const tangents = new Float32Array(count * 3);
  const rights = new Float32Array(count * 3);
  const ups = new Float32Array(count * 3);
  const banks = new Float32Array(count);

  const worldUp = new THREE.Vector3(0, 1, 0);
  const p = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const prevTan = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const qBank = new THREE.Quaternion();

  let smoothedBank = 0;

  for (let i = 0; i < count; i++) {
    const u = Math.min(1, i / Math.max(1, count - 1));
    curve.getPoint(u, p);
    curve.getTangent(u, tan).normalize();

    if (i === 0) {
      prevTan.copy(tan);
    }

    // Horizontal turn rate -> smooth aerodynamic banking into turns
    const crossY = prevTan.x * tan.z - prevTan.z * tan.x;
    const targetBank = THREE.MathUtils.clamp(-crossY * 26.0, -0.34, 0.34);
    smoothedBank = smoothedBank * 0.88 + targetBank * 0.12;
    prevTan.copy(tan);

    right.crossVectors(tan, worldUp).normalize();
    if (right.lengthSq() < 1e-6) {
      right.set(1, 0, 0);
    }
    up.crossVectors(right, tan).normalize();

    // Apply banking roll around forward tangent
    qBank.setFromAxisAngle(tan, smoothedBank);
    right.applyQuaternion(qBank).normalize();
    up.applyQuaternion(qBank).normalize();

    const o = i * 3;
    positions[o] = p.x;
    positions[o + 1] = p.y;
    positions[o + 2] = p.z;

    tangents[o] = tan.x;
    tangents[o + 1] = tan.y;
    tangents[o + 2] = tan.z;

    rights[o] = right.x;
    rights[o + 1] = right.y;
    rights[o + 2] = right.z;

    ups[o] = up.x;
    ups[o + 1] = up.y;
    ups[o + 2] = up.z;

    banks[i] = smoothedBank;
  }

  return {
    minTime,
    maxTime,
    step,
    count,
    positions,
    tangents,
    rights,
    ups,
    banks,
  };
}

/**
 * Zero-allocation O(1) track frame lookup with linear interpolation.
 */
export function sampleTrackFrame(
  table: TrackSplineTable,
  timeSec: number,
  out: TrackFrame
): TrackFrame {
  const clamped = Math.max(table.minTime, Math.min(table.maxTime, timeSec));
  const f = (clamped - table.minTime) / table.step;
  const i0 = Math.min(table.count - 1, Math.max(0, Math.floor(f)));
  const i1 = Math.min(table.count - 1, i0 + 1);
  const alpha = f - i0;
  const o0 = i0 * 3;
  const o1 = i1 * 3;

  out.position.set(
    table.positions[o0] + (table.positions[o1] - table.positions[o0]) * alpha,
    table.positions[o0 + 1] + (table.positions[o1 + 1] - table.positions[o0 + 1]) * alpha,
    table.positions[o0 + 2] + (table.positions[o1 + 2] - table.positions[o0 + 2]) * alpha
  );
  out.tangent
    .set(
      table.tangents[o0] + (table.tangents[o1] - table.tangents[o0]) * alpha,
      table.tangents[o0 + 1] + (table.tangents[o1 + 1] - table.tangents[o0 + 1]) * alpha,
      table.tangents[o0 + 2] + (table.tangents[o1 + 2] - table.tangents[o0 + 2]) * alpha
    )
    .normalize();
  out.right
    .set(
      table.rights[o0] + (table.rights[o1] - table.rights[o0]) * alpha,
      table.rights[o0 + 1] + (table.rights[o1 + 1] - table.rights[o0 + 1]) * alpha,
      table.rights[o0 + 2] + (table.rights[o1 + 2] - table.rights[o0 + 2]) * alpha
    )
    .normalize();
  out.up
    .set(
      table.ups[o0] + (table.ups[o1] - table.ups[o0]) * alpha,
      table.ups[o0 + 1] + (table.ups[o1 + 1] - table.ups[o0 + 1]) * alpha,
      table.ups[o0 + 2] + (table.ups[o1 + 2] - table.ups[o0 + 2]) * alpha
    )
    .normalize();
  out.bankRad = table.banks[i0] + (table.banks[i1] - table.banks[i0]) * alpha;
  return out;
}

/**
 * Maps a note lane onto the ribbon lateral offset.
 * In dual-instrument mode, Percussion (even lanes) and Melody (odd lanes)
 * glide on distinct harmonic streams along the curved 3D ribbon without forcing specific keys.
 */
export function laneToRibbonOffset(lane: number, laneCount: number, anyKeyMode: boolean): number {
  if (anyKeyMode) {
    // Dual-instrument choreography: Percussion stream on left-center, Melody stream on right-center
    const isMelody = lane % 2 === 1;
    const subJitter = ((Math.floor(lane / 2) % 2) - 0.5) * 0.45;
    return (isMelody ? 1.15 : -1.15) + subJitter;
  }
  if (laneCount <= 1) return 0;
  const norm = lane / (laneCount - 1) - 0.5;
  return norm * (TRACK_WIDTH * 0.72);
}
