import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildRunnerRig, type RunnerRig } from './characterRig';
import { getNoteInstrument, noteEnd } from './chart';
import type { NoteState } from './judge';
import {
  TRACK_WIDTH,
  buildTrackSplineTable,
  laneToRibbonOffset,
  sampleTrackFrame,
  type TrackFrame,
  type TrackSplineTable,
} from './splineTrack';
import type { CameraMode, InputMode, InstrumentRole, JudgmentGrade, Note, RhythmRadarData } from './types';

const MAX_NOTE_INSTANCES = 256;
const MAX_BURST_SHARDS = 140;
const DUST_COUNT = 260;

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

  // Deep obsidian-slate road deck so glowing Cyan & Violet notes pop cleanly
  ctx.fillStyle = '#070B18';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle metallic cross-ribs
  ctx.strokeStyle = 'rgba(105, 178, 255, 0.12)';
  ctx.lineWidth = 2;
  for (let y = 0; y <= 512; y += 64) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(512, y);
    ctx.stroke();
  }

  // Dual-instrument harmonic stream guide bands (Left = Percussion Cyan, Right = Melody Violet)
  ctx.fillStyle = 'rgba(81, 222, 209, 0.14)';
  ctx.fillRect(102, 0, 8, 512);
  ctx.fillStyle = 'rgba(168, 141, 255, 0.14)';
  ctx.fillRect(402, 0, 8, 512);

  // Center luminous dotted guideline
  ctx.fillStyle = 'rgba(235, 241, 253, 0.18)';
  for (let y = 16; y < 512; y += 64) {
    ctx.fillRect(253, y, 6, 26);
  }

  // Forward direction chevrons
  ctx.strokeStyle = 'rgba(81, 222, 209, 0.16)';
  ctx.lineWidth = 4;
  for (let y = 96; y < 512; y += 128) {
    ctx.beginPath();
    ctx.moveTo(216, y + 24);
    ctx.lineTo(256, y);
    ctx.lineTo(296, y + 24);
    ctx.stroke();
  }

  // Outer glowing rim strips
  ctx.fillStyle = '#51DED1';
  ctx.fillRect(0, 0, 16, 512);
  ctx.fillStyle = '#A88DFF';
  ctx.fillRect(496, 0, 16, 512);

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
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#070A16');
  grad.addColorStop(0.42, '#101836');
  grad.addColorStop(0.68, '#1B1A40');
  grad.addColorStop(0.84, '#132238');
  grad.addColorStop(1, '#090D18');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 32, 256);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Builds the lofted 3D ribbon track mesh & glowing edge rails along the non-linear spline.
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
  return new THREE.TubeGeometry(curve, segs, 0.14, 8, false);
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

  private readonly percussionMesh: THREE.InstancedMesh;
  private readonly melodyMesh: THREE.InstancedMesh;
  private readonly pillarMesh: THREE.InstancedMesh;
  private readonly pillarBaseFrames: TrackFrame[] = [];
  private readonly pillarTimes: number[] = [];
  private readonly holdEntries: HoldMeshEntry[] = [];

  private readonly burstMesh: THREE.InstancedMesh;
  private readonly shards: BurstShard[];
  private shardCursor = 0;

  private readonly dustPoints: THREE.Points;

  private readonly camPos = new THREE.Vector3(0, 10, 12);
  private readonly camLook = new THREE.Vector3(0, 6.5, -20);
  private camLat = 0;
  private camHeight = 3.2;
  private camBack = -6.0;
  private camRoll = 0;
  private fovKick = 0;
  private shakeTrauma = 0;
  private hitHop = 0;
  private hitHopVel = 0;
  private hopCooldown = 0;
  private hitDash = 0;
  private dashBlend = 0;
  private holdBlend = 0;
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

  constructor(opts: Runner3DInitOptions) {
    this.container = opts.container;
    this.onContextLostCb = opts.onContextLost;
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
    this.renderer.toneMappingExposure = 1.12;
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
    this.scene.background = new THREE.Color(0x0b1022);
    this.scene.fog = new THREE.FogExp2(0x0b1022, 0.0085);

    this.camera = new THREE.PerspectiveCamera(62, width / height, 0.2, 420);

    // Mandatory studio environment reflection
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.envTexture;
    pmrem.dispose();

    // Sky dome gradient
    const skyTex = createSkyDomeTexture();
    const skyGeo = new THREE.SphereGeometry(280, 24, 16);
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

    // 3-Point Warm/Cool Studio + World Lighting Rig
    const hemi = new THREE.HemisphereLight(0x88b4ff, 0x1a1333, 1.0);
    this.scene.add(hemi);

    this.keyLight = new THREE.DirectionalLight(0xffe6c7, 2.2);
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

    this.rimLight = new THREE.DirectionalLight(0x63e6da, 1.15);
    this.scene.add(this.rimLight);
    this.scene.add(this.rimLight.target);

    // Distant under-world horizon grid sea (prevents empty void)
    this.horizonGrid = new THREE.GridHelper(320, 48, 0x2a4570, 0x16223e);
    this.horizonGrid.position.y = -18;
    this.scene.add(this.horizonGrid);

    // Lofted winding 3D ribbon track
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    const deckTex = createTrackSurfaceTexture(maxAniso);
    const deckGeo = buildLoftedRibbonGeometry(this.spline, TRACK_WIDTH, 0.1);
    const deckMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: deckTex,
      roughness: 0.62,
      metalness: 0.22,
      side: THREE.DoubleSide,
    });
    const deckMesh = new THREE.Mesh(deckGeo, deckMat);
    deckMesh.receiveShadow = true;
    this.scene.add(deckMesh);
    this.texturesToDispose.push(deckTex);
    this.geometriesToDispose.push(deckGeo);
    this.materialsToDispose.push(deckMat);

    // Sculptural hexagonal trackside equalizer pillars (InstancedMesh)
    const pillarGeo = new THREE.CylinderGeometry(0.2, 0.34, 1, 6);
    pillarGeo.translate(0, 0.5, 0); // bottom-center pivot!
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
        _color.setHex(c);
        this.pillarMesh.setColorAt(idx, _color);
      }
    }
    if (this.pillarMesh.instanceColor) this.pillarMesh.instanceColor.needsUpdate = true;
    this.scene.add(this.pillarMesh);
    this.geometriesToDispose.push(pillarGeo);
    this.materialsToDispose.push(pillarMat);

    // Strike target ring under runner
    const ringGeo = new THREE.RingGeometry(1.1, 1.32, 32);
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

    // Runner Avatar
    const shadowTex = createContactShadowTexture();
    this.texturesToDispose.push(shadowTex);
    this.runner = buildRunnerRig(shadowTex, this.geometriesToDispose, this.materialsToDispose);
    this.scene.add(this.runner.root);

    // Note InstancedMeshes:
    // 1) Percussion (Cyan/Gold beveled octahedron crystals)
    const percGeo = new THREE.OctahedronGeometry(0.68, 0);
    const percMat = new THREE.MeshStandardMaterial({
      color: 0x51ded1,
      emissive: 0x26a89c,
      emissiveIntensity: 1.15,
      roughness: 0.16,
      metalness: 0.65,
    });
    this.percussionMesh = new THREE.InstancedMesh(percGeo, percMat, MAX_NOTE_INSTANCES);
    this.percussionMesh.frustumCulled = false;
    this.scene.add(this.percussionMesh);
    this.geometriesToDispose.push(percGeo);
    this.materialsToDispose.push(percMat);

    // 2) Melody (Violet/Rose tall hexagonal prism diamonds)
    const melGeo = new THREE.CylinderGeometry(0, 0.58, 1.32, 6);
    const melMat = new THREE.MeshStandardMaterial({
      color: 0xa88dff,
      emissive: 0x7b5ce6,
      emissiveIntensity: 1.2,
      roughness: 0.15,
      metalness: 0.68,
    });
    this.melodyMesh = new THREE.InstancedMesh(melGeo, melMat, MAX_NOTE_INSTANCES);
    this.melodyMesh.frustumCulled = false;
    this.scene.add(this.melodyMesh);
    this.geometriesToDispose.push(melGeo);
    this.materialsToDispose.push(melMat);

    // Pre-build curved Hold ribbon tubes along the winding spline
    this.rebuildHoldMeshes(opts.notes, opts.lanes, opts.inputMode);

    // Pooled 3D Hit Burst Shards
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
      dustPos[i * 3] = (Math.random() - 0.5) * 46;
      dustPos[i * 3 + 1] = Math.random() * 24 - 4;
      dustPos[i * 3 + 2] = (Math.random() - 0.5) * 70;
    }
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
    const dustMat = new THREE.PointsMaterial({
      color: 0xa5c9ff,
      size: 0.18,
      transparent: true,
      opacity: 0.65,
      sizeAttenuation: true,
    });
    this.dustPoints = new THREE.Points(dustGeo, dustMat);
    this.scene.add(this.dustPoints);
    this.geometriesToDispose.push(dustGeo);
    this.materialsToDispose.push(dustMat);

    // Position initial camera cleanly behind spawn sightline
    sampleTrackFrame(this.spline, 0, _frameRunner);
    sampleTrackFrame(this.spline, 1.4, _frameLook);
    this.camPos.copy(_frameRunner.position).addScaledVector(_frameRunner.tangent, -8.2).addScaledVector(_frameRunner.up, 4.4);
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
      const colorHex = inst === 'melody' ? 0xa88dff : 0x51ded1;
      const mat = new THREE.MeshStandardMaterial({
        color: colorHex,
        emissive: colorHex,
        emissiveIntensity: 0.75,
        roughness: 0.25,
        metalness: 0.55,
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
    // Smooth lateral target shift (no instant 1-frame teleportation)
    this.runnerLateralTarget = THREE.MathUtils.clamp(targetLat * 0.28, -0.75, 0.75);
    this.lateralDecayTimer = 0.28;

    if (grade === 'Miss') {
      this.shakeTrauma = Math.min(0.42, this.shakeTrauma + 0.24);
      this.strikeColor.setHex(0xff718b);
      this.strikeFlare = 0.75;
      return;
    }

    if (instrument === 'melody') {
      // Rhythmic right-arm strike + controlled aerial hop when grounded & off cooldown
      this.strikePulseR = 1.0;
      if (this.hitHop === 0 && this.hopCooldown <= 0) {
        this.hitHopVel = 4.6;
        this.hopCooldown = 1.15;
        if (grade === 'Perfect') {
          this.spinTarget += Math.PI * 2;
        }
      }
      this.strikeColor.setHex(grade === 'Perfect' ? 0xc084fc : 0xa88dff);
    } else {
      // Crisp left-arm beat accent & subtle surge
      this.strikePulseL = 1.0;
      this.hitDash = 0.85;
      this.strikeColor.setHex(grade === 'Perfect' ? 0x51ded1 : 0x69b2ff);
    }
    this.strikeFlare = 1.0;
    if (grade === 'Perfect') {
      this.fovKick = Math.min(2.4, this.fovKick + 1.2);
    }

    // Spawn 3D shard burst at runner/note impact point
    sampleTrackFrame(this.spline, displayTime, _frameNote);
    _vec3A
      .copy(_frameNote.position)
      .addScaledVector(_frameNote.right, targetLat * 0.6)
      .addScaledVector(_frameNote.up, instrument === 'melody' ? 1.1 : 0.65);

    const shardColorHex =
      grade === 'Perfect'
        ? instrument === 'melody'
          ? 0xd8b4fe
          : 0x51ded1
        : grade === 'Great'
          ? 0x69b2ff
          : 0xffcd6f;
    const count = grade === 'Perfect' ? 14 : 9;
    for (let k = 0; k < count; k++) {
      const s = this.shards[this.shardCursor];
      this.shardCursor = (this.shardCursor + 1) % MAX_BURST_SHARDS;
      s.active = true;
      s.pos.copy(_vec3A);
      const angle = (k / count) * Math.PI * 2 + Math.random() * 0.4;
      const spd = 4 + Math.random() * 7;
      s.vel
        .copy(_frameNote.right)
        .multiplyScalar(Math.cos(angle) * spd)
        .addScaledVector(_frameNote.up, 3.5 + Math.random() * 4.5)
        .addScaledVector(_frameNote.tangent, (Math.random() - 0.3) * 5);
      s.rot.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
      s.life = 0;
      s.maxLife = 0.38 + Math.random() * 0.24;
      s.scale = grade === 'Perfect' ? 1.15 : 0.85;
      s.color.setHex(shardColorHex);
    }
  }

  public startLoop(getFrameInput: () => Runner3DFrameInput): void {
    let lastNow = performance.now();

    const tick = () => {
      if (this.disposed) return;
      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;

      const input = getFrameInput();
      this.stepAndRender(input, dt);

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
    const { notes, states, displayTime, scrollSeconds, lanes, inputMode, cameraMode, bpm, combo, isHoldingAny, paused, radar } =
      input;
    const anyKey = inputMode === 'any_key';

    // Sample track frame at runner position & look-ahead anchor
    sampleTrackFrame(this.spline, displayTime, _frameRunner);
    sampleTrackFrame(this.spline, displayTime + 1.45, _frameLook);

    // Update smooth runner kinematics (exponential damping + cooldowns, zero single-frame snaps)
    if (!paused) {
      if (this.lateralDecayTimer > 0) {
        this.lateralDecayTimer = Math.max(0, this.lateralDecayTimer - dt);
      } else {
        this.runnerLateralTarget = THREE.MathUtils.damp(this.runnerLateralTarget, 0, 5.5, dt);
      }
      this.runnerLateral = THREE.MathUtils.damp(this.runnerLateral, this.runnerLateralTarget, 9.5, dt);

      this.holdBlend = THREE.MathUtils.damp(this.holdBlend, isHoldingAny ? 1 : 0, 11, dt);
      this.hitDash = Math.max(0, this.hitDash - dt * 4.2);
      this.dashBlend = THREE.MathUtils.damp(this.dashBlend, this.hitDash, 14, dt);
      this.strikePulseL = Math.max(0, this.strikePulseL - dt * 5.2);
      this.strikePulseR = Math.max(0, this.strikePulseR - dt * 5.2);
      this.strikeFlare = Math.max(0, this.strikeFlare - dt * 4.8);
      this.shakeTrauma = Math.max(0, this.shakeTrauma - dt * 3.4);
      this.fovKick = THREE.MathUtils.damp(this.fovKick, 0, 7.5, dt);
      this.hopCooldown = Math.max(0, this.hopCooldown - dt);

      // Hop physics
      if (this.hitHop > 0 || this.hitHopVel > 0) {
        this.hitHop += this.hitHopVel * dt;
        this.hitHopVel -= 22.0 * dt;
        if (this.hitHop <= 0) {
          this.hitHop = 0;
          this.hitHopVel = 0;
        }
      }
      this.spinAngle = THREE.MathUtils.damp(this.spinAngle, this.spinTarget, 10, dt);
    }

    // Place runner flush on ribbon
    _vec3A
      .copy(_frameRunner.position)
      .addScaledVector(_frameRunner.right, this.runnerLateral)
      .addScaledVector(_frameRunner.up, this.hitHop + this.holdBlend * 0.14);
    this.runner.root.position.copy(_vec3A);

    // Orient runner to track tangent (+Z local points backward, -Z forward)
    _vec3B.copy(_frameRunner.tangent).negate();
    _basisMat.makeBasis(_frameRunner.right, _frameRunner.up, _vec3B);
    this.runner.root.quaternion.setFromRotationMatrix(_basisMat);

    // Articulated athletic sprint & glide cycle in BPM tempo
    // Sign note: in Three.js (-Z forward, -Y down), +X rotation swings a downward limb FORWARD (-Z),
    // knee backward bend is <= 0, elbow forward bend is >= 0, and torso forward lean is < 0.
    const beatFreq = (Math.max(60, bpm || 120) / 60) * Math.PI * 2;
    const phase = displayTime * beatFreq * 0.5;
    const sL = Math.sin(phase);
    const sR = -sL;
    const airFactor = Math.min(1, this.hitHop * 1.6);
    const runWeight = (1 - this.holdBlend) * (1 - airFactor * 0.65);

    // Pelvis vertical sprint bounce + subtle hip twist
    const strideBob = Math.abs(Math.cos(phase)) * 0.052 * runWeight;
    this.runner.pelvis.position.y = 0.88 + strideBob;
    this.runner.pelvis.rotation.y = sL * 0.08 * runWeight;
    this.runner.pelvis.rotation.z = -this.runnerLateral * 0.14;

    // Torso forward lean, subtle banking into lateral shifts, and counter-twist
    const forwardLean = -(0.14 + this.dashBlend * 0.1 + this.holdBlend * 0.16);
    this.runner.bodyTilt.rotation.x = forwardLean;
    this.runner.bodyTilt.rotation.y = this.spinAngle - sL * 0.1 * runWeight;
    this.runner.bodyTilt.rotation.z = -this.runnerLateral * 0.18;

    // Head stabilizes forward sightline
    this.runner.head.rotation.x = -forwardLean * 0.55;
    this.runner.head.rotation.y = sL * 0.04 * runWeight;

    // Left & Right Leg + Knee Kinematics (zero ground penetration)
    const lSwingLift = Math.max(0, -Math.cos(phase));
    const lBackKick = Math.max(0, -sL);
    const lHipSprint = sL * 0.52 + 0.04;
    const lKneeSprint = -(0.22 + 0.72 * Math.max(lSwingLift * 0.82, lBackKick * 0.88));

    const rSwingLift = Math.max(0, Math.cos(phase));
    const rBackKick = Math.max(0, -sR);
    const rHipSprint = sR * 0.52 + 0.04;
    const rKneeSprint = -(0.22 + 0.72 * Math.max(rSwingLift * 0.82, rBackKick * 0.88));

    // Hold-note hover-skate stance
    const lHipHold = 0.42;
    const lKneeHold = -0.72;
    const rHipHold = -0.24;
    const rKneeHold = -0.52;

    this.runner.leftLeg.rotation.x = THREE.MathUtils.lerp(lHipSprint, lHipHold, this.holdBlend);
    this.runner.leftKnee.rotation.x = THREE.MathUtils.lerp(lKneeSprint, lKneeHold, this.holdBlend);
    this.runner.rightLeg.rotation.x = THREE.MathUtils.lerp(rHipSprint, rHipHold, this.holdBlend);
    this.runner.rightKnee.rotation.x = THREE.MathUtils.lerp(rKneeSprint, rKneeHold, this.holdBlend);

    // Left & Right Arm + Elbow Kinematics (natural bent-elbow pump + rhythmic hit accent)
    const lArmSprint = -sL * 0.52 - 0.06 + this.strikePulseL * 0.48;
    const lElbowSprint = 0.92 + Math.max(0, -sL) * 0.35 - this.strikePulseL * 0.35;
    const rArmSprint = -sR * 0.52 - 0.06 + this.strikePulseR * 0.48;
    const rElbowSprint = 0.92 + Math.max(0, -sR) * 0.35 - this.strikePulseR * 0.35;

    this.runner.leftArm.rotation.x = THREE.MathUtils.lerp(lArmSprint, -0.45, this.holdBlend);
    this.runner.leftArm.rotation.z = -0.06;
    this.runner.leftElbow.rotation.x = THREE.MathUtils.lerp(lElbowSprint, 0.65, this.holdBlend);

    this.runner.rightArm.rotation.x = THREE.MathUtils.lerp(rArmSprint, -0.45, this.holdBlend);
    this.runner.rightArm.rotation.z = 0.06;
    this.runner.rightElbow.rotation.x = THREE.MathUtils.lerp(rElbowSprint, 0.65, this.holdBlend);

    // Top-pivoted trailing jacket straps stream smoothly behind (-angle swings -Y toward +Z)
    for (let s = 0; s < this.runner.scarfSegs.length; s++) {
      const strap = this.runner.scarfSegs[s];
      const wave = Math.sin(displayTime * 9.5 - s * 1.4);
      strap.rotation.x = -0.78 - this.dashBlend * 0.32 - this.holdBlend * 0.2 + wave * 0.11;
      strap.rotation.z = (s === 0 ? -0.14 : 0.14) + Math.cos(displayTime * 7.2 - s) * 0.09;
    }

    // Combo glow on runner visor/core
    const comboGlow = 1.15 + Math.min(1.4, combo * 0.05);
    this.runner.coreMat.emissiveIntensity = comboGlow + this.dashBlend * 0.65;
    this.runner.visorMat.emissiveIntensity = comboGlow;

    // Strike ring synced to runner track position
    this.strikeRing.position.copy(_frameRunner.position).addScaledVector(_frameRunner.up, 0.06);
    this.strikeRing.quaternion.copy(this.runner.root.quaternion);
    const ringScale = 1.0 + this.strikeFlare * 0.35 + (isHoldingAny ? 0.12 : 0);
    this.strikeRing.scale.set(ringScale, 1, ringScale);
    this.strikeRingMat.color.lerpColors(
      _color.setHex(0x51ded1),
      this.strikeColor,
      Math.min(1, this.strikeFlare + 0.15)
    );
    this.strikeRingMat.emissive.copy(this.strikeRingMat.color);
    this.strikeRingMat.emissiveIntensity = 1.0 + this.strikeFlare * 2.2;

    // Position shadow-casting keyLight & rimLight relative to runner (zero GC)
    _vec3C.set(14, 24, 12);
    this.keyLight.position.copy(_frameRunner.position).add(_vec3C);
    this.keyLight.target.position.copy(_frameRunner.position).addScaledVector(_frameRunner.tangent, 12);
    _vec3C.set(-10, 12, 0);
    this.rimLight.position
      .copy(_frameRunner.position)
      .addScaledVector(_frameRunner.tangent, 26)
      .add(_vec3C);
    this.rimLight.target.position.copy(_frameRunner.position);

    // Move horizon grid & speed-dust smoothly with runner so world feels endless
    this.horizonGrid.position.x = Math.round(_frameRunner.position.x / 6.666) * 6.666;
    this.horizonGrid.position.z = Math.round(_frameRunner.position.z / 6.666) * 6.666;
    this.dustPoints.position.copy(_frameRunner.position);

    // Update visible audio-reactive pillars strictly ahead of runner/camera so none clip the lens
    const minPillarT = displayTime + 0.18;
    const maxPillarT = displayTime + Math.max(5.5, scrollSeconds * 3.0);
    for (let i = 0; i < this.pillarTimes.length; i++) {
      const t = this.pillarTimes[i];
      const f = this.pillarBaseFrames[i];
      const visible = t >= minPillarT && t <= maxPillarT;
      let rmsBoost = 1.0;
      if (visible && radar && radar.rms.length > 0) {
        const bin = Math.min(radar.rms.length - 1, Math.max(0, Math.floor(t / radar.step)));
        rmsBoost = 0.95 + (radar.rms[bin] ?? 0) * 2.4 + (radar.peaks[bin] ?? 0) * 1.4;
      } else if (visible) {
        rmsBoost = 1.4 + 0.55 * Math.sin(displayTime * 4 + i);
      }

      for (let side = 0; side < 2; side++) {
        const idx = i * 2 + side;
        if (!visible) {
          _scale.set(0, 0, 0);
          _mat4.compose(_vec3C.set(0, -500, 0), _quat.identity(), _scale);
          this.pillarMesh.setMatrixAt(idx, _mat4);
          continue;
        }
        const sign = side === 0 ? -1 : 1;
        _vec3C
          .copy(f.position)
          .addScaledVector(f.right, sign * (TRACK_WIDTH * 0.5 + 2.35))
          .addScaledVector(f.up, -0.45);
        _vec3B.copy(f.tangent).negate();
        _basisMat.makeBasis(f.right, f.up, _vec3B);
        _quat.setFromRotationMatrix(_basisMat);
        _scale.set(1, rmsBoost, 1);
        _mat4.compose(_vec3C, _quat, _scale);
        this.pillarMesh.setMatrixAt(idx, _mat4);
      }
    }
    this.pillarMesh.instanceMatrix.needsUpdate = true;

    // Update 3D Notes (Percussion & Melody InstancedMeshes + curved Hold Tubes)
    const minNoteT = displayTime - 0.35;
    const maxNoteT = displayTime + Math.max(2.2, scrollSeconds * 1.45);
    let percCount = 0;
    let melCount = 0;

    for (let i = 0; i < notes.length; i++) {
      const note = notes[i];
      const st = states ? states[i] : 'pending';
      if (st === 'hit') continue;
      if (note.time > maxNoteT || noteEnd(note) < minNoteT) continue;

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

      const s = isMiss ? 0.55 : isHolding ? 1.25 : 1.0;
      _scale.set(s, s, s);
      _mat4.compose(_vec3C, _quat, _scale);

      if (inst === 'melody') {
        if (melCount < MAX_NOTE_INSTANCES) {
          this.melodyMesh.setMatrixAt(melCount, _mat4);
          _color.setHex(isMiss ? 0x475569 : isHolding ? 0xf0abfc : 0xa88dff);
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
    this.percussionMesh.instanceMatrix.needsUpdate = true;
    if (this.percussionMesh.instanceColor) this.percussionMesh.instanceColor.needsUpdate = true;

    this.melodyMesh.count = melCount;
    this.melodyMesh.instanceMatrix.needsUpdate = true;
    if (this.melodyMesh.instanceColor) this.melodyMesh.instanceColor.needsUpdate = true;

    // Show/hide pre-built curved Hold Tubes cleanly
    for (let h = 0; h < this.holdEntries.length; h++) {
      const entry = this.holdEntries[h];
      const st = states ? states[entry.noteIndex] : 'pending';
      const vis = st !== 'hit' && entry.endTime >= minNoteT && entry.startTime <= maxNoteT;
      entry.mesh.visible = vis;
      if (vis) {
        entry.material.emissiveIntensity = st === 'holding' ? 1.9 : st === 'miss' ? 0.15 : 0.75;
        entry.material.opacity = st === 'miss' ? 0.35 : 1.0;
        entry.material.transparent = st === 'miss';
      }
    }

    // Step 3D hit burst shards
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
    this.burstMesh.instanceMatrix.needsUpdate = true;
    if (this.burstMesh.instanceColor) this.burstMesh.instanceColor.needsUpdate = true;

    // Track-locked smooth camera (damps scalar rig offsets so X/Y/Z never fight on curves)
    const targetBack = cameraMode === 'cinematic' ? -7.6 : -5.85;
    const targetHeight = cameraMode === 'cinematic' ? 4.45 : 3.15;
    const targetLat = (cameraMode === 'cinematic' ? 2.85 : 0) + this.runnerLateral * 0.32;

    this.camBack = THREE.MathUtils.damp(this.camBack, targetBack, 6.5, dt);
    this.camHeight = THREE.MathUtils.damp(this.camHeight, targetHeight, 6.5, dt);
    this.camLat = THREE.MathUtils.damp(this.camLat, targetLat, 7.0, dt);
    this.camRoll = THREE.MathUtils.damp(this.camRoll, _frameRunner.bankRad * 0.34, 8.0, dt);

    this.camPos
      .copy(_frameRunner.position)
      .addScaledVector(_frameRunner.tangent, this.camBack)
      .addScaledVector(_frameRunner.right, this.camLat)
      .addScaledVector(_frameRunner.up, this.camHeight);

    this.camLook
      .copy(_frameLook.position)
      .addScaledVector(_frameLook.right, this.runnerLateral * 0.18)
      .addScaledVector(_frameLook.up, 1.32);

    // Subtle Miss-only trauma shake (no jitter during clean hits!)
    const missShake = this.shakeTrauma * this.shakeTrauma * 0.22;
    this.camera.position.set(
      this.camPos.x + (missShake > 0.005 ? Math.sin(displayTime * 55) * missShake : 0),
      this.camPos.y + (missShake > 0.005 ? Math.cos(displayTime * 47) * missShake : 0),
      this.camPos.z
    );
    this.camera.lookAt(this.camLook);
    this.camera.rotateZ(this.camRoll);

    const targetFov = (cameraMode === 'cinematic' ? 58 : 64) + Math.min(6, combo * 0.2) + this.fovKick;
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
    for (const g of this.geometriesToDispose) g.dispose();
    for (const m of this.materialsToDispose) m.dispose();
    for (const t of this.texturesToDispose) t.dispose();
    this.envTexture.dispose();
    this.renderer.dispose();
  }
}
