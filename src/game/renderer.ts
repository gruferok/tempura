import { LANE_COLORS, getNoteInstrument, keyLabel, noteEnd } from './chart';
import type { NoteState } from './judge';
import type { InputMode, JudgmentGrade, Note, Orientation, RhythmRadarData } from './types';

export interface Particle {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
}

export interface HitErrorMarker {
  active: boolean;
  deltaMs: number;
  age: number;
  color: string;
}

export interface ReceptorRect {
  lane: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PlayfieldVisualState {
  particles: Particle[];
  particleCursor: number;
  hitMarkers: HitErrorMarker[];
  hitMarkerCursor: number;
  laneFlash: Float32Array;
  receptorScale: Float32Array;
  shakeTrauma: number;
  hitstopTimer: number;
  lastHoldSparkTime: number;
  receptorRects: ReceptorRect[];
  cachedBgCtx: CanvasRenderingContext2D | null;
  cachedBgH: number;
  cachedBgGrad: CanvasGradient | null;
  chordMap: Map<number, number[]>;
}

const PARTICLE_POOL_SIZE = 240;
const HIT_MARKER_POOL_SIZE = 24;

export function createPlayfieldVisualState(lanes = 8): PlayfieldVisualState {
  return {
    particles: Array.from({ length: PARTICLE_POOL_SIZE }, () => ({
      active: false,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      life: 0,
      maxLife: 0.4,
      size: 3,
      color: '#51DED1',
    })),
    particleCursor: 0,
    hitMarkers: Array.from({ length: HIT_MARKER_POOL_SIZE }, () => ({
      active: false,
      deltaMs: 0,
      age: 0,
      color: '#51DED1',
    })),
    hitMarkerCursor: 0,
    laneFlash: new Float32Array(lanes),
    receptorScale: new Float32Array(lanes).fill(1),
    shakeTrauma: 0,
    hitstopTimer: 0,
    lastHoldSparkTime: 0,
    receptorRects: [],
    cachedBgCtx: null,
    cachedBgH: -1,
    cachedBgGrad: null,
    chordMap: new Map<number, number[]>(),
  };
}

export function spawnParticles(
  vis: PlayfieldVisualState,
  x: number,
  y: number,
  color: string,
  count: number,
  speedScale = 1.0
): void {
  for (let i = 0; i < count; i++) {
    const p = vis.particles[vis.particleCursor];
    vis.particleCursor = (vis.particleCursor + 1) % PARTICLE_POOL_SIZE;
    const angle = Math.random() * Math.PI * 2;
    const speed = (70 + Math.random() * 210) * speedScale;
    p.active = true;
    p.x = x;
    p.y = y;
    p.vx = Math.cos(angle) * speed;
    p.vy = Math.sin(angle) * speed - 40;
    p.life = 0;
    p.maxLife = 0.28 + Math.random() * 0.25;
    p.size = 2.2 + Math.random() * 3.2;
    p.color = color;
  }
}

export function pushHitErrorMarker(
  vis: PlayfieldVisualState,
  deltaMs: number,
  grade: JudgmentGrade
): void {
  const m = vis.hitMarkers[vis.hitMarkerCursor];
  vis.hitMarkerCursor = (vis.hitMarkerCursor + 1) % HIT_MARKER_POOL_SIZE;
  m.active = true;
  m.deltaMs = Math.max(-90, Math.min(90, deltaMs));
  m.age = 0;
  m.color =
    grade === 'Perfect'
      ? '#51DED1'
      : grade === 'Great'
        ? '#69B2FF'
        : grade === 'Good'
          ? '#FFCD6F'
          : '#FF718B';
}

export function stepVisualEffects(vis: PlayfieldVisualState, dt: number, heldLanes: Set<number>): void {
  for (let i = 0; i < vis.laneFlash.length; i++) {
    const target = heldLanes.has(i) ? 0.72 : 0;
    if (vis.laneFlash[i] > target) {
      vis.laneFlash[i] = Math.max(target, vis.laneFlash[i] - dt * 5.2);
    } else if (vis.laneFlash[i] < target) {
      vis.laneFlash[i] = Math.min(target, vis.laneFlash[i] + dt * 12);
    }
    vis.receptorScale[i] += (1 - vis.receptorScale[i]) * Math.min(1, dt * 18);
  }
  vis.shakeTrauma = Math.max(0, vis.shakeTrauma - dt * 3.5);
  vis.hitstopTimer = Math.max(0, vis.hitstopTimer - dt);

  for (let i = 0; i < PARTICLE_POOL_SIZE; i++) {
    const p = vis.particles[i];
    if (!p.active) continue;
    p.life += dt;
    if (p.life >= p.maxLife) {
      p.active = false;
      continue;
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vx *= Math.pow(0.18, dt);
    p.vy += 320 * dt;
  }

  for (let i = 0; i < HIT_MARKER_POOL_SIZE; i++) {
    const m = vis.hitMarkers[i];
    if (!m.active) continue;
    m.age += dt;
    if (m.age >= 2.2) {
      m.active = false;
    }
  }
}

export function renderTitleBackdrop(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  timeSec: number
): void {
  ctx.clearRect(0, 0, width, height);

  // Subtle deep radial atmosphere
  const grad = ctx.createRadialGradient(
    width * 0.68,
    height * 0.42,
    40,
    width * 0.6,
    height * 0.45,
    Math.max(width, height) * 0.85
  );
  grad.addColorStop(0, '#14223B');
  grad.addColorStop(0.55, '#0D1322');
  grad.addColorStop(1, '#080B13');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Sweeping non-linear S-curve 3D ribbon in the right-center negative space
  const baseCenterX = width * 0.69;
  const bottomY = height * 0.9;
  const topY = height * 0.14;
  const bottomWidth = Math.min(500, width * 0.45);
  const topWidth = bottomWidth * 0.24;

  const ribbonPoint = (persp: number) => {
    const y = topY + (bottomY - topY) * persp;
    const curveOffset =
      Math.sin((1 - persp) * 3.8 + timeSec * 0.65) * (width * 0.085) * (1 - persp * 0.72) +
      Math.cos((1 - persp) * 2.1 - timeSec * 0.4) * (width * 0.03) * (1 - persp * 0.6);
    const halfW = (topWidth + (bottomWidth - topWidth) * persp) * 0.5;
    return { x: baseCenterX + curveOffset, y, halfW };
  };

  ctx.save();
  const steps = 36;
  const leftEdge: Array<{ x: number; y: number }> = [];
  const rightEdge: Array<{ x: number; y: number }> = [];
  const centerLine: Array<{ x: number; y: number }> = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const persp = u * u;
    const pt = ribbonPoint(persp);
    leftEdge.push({ x: pt.x - pt.halfW, y: pt.y });
    rightEdge.push({ x: pt.x + pt.halfW, y: pt.y });
    centerLine.push({ x: pt.x, y: pt.y });
  }

  // Translucent ribbon deck fill
  ctx.beginPath();
  ctx.moveTo(leftEdge[0].x, leftEdge[0].y);
  for (let i = 1; i <= steps; i++) ctx.lineTo(leftEdge[i].x, leftEdge[i].y);
  for (let i = steps; i >= 0; i--) ctx.lineTo(rightEdge[i].x, rightEdge[i].y);
  ctx.closePath();
  const deckGrad = ctx.createLinearGradient(0, topY, 0, bottomY);
  deckGrad.addColorStop(0, 'rgba(20, 32, 62, 0.18)');
  deckGrad.addColorStop(1, 'rgba(16, 26, 48, 0.52)');
  ctx.fillStyle = deckGrad;
  ctx.fill();

  // Glowing cyan (left) & violet (right) ribbon rails
  ctx.strokeStyle = 'rgba(81, 222, 209, 0.35)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  leftEdge.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.stroke();

  ctx.strokeStyle = 'rgba(168, 141, 255, 0.35)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  rightEdge.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.stroke();

  ctx.strokeStyle = 'rgba(235, 241, 253, 0.12)';
  ctx.lineWidth = 1;
  ctx.setLineDash([8, 10]);
  ctx.beginPath();
  centerLine.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.stroke();
  ctx.setLineDash([]);

  // Flowing beat chevrons + Dual-Instrument crystal notes (Percussion Cyan / Melody Violet)
  const beatCount = 10;
  for (let b = 0; b < beatCount; b++) {
    const phase = (timeSec * 0.42 + b / beatCount) % 1;
    const persp = phase * phase;
    const pt = ribbonPoint(persp);
    ctx.strokeStyle = `rgba(105, 178, 255, ${0.05 + persp * 0.18})`;
    ctx.lineWidth = 1 + persp * 1.4;
    ctx.beginPath();
    ctx.moveTo(pt.x - pt.halfW, pt.y);
    ctx.lineTo(pt.x + pt.halfW, pt.y);
    ctx.stroke();

    const isMelody = b % 2 === 1;
    const nx = pt.x + (isMelody ? 0.42 : -0.42) * pt.halfW;
    const r = 4 + persp * 12;
    ctx.fillStyle = isMelody ? '#A88DFF' : '#51DED1';
    ctx.globalAlpha = 0.24 + persp * 0.62;
    ctx.beginPath();
    ctx.moveTo(nx, pt.y - r * 1.25);
    ctx.lineTo(nx + r, pt.y);
    ctx.lineTo(nx, pt.y + r * 1.25);
    ctx.lineTo(nx - r, pt.y);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Gentle equalizer bars along bottom-right
  const barCount = 32;
  const eqWidth = Math.min(440, width * 0.36);
  const eqX0 = baseCenterX - eqWidth / 2;
  const eqBaseY = bottomY + 14;
  ctx.save();
  for (let i = 0; i < barCount; i++) {
    const wave =
      0.5 +
      0.35 * Math.sin(timeSec * 3.1 + i * 0.42) +
      0.15 * Math.cos(timeSec * 5.7 - i * 0.25);
    const barH = 4 + wave * 26;
    const bx = eqX0 + (i / barCount) * eqWidth;
    const bw = Math.max(3, eqWidth / barCount - 4);
    ctx.fillStyle = i % 2 === 0 ? 'rgba(81, 222, 209, 0.22)' : 'rgba(168, 141, 255, 0.18)';
    roundRectPath(ctx, bx, eqBaseY - barH, bw, barH, 2);
    ctx.fill();
  }
  ctx.restore();
}

export interface GameplayRenderOptions {
  width: number;
  height: number;
  keys: string[];
  notes: Note[];
  states?: NoteState[];
  displayTime: number;
  scrollSeconds: number;
  orientation: Orientation;
  inputMode?: InputMode;
  heldLanes: Set<number>;
  bpm: number;
  leadIn: number;
  vis: PlayfieldVisualState;
  radar?: RhythmRadarData | null;
  showRadar?: boolean;
  isRecording?: boolean;
  isPunchIn?: boolean;
  activeRecordLane?: number | null;
}

export function renderGameplayCanvas(
  ctx: CanvasRenderingContext2D,
  opts: GameplayRenderOptions
): void {
  const {
    width,
    height,
    keys,
    notes,
    states,
    displayTime,
    scrollSeconds,
    orientation,
    inputMode = 'strict_lanes',
    heldLanes,
    bpm,
    leadIn,
    vis,
    radar,
    showRadar,
    isRecording,
    isPunchIn,
    activeRecordLane = null,
  } = opts;

  ctx.clearRect(0, 0, width, height);

  // Cached vertical background gradient (rebuilt only on height/context change)
  if (vis.cachedBgCtx !== ctx || vis.cachedBgH !== height || !vis.cachedBgGrad) {
    const bg = ctx.createLinearGradient(0, 0, 0, height);
    bg.addColorStop(0, '#090D18');
    bg.addColorStop(1, '#10172A');
    vis.cachedBgCtx = ctx;
    vis.cachedBgH = height;
    vis.cachedBgGrad = bg;
  }
  ctx.fillStyle = vis.cachedBgGrad;
  ctx.fillRect(0, 0, width, height);

  // Subtle trauma shake
  const shakeMag = vis.shakeTrauma * vis.shakeTrauma * 7;
  const sx = shakeMag > 0.1 ? (Math.random() - 0.5) * 2 * shakeMag : 0;
  const sy = shakeMag > 0.1 ? (Math.random() - 0.5) * 2 * shakeMag : 0;

  ctx.save();
  ctx.translate(sx, sy);

  const horizontal = orientation === 'horizontal';
  const laneCount = keys.length;
  vis.receptorRects.length = 0;

  // 1080p-aware UI scale factor (1.0 at 1280x720, ~1.5 at 1920x1080)
  const uiScale = Math.max(1.0, Math.min(1.52, Math.min(width / 1280, height / 720)));
  const noteThickness = Math.round(30 * uiScale); // 30px at 720p, ~45px at 1080p!
  const halfNote = noteThickness * 0.5;

  // Responsive playfield geometry adapted cleanly for 1080p & widescreen
  const maxLanesSpan = horizontal
    ? Math.min(height - Math.round(210 * uiScale), Math.max(280, laneCount * Math.round(92 * uiScale)))
    : Math.min(width - 100, Math.max(240, laneCount * Math.round(108 * uiScale)));

  const fieldLeft = horizontal
    ? Math.max(Math.round(125 * uiScale), Math.round(width * 0.1))
    : Math.round((width - maxLanesSpan) / 2);
  const fieldTop = horizontal
    ? Math.round((height - maxLanesSpan) / 2)
    : Math.round(98 * uiScale);
  const fieldWidth = horizontal
    ? Math.min(width - fieldLeft - 72, Math.round(1180 * uiScale))
    : maxLanesSpan;
  const fieldHeight = horizontal
    ? maxLanesSpan
    : Math.max(260, height - fieldTop - Math.round(150 * uiScale));

  const lineX = fieldLeft + Math.round(68 * uiScale);
  const lineY = fieldTop + fieldHeight - Math.round(20 * uiScale);
  const laneSize = (horizontal ? fieldHeight : fieldWidth) / laneCount;
  const scrollSpan = horizontal ? fieldWidth - (lineX - fieldLeft) : fieldHeight - Math.round(20 * uiScale);
  const speed = Math.max(120, scrollSpan / Math.max(0.4, scrollSeconds));
  const chassisExtraBottom = Math.round(92 * uiScale);

  // Outer playfield chassis
  ctx.fillStyle = 'rgba(14, 20, 36, 0.94)';
  ctx.strokeStyle = isPunchIn
    ? 'rgba(255, 113, 139, 0.6)'
    : isRecording
      ? 'rgba(255, 205, 111, 0.48)'
      : 'rgba(65, 84, 118, 0.52)';
  ctx.lineWidth = 2;
  roundRectPath(
    ctx,
    fieldLeft - 8,
    fieldTop - 8,
    fieldWidth + 16,
    fieldHeight + (horizontal ? 16 : chassisExtraBottom),
    18
  );
  ctx.fill();
  ctx.stroke();

  // Draw individual lane surfaces & key-press flares
  const anyKey = inputMode === 'any_key' && !isRecording && !isPunchIn;
  for (let lane = 0; lane < laneCount; lane++) {
    const color = anyKey
      ? getNoteInstrument(lane) === 'melody'
        ? '#A88DFF'
        : '#51DED1'
      : LANE_COLORS[lane % LANE_COLORS.length];
    const flash = vis.laneFlash[lane] ?? 0;
    const isTargetLane = Boolean(isRecording && activeRecordLane !== null && activeRecordLane === lane);
    const isDimmedLane = Boolean(isRecording && activeRecordLane !== null && activeRecordLane !== lane);

    if (horizontal) {
      const ly = fieldTop + lane * laneSize;
      ctx.fillStyle = isTargetLane
        ? hexAlpha(color, 0.14)
        : isDimmedLane
          ? 'rgba(11, 16, 28, 0.88)'
          : lane % 2 === 0
            ? 'rgba(20, 28, 48, 0.78)'
            : 'rgba(15, 22, 39, 0.78)';
      roundRectPath(ctx, fieldLeft, ly + 2, fieldWidth, laneSize - 4, 8);
      ctx.fill();
      if (isTargetLane) {
        ctx.strokeStyle = hexAlpha(color, 0.65);
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      if (flash > 0.01) {
        const flare = ctx.createLinearGradient(lineX, 0, fieldLeft + fieldWidth, 0);
        flare.addColorStop(0, hexAlpha(color, 0.38 * flash));
        flare.addColorStop(0.6, hexAlpha(color, 0.1 * flash));
        flare.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = flare;
        roundRectPath(ctx, fieldLeft, ly + 2, fieldWidth, laneSize - 4, 8);
        ctx.fill();
      }
    } else {
      const lx = fieldLeft + lane * laneSize;
      ctx.fillStyle = isTargetLane
        ? hexAlpha(color, 0.14)
        : isDimmedLane
          ? 'rgba(11, 16, 28, 0.88)'
          : lane % 2 === 0
            ? 'rgba(20, 28, 48, 0.78)'
            : 'rgba(15, 22, 39, 0.78)';
      roundRectPath(ctx, lx + 2, fieldTop, laneSize - 4, fieldHeight + chassisExtraBottom - 16, 8);
      ctx.fill();
      if (isTargetLane) {
        ctx.strokeStyle = hexAlpha(color, 0.65);
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      if (flash > 0.01) {
        const flare = ctx.createLinearGradient(0, lineY, 0, fieldTop);
        flare.addColorStop(0, hexAlpha(color, 0.4 * flash));
        flare.addColorStop(0.55, hexAlpha(color, 0.1 * flash));
        flare.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = flare;
        roundRectPath(ctx, lx + 2, fieldTop, laneSize - 4, fieldHeight, 8);
        ctx.fill();
      }
    }
  }

  // Clip interior playfield for beat lines & scrolling notes
  ctx.save();
  roundRectPath(ctx, fieldLeft, fieldTop, fieldWidth, fieldHeight + (horizontal ? 0 : 18), 10);
  ctx.clip();

  // Beat grid lines
  if (bpm > 0) {
    const beatInt = 60 / bpm;
    const firstBeatIdx = Math.max(0, Math.floor((displayTime - leadIn) / beatInt));
    const maxTime = displayTime + scrollSeconds + 0.1;
    for (let b = firstBeatIdx; ; b++) {
      const bt = leadIn + b * beatInt;
      if (bt > maxTime) break;
      if (bt < displayTime - 0.15) continue;
      const isMeasure = b % 4 === 0;
      ctx.strokeStyle = isMeasure ? 'rgba(146, 161, 189, 0.28)' : 'rgba(146, 161, 189, 0.09)';
      ctx.lineWidth = isMeasure ? 1.8 : 1;
      if (horizontal) {
        const bx = lineX + (bt - displayTime) * speed;
        ctx.beginPath();
        ctx.moveTo(bx, fieldTop);
        ctx.lineTo(bx, fieldTop + fieldHeight);
        ctx.stroke();
      } else {
        const by = lineY - (bt - displayTime) * speed;
        ctx.beginPath();
        ctx.moveTo(fieldLeft, by);
        ctx.lineTo(fieldLeft + fieldWidth, by);
        ctx.stroke();
      }
    }
  }

  // Judgment line
  ctx.strokeStyle = 'rgba(235, 241, 253, 0.65)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  if (horizontal) {
    ctx.moveTo(lineX, fieldTop + 4);
    ctx.lineTo(lineX, fieldTop + fieldHeight - 4);
  } else {
    ctx.moveTo(fieldLeft + 4, lineY);
    ctx.lineTo(fieldLeft + fieldWidth - 4, lineY);
  }
  ctx.stroke();

  // Narrow visible note scan via binary search + early exit on sorted notes
  const visibleChordMap = vis.chordMap;
  for (const list of visibleChordMap.values()) list.length = 0;
  const minVisible = displayTime - 0.3;
  const maxVisible = displayTime + scrollSeconds + 0.25;
  const searchFloor = minVisible - 4.0;
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (notes[mid].time < searchFloor) lo = mid + 1;
    else hi = mid;
  }
  const firstCandidateIdx = lo;

  for (let i = firstCandidateIdx; i < notes.length; i++) {
    const n = notes[i];
    if (n.time > maxVisible) break;
    const st = states ? states[i] : 'pending';
    if (st === 'hit' || noteEnd(n) < minVisible) continue;
    const tKey = Math.round(n.time * 1000);
    let list = visibleChordMap.get(tKey);
    if (!list) {
      list = [];
      visibleChordMap.set(tKey, list);
    }
    list.push(i);
  }

  // Draw chord connectors
  for (const indices of visibleChordMap.values()) {
    if (indices.length < 2) continue;
    let minCoord = Infinity;
    let maxCoord = -Infinity;
    const t = notes[indices[0]].time;
    for (const idx of indices) {
      const n = notes[idx];
      const st = states ? states[idx] : 'pending';
      if (st === 'miss') continue;
      const center = n.lane * laneSize + laneSize / 2;
      if (center < minCoord) minCoord = center;
      if (center > maxCoord) maxCoord = center;
    }
    if (!Number.isFinite(minCoord) || minCoord === maxCoord) continue;
    ctx.strokeStyle = 'rgba(235, 241, 253, 0.32)';
    ctx.lineWidth = Math.max(2.5, 2 * uiScale);
    ctx.beginPath();
    if (horizontal) {
      const nx = lineX + (t - displayTime) * speed;
      ctx.moveTo(nx, fieldTop + minCoord);
      ctx.lineTo(nx, fieldTop + maxCoord);
    } else {
      const ny = lineY - (t - displayTime) * speed;
      ctx.moveTo(fieldLeft + minCoord, ny);
      ctx.lineTo(fieldLeft + maxCoord, ny);
    }
    ctx.stroke();
  }

  // Draw notes (Hold ribbons first, then chunky Tap/Hold heads)
  for (let i = firstCandidateIdx; i < notes.length; i++) {
    const note = notes[i];
    if (note.time > maxVisible) break;
    const st = states ? states[i] : 'pending';
    if (st === 'hit' || noteEnd(note) < minVisible) continue;

    const isMiss = st === 'miss';
    const isHolding = st === 'holding';
    const laneAccent = anyKey
      ? getNoteInstrument(note.lane) === 'melody'
        ? '#A88DFF'
        : '#51DED1'
      : LANE_COLORS[note.lane % LANE_COLORS.length];
    const color = isMiss ? '#64748B' : laneAccent;

    if (horizontal) {
      const ly = fieldTop + note.lane * laneSize;
      const cy = ly + laneSize / 2;
      const nh = Math.max(22, laneSize - 14);
      const nw = noteThickness;
      let headX = lineX + (note.time - displayTime) * speed;
      if (isHolding) headX = Math.max(lineX, headX);
      const tailX = lineX + (noteEnd(note) - displayTime) * speed;

      if (note.type === 'Hold') {
        const bodyStart = isHolding ? lineX : headX;
        const bodyW = Math.max(0, tailX - bodyStart);
        if (bodyW > 0) {
          const bh = Math.max(16, nh * 0.56);
          const by = cy - bh * 0.5;
          ctx.fillStyle = hexAlpha(color, isMiss ? 0.22 : isHolding ? 0.62 : 0.38);
          roundRectPath(ctx, bodyStart, by, bodyW, bh, 8);
          ctx.fill();

          ctx.fillStyle = hexAlpha('#FFFFFF', isMiss ? 0.08 : isHolding ? 0.42 : 0.2);
          roundRectPath(ctx, bodyStart, cy - bh * 0.18, bodyW, bh * 0.36, 4);
          ctx.fill();

          ctx.strokeStyle = hexAlpha(color, isMiss ? 0.35 : 0.9);
          ctx.lineWidth = 2;
          roundRectPath(ctx, bodyStart, by, bodyW, bh, 8);
          ctx.stroke();

          // Bold Tail cap
          ctx.fillStyle = color;
          roundRectPath(ctx, tailX - 6, cy - nh * 0.38, 12, nh * 0.76, 5);
          ctx.fill();
        }
      }

      // Chunky Horizontal Note Head
      const drawX = isHolding ? lineX : headX;
      ctx.save();
      ctx.globalAlpha = isMiss ? 0.42 : 1;
      ctx.fillStyle = '#070A12';
      roundRectPath(ctx, drawX - halfNote - 2, cy - nh * 0.5 - 2, nw + 4, nh + 4, 11);
      ctx.fill();

      ctx.fillStyle = color;
      roundRectPath(ctx, drawX - halfNote, cy - nh * 0.5, nw, nh, 9);
      ctx.fill();

      // Inner bevel highlight
      ctx.fillStyle = 'rgba(255, 255, 255, 0.52)';
      roundRectPath(ctx, drawX - halfNote + 4, cy - nh * 0.5 + 4, 7, nh - 8, 3);
      ctx.fill();
      ctx.restore();

      if (isHolding && Math.random() < 0.45) {
        spawnParticles(vis, lineX, cy, color, 1, 0.65);
      }
    } else {
      const lx = fieldLeft + note.lane * laneSize + 8;
      const nw = Math.max(20, laneSize - 16);
      let headY = lineY - (note.time - displayTime) * speed;
      if (isHolding) headY = Math.min(lineY, headY);
      const tailY = lineY - (noteEnd(note) - displayTime) * speed;

      if (note.type === 'Hold') {
        const bodyBottom = isHolding ? lineY : headY;
        const bodyH = Math.max(0, bodyBottom - tailY);
        if (bodyH > 0) {
          const bw = Math.max(16, nw * 0.58);
          const bx = lx + (nw - bw) / 2;
          ctx.fillStyle = hexAlpha(color, isMiss ? 0.24 : isHolding ? 0.64 : 0.38);
          roundRectPath(ctx, bx, tailY, bw, bodyH, 8);
          ctx.fill();

          // Glowing central spine inside Hold body
          const coreW = Math.max(6, bw * 0.32);
          ctx.fillStyle = hexAlpha('#FFFFFF', isMiss ? 0.08 : isHolding ? 0.46 : 0.2);
          roundRectPath(ctx, lx + (nw - coreW) / 2, tailY, coreW, bodyH, 4);
          ctx.fill();

          ctx.strokeStyle = hexAlpha(color, isMiss ? 0.32 : 0.9);
          ctx.lineWidth = 2;
          roundRectPath(ctx, bx, tailY, bw, bodyH, 8);
          ctx.stroke();

          // Bold Tail cap
          ctx.fillStyle = color;
          roundRectPath(ctx, lx + nw * 0.14, tailY - 6, nw * 0.72, 12, 5);
          ctx.fill();
        }
      }

      // Thicker/Fatter Vertical Note Head (30-45px tall!)
      const drawY = isHolding ? lineY : headY;
      ctx.save();
      ctx.globalAlpha = isMiss ? 0.42 : 1;
      ctx.fillStyle = '#070A12';
      roundRectPath(ctx, lx - 2, drawY - halfNote - 2, nw + 4, noteThickness + 4, 11);
      ctx.fill();

      ctx.fillStyle = color;
      roundRectPath(ctx, lx, drawY - halfNote, nw, noteThickness, 9);
      ctx.fill();

      // Rich top bevel highlight + bottom rim shadow
      ctx.fillStyle = 'rgba(255, 255, 255, 0.52)';
      roundRectPath(ctx, lx + 5, drawY - halfNote + 4, nw - 10, Math.max(5, Math.round(noteThickness * 0.2)), 3);
      ctx.fill();
      ctx.fillStyle = 'rgba(8, 12, 24, 0.28)';
      roundRectPath(ctx, lx + 4, drawY + halfNote - 7, nw - 8, 4, 2);
      ctx.fill();
      ctx.restore();

      if (isHolding && Math.random() < 0.45) {
        spawnParticles(vis, lx + nw / 2, lineY, color, 1, 0.65);
      }
    }
  }

  ctx.restore(); // end playfield clip

  // Draw lane receptors & keycap labels scaled to match thicker notes
  for (let lane = 0; lane < laneCount; lane++) {
    const color = anyKey
      ? getNoteInstrument(lane) === 'melody'
        ? '#A88DFF'
        : '#51DED1'
      : LANE_COLORS[lane % LANE_COLORS.length];
    const flashActive = heldLanes.has(lane) || (anyKey && (vis.laneFlash[lane] ?? 0) > 0.35);
    const scale = vis.receptorScale[lane] ?? 1;

    if (horizontal) {
      const ly = fieldTop + lane * laneSize;
      const cy = ly + laneSize / 2;
      const nh = Math.max(22, laneSize - 14) * scale;
      const nw = noteThickness * scale;

      ctx.fillStyle = flashActive ? hexAlpha(color, 0.42) : 'rgba(14, 20, 36, 0.92)';
      ctx.strokeStyle = flashActive ? '#FFFFFF' : color;
      ctx.lineWidth = flashActive ? 3 : 2.2;
      roundRectPath(ctx, lineX - nw * 0.5, cy - nh * 0.5, nw, nh, 9);
      ctx.fill();
      ctx.stroke();

      // Key badge to the left of judgment line
      const capW = Math.round(46 * uiScale);
      const capH = Math.round(36 * uiScale);
      const capX = fieldLeft - capW - 10;
      const capY = cy - capH * 0.5;
      ctx.fillStyle = flashActive ? color : 'rgba(22, 29, 47, 0.95)';
      ctx.strokeStyle = flashActive ? color : 'rgba(71, 89, 122, 0.75)';
      ctx.lineWidth = 1.5;
      roundRectPath(ctx, capX, capY, capW, capH, 9);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = flashActive ? '#0B0F1A' : anyKey ? '#92A1BD' : '#EBF1FD';
      ctx.font = `700 ${Math.round(13 * uiScale)}px "JetBrains Mono", ui-monospace, "Cascadia Mono", Consolas, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(anyKey ? 'ANY' : keyLabel(keys[lane]), capX + capW / 2, cy + 1);

      vis.receptorRects.push({
        lane,
        x: fieldLeft - capW - 14,
        y: ly,
        w: 150 * uiScale,
        h: laneSize,
      });
    } else {
      const lx = fieldLeft + lane * laneSize;
      const cx = lx + laneSize / 2;
      const nw = Math.max(20, laneSize - 16) * scale;
      const nh = noteThickness * scale;

      ctx.fillStyle = flashActive ? hexAlpha(color, 0.42) : 'rgba(14, 20, 36, 0.92)';
      ctx.strokeStyle = flashActive ? '#FFFFFF' : color;
      ctx.lineWidth = flashActive ? 3 : 2.2;
      roundRectPath(ctx, cx - nw / 2, lineY - nh / 2, nw, nh, 9);
      ctx.fill();
      ctx.stroke();

      // Keycap below judgment line
      const capW = Math.min(Math.round(64 * uiScale), Math.max(34, laneSize - 14));
      const capH = Math.round(38 * uiScale);
      const capX = cx - capW / 2;
      const capY = lineY + halfNote + 10;
      ctx.fillStyle = flashActive ? color : 'rgba(22, 29, 47, 0.96)';
      ctx.strokeStyle = flashActive ? color : 'rgba(71, 89, 122, 0.75)';
      ctx.lineWidth = 1.5;
      roundRectPath(ctx, capX, capY, capW, capH, 9);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = flashActive ? '#0B0F1A' : anyKey ? '#92A1BD' : '#EBF1FD';
      ctx.font = `700 ${Math.round((anyKey || keys[lane] === 'space' ? 11 : 14) * uiScale)}px "JetBrains Mono", ui-monospace, "Cascadia Mono", Consolas, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(anyKey ? 'ANY' : keyLabel(keys[lane]), cx, capY + capH / 2 + 1);

      vis.receptorRects.push({
        lane,
        x: lx,
        y: lineY - halfNote - 16,
        w: laneSize,
        h: noteThickness + capH + 34,
      });
    }
  }

  // Live Hit Error Bar (gaze-routed right below/beside judgment line)
  if (!isRecording) {
    const barW = horizontal ? Math.round(240 * uiScale) : Math.min(Math.round(320 * uiScale), fieldWidth * 0.85);
    const barX = horizontal ? lineX + 18 : fieldLeft + (fieldWidth - barW) / 2;
    const barY = horizontal ? fieldTop - Math.round(28 * uiScale) : lineY + halfNote + Math.round(54 * uiScale);

    ctx.fillStyle = 'rgba(15, 22, 38, 0.9)';
    roundRectPath(ctx, barX, barY, barW, 11, 5);
    ctx.fill();

    // Window bands (-25..+25 cyan, -50..+50 blue, -90..+90 slate)
    const center = barX + barW / 2;
    ctx.fillStyle = 'rgba(105, 178, 255, 0.28)';
    ctx.fillRect(center - (barW * 50) / 180, barY + 2, (barW * 100) / 180, 7);
    ctx.fillStyle = 'rgba(81, 222, 209, 0.5)';
    ctx.fillRect(center - (barW * 25) / 180, barY + 2, (barW * 50) / 180, 7);

    ctx.fillStyle = '#EBF1FD';
    ctx.fillRect(center - 1, barY - 2, 2, 15);

    for (let i = 0; i < HIT_MARKER_POOL_SIZE; i++) {
      const m = vis.hitMarkers[i];
      if (!m.active) continue;
      const alpha = Math.max(0, 1 - m.age / 2.2);
      const mx = center + (m.deltaMs / 90) * (barW / 2);
      ctx.fillStyle = hexAlpha(m.color, alpha);
      roundRectPath(ctx, mx - 2, barY - 2, 4, 15, 2);
      ctx.fill();
    }
  }

  // Live Rhythm Radar strip (for Live Mapper)
  if (showRadar && radar && radar.rms.length > 0) {
    const rw = Math.min(300, Math.max(180, width * 0.22));
    const rh = 78;
    const rx = width - rw - 28;
    const ry = 92;

    ctx.fillStyle = 'rgba(14, 20, 36, 0.92)';
    ctx.strokeStyle = 'rgba(65, 84, 118, 0.55)';
    ctx.lineWidth = 1;
    roundRectPath(ctx, rx, ry, rw, rh, 12);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#92A1BD';
    ctx.font = '600 11px "JetBrains Mono", ui-monospace, "Cascadia Mono", Consolas, monospace';
    ctx.textAlign = 'left';
    ctx.fillText('RHYTHM RADAR · 1.8s', rx + 12, ry + 18);

    const waveTop = ry + 26;
    const waveH = rh - 34;
    const midY = waveTop + waveH / 2;

    ctx.strokeStyle = 'rgba(255, 113, 139, 0.8)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(rx + 12, waveTop);
    ctx.lineTo(rx + 12, waveTop + waveH);
    ctx.stroke();

    const firstBin = Math.max(0, Math.floor(displayTime / radar.step));
    const totalBins = Math.floor(1.8 / radar.step);
    const usableW = rw - 24;
    for (let j = 0; j < totalBins && firstBin + j < radar.rms.length; j++) {
      const bx = rx + 14 + (j / Math.max(1, totalBins)) * usableW;
      const amp = radar.rms[firstBin + j] * (waveH * 0.45);
      const peak = radar.peaks[firstBin + j];
      ctx.strokeStyle = '#51DED1';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(bx, midY - amp);
      ctx.lineTo(bx, midY + amp);
      ctx.stroke();

      if (peak > 0.22) {
        ctx.strokeStyle = 'rgba(255, 205, 111, 0.78)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(bx, waveTop + 2);
        ctx.lineTo(bx, waveTop + waveH - 2);
        ctx.stroke();
      }
    }
  }

  // Render pooled particles
  for (let i = 0; i < PARTICLE_POOL_SIZE; i++) {
    const p = vis.particles[i];
    if (!p.active) continue;
    const alpha = Math.max(0, 1 - p.life / p.maxLife);
    ctx.fillStyle = hexAlpha(p.color, alpha);
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size * (0.4 + 0.6 * alpha), 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore(); // end trauma shake
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

const HEX_RGB_CACHE = new Map<string, string>();

function hexAlpha(hex: string, alpha: number): string {
  const a = Math.max(0, Math.min(1, alpha));
  let rgb = HEX_RGB_CACHE.get(hex);
  if (!rgb) {
    if (!hex.startsWith('#') || hex.length !== 7) return hex;
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    rgb = `${r}, ${g}, ${b}`;
    HEX_RGB_CACHE.set(hex, rgb);
  }
  return `rgba(${rgb}, ${a.toFixed(3)})`;
}
