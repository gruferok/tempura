import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildRunnerRig, type RunnerRig } from './characterRig';
import { getNoteInstrument, noteEnd } from './chart';
import type { ActiveHoldTrick, NoteState } from './judge';
import {
  TRACK_WIDTH,
  buildTrackSplineTable,
  laneToRibbonOffset,
  sampleTrackFrame,
  type TrackFrame,
  type TrackSplineTable,
} from './splineTrack';
import type {
  CameraMode,
  HoldTrickTier,
  InputMode,
  InstrumentRole,
  JudgmentGrade,
  Note,
  RhythmRadarData,
} from './types';

const MAX_NOTE_INSTANCES = 256;
const MAX_BURST_SHARDS = 180;
const DUST_COUNT = 260;
const SKYLINE_COUNT = 72;

// Pre-allocated scratch math helpers (zero GC inside render loop)
const _mat4 = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _quatTilt = new THREE.Quaternion();
const _vec3A = new THREE.Vector3();
const _vec3B = new THREE.Vector3();
const _vec3C = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _color = new THREE.Color();
const _frameRunner: TrackFrame = {
  position: new THREE.Vector3(),
  tangent: new THREE.Vector3(),
  right: new THREE.Vector3(),
  up: new THREE.Vector3(),
  bankRad: 0,
};
const _frameLook: TrackFrame = {
  position: new THREE.Vector3(),
  tangent: new THREE.Vector3(),
  right: new THREE.Vector3(),
  up: new THREE.Vector3(),
  bankRad: 0,
};
const _frameNote: TrackFrame = {
  position: new THREE.Vector3(),
  tangent: new THREE.Vector3(),
  right: new THREE.Vector3(),
  up: new THREE.Vector3(),
  bankRad: 0,
};
const _basisMat = new THREE.Matrix4();

interface BurstShard {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rot: THREE.Euler;
  life: number;
  maxLife: number;
  scale: number;
  color: THREE.Color;
}

interface HoldMeshEntry {
  noteIndex: number;
  startTime: number;
  endTime: number;
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
}

export interface Runner3DFrameInput {
  notes: Note[];
  states?: NoteState[];
  displayTime: number;
  scrollSeconds: number;
  lanes: number;
  inputMode: InputMode;
  cameraMode: CameraMode;
  bpm: number;
  combo: number;
  isHoldingAny: boolean;
  activeHold?: ActiveHoldTrick | null;
  paused: boolean;
  radar?: RhythmRadarData | null;
}

export interface Runner3DInitOptions {
  container: HTMLElement;
  trackId: string;
  duration: number;
  bpm: number;
  leadIn: number;
  notes: Note[];
  lanes: number;
  inputMode: InputMode;
  radar?: RhythmRadarData | null;
  onContextLost?: () => void;
  onFrameMetrics?: (frameDeltaMs: number, workMs: number) => void;
}

export function detectSoftwareWebGL(): boolean {
  if (typeof document === 'undefined') return true;
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function createTrackSurfaceTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  // Rich twilight obsidian road surface with subtle lateral gradient
  const roadGrad = ctx.createLinearGradient(0, 0, 512, 0);
  roadGrad.addColorStop(0, '#091022');
  roadGrad.addColorStop(0.5, '#0F1830');
  roadGrad.addColorStop(1, '#091022');
  ctx.fillStyle = roadGrad;
  ctx.fillRect(0, 0, 512, 512);

  // Subtle metallic cross-ribs for speed sensation
  ctx.strokeStyle = 'rgba(105, 178, 255, 0.14)';
  ctx.lineWidth = 2;
  for (let y = 0; y <= 512; y += 64) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(512, y);
    ctx.stroke();
  }

  // Dual-instrument harmonic lane rails (Left = Percussion Cyan, Right = Melody Violet)
  ctx.fillStyle = 'rgba(81, 222, 209, 0.20)';
  ctx.fillRect(108, 0, 10, 512);
  ctx.fillStyle = 'rgba(168, 141, 255, 0.20)';
  ctx.fillRect(394, 0, 10, 512);

  // Subtle inner track dividers
  ctx.fillStyle = 'rgba(235, 241, 253, 0.10)';
  ctx.fillRect(202, 0, 3, 512);
  ctx.fillRect(307, 0, 3, 512);

  // Center luminous dotted guideline
  ctx.fillStyle = 'rgba(235, 241, 253, 0.24)';
  for (let y = 14; y < 512; y += 64) {
    ctx.fillRect(253, y, 6, 28);
  }

  // Forward direction chevrons
  ctx.strokeStyle = 'rgba(81, 222, 209, 0.22)';
  ctx.lineWidth = 4;
  for (let y = 96; y < 512; y += 128) {
    ctx.beginPath();
    ctx.moveTo(222, y + 22);
    ctx.lineTo(256, y);
    ctx.lineTo(290, y + 22);
    ctx.stroke();
  }

  // Outer glowing rim strips
  ctx.fillStyle = '#51DED1';
  ctx.fillRect(0, 0, 18, 512);
  ctx.fillStyle = '#A88DFF';
  ctx.fillRect(494, 0, 18, 512);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 62);
  grad.addColorStop(0, 'rgba(4, 7, 15, 0.85)');
  grad.addColorStop(0.5, 'rgba(4, 7, 15, 0.35)');
  grad.addColorStop(1, 'rgba(4, 7, 15, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSkyDomeTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  // Twilight Synth-Sunset Horizon inspired by Melody's Escape 2
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#07091A');
  grad.addColorStop(0.32, '#11193F');
  grad.addColorStop(0.54, '#2A225A');
  grad.addColorStop(0.68, '#5E2D6E');
  grad.addColorStop(0.76, '#D95B82');
  grad.addColorStop(0.83, '#29224D');
  grad.addColorStop(1, '#090D1A');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 32, 256);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Builds the lofted 3D ribbon track mesh along the non-linear spline.
 */
function buildLoftedRibbonGeometry(table: TrackSplineTable, width: number, stepSec = 0.1): THREE.BufferGeometry {
  const times: number[] = [];
  for (let t = table.minTime; t <= table.maxTime; t += stepSec) {
    times.push(t);
  }
  const n = times.length;
  const positions = new Float32Array(n * 2 * 3);
  const normals = new Float32Array(n * 2 * 3);
  const uvs = new Float32Array(n * 2 * 2);
  const indices: number[] = [];

  const frame: TrackFrame = {
    position: new THREE.Vector3(),
    tangent: new THREE.Vector3(),
    right: new THREE.Vector3(),
    up: new THREE.Vector3(),
    bankRad: 0,
  };
  const halfW = width * 0.5;

  for (let i = 0; i < n; i++) {
    sampleTrackFrame(table, times[i], frame);
    const leftX = frame.position.x - frame.right.x * halfW;
    const leftY = frame.position.y - frame.right.y * halfW;
    const leftZ = frame.position.z - frame.right.z * halfW;

    const rightX = frame.position.x + frame.right.x * halfW;
    const rightY = frame.position.y + frame.right.y * halfW;
    const rightZ = frame.position.z + frame.right.z * halfW;

    const vIdx = i * 2;
    positions[vIdx * 3] = leftX;
    positions[vIdx * 3 + 1] = leftY;
    positions[vIdx * 3 + 2] = leftZ;
    positions[(vIdx + 1) * 3] = rightX;
    positions[(vIdx + 1) * 3 + 1] = rightY;
    positions[(vIdx + 1) * 3 + 2] = rightZ;

    normals[vIdx * 3] = frame.up.x;
    normals[vIdx * 3 + 1] = frame.up.y;
    normals[vIdx * 3 + 2] = frame.up.z;
    normals[(vIdx + 1) * 3] = frame.up.x;
    normals[(vIdx + 1) * 3 + 1] = frame.up.y;
    normals[(vIdx + 1) * 3 + 2] = frame.up.z;

    const vCoord = times[i] * 0.65;
    uvs[vIdx * 2] = 0;
    uvs[vIdx * 2 + 1] = vCoord;
    uvs[(vIdx + 1) * 2] = 1;
    uvs[(vIdx + 1) * 2 + 1] = vCoord;

    if (i < n - 1) {
      const a = vIdx;
      const b = vIdx + 1;
      const c = vIdx + 2;
      const d = vIdx + 3;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

function buildEdgeRailGeometry(
  table: TrackSplineTable,
  lateralOffset: number,
  heightOffset = 0.16,
  stepSec = 0.25
): THREE.TubeGeometry {
  const pts: THREE.Vector3[] = [];
  const f: TrackFrame = {
    position: new THREE.Vector3(),
    tangent: new THREE.Vector3(),
    right: new THREE.Vector3(),
    up: new THREE.Vector3(),
    bankRad: 0,
  };
  for (let t = table.minTime; t <= table.maxTime; t += stepSec) {
    sampleTrackFrame(table, t, f);
    pts.push(
      new THREE.Vector3()
        .copy(f.position)
        .addScaledVector(f.right, lateralOffset)
        .addScaledVector(f.up, heightOffset)
    );
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  const segs = Math.max(40, Math.min(420, pts.length));
  return new THREE.TubeGeometry(curve, segs, 0.085, 6, false);
}

function buildCurvedHoldTube(
  table: TrackSplineTable,
  startTime: number,
  endTime: number,
  lateralOffset: number,
  heightOffset: number
): THREE.TubeGeometry {
  const dur = Math.max(0.08, endTime - startTime);
  const segs = Math.max(4, Math.min(36, Math.ceil(dur / 0.08)));
  const pts: THREE.Vector3[] = [];
  const f: TrackFrame = {
    position: new THREE.Vector3(),
    tangent: new THREE.Vector3(),
    right: new THREE.Vector3(),
    up: new THREE.Vector3(),
    bankRad: 0,
  };
  for (let i = 0; i <= segs; i++) {
    const t = startTime + (dur * i) / segs;
    sampleTrackFrame(table, t, f);
    pts.push(
      new THREE.Vector3()
        .copy(f.position)
        .addScaledVector(f.right, lateralOffset)
        .addScaledVector(f.up, heightOffset)
    );
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  return new THREE.TubeGeometry(curve, segs, 0.15, 8, false);
}

export class Runner3DScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly isSoftwareGl: boolean;
  private readonly container: HTMLElement;
  private readonly spline: TrackSplineTable;

  private readonly geometriesToDispose: THREE.BufferGeometry[] = [];
  private readonly materialsToDispose: THREE.Material[] = [];
  private readonly texturesToDispose: THREE.Texture[] = [];
  private readonly envTexture: THREE.Texture;

  private readonly runner: RunnerRig;
  private readonly strikeRing: THREE.Mesh;
  private readonly strikeRingMat: THREE.MeshStandardMaterial;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly rimLight: THREE.DirectionalLight;
  private readonly horizonGrid: THREE.GridHelper;
  private readonly skylineMesh: THREE.InstancedMesh;

  private readonly percussionMesh: THREE.InstancedMesh;
  private readonly melodyMesh: THREE.InstancedMesh;
  private readonly pillarMesh: THREE.InstancedMesh;
  private readonly archMesh: THREE.InstancedMesh;
  private readonly pillarBaseFrames: TrackFrame[] = [];
  private readonly pillarTimes: number[] = [];
  private readonly pillarHexColors: number[] = [];
  private readonly archIndices: number[] = [];
  private readonly holdEntries: HoldMeshEntry[] = [];
  private pillarStartCursor = 0;
  private archStartCursor = 0;
  private noteStartCursor = 0;
  private prevDisplayTime = -1;

  private readonly burstMesh: THREE.InstancedMesh;
  private readonly shards: BurstShard[];
  private shardCursor = 0;

  private readonly dustPoints: THREE.Points;

  private readonly camPos = new THREE.Vector3(0, 10, 12);
  private readonly camLook = new THREE.Vector3(0, 6.5, -20);
  private camLat = 0;
  private camHeight = 3.1;
  private camBack = -5.85;
  private camRoll = 0;
  private fovKick = 0;
  private shakeTrauma = 0;
  private hitHop = 0;
  private hitHopVel = 0;
  private hopCooldown = 0;
  private hitDash = 0;
  private dashBlend = 0;
  private holdBlend = 0;
  private slideBlend = 0;
  private spinHoldBlend = 0;
  private leapBlend = 0;
  private prevTrickTier: HoldTrickTier = 'none';
  private leapTrailTimer = 0;
  private strikePulseL = 0;
  private strikePulseR = 0;
  private strikeFlare = 0;
  private strikeColor = new THREE.Color(0x51ded1);
  private spinTarget = 0;
  private spinAngle = 0;
  private runnerLateral = 0;
  private runnerLateralTarget = 0;
  private lateralDecayTimer = 0;

  private rafId = 0;
  private disposed = false;
  private onContextLostCb?: () => void;
  private onFrameMetricsCb?: (frameDeltaMs: number, workMs: number) => void;

  constructor(opts: Runner3DInitOptions) {
    this.container = opts.container;
    this.onContextLostCb = opts.onContextLost;
    this.onFrameMetricsCb = opts.onFrameMetrics;
    this.isSoftwareGl = detectSoftwareWebGL();
    this.spline = buildTrackSplineTable(opts.duration, opts.trackId);

    const width = Math.max(320, opts.container.clientWidth || window.innerWidth);
    const height = Math.max(240, opts.container.clientHeight || window.innerHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const canvas = this.renderer.domElement;
    canvas.dataset.testid = 'play-canvas';
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.addEventListener('webglcontextlost', this.handleContextLost);
    opts.container.appendChild(canvas);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x131634);
    this.scene.fog = new THREE.FogExp2(0x131634, 0.0072);

    this.camera = new THREE.PerspectiveCamera(62, width / height, 0.2, 460);

    // Mandatory studio environment reflection
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.envTexture;
    pmrem.dispose();

    // Twilight sunset sky dome
    const skyTex = createSkyDomeTexture();
    const skyGeo = new THREE.SphereGeometry(310, 24, 16);
    const skyMat = new THREE.MeshBasicMaterial({
      map: skyTex,
      side: THREE.BackSide,
      fog: false,
      depthWrite: false,
    });
    this.scene.add(new THREE.Mesh(skyGeo, skyMat));
    this.texturesToDispose.push(skyTex);
    this.geometriesToDispose.push(skyGeo);
    this.materialsToDispose.push(skyMat);

    // 3-Point Warm Sunset Key + Cool Cyan Rim + Twilight Fill Lighting
    const hemi = new THREE.HemisphereLight(0x9ec5ff, 0x261844, 1.12);
    this.scene.add(hemi);

    this.keyLight = new THREE.DirectionalLight(0xffdfb8, 2.3);
    this.keyLight.castShadow = !this.isSoftwareGl;
    this.keyLight.shadow.mapSize.set(1024, 1024);
    this.keyLight.shadow.camera.near = 2;
    this.keyLight.shadow.camera.far = 65;
    const d = 16;
    this.keyLight.shadow.camera.left = -d;
    this.keyLight.shadow.camera.right = d;
    this.keyLight.shadow.camera.top = d;
    this.keyLight.shadow.camera.bottom = -d;
    this.keyLight.shadow.bias = -0.0005;
    this.keyLight.shadow.normalBias = 0.02;
    this.scene.add(this.keyLight);
    this.scene.add(this.keyLight.target);

    this.rimLight = new THREE.DirectionalLight(0x51ded1, 1.35);
    this.scene.add(this.rimLight);
    this.scene.add(this.rimLight.target);

    // Distant horizon grid + instanced synth-city skyline towers
    this.horizonGrid = new THREE.GridHelper(340, 48, 0x355388, 0x172342);
    this.horizonGrid.position.y = -20;
    this.scene.add(this.horizonGrid);

    const towerGeo = new THREE.BoxGeometry(1, 1, 1);
    towerGeo.translate(0, 0.5, 0);
    const towerMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.45,
      metalness: 0.4,
      emissive: 0x171b3d,
      emissiveIntensity: 0.75,
    });
    this.skylineMesh = new THREE.InstancedMesh(towerGeo, towerMat, SKYLINE_COUNT);
    this.skylineMesh.frustumCulled = false;
    const skylinePalette = [0x1c254d, 0x282154, 0x19314e, 0x382052];
    for (let i = 0; i < SKYLINE_COUNT; i++) {
      const angle = (i / SKYLINE_COUNT) * Math.PI * 2;
      const radius = 105 + (i % 5) * 24;
      const w = 6 + ((i * 7) % 10);
      const h = 24 + ((i * 19) % 58);
      _vec3C.set(Math.cos(angle) * radius, -20, Math.sin(angle) * radius);
      _quat.setFromAxisAngle(_vec3B.set(0, 1, 0), -angle);
      _scale.set(w, h, w);
      _mat4.compose(_vec3C, _quat, _scale);
      this.skylineMesh.setMatrixAt(i, _mat4);
      _color.setHex(skylinePalette[i % skylinePalette.length]);
      this.skylineMesh.setColorAt(i, _color);
    }
    this.skylineMesh.instanceMatrix.needsUpdate = true;
    if (this.skylineMesh.instanceColor) this.skylineMesh.instanceColor.needsUpdate = true;
    this.scene.add(this.skylineMesh);
    this.geometriesToDispose.push(towerGeo);
    this.materialsToDispose.push(towerMat);

    // Lofted winding 3D ribbon track + twin glowing neon guardrails
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    const deckTex = createTrackSurfaceTexture(maxAniso);
    const deckGeo = buildLoftedRibbonGeometry(this.spline, TRACK_WIDTH, 0.1);
    const deckMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: deckTex,
      roughness: 0.56,
      metalness: 0.24,
      side: THREE.DoubleSide,
    });
    const deckMesh = new THREE.Mesh(deckGeo, deckMat);
    deckMesh.receiveShadow = true;
    this.scene.add(deckMesh);
    this.texturesToDispose.push(deckTex);
    this.geometriesToDispose.push(deckGeo);
    this.materialsToDispose.push(deckMat);

    const railLeftGeo = buildEdgeRailGeometry(this.spline, -TRACK_WIDTH * 0.5 - 0.08, 0.14);
    const railLeftMat = new THREE.MeshStandardMaterial({
      color: 0x51ded1,
      emissive: 0x32b8ac,
      emissiveIntensity: 1.1,
      roughness: 0.25,
      metalness: 0.65,
    });
    const railRightGeo = buildEdgeRailGeometry(this.spline, TRACK_WIDTH * 0.5 + 0.08, 0.14);
    const railRightMat = new THREE.MeshStandardMaterial({
      color: 0xa88dff,
      emissive: 0x7a5be0,
      emissiveIntensity: 1.1,
      roughness: 0.25,
      metalness: 0.65,
    });
    this.scene.add(new THREE.Mesh(railLeftGeo, railLeftMat), new THREE.Mesh(railRightGeo, railRightMat));
    this.geometriesToDispose.push(railLeftGeo, railRightGeo);
    this.materialsToDispose.push(railLeftMat, railRightMat);

    // Sculptural hexagonal trackside equalizer pillars & overhead Beat Arches (InstancedMesh)
    const pillarGeo = new THREE.CylinderGeometry(0.22, 0.36, 1, 6);
    pillarGeo.translate(0, 0.5, 0);
    const pillarMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.25,
      metalness: 0.72,
      emissive: 0x16294a,
      emissiveIntensity: 0.65,
    });
    const beatInt = 60 / Math.max(60, opts.bpm || 120);
    const pillarStep = beatInt;
    for (let t = 0; t <= opts.duration + 6; t += pillarStep) {
      this.pillarTimes.push(t);
    }
    const pillarCount = this.pillarTimes.length * 2;
    this.pillarMesh = new THREE.InstancedMesh(pillarGeo, pillarMat, pillarCount);
    this.pillarMesh.frustumCulled = false;

    const archGeo = new THREE.TorusGeometry(TRACK_WIDTH * 0.62, 0.085, 8, 28, Math.PI);
    const archMat = new THREE.MeshStandardMaterial({
      color: 0x69b2ff,
      emissive: 0x3b82f6,
      emissiveIntensity: 0.9,
      roughness: 0.22,
      metalness: 0.6,
    });
    for (let i = 0; i < this.pillarTimes.length; i += 4) {
      this.archIndices.push(i);
    }
    this.archMesh = new THREE.InstancedMesh(archGeo, archMat, Math.max(1, this.archIndices.length));
    this.archMesh.frustumCulled = false;

    const fTmp: TrackFrame = {
      position: new THREE.Vector3(),
      tangent: new THREE.Vector3(),
      right: new THREE.Vector3(),
      up: new THREE.Vector3(),
      bankRad: 0,
    };
    const palette = [0x51ded1, 0xa88dff, 0x69b2ff, 0xffcd6f];
    for (let i = 0; i < this.pillarTimes.length; i++) {
      const t = this.pillarTimes[i];
      sampleTrackFrame(this.spline, t, fTmp);
      this.pillarBaseFrames.push({
        position: fTmp.position.clone(),
        tangent: fTmp.tangent.clone(),
        right: fTmp.right.clone(),
        up: fTmp.up.clone(),
        bankRad: fTmp.bankRad,
      });
      for (let side = 0; side < 2; side++) {
        const idx = i * 2 + side;
        const c = palette[(i + side) % palette.length];
        this.pillarHexColors.push(c);
        _color.setHex(c);
        this.pillarMesh.setColorAt(idx, _color);
      }
    }
    this.pillarMesh.count = 0;
    this.archMesh.count = 0;
    if (this.pillarMesh.instanceColor) this.pillarMesh.instanceColor.needsUpdate = true;
    this.scene.add(this.pillarMesh, this.archMesh);
    this.geometriesToDispose.push(pillarGeo, archGeo);
    this.materialsToDispose.push(pillarMat, archMat);

    // Strike target ring under runner
    const ringGeo = new THREE.RingGeometry(1.12, 1.36, 32);
    ringGeo.rotateX(-Math.PI / 2);
    this.strikeRingMat = new THREE.MeshStandardMaterial({
      color: 0x51ded1,
      emissive: 0x51ded1,
      emissiveIntensity: 1.4,
      roughness: 0.2,
      metalness: 0.5,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.strikeRing = new THREE.Mesh(ringGeo, this.strikeRingMat);
    this.scene.add(this.strikeRing);
    this.geometriesToDispose.push(ringGeo);
    this.materialsToDispose.push(this.strikeRingMat);

    // Sleek Athletic Cyber-Parkour Runner Avatar
    const shadowTex = createContactShadowTexture();
    this.texturesToDispose.push(shadowTex);
    this.runner = buildRunnerRig(shadowTex, this.geometriesToDispose, this.materialsToDispose);
    this.scene.add(this.runner.root);

    // Note InstancedMeshes:
    const percGeo = new THREE.OctahedronGeometry(0.7, 0);
    const percMat = new THREE.MeshStandardMaterial({
      color: 0x51ded1,
      emissive: 0x26a89c,
      emissiveIntensity: 1.25,
      roughness: 0.16,
      metalness: 0.65,
    });
    this.percussionMesh = new THREE.InstancedMesh(percGeo, percMat, MAX_NOTE_INSTANCES);
    this.percussionMesh.frustumCulled = false;
    this.scene.add(this.percussionMesh);
    this.geometriesToDispose.push(percGeo);
    this.materialsToDispose.push(percMat);

    const melGeo = new THREE.CylinderGeometry(0, 0.6, 1.38, 6);
    const melMat = new THREE.MeshStandardMaterial({
      color: 0xa88dff,
      emissive: 0x7b5ce6,
      emissiveIntensity: 1.25,
      roughness: 0.15,
      metalness: 0.68,
    });
    this.melodyMesh = new THREE.InstancedMesh(melGeo, melMat, MAX_NOTE_INSTANCES);
    this.melodyMesh.frustumCulled = false;
    this.scene.add(this.melodyMesh);
    this.geometriesToDispose.push(melGeo);
    this.materialsToDispose.push(melMat);

    this.rebuildHoldMeshes(opts.notes, opts.lanes, opts.inputMode);

    // Pooled 3D Hit & Leap Starlight Burst Shards
    const shardGeo = new THREE.OctahedronGeometry(0.16, 0);
    const shardMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.burstMesh = new THREE.InstancedMesh(shardGeo, shardMat, MAX_BURST_SHARDS);
    this.burstMesh.frustumCulled = false;
    this.burstMesh.count = 0;
    this.scene.add(this.burstMesh);
    this.geometriesToDispose.push(shardGeo);
    this.materialsToDispose.push(shardMat);

    this.shards = Array.from({ length: MAX_BURST_SHARDS }, () => ({
      active: false,
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      rot: new THREE.Euler(),
      life: 0,
      maxLife: 0.5,
      scale: 1,
      color: new THREE.Color(0x51ded1),
    }));

    // Starlight speed dust
    const dustGeo = new THREE.BufferGeometry();
    const dustPos = new Float32Array(DUST_COUNT * 3);
    for (let i = 0; i < DUST_COUNT; i++) {
      dustPos[i * 3] = (Math.random() - 0.5) * 52;
      dustPos[i * 3 + 1] = Math.random() * 26 - 4;
      dustPos[i * 3 + 2] = (Math.random() - 0.5) * 80;
    }
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
    const dustMat = new THREE.PointsMaterial({
      color: 0xa5c9ff,
      size: 0.19,
      transparent: true,
      opacity: 0.7,
      sizeAttenuation: true,
    });
    this.dustPoints = new THREE.Points(dustGeo, dustMat);
    this.scene.add(this.dustPoints);
    this.geometriesToDispose.push(dustGeo);
    this.materialsToDispose.push(dustMat);

    // Position initial camera cleanly behind spawn sightline
    sampleTrackFrame(this.spline, 0, _frameRunner);
    sampleTrackFrame(this.spline, 1.4, _frameLook);
    this.camPos
      .copy(_frameRunner.position)
      .addScaledVector(_frameRunner.tangent, -8.2)
      .addScaledVector(_frameRunner.up, 4.4);
    this.camLook.copy(_frameLook.position).addScaledVector(_frameLook.up, 1.4);
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camLook);

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    window.addEventListener('resize', this.handleResize);
  }

  public rebuildHoldMeshes(notes: Note[], lanes: number, inputMode: InputMode): void {
    for (const entry of this.holdEntries) {
      this.scene.remove(entry.mesh);
      entry.mesh.geometry.dispose();
      entry.material.dispose();
    }
    this.holdEntries.length = 0;

    const anyKey = inputMode === 'any_key';
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      if (n.type !== 'Hold') continue;
      const inst = getNoteInstrument(n.lane);
      const lat = laneToRibbonOffset(n.lane, lanes, anyKey);
      const hOff = inst === 'melody' ? 0.65 : 0.4;
      const geo = buildCurvedHoldTube(this.spline, n.time, noteEnd(n), lat, hOff);
      const isEpicLeap = n.duration >= 0.95;
      const colorHex = isEpicLeap ? 0xfbbf24 : inst === 'melody' ? 0xa88dff : 0x51ded1;
      const mat = new THREE.MeshStandardMaterial({
        color: colorHex,
        emissive: colorHex,
        emissiveIntensity: isEpicLeap ? 1.1 : 0.78,
        roughness: 0.22,
        metalness: 0.58,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.holdEntries.push({
        noteIndex: i,
        startTime: n.time,
        endTime: noteEnd(n),
        mesh,
        material: mat,
      });
    }
  }

  private spawnShardBurst(
    origin: THREE.Vector3,
    frame: TrackFrame,
    count: number,
    colorHex: number,
    scale = 1.0
  ): void {
    for (let k = 0; k < count; k++) {
      const s = this.shards[this.shardCursor];
      this.shardCursor = (this.shardCursor + 1) % MAX_BURST_SHARDS;
      s.active = true;
      s.pos.copy(origin);
      const angle = (k / Math.max(1, count)) * Math.PI * 2 + Math.random() * 0.45;
      const spd = 4 + Math.random() * 7;
      s.vel
        .copy(frame.right)
        .multiplyScalar(Math.cos(angle) * spd)
        .addScaledVector(frame.up, 3.2 + Math.random() * 4.8)
        .addScaledVector(frame.tangent, (Math.random() - 0.35) * 5.5);
      s.rot.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
      s.life = 0;
      s.maxLife = 0.38 + Math.random() * 0.24;
      s.scale = scale;
      s.color.setHex(colorHex);
    }
  }

  public triggerHitEffect(
    instrument: InstrumentRole,
    grade: JudgmentGrade | 'Tap',
    displayTime: number,
    noteLane: number,
    lanes: number,
    inputMode: InputMode
  ): void {
    const anyKey = inputMode === 'any_key';
    const targetLat = laneToRibbonOffset(noteLane, lanes, anyKey);
    // Gentle smooth lateral weave without ugly exaggerated body tilt
    this.runnerLateralTarget = THREE.MathUtils.clamp(targetLat * 0.22, -0.58, 0.58);
    this.lateralDecayTimer = 0.26;

    if (grade === 'Miss') {
      this.shakeTrauma = Math.min(0.42, this.shakeTrauma + 0.24);
      this.strikeColor.setHex(0xff718b);
      this.strikeFlare = 0.75;
      return;
    }

    if (instrument === 'melody') {
      this.strikePulseR = 1.0;
      if (this.hitHop === 0 && this.hopCooldown <= 0 && this.leapBlend < 0.15) {
        this.hitHopVel = 4.9;
        this.hopCooldown = 1.1;
        if (grade === 'Perfect') {
          this.spinTarget += Math.PI * 2;
        }
      }
      this.strikeColor.setHex(grade === 'Perfect' ? 0xc084fc : 0xa88dff);
    } else {
      this.strikePulseL = 1.0;
      this.hitDash = 0.9;
      this.strikeColor.setHex(grade === 'Perfect' ? 0x51ded1 : 0x69b2ff);
    }
    this.strikeFlare = 1.0;
    if (grade === 'Perfect') {
      this.fovKick = Math.min(2.6, this.fovKick + 1.25);
    }

    sampleTrackFrame(this.spline, displayTime, _frameNote);
    _vec3A
      .copy(_frameNote.position)
      .addScaledVector(_frameNote.right, targetLat * 0.55)
      .addScaledVector(_frameNote.up, instrument === 'melody' ? 1.05 : 0.65);

    const shardColorHex =
      grade === 'Perfect'
        ? instrument === 'melody'
          ? 0xd8b4fe
          : 0x51ded1
        : grade === 'Great'
          ? 0x69b2ff
          : 0xffcd6f;
    this.spawnShardBurst(_vec3A, _frameNote, grade === 'Perfect' ? 14 : 9, shardColorHex, grade === 'Perfect' ? 1.15 : 0.85);
  }

  public startLoop(getFrameInput: () => Runner3DFrameInput): void {
    let lastNow = performance.now();

    const tick = () => {
      if (this.disposed) return;
      const frameStart = performance.now();
      const frameDeltaMs = Math.max(1, frameStart - lastNow);
      const dt = Math.min(0.05, Math.max(0.001, frameDeltaMs / 1000));
      lastNow = frameStart;

      const input = getFrameInput();
      this.stepAndRender(input, dt);
      const workMs = Math.max(0.1, performance.now() - frameStart);
      this.onFrameMetricsCb?.(frameDeltaMs, workMs);

      if (this.isSoftwareGl) {
        this.afterDraw(tick);
      } else {
        this.rafId = requestAnimationFrame(tick);
      }
    };

    if (this.isSoftwareGl) {
      this.afterDraw(tick);
    } else {
      this.rafId = requestAnimationFrame(tick);
    }
  }

  private afterDraw(cb: () => void): void {
    if (this.disposed) return;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (!gl || typeof gl.fenceSync !== 'function') {
      this.rafId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) return;
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.rafId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.rafId = window.setTimeout(cb, 80);
      }
    };
    this.rafId = window.setTimeout(poll, 5);
  }

  private stepAndRender(input: Runner3DFrameInput, dt: number): void {
    const {
      notes,
      states,
      displayTime,
      scrollSeconds,
      lanes,
      inputMode,
      cameraMode,
      bpm,
      combo,
      isHoldingAny,
      activeHold,
      paused,
      radar,
    } = input;
    const anyKey = inputMode === 'any_key';

    // Sample track frame at runner position & look-ahead anchor
    sampleTrackFrame(this.spline, displayTime, _frameRunner);
    sampleTrackFrame(this.spline, displayTime + 1.5, _frameLook);

    const trickTier: HoldTrickTier = activeHold?.tier ?? (isHoldingAny ? 'slide' : 'none');
    const trickProgress = activeHold?.progress ?? 0.5;

    // Update smooth runner kinematics
    if (!paused) {
      if (this.lateralDecayTimer > 0) {
        this.lateralDecayTimer = Math.max(0, this.lateralDecayTimer - dt);
      } else {
        this.runnerLateralTarget = THREE.MathUtils.damp(this.runnerLateralTarget, 0, 6.2, dt);
      }
      this.runnerLateral = THREE.MathUtils.damp(this.runnerLateral, this.runnerLateralTarget, 10, dt);

      this.holdBlend = THREE.MathUtils.damp(this.holdBlend, isHoldingAny ? 1 : 0, 12, dt);
      this.slideBlend = THREE.MathUtils.damp(this.slideBlend, trickTier === 'slide' ? 1 : 0, 14, dt);
      this.spinHoldBlend = THREE.MathUtils.damp(this.spinHoldBlend, trickTier === 'spin' ? 1 : 0, 13, dt);
      this.leapBlend = THREE.MathUtils.damp(this.leapBlend, trickTier === 'leap_of_faith' ? 1 : 0, 12, dt);

      this.hitDash = Math.max(0, this.hitDash - dt * 4.2);
      this.dashBlend = THREE.MathUtils.damp(this.dashBlend, this.hitDash, 14, dt);
      this.strikePulseL = Math.max(0, this.strikePulseL - dt * 5.4);
      this.strikePulseR = Math.max(0, this.strikePulseR - dt * 5.4);
      this.strikeFlare = Math.max(0, this.strikeFlare - dt * 4.8);
      this.shakeTrauma = Math.max(0, this.shakeTrauma - dt * 3.4);
      this.fovKick = THREE.MathUtils.damp(this.fovKick, 0, 7.5, dt);
      this.hopCooldown = Math.max(0, this.hopCooldown - dt);

      // Landing radial burst when a Leap of Faith completes
      if (this.prevTrickTier === 'leap_of_faith' && trickTier !== 'leap_of_faith') {
        _vec3A
          .copy(_frameRunner.position)
          .addScaledVector(_frameRunner.right, this.runnerLateral)
          .addScaledVector(_frameRunner.up, 0.35);
        this.spawnShardBurst(_vec3A, _frameRunner, 20, 0x51ded1, 1.3);
        this.fovKick = Math.min(3.5, this.fovKick + 1.8);
      }
      this.prevTrickTier = trickTier;

      // Hop physics (suppressed cleanly during Leap of Faith / Spin Hold)
      if (this.hitHop > 0 || this.hitHopVel > 0) {
        this.hitHop += this.hitHopVel * dt;
        this.hitHopVel -= 22.0 * dt;
        if (this.hitHop <= 0) {
          this.hitHop = 0;
          this.hitHopVel = 0;
        }
      }
      this.spinAngle = THREE.MathUtils.damp(this.spinAngle, this.spinTarget, 10, dt);

      // Continuous starlight trail during Leap of Faith or Spin
      if (trickTier === 'leap_of_faith' || trickTier === 'spin') {
        this.leapTrailTimer += dt;
        if (this.leapTrailTimer >= 0.045) {
          this.leapTrailTimer = 0;
          const elev =
            trickTier === 'leap_of_faith'
              ? Math.sin(Math.PI * trickProgress) * 3.3 + 0.6
              : Math.sin(Math.PI * trickProgress) * 1.15 + 0.5;
          _vec3A
            .copy(_frameRunner.position)
            .addScaledVector(_frameRunner.right, this.runnerLateral)
            .addScaledVector(_frameRunner.up, elev);
          this.spawnShardBurst(
            _vec3A,
            _frameRunner,
            trickTier === 'leap_of_faith' ? 3 : 2,
            trickTier === 'leap_of_faith' ? 0xfbbf24 : 0xc084fc,
            0.95
          );
        }
      }
    }

    // Compute trick elevation above track surface
    const leapArc = trickTier === 'leap_of_faith' ? Math.sin(Math.PI * trickProgress) * 3.3 : 0;
    const spinArc = trickTier === 'spin' ? Math.sin(Math.PI * trickProgress) * 1.15 : 0;
    const runnerElevation = Math.max(this.hitHop, leapArc, spinArc);

    // Place runner flush on ribbon + trick elevation
    _vec3A
      .copy(_frameRunner.position)
      .addScaledVector(_frameRunner.right, this.runnerLateral)
      .addScaledVector(_frameRunner.up, runnerElevation);
    this.runner.root.position.copy(_vec3A);

    // Orient runner upright along track tangent (+Z backward, -Z forward)
    _vec3B.copy(_frameRunner.tangent).negate();
    _basisMat.makeBasis(_frameRunner.right, _frameRunner.up, _vec3B);
    this.runner.root.quaternion.setFromRotationMatrix(_basisMat);

    // Grounded contact shadow stays glued to ribbon deck and scales/fades smoothly with height
    this.runner.shadowMesh.position.y = -runnerElevation + 0.025;
    const shadowScale = 1 / (1 + runnerElevation * 0.42);
    this.runner.shadowMesh.scale.set(shadowScale, 1, shadowScale);
    (this.runner.shadowMesh.material as THREE.MeshBasicMaterial).opacity = Math.max(
      0.15,
      0.68 / (1 + runnerElevation * 0.6)
    );

    // =========================================================================
    // ENERGETIC ATHLETIC SPRINT + HOLD TRICKS (Slide / Spin / Leap of Faith!)
    // Sign convention (-Z forward, -Y down):
    //   +X leg = thigh swings FORWARD (-Z), -X knee = shin bends BACKWARD (+Z)
    //   +X arm = arm swings FORWARD (-Z), +X elbow = forearm bends FORWARD (-Z)
    //   -X bodyTilt = torso leans FORWARD (-Z), +X head = chin lifts to look ahead
    // =========================================================================
    const beatFreq = (Math.max(60, bpm || 120) / 60) * Math.PI * 2;
    // Full double-tempo sprint stride (no slow walk!)
    const phase = displayTime * Math.min(20, beatFreq * 1.0);
    const sL = Math.sin(phase);
    const sR = -sL;
    const airFactor = Math.min(1, runnerElevation * 1.2);
    const runWeight = (1 - Math.max(this.slideBlend, this.leapBlend)) * (1 - airFactor * 0.72);

    // 1. Base Sprint Pose
    const strideBob = Math.abs(Math.cos(phase)) * 0.08 * runWeight;
    const sprintPelvisY = 0.88 + strideBob;
    const sprintForwardLean = -(0.28 + this.dashBlend * 0.08);

    const lSwingLift = Math.max(0, -Math.cos(phase));
    const lBackKick = Math.max(0, -sL);
    const lHipSprint = sL * 0.86 + 0.14;
    const lKneeSprint = -(0.18 + 1.18 * Math.max(lSwingLift * 0.9, lBackKick * 0.95));

    const rSwingLift = Math.max(0, Math.cos(phase));
    const rBackKick = Math.max(0, -sR);
    const rHipSprint = sR * 0.86 + 0.14;
    const rKneeSprint = -(0.18 + 1.18 * Math.max(rSwingLift * 0.9, rBackKick * 0.95));

    const lArmSprint = -sL * 0.92 - 0.14 + this.strikePulseL * 0.45;
    const lElbowSprint = 1.18 + Math.max(0, -sL) * 0.42 - this.strikePulseL * 0.25;
    const rArmSprint = -sR * 0.92 - 0.14 + this.strikePulseR * 0.45;
    const rElbowSprint = 1.18 + Math.max(0, -sR) * 0.42 - this.strikePulseR * 0.25;

    // 2. Slide Hold Pose (< 0.45s): Low aerodynamic power-slide
    const slidePelvisY = 0.56;
    const slideLean = 0.26; // lean back smoothly in baseball slide

    // 3. Spin Hold Pose (0.45..0.95s): Compact corkscrew 360° parkour spin
    const spinExtraY = trickTier === 'spin' ? trickProgress * Math.PI * 2 : 0;

    // 4. Leap of Faith Pose (>= 0.95s): Swan dive crest + wide eagle wings!
    const leapArch =
      trickTier === 'leap_of_faith'
        ? -0.35 + Math.sin(Math.PI * trickProgress) * 0.62
        : 0.15;
    const wingFlutter = Math.sin(displayTime * 8) * 0.06;

    // Blend Pelvis & Torso cleanly (Zero crooked lateral pelvis tilt!)
    this.runner.pelvis.position.y = THREE.MathUtils.lerp(sprintPelvisY, slidePelvisY, this.slideBlend);
    this.runner.pelvis.rotation.y = sL * 0.11 * runWeight;
    this.runner.pelvis.rotation.z = 0;

    const targetLean = THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(sprintForwardLean, slideLean, this.slideBlend),
      leapArch,
      this.leapBlend
    );
    this.runner.bodyTilt.rotation.x = targetLean;
    this.runner.bodyTilt.rotation.y = this.spinAngle + spinExtraY - sL * 0.12 * runWeight;
    // Very subtle banking only into genuine lateral glide, upright during straight sprint
    this.runner.bodyTilt.rotation.z = -this.runnerLateral * 0.08 * (1 - this.leapBlend);

    // Head stabilizes forward sightline
    this.runner.head.rotation.x = Math.max(-0.35, -targetLean * 0.68);
    this.runner.head.rotation.y = sL * 0.04 * runWeight;

    // Legs blend: Sprint -> Slide -> Spin Tuck -> Leap of Faith Soar
    let lHip = THREE.MathUtils.lerp(lHipSprint, 0.92, this.slideBlend);
    let lKnee = THREE.MathUtils.lerp(lKneeSprint, -0.32, this.slideBlend);
    let rHip = THREE.MathUtils.lerp(rHipSprint, -0.25, this.slideBlend);
    let rKnee = THREE.MathUtils.lerp(rKneeSprint, -1.32, this.slideBlend);

    if (this.spinHoldBlend > 0.01) {
      lHip = THREE.MathUtils.lerp(lHip, 0.72, this.spinHoldBlend);
      lKnee = THREE.MathUtils.lerp(lKnee, -1.25, this.spinHoldBlend);
      rHip = THREE.MathUtils.lerp(rHip, 0.58, this.spinHoldBlend);
      rKnee = THREE.MathUtils.lerp(rKnee, -1.18, this.spinHoldBlend);
    }
    if (this.leapBlend > 0.01) {
      const scissor = Math.sin(trickProgress * Math.PI * 2) * 0.14;
      lHip = THREE.MathUtils.lerp(lHip, -0.32 + scissor, this.leapBlend);
      lKnee = THREE.MathUtils.lerp(lKnee, -0.36, this.leapBlend);
      rHip = THREE.MathUtils.lerp(rHip, -0.42 - scissor, this.leapBlend);
      rKnee = THREE.MathUtils.lerp(rKnee, -0.44, this.leapBlend);
    }

    this.runner.leftLeg.rotation.x = lHip;
    this.runner.leftKnee.rotation.x = lKnee;
    this.runner.rightLeg.rotation.x = rHip;
    this.runner.rightKnee.rotation.x = rKnee;

    // Arms blend: Sprint Pump -> Slide Sweep -> Spin Flare -> Leap Eagle Wings
    let lArmX = THREE.MathUtils.lerp(lArmSprint, -0.58, this.slideBlend);
    let rArmX = THREE.MathUtils.lerp(rArmSprint, -0.58, this.slideBlend);
    let lArmZ = THREE.MathUtils.lerp(-0.1, -0.45, this.slideBlend);
    let rArmZ = THREE.MathUtils.lerp(0.1, 0.45, this.slideBlend);
    let lElbX = THREE.MathUtils.lerp(lElbowSprint, 0.52, this.slideBlend);
    let rElbX = THREE.MathUtils.lerp(rElbowSprint, 0.52, this.slideBlend);

    if (this.spinHoldBlend > 0.01) {
      lArmX = THREE.MathUtils.lerp(lArmX, 0.25, this.spinHoldBlend);
      rArmX = THREE.MathUtils.lerp(rArmX, 0.25, this.spinHoldBlend);
      lArmZ = THREE.MathUtils.lerp(lArmZ, -0.88, this.spinHoldBlend);
      rArmZ = THREE.MathUtils.lerp(rArmZ, 0.88, this.spinHoldBlend);
      lElbX = THREE.MathUtils.lerp(lElbX, 0.55, this.spinHoldBlend);
      rElbX = THREE.MathUtils.lerp(rElbX, 0.55, this.spinHoldBlend);
    }

    if (this.leapBlend > 0.01) {
      lArmX = THREE.MathUtils.lerp(lArmX, -0.18 + wingFlutter, this.leapBlend);
      rArmX = THREE.MathUtils.lerp(rArmX, -0.18 - wingFlutter, this.leapBlend);
      lArmZ = THREE.MathUtils.lerp(lArmZ, -1.28, this.leapBlend);
      rArmZ = THREE.MathUtils.lerp(rArmZ, 1.28, this.leapBlend);
      lElbX = THREE.MathUtils.lerp(lElbX, 0.22, this.leapBlend);
      rElbX = THREE.MathUtils.lerp(rElbX, 0.22, this.leapBlend);
    }

    this.runner.leftArm.rotation.x = lArmX;
    this.runner.leftArm.rotation.z = lArmZ;
    this.runner.leftElbow.rotation.x = lElbX;

    this.runner.rightArm.rotation.x = rArmX;
    this.runner.rightArm.rotation.z = rArmZ;
    this.runner.rightElbow.rotation.x = rElbX;

    // Unfurl glowing Leap-of-Faith Energy Wings during long Holds
    if (this.leapBlend > 0.04) {
      this.runner.leapWings.visible = true;
      const wingScale = 0.45 + 0.72 * this.leapBlend;
      this.runner.leapWings.scale.set(wingScale, wingScale, 1);
      this.runner.wingMat.opacity = Math.min(0.88, this.leapBlend * 0.85);
    } else {
      this.runner.leapWings.visible = false;
      this.runner.wingMat.opacity = 0;
    }

    // Dynamic Scarf Ribbons & Ponytail Hair Physics
    for (let s = 0; s < this.runner.scarfSegs.length; s++) {
      const strap = this.runner.scarfSegs[s];
      const wave = Math.sin(displayTime * 11.5 - s * 1.6);
      strap.rotation.x = -0.35 - this.dashBlend * 0.28 - this.leapBlend * 0.2 + wave * 0.14;
      strap.rotation.z = (s === 0 ? -0.14 : 0.14) + Math.cos(displayTime * 8.2 - s) * 0.1;
    }
    for (let h = 0; h < this.runner.hairSegs.length; h++) {
      const seg = this.runner.hairSegs[h];
      const wave = Math.sin(displayTime * 13.0 - h * 1.3);
      seg.rotation.x = -0.22 + wave * (0.14 + this.leapBlend * 0.12);
      seg.rotation.y = Math.cos(displayTime * 9.0 - h) * 0.12;
    }

    // Combo glow on runner visor/core
    const comboGlow = 1.2 + Math.min(1.5, combo * 0.05) + this.leapBlend * 1.1;
    this.runner.coreMat.emissiveIntensity = comboGlow + this.dashBlend * 0.65;
    this.runner.visorMat.emissiveIntensity = comboGlow;

    // Strike ring synced to runner track position
    this.strikeRing.position.copy(_frameRunner.position).addScaledVector(_frameRunner.up, 0.06);
    this.strikeRing.quaternion.copy(this.runner.root.quaternion);
    const ringScale = 1.0 + this.strikeFlare * 0.35 + (isHoldingAny ? 0.15 : 0) + this.leapBlend * 0.25;
    this.strikeRing.scale.set(ringScale, 1, ringScale);
    this.strikeRingMat.color.lerpColors(
      _color.setHex(0x51ded1),
      this.strikeColor,
      Math.min(1, this.strikeFlare + 0.15 + this.leapBlend * 0.5)
    );
    this.strikeRingMat.emissive.copy(this.strikeRingMat.color);
    this.strikeRingMat.emissiveIntensity = 1.0 + this.strikeFlare * 2.2 + this.leapBlend * 1.4;

    // Position shadow-casting keyLight & rimLight relative to runner
    _vec3C.set(14, 24, 12);
    this.keyLight.position.copy(_frameRunner.position).add(_vec3C);
    this.keyLight.target.position.copy(_frameRunner.position).addScaledVector(_frameRunner.tangent, 12);
    _vec3C.set(-10, 12, 0);
    this.rimLight.position
      .copy(_frameRunner.position)
      .addScaledVector(_frameRunner.tangent, 26)
      .add(_vec3C);
    this.rimLight.target.position.copy(_frameRunner.position);

    // Move horizon grid, skyline ring & speed dust smoothly with runner
    this.horizonGrid.position.x = Math.round(_frameRunner.position.x / 7.08) * 7.08;
    this.horizonGrid.position.z = Math.round(_frameRunner.position.z / 7.08) * 7.08;
    this.skylineMesh.position.x = _frameRunner.position.x;
    this.skylineMesh.position.z = _frameRunner.position.z;
    this.dustPoints.position.copy(_frameRunner.position);

    // Update only visible audio-reactive pillars & overhead Beat Arches using sliding cursors
    if (displayTime < this.prevDisplayTime - 0.05) {
      this.pillarStartCursor = 0;
      this.archStartCursor = 0;
      this.noteStartCursor = 0;
    }
    this.prevDisplayTime = displayTime;

    const minPillarT = displayTime + 0.18;
    const maxPillarT = displayTime + Math.max(5.5, scrollSeconds * 3.0);

    while (
      this.pillarStartCursor < this.pillarTimes.length &&
      this.pillarTimes[this.pillarStartCursor] < minPillarT
    ) {
      this.pillarStartCursor++;
    }
    let visiblePillars = 0;
    for (let i = this.pillarStartCursor; i < this.pillarTimes.length; i++) {
      const t = this.pillarTimes[i];
      if (t > maxPillarT) break;
      const f = this.pillarBaseFrames[i];
      let rmsBoost = 1.0;
      if (radar && radar.rms.length > 0) {
        const bin = Math.min(radar.rms.length - 1, Math.max(0, Math.floor(t / radar.step)));
        rmsBoost = 1.05 + (radar.rms[bin] ?? 0) * 2.6 + (radar.peaks[bin] ?? 0) * 1.5;
      } else {
        rmsBoost = 1.4 + 0.55 * Math.sin(displayTime * 4 + i);
      }

      _vec3B.copy(f.tangent).negate();
      _basisMat.makeBasis(f.right, f.up, _vec3B);
      _quat.setFromRotationMatrix(_basisMat);
      _scale.set(1, rmsBoost, 1);

      for (let side = 0; side < 2; side++) {
        const sign = side === 0 ? -1 : 1;
        _vec3C
          .copy(f.position)
          .addScaledVector(f.right, sign * (TRACK_WIDTH * 0.5 + 2.35))
          .addScaledVector(f.up, -0.45);
        _mat4.compose(_vec3C, _quat, _scale);
        this.pillarMesh.setMatrixAt(visiblePillars, _mat4);
        _color.setHex(this.pillarHexColors[i * 2 + side]);
        this.pillarMesh.setColorAt(visiblePillars, _color);
        visiblePillars++;
      }
    }
    this.pillarMesh.count = visiblePillars;
    if (visiblePillars > 0) {
      this.pillarMesh.instanceMatrix.needsUpdate = true;
      if (this.pillarMesh.instanceColor) this.pillarMesh.instanceColor.needsUpdate = true;
    }

    while (
      this.archStartCursor < this.archIndices.length &&
      this.pillarTimes[this.archIndices[this.archStartCursor]] < minPillarT
    ) {
      this.archStartCursor++;
    }
    let visibleArches = 0;
    for (let a = this.archStartCursor; a < this.archIndices.length; a++) {
      const pIdx = this.archIndices[a];
      const t = this.pillarTimes[pIdx];
      if (t > maxPillarT) break;
      const f = this.pillarBaseFrames[pIdx];
      _vec3C.copy(f.position).addScaledVector(f.up, 0.05);
      _vec3B.copy(f.tangent).negate();
      _basisMat.makeBasis(f.right, f.up, _vec3B);
      _quat.setFromRotationMatrix(_basisMat);
      _scale.set(1, 1, 1);
      _mat4.compose(_vec3C, _quat, _scale);
      this.archMesh.setMatrixAt(visibleArches, _mat4);
      visibleArches++;
    }
    this.archMesh.count = visibleArches;
    if (visibleArches > 0) {
      this.archMesh.instanceMatrix.needsUpdate = true;
    }

    // Update 3D Notes (Percussion & Melody InstancedMeshes + curved Hold Tubes)
    const minNoteT = displayTime - 0.35;
    const maxNoteT = displayTime + Math.max(2.2, scrollSeconds * 1.45);
    while (
      this.noteStartCursor < notes.length &&
      noteEnd(notes[this.noteStartCursor]) < minNoteT
    ) {
      this.noteStartCursor++;
    }

    let percCount = 0;
    let melCount = 0;

    for (let i = this.noteStartCursor; i < notes.length; i++) {
      const note = notes[i];
      if (note.time > maxNoteT) break;
      const st = states ? states[i] : 'pending';
      if (st === 'hit' || noteEnd(note) < minNoteT) continue;

      const inst = getNoteInstrument(note.lane);
      const lat = laneToRibbonOffset(note.lane, lanes, anyKey);
      const isHolding = st === 'holding';
      const isMiss = st === 'miss';
      const noteT = isHolding ? Math.max(displayTime, note.time) : note.time;

      sampleTrackFrame(this.spline, noteT, _frameNote);
      const yLift = inst === 'melody' ? 0.72 : 0.44;
      _vec3C
        .copy(_frameNote.position)
        .addScaledVector(_frameNote.right, lat)
        .addScaledVector(_frameNote.up, yLift);

      _vec3B.copy(_frameNote.tangent).negate();
      _basisMat.makeBasis(_frameNote.right, _frameNote.up, _vec3B);
      _quat.setFromRotationMatrix(_basisMat);
      _quatTilt.setFromAxisAngle(_frameNote.up, displayTime * 2.8 + i * 0.7);
      _quat.multiply(_quatTilt);

      const s = isMiss ? 0.55 : isHolding ? 1.28 : 1.0;
      _scale.set(s, s, s);
      _mat4.compose(_vec3C, _quat, _scale);

      if (inst === 'melody') {
        if (melCount < MAX_NOTE_INSTANCES) {
          this.melodyMesh.setMatrixAt(melCount, _mat4);
          _color.setHex(
            isMiss ? 0x475569 : isHolding ? 0xfbbf24 : note.duration >= 0.95 ? 0xfbbf24 : 0xa88dff
          );
          this.melodyMesh.setColorAt(melCount, _color);
          melCount++;
        }
      } else {
        if (percCount < MAX_NOTE_INSTANCES) {
          this.percussionMesh.setMatrixAt(percCount, _mat4);
          _color.setHex(isMiss ? 0x475569 : isHolding ? 0xfef08a : 0x51ded1);
          this.percussionMesh.setColorAt(percCount, _color);
          percCount++;
        }
      }
    }

    this.percussionMesh.count = percCount;
    if (percCount > 0) {
      this.percussionMesh.instanceMatrix.needsUpdate = true;
      if (this.percussionMesh.instanceColor) this.percussionMesh.instanceColor.needsUpdate = true;
    }

    this.melodyMesh.count = melCount;
    if (melCount > 0) {
      this.melodyMesh.instanceMatrix.needsUpdate = true;
      if (this.melodyMesh.instanceColor) this.melodyMesh.instanceColor.needsUpdate = true;
    }

    // Show/hide pre-built curved Hold Tubes
    for (let h = 0; h < this.holdEntries.length; h++) {
      const entry = this.holdEntries[h];
      const st = states ? states[entry.noteIndex] : 'pending';
      const vis = st !== 'hit' && entry.endTime >= minNoteT && entry.startTime <= maxNoteT;
      entry.mesh.visible = vis;
      if (vis) {
        entry.material.emissiveIntensity = st === 'holding' ? 2.1 : st === 'miss' ? 0.15 : 0.85;
        entry.material.opacity = st === 'miss' ? 0.35 : 1.0;
        entry.material.transparent = st === 'miss';
      }
    }

    // Step 3D burst shards
    let activeShards = 0;
    for (let i = 0; i < MAX_BURST_SHARDS; i++) {
      const s = this.shards[i];
      if (!s.active) continue;
      if (!paused) {
        s.life += dt;
        if (s.life >= s.maxLife) {
          s.active = false;
          continue;
        }
        s.pos.addScaledVector(s.vel, dt);
        s.vel.y -= 14 * dt;
        s.rot.x += dt * 7;
        s.rot.y += dt * 9;
      }
      const fade = Math.max(0.01, 1 - s.life / s.maxLife);
      _quat.setFromEuler(s.rot);
      _scale.setScalar(s.scale * fade);
      _mat4.compose(s.pos, _quat, _scale);
      this.burstMesh.setMatrixAt(activeShards, _mat4);
      this.burstMesh.setColorAt(activeShards, s.color);
      activeShards++;
    }
    this.burstMesh.count = activeShards;
    if (activeShards > 0) {
      this.burstMesh.instanceMatrix.needsUpdate = true;
      if (this.burstMesh.instanceColor) this.burstMesh.instanceColor.needsUpdate = true;
    }

    // Track-locked smooth camera with epic Leap of Faith pull-back & FOV surge
    const targetBack = (cameraMode === 'cinematic' ? -7.5 : -5.65) - this.leapBlend * 2.15;
    const targetHeight =
      (cameraMode === 'cinematic' ? 4.35 : 3.05) + this.leapBlend * 1.65 - this.slideBlend * 0.45;
    const targetLat = (cameraMode === 'cinematic' ? 2.75 : 0) + this.runnerLateral * 0.28;

    this.camBack = THREE.MathUtils.damp(this.camBack, targetBack, 6.5, dt);
    this.camHeight = THREE.MathUtils.damp(this.camHeight, targetHeight, 6.5, dt);
    this.camLat = THREE.MathUtils.damp(this.camLat, targetLat, 7.0, dt);
    this.camRoll = THREE.MathUtils.damp(this.camRoll, _frameRunner.bankRad * 0.3, 8.0, dt);

    this.camPos
      .copy(_frameRunner.position)
      .addScaledVector(_frameRunner.tangent, this.camBack)
      .addScaledVector(_frameRunner.right, this.camLat)
      .addScaledVector(_frameRunner.up, this.camHeight);

    this.camLook
      .copy(_frameLook.position)
      .addScaledVector(_frameLook.right, this.runnerLateral * 0.16)
      .addScaledVector(_frameLook.up, 1.32 + runnerElevation * 0.42);

    const missShake = this.shakeTrauma * this.shakeTrauma * 0.22;
    this.camera.position.set(
      this.camPos.x + (missShake > 0.005 ? Math.sin(displayTime * 55) * missShake : 0),
      this.camPos.y + (missShake > 0.005 ? Math.cos(displayTime * 47) * missShake : 0),
      this.camPos.z
    );
    this.camera.lookAt(this.camLook);
    this.camera.rotateZ(this.camRoll);

    const targetFov =
      (cameraMode === 'cinematic' ? 58 : 64) +
      Math.min(5, combo * 0.18) +
      this.fovKick +
      this.leapBlend * 11;
    if (Math.abs(this.camera.fov - targetFov) > 0.04) {
      this.camera.fov = THREE.MathUtils.damp(this.camera.fov, targetFov, 7, dt);
      this.camera.updateProjectionMatrix();
    }

    this.renderer.render(this.scene, this.camera);
  }

  private handleResize = (): void => {
    if (this.disposed) return;
    const width = Math.max(320, this.container.clientWidth || window.innerWidth);
    const height = Math.max(240, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
  };

  private handleContextLost = (e: Event): void => {
    e.preventDefault();
    this.onContextLostCb?.();
  };

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.clearTimeout(this.rafId);
    window.removeEventListener('resize', this.handleResize);

    const canvas = this.renderer.domElement;
    canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    if (canvas.parentElement === this.container) {
      this.container.removeChild(canvas);
    }

    for (const entry of this.holdEntries) {
      entry.mesh.geometry.dispose();
      entry.material.dispose();
    }
    this.holdEntries.length = 0;

    for (const g of this.geometriesToDispose) g.dispose();
    for (const m of this.materialsToDispose) m.dispose();
    for (const t of this.texturesToDispose) t.dispose();
    this.envTexture.dispose();
    this.renderer.dispose();
  }
}
