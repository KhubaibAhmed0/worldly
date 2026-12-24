import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  BIOME_INDEX_BY_ID,
  SCATTER_KIND,
  getBiomeByIndex,
  type BuildingKind,
  type CameraPreset,
  type GeneratedWorld,
  type LandscapeCategory,
  type QualityProfile,
  type RegionSpec,
  type SelectedEntity,
  type ViewportMode,
  type WorldSpec,
} from '../../core';
import { evaluateRegionWeight } from '../../generation';
import type { TerrainSample } from '../state/useWorldStore';
import {
  createBuildingGeometryMap,
  createBushGeometry,
  createGrassTuftGeometry,
  createGrassTuftMaterial,
  createOakGeometry,
  createPineGeometry,
  createRockGeometry,
  createSkyDome,
  getSkyPaletteForCategory,
} from './proceduralAssets';
import { createTerrainMaterial, type TerrainMaterialBundle } from './terrainShader';
import { WaterReflectionManager } from './waterReflection';
import {
  createWaterMaterial,
  createWaterfallMaterial,
  createWaterfallMistMaterial,
  createWaterfallSplashMaterial,
  type WaterMaterialBundle,
} from './waterShader';
import {
  buildTerrainWaterMap,
  detectReflectionPlanes,
  type TerrainWaterMapBundle,
} from './waterTerrainMap';

export interface ViewportCallbacks {
  onHoverSample?: (sample: TerrainSample | null) => void;
  onSelectEntity?: (entity: SelectedEntity) => void;
}

function sampleTerrainHeightNormalized(world: GeneratedWorld, nx: number, nz: number): number {
  const { resolution, heights } = world.terrain;
  const fx = Math.max(0, Math.min(resolution - 1, nx * (resolution - 1)));
  const fz = Math.max(0, Math.min(resolution - 1, nz * (resolution - 1)));
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const x1 = Math.min(resolution - 1, x0 + 1);
  const z1 = Math.min(resolution - 1, z0 + 1);
  const tx = fx - x0;
  const tz = fz - z0;

  const h00 = heights[z0 * resolution + x0] ?? 0;
  const h10 = heights[z0 * resolution + x1] ?? 0;
  const h01 = heights[z1 * resolution + x0] ?? 0;
  const h11 = heights[z1 * resolution + x1] ?? 0;

  return (h00 + (h10 - h00) * tx) * (1 - tz) + (h01 + (h11 - h01) * tx) * tz;
}

function buildRiverRibbonGeometry(
  points: ReadonlyArray<{ nx: number; nz: number; yNorm: number; widthMeters: number }>,
  sizeMeters: number,
  maxElev: number,
  yOffsetMeters: number,
  taperStart = false,
): THREE.BufferGeometry | null {
  if (points.length < 2) return null;
  const positions: number[] = [];
  const uvs: number[] = [];
  const depths: number[] = [];
  const flowRates: number[] = [];
  const indices: number[] = [];
  let accumDist = 0;

  // 5-vertex cross section for natural bank feathering and mid-channel depth profile
  const crossFrac = [-1.0, -0.52, 0.0, 0.52, 1.0] as const;
  const crossU = [0.0, 0.24, 0.5, 0.76, 1.0] as const;
  const crossDepth = [0.015, 0.28, 0.55, 0.28, 0.015] as const;
  const cols = crossFrac.length;

  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const prev = points[Math.max(0, i - 1)]!;
    const next = points[Math.min(points.length - 1, i + 1)]!;

    const x = (p.nx - 0.5) * sizeMeters;
    const z = (p.nz - 0.5) * sizeMeters;
    const baseY = p.yNorm * maxElev + yOffsetMeters;

    const tx = (next.nx - prev.nx) * sizeMeters;
    const tz = (next.nz - prev.nz) * sizeMeters;
    const len = Math.hypot(tx, tz) || 1;
    const startTaper = taperStart ? Math.min(1, (i + 0.2) / 4.0) : 1;
    const halfW = p.widthMeters * 0.54 * startTaper;
    const perpX = (-tz / len) * halfW;
    const perpZ = (tx / len) * halfW;

    let segFlowRate = 0.15;
    if (i > 0) {
      const segHoriz = Math.hypot((p.nx - prev.nx) * sizeMeters, (p.nz - prev.nz) * sizeMeters);
      accumDist += segHoriz;
      const drop = Math.max(0, (prev.yNorm - p.yNorm) * maxElev);
      segFlowRate = Math.min(1.0, (drop / Math.max(segHoriz, 1.0)) * 3.2);
    }

    const vCoord = accumDist * 0.14;
    for (let c = 0; c < cols; c++) {
      const f = crossFrac[c]!;
      positions.push(x + perpX * f, baseY, z + perpZ * f);
      uvs.push(crossU[c]!, vCoord);
      depths.push(crossDepth[c]!);
      flowRates.push(segFlowRate);
    }

    if (i < points.length - 1) {
      const base = i * cols;
      for (let c = 0; c < cols - 1; c++) {
        const a = base + c;
        const b = a + 1;
        const d = a + cols;
        const e = d + 1;
        indices.push(a, b, d, b, e, d);
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('aDepth', new THREE.Float32BufferAttribute(depths, 1));
  geometry.setAttribute('aFlowRate', new THREE.Float32BufferAttribute(flowRates, 1));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function buildOceanGeometry(
  world: GeneratedWorld,
  isIsland: boolean,
): THREE.BufferGeometry {
  const { resolution, sizeMeters, seaLevelNormalized } = world.terrain;
  const segs = isIsland ? 112 : Math.min(resolution - 1, 128);
  const side = segs + 1;
  const vertCount = side * side;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const depths = new Float32Array(vertCount);
  const flowRates = new Float32Array(vertCount);
  const indices: number[] = [];

  const innerHalf = sizeMeters * 0.62;
  const outerHalf = Math.max(sizeMeters * 4.8, 6200);

  const mapAxis = (u: number): number => {
    if (!isIsland) return u * sizeMeters * 0.5;
    const a = Math.abs(u);
    const s = Math.sign(u);
    if (a <= 0.65) {
      return s * (a / 0.65) * innerHalf;
    }
    const t = (a - 0.65) / 0.35;
    return s * (innerHalf + (outerHalf - innerHalf) * t * t * (0.4 + 0.6 * t));
  };

  for (let iz = 0; iz < side; iz++) {
    const vz = (iz / segs) * 2 - 1;
    const wz = mapAxis(vz);
    for (let ix = 0; ix < side; ix++) {
      const ux = (ix / segs) * 2 - 1;
      const wx = mapAxis(ux);
      const idx = iz * side + ix;

      positions[idx * 3] = wx;
      positions[idx * 3 + 1] = 0;
      positions[idx * 3 + 2] = wz;
      uvs[idx * 2] = ix / segs;
      uvs[idx * 2 + 1] = iz / segs;

      const nx = wx / sizeMeters + 0.5;
      const nz = wz / sizeMeters + 0.5;
      if (nx < 0 || nx > 1 || nz < 0 || nz > 1) {
        depths[idx] = 1.0;
      } else {
        const h = sampleTerrainHeightNormalized(world, nx, nz);
        depths[idx] = Math.max(0, (seaLevelNormalized - h) * 4.5);
      }
    }
  }

  for (let iz = 0; iz < segs; iz++) {
    for (let ix = 0; ix < segs; ix++) {
      const a = iz * side + ix;
      const b = a + 1;
      const c = a + side;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('aDepth', new THREE.BufferAttribute(depths, 1));
  geometry.setAttribute('aFlowRate', new THREE.BufferAttribute(flowRates, 1));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function buildRibbonGeometry(
  points: ReadonlyArray<{ nx: number; nz: number; yNorm: number; widthMeters: number }>,
  world: GeneratedWorld,
  sizeMeters: number,
  maxElev: number,
  yOffsetMeters: number,
  conformToTerrainEdges: boolean,
  taperStart = false,
): THREE.BufferGeometry | null {
  if (points.length < 2) return null;
  const positions: number[] = [];
  const uvs: number[] = [];
  const depths: number[] = [];
  const indices: number[] = [];
  let accumDist = 0;

  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const prev = points[Math.max(0, i - 1)]!;
    const next = points[Math.min(points.length - 1, i + 1)]!;

    const x = (p.nx - 0.5) * sizeMeters;
    const z = (p.nz - 0.5) * sizeMeters;
    const baseY = p.yNorm * maxElev;

    const tx = (next.nx - prev.nx) * sizeMeters;
    const tz = (next.nz - prev.nz) * sizeMeters;
    const len = Math.hypot(tx, tz) || 1;
    const startTaper = taperStart ? Math.min(1, (i + 0.15) / 4.5) : 1;
    const halfW = p.widthMeters * 0.5 * startTaper;
    const perpX = (-tz / len) * halfW;
    const perpZ = (tx / len) * halfW;

    const leftX = x - perpX;
    const leftZ = z - perpZ;
    const rightX = x + perpX;
    const rightZ = z + perpZ;

    let leftY = baseY + yOffsetMeters;
    let rightY = baseY + yOffsetMeters;
    if (conformToTerrainEdges) {
      const hLeft =
        sampleTerrainHeightNormalized(world, leftX / sizeMeters + 0.5, leftZ / sizeMeters + 0.5) *
        maxElev;
      const hRight =
        sampleTerrainHeightNormalized(world, rightX / sizeMeters + 0.5, rightZ / sizeMeters + 0.5) *
        maxElev;
      leftY = Math.max(baseY, hLeft) + yOffsetMeters;
      rightY = Math.max(baseY, hRight) + yOffsetMeters;
    }

    if (i > 0) {
      accumDist += Math.hypot((p.nx - prev.nx) * sizeMeters, (p.nz - prev.nz) * sizeMeters);
    }

    // 3 vertices per cross section: crisp bank foam on edges, jewel-deep channel in center
    positions.push(leftX, leftY, leftZ);
    positions.push(x, baseY + yOffsetMeters, z);
    positions.push(rightX, rightY, rightZ);
    uvs.push(0, accumDist * 0.04, 0.5, accumDist * 0.04, 1, accumDist * 0.04);
    depths.push(0.03, 0.65, 0.03);

    if (i < points.length - 1) {
      const base = i * 3;
      indices.push(base, base + 1, base + 3, base + 1, base + 4, base + 3);
      indices.push(base + 1, base + 2, base + 4, base + 2, base + 5, base + 4);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('aDepth', new THREE.Float32BufferAttribute(depths, 1));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function buildTerrainSkirtGeometry(world: GeneratedWorld): THREE.BufferGeometry {
  const { resolution, sizeMeters, maxElevationMeters, heights } = world.terrain;
  const half = sizeMeters * 0.5;
  const step = sizeMeters / (resolution - 1);
  const bottomY = -maxElevationMeters * 0.16;
  const positions: number[] = [];

  const pushQuad = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => {
    positions.push(
      x0, y0, z0, x0, bottomY, z0, x1, y1, z1,
      x1, y1, z1, x0, bottomY, z0, x1, bottomY, z1,
    );
  };

  for (let i = 0; i < resolution - 1; i++) {
    const t0 = -half + i * step;
    const t1 = t0 + step;
    // North edge (iz = 0)
    pushQuad(t1, heights[i + 1]! * maxElevationMeters, -half, t0, heights[i]! * maxElevationMeters, -half);
    // South edge (iz = res - 1)
    const sRow = (resolution - 1) * resolution;
    pushQuad(t0, heights[sRow + i]! * maxElevationMeters, half, t1, heights[sRow + i + 1]! * maxElevationMeters, half);
    // West edge (ix = 0)
    pushQuad(-half, heights[i * resolution]! * maxElevationMeters, t0, -half, heights[(i + 1) * resolution]! * maxElevationMeters, t1);
    // East edge (ix = res - 1)
    pushQuad(half, heights[(i + 1) * resolution + (resolution - 1)]! * maxElevationMeters, t1, half, heights[i * resolution + (resolution - 1)]! * maxElevationMeters, t0);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

const TERRAIN_CHUNK_DIVISIONS = 8;
const SCATTER_CHUNK_DIVISIONS = 4;

interface TerrainChunkEntry {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  center: THREE.Vector3;
  currentLod: number;
}

interface ScatterChunkEntry {
  mesh: THREE.InstancedMesh;
  center: THREE.Vector3;
  kind: number;
}

interface GrassChunkEntry {
  mesh: THREE.InstancedMesh;
  center: THREE.Vector3;
}

const GRASS_CHUNK_DIVISIONS = 4;

function buildChunkLodIndexAttributes(chunkQuads: number): [THREE.BufferAttribute, THREE.BufferAttribute, THREE.BufferAttribute] {
  const side = chunkQuads + 1;
  const gridVerts = side * side;
  // Skirt vertex offsets: top [0..side-1], bottom [side..2*side-1], left [2*side..3*side-1], right [3*side..4*side-1]
  const topSkirtBase = gridVerts;
  const botSkirtBase = gridVerts + side;
  const leftSkirtBase = gridVerts + side * 2;
  const rightSkirtBase = gridVerts + side * 3;

  const buildForStride = (stride: number): THREE.BufferAttribute => {
    const indices: number[] = [];
    for (let iz = 0; iz < chunkQuads; iz += stride) {
      for (let ix = 0; ix < chunkQuads; ix += stride) {
        const a = iz * side + ix;
        const b = a + stride;
        const c = (iz + stride) * side + ix;
        const d = c + stride;
        indices.push(a, c, b, b, c, d);
      }
    }

    // Perimeter downward skirt triangles prevent any 1-pixel T-junction cracks between adjacent LOD levels
    for (let ix = 0; ix < chunkQuads; ix += stride) {
      // North edge (iz = 0)
      const t0 = ix;
      const t1 = ix + stride;
      const ts0 = topSkirtBase + ix;
      const ts1 = topSkirtBase + ix + stride;
      indices.push(t0, t1, ts0, t1, ts1, ts0);

      // South edge (iz = chunkQuads)
      const b0 = chunkQuads * side + ix;
      const b1 = b0 + stride;
      const bs0 = botSkirtBase + ix;
      const bs1 = botSkirtBase + ix + stride;
      indices.push(b0, bs0, b1, b1, bs0, bs1);
    }

    for (let iz = 0; iz < chunkQuads; iz += stride) {
      // West edge (ix = 0)
      const l0 = iz * side;
      const l1 = (iz + stride) * side;
      const ls0 = leftSkirtBase + iz;
      const ls1 = leftSkirtBase + iz + stride;
      indices.push(l0, ls0, l1, l1, ls0, ls1);

      // East edge (ix = chunkQuads)
      const r0 = iz * side + chunkQuads;
      const r1 = (iz + stride) * side + chunkQuads;
      const rs0 = rightSkirtBase + iz;
      const rs1 = rightSkirtBase + iz + stride;
      indices.push(r0, r1, rs0, r1, rs1, rs0);
    }

    const arr = gridVerts + side * 4 > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
    return new THREE.BufferAttribute(arr, 1);
  };

  return [buildForStride(1), buildForStride(2), buildForStride(4)];
}

function computeGlobalTerrainNormals(
  heights: Float32Array,
  resolution: number,
  sizeMeters: number,
  maxElevationMeters: number,
): Float32Array {
  const normals = new Float32Array(resolution * resolution * 3);
  const step = sizeMeters / (resolution - 1);

  for (let iz = 0; iz < resolution; iz++) {
    const zPrev = Math.max(0, iz - 1);
    const zNext = Math.min(resolution - 1, iz + 1);
    const spanZ = (zNext - zPrev) * step;
    for (let ix = 0; ix < resolution; ix++) {
      const xPrev = Math.max(0, ix - 1);
      const xNext = Math.min(resolution - 1, ix + 1);
      const spanX = (xNext - xPrev) * step;

      const dhdx =
        ((heights[iz * resolution + xNext]! - heights[iz * resolution + xPrev]!) * maxElevationMeters) /
        spanX;
      const dhdz =
        ((heights[zNext * resolution + ix]! - heights[zPrev * resolution + ix]!) * maxElevationMeters) /
        spanZ;

      const nx = -dhdx;
      const ny = 1.0;
      const nz = -dhdz;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      const ptr = (iz * resolution + ix) * 3;
      normals[ptr] = nx * invLen;
      normals[ptr + 1] = ny * invLen;
      normals[ptr + 2] = nz * invLen;
    }
  }
  return normals;
}

export class ViewportController {
  private readonly container: HTMLElement;
  private readonly callbacks: ViewportCallbacks;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly fillLight: THREE.DirectionalLight;
  private readonly fog: THREE.FogExp2;
  private readonly sky: ReturnType<typeof createSkyDome>;
  private readonly terrainMatBundle: TerrainMaterialBundle;
  private readonly skirtMaterial: THREE.MeshStandardMaterial;

  private readonly terrainGroup: THREE.Group;
  private readonly overlayGroup: THREE.Group;
  private readonly riverGroup: THREE.Group;
  private readonly waterfallGroup: THREE.Group;
  private readonly roadGroup: THREE.Group;
  private readonly settlementGroup: THREE.Group;
  private readonly scatterGroup: THREE.Group;
  private readonly grassGroup: THREE.Group;

  private readonly scatterGeometries: [
    THREE.BufferGeometry,
    THREE.BufferGeometry,
    THREE.BufferGeometry,
    THREE.BufferGeometry,
  ];
  private readonly desertRockGeometry: THREE.BufferGeometry;
  private readonly grassTuftGeometry: THREE.BufferGeometry;
  private readonly grassTuftMatBundle: ReturnType<typeof createGrassTuftMaterial>;
  private readonly buildingGeometries: Record<BuildingKind, THREE.BufferGeometry>;
  private readonly foliageMaterial: THREE.MeshStandardMaterial;
  private readonly rockMaterial: THREE.MeshStandardMaterial;
  private readonly buildingMaterial: THREE.MeshStandardMaterial;

  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly resizeObserver: ResizeObserver;

  private terrainChunks: TerrainChunkEntry[] = [];
  private chunkLodIndices: [THREE.BufferAttribute, THREE.BufferAttribute, THREE.BufferAttribute] | null = null;
  private chunkLodQuads = 0;
  private scatterChunks: ScatterChunkEntry[] = [];
  private grassChunks: GrassChunkEntry[] = [];
  private lastLodCamPos = new THREE.Vector3(Infinity, Infinity, Infinity);
  private skirtMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null = null;
  private waterMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private lakeMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private readonly oceanMatBundle: WaterMaterialBundle;
  private readonly lakeMatBundle: WaterMaterialBundle;
  private readonly riverMatBundle: WaterMaterialBundle;
  private readonly waterfallMatBundle: ReturnType<typeof createWaterfallMaterial>;
  private readonly waterfallSplashBundle: ReturnType<typeof createWaterfallSplashMaterial>;
  private readonly waterfallMistBundle: ReturnType<typeof createWaterfallMistMaterial>;
  private readonly waterReflection: WaterReflectionManager;
  private terrainWaterMap: TerrainWaterMapBundle | null = null;

  private currentSpec: WorldSpec | null = null;
  private currentWorld: GeneratedWorld | null = null;
  private currentCategory: LandscapeCategory | null = null;
  private wireframe = false;
  private showOverlays = false;
  private qualityProfile: QualityProfile = 'balanced';
  private animFrameId = 0;
  private startClockMs = performance.now();
  private pointerDownPos: { x: number; y: number } | null = null;
  private disposed = false;

  constructor(container: HTMLElement, callbacks: ViewportCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#c7ecff');
    this.fog = new THREE.FogExp2('#c7ecff', 0.00024);
    this.scene.fog = this.fog;

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);

    this.camera = new THREE.PerspectiveCamera(44, width / height, 2, 18000);
    this.camera.position.set(160, 180, 520);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.minDistance = 40;
    this.controls.maxDistance = 4200;

    this.sky = createSkyDome();
    this.scene.add(this.sky.mesh);

    this.hemiLight = new THREE.HemisphereLight('#bfe5ff', '#566f8a', 0.78);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight('#fff6de', 2.65);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.bias = -0.00035;
    this.sunLight.shadow.normalBias = 1.6;
    this.scene.add(this.sunLight);

    // Soft cool sky bounce fill from opposite azimuth so cliff shadows read crisp & colorful
    this.fillLight = new THREE.DirectionalLight('#9ed2ff', 0.34);
    this.fillLight.position.set(-400, 220, -400);
    this.scene.add(this.fillLight);

    this.terrainMatBundle = createTerrainMaterial(
      this.wireframe,
      this.renderer.capabilities.getMaxAnisotropy(),
    );
    this.oceanMatBundle = createWaterMaterial({ type: 'ocean', waterTintHex: '#15a6e0', qualityTier: 1 });
    this.lakeMatBundle = createWaterMaterial({ type: 'lake', waterTintHex: '#15a6e0', qualityTier: 1 });
    this.riverMatBundle = createWaterMaterial({ type: 'river', waterTintHex: '#15a6e0', qualityTier: 1 });
    this.waterfallMatBundle = createWaterfallMaterial('#15a6e0');
    this.waterfallSplashBundle = createWaterfallSplashMaterial();
    this.waterfallMistBundle = createWaterfallMistMaterial();
    this.waterfallMistBundle.uniforms.uPixelRatio.value = this.renderer.getPixelRatio();
    this.waterReflection = new WaterReflectionManager(this.qualityProfile, width, height);
    this.skirtMaterial = new THREE.MeshStandardMaterial({
      color: '#464d56',
      roughness: 0.95,
      metalness: 0.0,
    });

    this.scatterGeometries = [
      createPineGeometry(),
      createOakGeometry(),
      createBushGeometry(),
      createRockGeometry('#86898d'),
    ];
    this.desertRockGeometry = createRockGeometry('#b36c45');
    this.grassTuftGeometry = createGrassTuftGeometry();
    this.grassTuftMatBundle = createGrassTuftMaterial();
    this.buildingGeometries = createBuildingGeometryMap();

    this.foliageMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.0,
    });
    this.rockMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.02,
    });
    this.buildingMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.85,
      metalness: 0.04,
    });

    this.terrainGroup = new THREE.Group();
    this.riverGroup = new THREE.Group();
    this.waterfallGroup = new THREE.Group();
    this.roadGroup = new THREE.Group();
    this.settlementGroup = new THREE.Group();
    this.scatterGroup = new THREE.Group();
    this.grassGroup = new THREE.Group();
    this.overlayGroup = new THREE.Group();
    this.scene.add(
      this.terrainGroup,
      this.riverGroup,
      this.waterfallGroup,
      this.roadGroup,
      this.settlementGroup,
      this.scatterGroup,
      this.grassGroup,
      this.overlayGroup,
    );

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.renderer.domElement.addEventListener('pointermove', this.handlePointerMove);
    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.addEventListener('pointerup', this.handlePointerUp);
    this.renderer.domElement.addEventListener('pointerleave', this.handlePointerLeave);

    this.animate();
  }

  public setWorld(spec: WorldSpec, world: GeneratedWorld, selected: SelectedEntity): void {
    if (world === this.currentWorld) {
      // Same generated world: only presentation settings (sun, haze, water tint) can differ
      if (spec !== this.currentSpec) {
        this.currentSpec = spec;
        this.updateEnvironment(spec);
        this.syncWaterUniforms(spec);
        this.waterReflection.markDirty();
      }
      return;
    }

    const categoryChanged = this.currentCategory !== spec.geography.category;
    this.currentSpec = spec;
    this.currentWorld = world;
    this.currentCategory = spec.geography.category;

    this.camera.far = Math.max(16000, spec.dimensions.sizeMeters * 10);
    this.camera.updateProjectionMatrix();
    this.controls.maxDistance = Math.max(4200, spec.dimensions.sizeMeters * 2.35);

    this.terrainWaterMap?.dispose();
    this.terrainWaterMap = spec.geography.waterEnabled ? buildTerrainWaterMap(world) : null;
    this.waterReflection.setPlanes(detectReflectionPlanes(spec, world));

    this.updateEnvironment(spec);
    this.syncWaterUniforms(spec);
    this.rebuildTerrain(spec, world);
    this.rebuildWater(spec, world);
    this.rebuildLakes(spec, world);
    this.rebuildRivers(spec, world);
    this.rebuildWaterfalls(spec, world);
    this.rebuildRoads(spec, world);
    this.rebuildSettlements(spec, world);
    this.rebuildScatter(spec, world);
    this.rebuildGrassTufts(spec, world);
    this.rebuildOverlays(spec, world, selected);
    this.waterReflection.markDirty();

    if (categoryChanged) {
      this.applyCameraPreset('vista');
    }
  }

  public setSelection(selected: SelectedEntity): void {
    if (this.currentSpec && this.currentWorld) {
      this.rebuildOverlays(this.currentSpec, this.currentWorld, selected);
    }
  }

  public setWireframe(wireframe: boolean): void {
    this.wireframe = wireframe;
    this.terrainMatBundle.material.wireframe = wireframe;
  }

  public setShowOverlays(show: boolean): void {
    this.showOverlays = show;
    this.overlayGroup.visible = show;
  }

  public setViewMode(mode: ViewportMode): void {
    this.terrainMatBundle.setViewMode(mode);
    this.grassGroup.visible = mode === 'shaded';
  }

  public setQualityProfile(profile: QualityProfile): void {
    if (this.qualityProfile === profile) return;
    this.qualityProfile = profile;
    const tier = profile === 'performance' ? 0 : profile === 'balanced' ? 1 : 2;
    this.terrainMatBundle.setQualityTier(tier);
    this.oceanMatBundle.uniforms.uQualityTier.value = tier;
    this.lakeMatBundle.uniforms.uQualityTier.value = tier;
    this.riverMatBundle.uniforms.uQualityTier.value = tier;
    this.waterReflection.setQualityProfile(profile);

    const maxDpr = profile === 'performance' ? 1 : profile === 'balanced' ? 1.5 : 2;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
    this.waterfallMistBundle.uniforms.uPixelRatio.value = this.renderer.getPixelRatio();

    const shadowSize = profile === 'performance' ? 1024 : 2048;
    if (this.sunLight.shadow.mapSize.x !== shadowSize) {
      this.sunLight.shadow.mapSize.set(shadowSize, shadowSize);
      this.sunLight.shadow.map?.dispose();
      this.sunLight.shadow.map = null;
    }

    if (this.currentSpec && this.currentWorld) {
      this.rebuildWaterfalls(this.currentSpec, this.currentWorld);
      this.rebuildScatter(this.currentSpec, this.currentWorld);
      this.rebuildGrassTufts(this.currentSpec, this.currentWorld);
      this.updateChunkLods(true);
      this.waterReflection.markDirty();
    }
  }

  public applyCameraPreset(preset: CameraPreset): void {
    const spec = this.currentSpec;
    const world = this.currentWorld;
    const size = spec?.dimensions.sizeMeters ?? 1280;
    const elev = spec?.dimensions.maxElevationMeters ?? 380;
    const category = spec?.geography.category ?? 'alpine';

    if (preset === 'overview') {
      this.controls.target.set(0, elev * 0.22, 0);
      this.camera.position.set(size * 0.44, Math.max(size * 0.66, elev * 2.1), size * 0.58);
      this.controls.update();
      return;
    }

    if (preset === 'aerial') {
      this.controls.target.set(0, elev * 0.26, -size * 0.06);
      this.camera.position.set(size * 0.44, Math.max(size * 0.34, elev * 1.18), size * 0.50);
      this.controls.update();
      return;
    }

    // Scenic Vista keeps foreground framing anchored to the central core while revealing outer ranges on the horizon
    const vistaSpan = Math.min(size, 1520);
    if (category === 'alpine') {
      const coreZ = 0.5 + (0.14 * 1280) / size;
      const camZ = Math.min(0.95, 0.5 + (0.38 * 1280) / size);
      const basinY = world ? sampleTerrainHeightNormalized(world, 0.49, coreZ) * elev : elev * 0.2;
      const camGround = world ? sampleTerrainHeightNormalized(world, 0.45, camZ) * elev : elev * 0.25;
      this.controls.target.set(vistaSpan * 0.02, Math.max(basinY + 45, elev * 0.32), -vistaSpan * 0.08);
      this.camera.position.set(-vistaSpan * 0.12, Math.max(camGround + 82, elev * 0.44), vistaSpan * 0.42);
    } else if (category === 'temperate') {
      const targetH = world ? sampleTerrainHeightNormalized(world, 0.50, 0.35) * elev : elev * 0.35;
      const camGround = world ? sampleTerrainHeightNormalized(world, 0.50, 0.82) * elev : elev * 0.2;
      this.controls.target.set(0, targetH * 0.68, -vistaSpan * 0.18);
      this.camera.position.set(vistaSpan * 0.06, Math.max(camGround + 95, elev * 0.44), vistaSpan * 0.38);
    } else if (category === 'desert') {
      const floorH = world ? sampleTerrainHeightNormalized(world, 0.52, 0.46) * elev : elev * 0.22;
      const camFloor = world ? sampleTerrainHeightNormalized(world, 0.44, 0.82) * elev : elev * 0.24;
      this.controls.target.set(vistaSpan * 0.02, floorH + elev * 0.20, -vistaSpan * 0.12);
      this.camera.position.set(-vistaSpan * 0.09, Math.max(camFloor + 155, elev * 0.74), vistaSpan * 0.40);
    } else if (category === 'tropical') {
      const targetH = world ? sampleTerrainHeightNormalized(world, 0.52, 0.36) * elev : elev * 0.42;
      const camGround = world ? sampleTerrainHeightNormalized(world, 0.46, 0.82) * elev : elev * 0.2;
      this.controls.target.set(vistaSpan * 0.02, targetH * 0.72, -vistaSpan * 0.12);
      this.camera.position.set(-vistaSpan * 0.05, Math.max(camGround + 88, elev * 0.38), vistaSpan * 0.38);
    } else {
      this.controls.target.set(0, elev * 0.24, -size * 0.04);
      this.camera.position.set(size * 0.38, Math.max(size * 0.30, elev * 1.15), size * 0.46);
    }
    this.controls.update();
  }

  public resetCamera(): void {
    this.applyCameraPreset('vista');
  }

  public focusNormalizedPoint(nx: number, nz: number): void {
    if (!this.currentSpec || !this.currentWorld) return;
    const size = this.currentSpec.dimensions.sizeMeters;
    const worldX = (nx - 0.5) * size;
    const worldZ = (nz - 0.5) * size;
    const elev =
      sampleTerrainHeightNormalized(this.currentWorld, nx, nz) *
      this.currentSpec.dimensions.maxElevationMeters;
    this.controls.target.set(worldX, elev, worldZ);
    this.camera.position.set(worldX + size * 0.16, elev + size * 0.14, worldZ + size * 0.18);
    this.controls.update();
  }

  private updateEnvironment(spec: WorldSpec): void {
    const palette = getSkyPaletteForCategory(spec.geography.category);
    const azRad = THREE.MathUtils.degToRad(spec.environment.sunAzimuthDeg);
    const elRad = THREE.MathUtils.degToRad(spec.environment.sunElevationDeg);
    const dist = spec.dimensions.sizeMeters * 1.2;

    const sunDir = new THREE.Vector3(
      Math.cos(elRad) * Math.sin(azRad),
      Math.sin(elRad),
      Math.cos(elRad) * Math.cos(azRad),
    ).normalize();

    this.sunLight.position.copy(sunDir).multiplyScalar(dist);
    this.fillLight.position.set(-sunDir.x * dist * 0.6, dist * 0.45, -sunDir.z * dist * 0.6);

    // Warm sun & horizon naturally at low solar angles
    const lowSun = Math.max(0, 1 - spec.environment.sunElevationDeg / 28);
    const sunCol = new THREE.Color(palette.sunLight).lerp(new THREE.Color('#ffbe78'), lowSun * 0.55);
    const horizonCol = new THREE.Color(palette.horizon).lerp(new THREE.Color('#ffd3a8'), lowSun * 0.35);

    this.sunLight.color.copy(sunCol);
    this.hemiLight.color.set(palette.hemiSky);
    this.hemiLight.groundColor.set(palette.hemiGround);
    this.sky.setPalette({ ...palette, horizon: `#${horizonCol.getHexString()}` });
    this.sky.setSunDirection(sunDir);

    this.scene.background = horizonCol;
    this.fog.color.copy(horizonCol);
    this.fog.density = Math.min(spec.environment.fogDensity, 0.00045);

    const half = Math.min(spec.dimensions.sizeMeters * 0.58, 1700);
    this.sunLight.shadow.camera.left = -half;
    this.sunLight.shadow.camera.right = half;
    this.sunLight.shadow.camera.top = half;
    this.sunLight.shadow.camera.bottom = -half;
    this.sunLight.shadow.camera.near = 20;
    this.sunLight.shadow.camera.far = dist * 2.6;
    this.sunLight.shadow.camera.updateProjectionMatrix();

    this.terrainMatBundle.syncSpec(spec, sunDir, horizonCol);
    this.skirtMaterial.color.set(spec.geography.category === 'desert' ? '#6b422b' : '#4a535e');
  }

  private rebuildTerrain(spec: WorldSpec, world: GeneratedWorld): void {
    this.clearGroup(this.terrainGroup, false);
    this.terrainChunks = [];
    if (this.skirtMesh) {
      this.scene.remove(this.skirtMesh);
      this.skirtMesh.geometry.dispose();
      this.skirtMesh = null;
    }

    const {
      resolution,
      sizeMeters,
      maxElevationMeters,
      heights,
      moisture,
      biomes,
      flowAccumulation,
      waterDepth,
    } = world.terrain;
    const desertBiomeIdx = BIOME_INDEX_BY_ID.desert;
    const forestBiomeIdx = BIOME_INDEX_BY_ID.forest;
    const tundraBiomeIdx = BIOME_INDEX_BY_ID.tundra;
    const halfSize = sizeMeters * 0.5;
    const step = sizeMeters / (resolution - 1);
    const globalNormals = computeGlobalTerrainNormals(heights, resolution, sizeMeters, maxElevationMeters);

    // Precompute local curvature/concavity (>0 = gullies & cliff bases, <0 = exposed rocky crests)
    const concavities = new Float32Array(resolution * resolution);
    for (let iz = 0; iz < resolution; iz++) {
      const z0 = Math.max(0, iz - 2);
      const z1 = Math.min(resolution - 1, iz + 2);
      for (let ix = 0; ix < resolution; ix++) {
        const x0 = Math.max(0, ix - 2);
        const x1 = Math.min(resolution - 1, ix + 2);
        const idx = iz * resolution + ix;
        const avg =
          (heights[iz * resolution + x0]! +
            heights[iz * resolution + x1]! +
            heights[z0 * resolution + ix]! +
            heights[z1 * resolution + ix]!) *
          0.25;
        concavities[idx] = Math.max(-1, Math.min(1, (avg - heights[idx]!) * 28));
      }
    }

    const divs = TERRAIN_CHUNK_DIVISIONS;
    const chunkQuads = (resolution - 1) / divs;
    const side = chunkQuads + 1;
    const gridVerts = side * side;
    const totalVerts = gridVerts + side * 4;
    const skirtDrop = Math.max(6, maxElevationMeters * 0.028);

    if (this.chunkLodQuads !== chunkQuads || !this.chunkLodIndices) {
      this.chunkLodIndices = buildChunkLodIndexAttributes(chunkQuads);
      this.chunkLodQuads = chunkQuads;
    }

    for (let cz = 0; cz < divs; cz++) {
      const zStart = cz * chunkQuads;
      for (let cx = 0; cx < divs; cx++) {
        const xStart = cx * chunkQuads;
        const positions = new Float32Array(totalVerts * 3);
        const normals = new Float32Array(totalVerts * 3);
        const terrainData = new Float32Array(totalVerts * 4);
        const terrainMeta = new Float32Array(totalVerts * 4);

        let sumY = 0;
        for (let lz = 0; lz < side; lz++) {
          const iz = zStart + lz;
          const wz = -halfSize + iz * step;
          for (let lx = 0; lx < side; lx++) {
            const ix = xStart + lx;
            const wx = -halfSize + ix * step;
            const gIdx = iz * resolution + ix;
            const lIdx = lz * side + lx;
            const h = heights[gIdx] ?? 0;
            const wy = h * maxElevationMeters;
            sumY += wy;

            positions[lIdx * 3] = wx;
            positions[lIdx * 3 + 1] = wy;
            positions[lIdx * 3 + 2] = wz;

            normals[lIdx * 3] = globalNormals[gIdx * 3]!;
            normals[lIdx * 3 + 1] = globalNormals[gIdx * 3 + 1]!;
            normals[lIdx * 3 + 2] = globalNormals[gIdx * 3 + 2]!;

            terrainData[lIdx * 4] = moisture[gIdx] ?? 0.5;
            terrainData[lIdx * 4 + 1] = flowAccumulation[gIdx] ?? 0;
            terrainData[lIdx * 4 + 2] = waterDepth[gIdx] ?? 0;
            terrainData[lIdx * 4 + 3] = h;

            const bIdx = biomes[gIdx] ?? 3;
            terrainMeta[lIdx * 4] = bIdx === desertBiomeIdx ? 1 : 0;
            terrainMeta[lIdx * 4 + 1] = concavities[gIdx] ?? 0;
            terrainMeta[lIdx * 4 + 2] = bIdx === forestBiomeIdx ? 1 : 0;
            terrainMeta[lIdx * 4 + 3] = bIdx === tundraBiomeIdx ? 1 : 0;
          }
        }

        const copySkirtVert = (srcLIdx: number, dstLIdx: number) => {
          positions[dstLIdx * 3] = positions[srcLIdx * 3]!;
          positions[dstLIdx * 3 + 1] = positions[srcLIdx * 3 + 1]! - skirtDrop;
          positions[dstLIdx * 3 + 2] = positions[srcLIdx * 3 + 2]!;
          normals[dstLIdx * 3] = normals[srcLIdx * 3]!;
          normals[dstLIdx * 3 + 1] = normals[srcLIdx * 3 + 1]!;
          normals[dstLIdx * 3 + 2] = normals[srcLIdx * 3 + 2]!;
          terrainData[dstLIdx * 4] = terrainData[srcLIdx * 4]!;
          terrainData[dstLIdx * 4 + 1] = terrainData[srcLIdx * 4 + 1]!;
          terrainData[dstLIdx * 4 + 2] = terrainData[srcLIdx * 4 + 2]!;
          terrainData[dstLIdx * 4 + 3] = terrainData[srcLIdx * 4 + 3]!;
          terrainMeta[dstLIdx * 4] = terrainMeta[srcLIdx * 4]!;
          terrainMeta[dstLIdx * 4 + 1] = terrainMeta[srcLIdx * 4 + 1]!;
          terrainMeta[dstLIdx * 4 + 2] = terrainMeta[srcLIdx * 4 + 2]!;
          terrainMeta[dstLIdx * 4 + 3] = terrainMeta[srcLIdx * 4 + 3]!;
        };

        for (let i = 0; i < side; i++) {
          copySkirtVert(i, gridVerts + i); // North
          copySkirtVert(chunkQuads * side + i, gridVerts + side + i); // South
          copySkirtVert(i * side, gridVerts + side * 2 + i); // West
          copySkirtVert(i * side + chunkQuads, gridVerts + side * 3 + i); // East
        }

        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
        geometry.setAttribute('aTerrainData', new THREE.BufferAttribute(terrainData, 4));
        geometry.setAttribute('aTerrainMeta', new THREE.BufferAttribute(terrainMeta, 4));
        geometry.setIndex(this.chunkLodIndices[0]);
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();

        const mesh = new THREE.Mesh(geometry, this.terrainMatBundle.material);
        mesh.receiveShadow = true;
        mesh.castShadow = true;
        mesh.frustumCulled = true;
        this.terrainGroup.add(mesh);

        const centerWx = -halfSize + (xStart + chunkQuads * 0.5) * step;
        const centerWz = -halfSize + (zStart + chunkQuads * 0.5) * step;
        this.terrainChunks.push({
          mesh,
          center: new THREE.Vector3(centerWx, sumY / gridVerts, centerWz),
          currentLod: 0,
        });
      }
    }

    this.updateChunkLods(true);

    // Add perimeter edge skirt for non-island landscapes so edges never read as thin paper slabs
    if (spec.geography.category !== 'island' && spec.geography.archetype !== 'island') {
      const skirtGeo = buildTerrainSkirtGeometry(world);
      this.skirtMesh = new THREE.Mesh(skirtGeo, this.skirtMaterial);
      this.scene.add(this.skirtMesh);
    }
  }

  private updateChunkLods(force = false): void {
    if (!this.chunkLodIndices || this.terrainChunks.length === 0) return;
    if (!force && this.camera.position.distanceToSquared(this.lastLodCamPos) < 64) return;
    this.lastLodCamPos.copy(this.camera.position);

    const size = this.currentSpec?.dimensions.sizeMeters ?? 1280;
    const profileMult =
      this.qualityProfile === 'performance' ? 0.62 : this.qualityProfile === 'balanced' ? 1.0 : 1.55;
    const lod1Dist = Math.max(760, size * 0.55) * profileMult;
    const lod2Dist = Math.max(1500, size * 1.15) * profileMult;
    const bushCullDist = Math.max(1200, size * 0.85) * profileMult;

    for (let i = 0; i < this.terrainChunks.length; i++) {
      const chunk = this.terrainChunks[i]!;
      const dist = this.camera.position.distanceTo(chunk.center);
      const nextLod = dist < lod1Dist ? 0 : dist < lod2Dist ? 1 : 2;
      if (nextLod !== chunk.currentLod) {
        chunk.currentLod = nextLod;
        chunk.mesh.geometry.setIndex(this.chunkLodIndices[nextLod]!);
      }
    }

    for (let i = 0; i < this.scatterChunks.length; i++) {
      const sc = this.scatterChunks[i]!;
      if (sc.kind === SCATTER_KIND.BUSH && this.qualityProfile !== 'quality') {
        sc.mesh.visible = this.camera.position.distanceTo(sc.center) < bushCullDist;
      } else {
        sc.mesh.visible = true;
      }
    }

    const grassFadeEnd = this.qualityProfile === 'performance' ? 200 : this.qualityProfile === 'balanced' ? 360 : 520;
    const grassChunkCullDist = grassFadeEnd + size * 0.25;
    this.grassTuftMatBundle.uFadeStart.value = grassFadeEnd * 0.62;
    this.grassTuftMatBundle.uFadeEnd.value = grassFadeEnd;
    for (let i = 0; i < this.grassChunks.length; i++) {
      const gc = this.grassChunks[i]!;
      gc.mesh.visible = this.camera.position.distanceTo(gc.center) < grassChunkCullDist;
    }
  }

  private syncWaterUniforms(spec: WorldSpec): void {
    const palette = getSkyPaletteForCategory(spec.geography.category);
    const sunDir = this.sunLight.position.clone().normalize();
    const aerialStrength = Math.max(0.15, Math.min(1.0, spec.environment.fogDensity * 1400));
    const bundles = [this.oceanMatBundle, this.lakeMatBundle, this.riverMatBundle];

    for (let i = 0; i < bundles.length; i++) {
      const b = bundles[i]!;
      b.syncTint(spec.environment.waterTintHex);
      b.uniforms.uSkyColor.value.set(palette.zenith);
      b.uniforms.uHorizonColor.value.copy(this.fog.color);
      b.uniforms.uSunColor.value.copy(this.sunLight.color);
      b.uniforms.uSunDir.value.copy(sunDir);
      b.uniforms.uWorldSize.value = spec.dimensions.sizeMeters;
      b.uniforms.uMaxElev.value = spec.dimensions.maxElevationMeters;
      b.uniforms.uAerialStrength.value = aerialStrength;
      b.uniforms.uReflectMap.value = this.waterReflection.renderTarget.texture;
      if (this.terrainWaterMap) {
        b.uniforms.uTerrainDataTex.value = this.terrainWaterMap.texture;
        b.uniforms.uHasTerrainTex.value = 1;
      } else {
        b.uniforms.uHasTerrainTex.value = 0;
      }
    }

    const wfTint = new THREE.Color(spec.environment.waterTintHex).lerp(new THREE.Color('#64d4ee'), 0.45);
    this.waterfallMatBundle.uniforms.uWaterColor.value.copy(wfTint);
    this.waterfallMatBundle.uniforms.uSunDir.value.copy(sunDir);
    this.waterfallMatBundle.uniforms.uSunColor.value.copy(this.sunLight.color);
    this.waterfallSplashBundle.uniforms.uSunColor.value.copy(this.sunLight.color);
    this.waterfallMistBundle.uniforms.uSunColor.value.copy(this.sunLight.color);
  }

  private rebuildWater(spec: WorldSpec, world: GeneratedWorld): void {
    if (this.waterMesh) {
      this.scene.remove(this.waterMesh);
      this.waterMesh.geometry.dispose();
      this.waterMesh = null;
    }

    if (!spec.geography.waterEnabled) return;

    // Only render surrounding ocean plane when map actually has ocean/coast cells below seaLevel
    let hasSea = false;
    const { heights, seaLevelNormalized, maxElevationMeters } = world.terrain;
    for (let i = 0; i < heights.length; i += 4) {
      if (heights[i]! < seaLevelNormalized - 0.005) {
        hasSea = true;
        break;
      }
    }
    if (!hasSea) return;

    const seaY = seaLevelNormalized * maxElevationMeters;
    const isIsland = spec.geography.category === 'island' || spec.geography.archetype === 'island';
    const geometry = buildOceanGeometry(world, isIsland);

    this.waterMesh = new THREE.Mesh(geometry, this.oceanMatBundle.material);
    this.waterMesh.position.y = seaY;
    this.waterMesh.renderOrder = 1;
    this.scene.add(this.waterMesh);
  }

  private rebuildLakes(spec: WorldSpec, world: GeneratedWorld): void {
    if (this.lakeMesh) {
      this.scene.remove(this.lakeMesh);
      this.lakeMesh.geometry.dispose();
      this.lakeMesh = null;
    }

    if (!spec.geography.waterEnabled) return;

    const {
      resolution,
      sizeMeters,
      maxElevationMeters,
      seaLevelNormalized,
      heights,
      waterLevel,
      waterDepth,
    } = world.terrain;
    const count = resolution * resolution;
    const halfSize = sizeMeters * 0.5;
    const step = sizeMeters / (resolution - 1);

    // Expand lake basin surface 1 ring beneath dry shoreline banks so hardware depth &
    // per-pixel heightmap depth cut crisp, organic sub-meter shorelines without stair-stepping.
    const wetMask = new Uint8Array(count);
    const surfaceGrid = new Float32Array(count).fill(-1);
    for (let i = 0; i < count; i++) {
      if ((heights[i] ?? 0) >= seaLevelNormalized && (waterDepth[i] ?? 0) > 0.0008) {
        wetMask[i] = 1;
        surfaceGrid[i] = waterLevel[i] ?? heights[i] ?? 0;
      }
    }

    const expandedMask = new Uint8Array(wetMask);
    for (let iz = 0; iz < resolution; iz++) {
      for (let ix = 0; ix < resolution; ix++) {
        const idx = iz * resolution + ix;
        if (wetMask[idx] !== 1) continue;
        const level = surfaceGrid[idx]!;
        for (let dz = -1; dz <= 1; dz++) {
          const nz = iz + dz;
          if (nz < 0 || nz >= resolution) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = ix + dx;
            if (nx < 0 || nx >= resolution) continue;
            const nIdx = nz * resolution + nx;
            if (wetMask[nIdx] === 0) {
              expandedMask[nIdx] = 1;
              if (surfaceGrid[nIdx]! < level) surfaceGrid[nIdx] = level;
            }
          }
        }
      }
    }

    const positions: number[] = [];
    const uvs: number[] = [];
    const depths: number[] = [];
    const flowRates: number[] = [];

    for (let iz = 0; iz < resolution - 1; iz++) {
      for (let ix = 0; ix < resolution - 1; ix++) {
        const a = iz * resolution + ix;
        const b = a + 1;
        const c = a + resolution;
        const d = c + 1;

        if (
          expandedMask[a] === 0 &&
          expandedMask[b] === 0 &&
          expandedMask[c] === 0 &&
          expandedMask[d] === 0
        ) {
          continue;
        }

        // Prefer actual wet-cell level when present so perimeter skirts match their basin smoothly
        let surfaceNorm = -1;
        if (wetMask[a] === 1) surfaceNorm = Math.max(surfaceNorm, surfaceGrid[a]!);
        if (wetMask[b] === 1) surfaceNorm = Math.max(surfaceNorm, surfaceGrid[b]!);
        if (wetMask[c] === 1) surfaceNorm = Math.max(surfaceNorm, surfaceGrid[c]!);
        if (wetMask[d] === 1) surfaceNorm = Math.max(surfaceNorm, surfaceGrid[d]!);
        if (surfaceNorm < 0) {
          surfaceNorm = Math.max(surfaceGrid[a]!, surfaceGrid[b]!, surfaceGrid[c]!, surfaceGrid[d]!);
        }
        if (surfaceNorm < 0) continue;

        const y = surfaceNorm * maxElevationMeters;
        const x0 = -halfSize + ix * step;
        const x1 = x0 + step;
        const z0 = -halfSize + iz * step;
        const z1 = z0 + step;

        const da = Math.max(0, (surfaceNorm - (heights[a] ?? 0)) * 5.0);
        const db = Math.max(0, (surfaceNorm - (heights[b] ?? 0)) * 5.0);
        const dc = Math.max(0, (surfaceNorm - (heights[c] ?? 0)) * 5.0);
        const dd = Math.max(0, (surfaceNorm - (heights[d] ?? 0)) * 5.0);

        positions.push(x0, y, z0, x0, y, z1, x1, y, z0, x1, y, z0, x0, y, z1, x1, y, z1);
        uvs.push(0, 0, 0, 1, 1, 0, 1, 0, 0, 1, 1, 1);
        depths.push(da, dc, db, db, dc, dd);
        flowRates.push(0, 0, 0, 0, 0, 0);
      }
    }

    if (positions.length === 0) return;

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setAttribute('aDepth', new THREE.Float32BufferAttribute(depths, 1));
    geometry.setAttribute('aFlowRate', new THREE.Float32BufferAttribute(flowRates, 1));
    geometry.computeVertexNormals();

    this.lakeMesh = new THREE.Mesh(geometry, this.lakeMatBundle.material);
    this.lakeMesh.renderOrder = 1;
    this.scene.add(this.lakeMesh);
  }

  private clearGroup(group: THREE.Group, disposeSharedMaterial = true): void {
    while (group.children.length > 0) {
      const child = group.children[0]!;
      group.remove(child);
      if (child instanceof THREE.InstancedMesh) {
        child.dispose();
        continue;
      }
      if ('geometry' in child && child.geometry instanceof THREE.BufferGeometry) {
        child.geometry.dispose();
      }
      if (disposeSharedMaterial && 'material' in child) {
        const mat = child.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat instanceof THREE.Material) mat.dispose();
      }
    }
  }

  private rebuildRivers(spec: WorldSpec, world: GeneratedWorld): void {
    this.clearGroup(this.riverGroup, false);
    if (!spec.geography.waterEnabled) return;

    const size = spec.dimensions.sizeMeters;
    const maxElev = spec.dimensions.maxElevationMeters;

    for (const river of world.rivers) {
      // Filter out steep plunge segments (handled by waterfalls) and submerged lake/ocean interiors
      const riverFalls = world.waterfalls.filter((w) => w.riverId === river.id);
      const { resolution, waterDepth } = world.terrain;
      const isHiddenSegment = (pt: { nx: number; nz: number; yNorm: number }) => {
        if (
          riverFalls.some(
            (wf) => pt.yNorm < wf.topYNorm - 0.004 && pt.yNorm > wf.bottomYNorm + 0.004,
          )
        ) {
          return true;
        }
        const ix = Math.max(0, Math.min(resolution - 1, Math.round(pt.nx * (resolution - 1))));
        const iz = Math.max(0, Math.min(resolution - 1, Math.round(pt.nz * (resolution - 1))));
        return (waterDepth[iz * resolution + ix] ?? 0) > 0.003;
      };

      const segments: Array<typeof river.points> = [];
      let current: typeof river.points = [];
      for (const pt of river.points) {
        if (isHiddenSegment(pt)) {
          if (current.length >= 2) segments.push(current);
          current = [];
        } else {
          current.push(pt);
        }
      }
      if (current.length >= 2) segments.push(current);

      segments.forEach((seg, segIdx) => {
        const geometry = buildRiverRibbonGeometry(seg, size, maxElev, 0.78, segIdx === 0);
        if (!geometry) return;

        const mesh = new THREE.Mesh(geometry, this.riverMatBundle.material);
        mesh.renderOrder = 2;
        this.riverGroup.add(mesh);
      });
    }
  }

  private rebuildWaterfalls(spec: WorldSpec, world: GeneratedWorld): void {
    this.clearGroup(this.waterfallGroup, false);
    if (!spec.geography.waterEnabled || world.waterfalls.length === 0) return;

    const size = spec.dimensions.sizeMeters;
    const maxElev = spec.dimensions.maxElevationMeters;
    const { resolution, waterLevel } = world.terrain;

    const particlesPerFall =
      this.qualityProfile === 'performance' ? 32 : this.qualityProfile === 'balanced' ? 72 : 124;
    const mistPositions: number[] = [];
    const mistVelocities: number[] = [];
    const mistParams: number[] = [];

    let rng = 133791;
    const nextRand = () => {
      rng = (Math.imul(rng ^ (rng >>> 15), 2246822519) + 3266489917) | 0;
      return (rng >>> 0) / 4294967296;
    };

    for (const wf of world.waterfalls) {
      const tIx = Math.max(0, Math.min(resolution - 1, Math.round(wf.topNx * (resolution - 1))));
      const tIz = Math.max(0, Math.min(resolution - 1, Math.round(wf.topNz * (resolution - 1))));
      const topWaterDepth = world.terrain.waterDepth[tIz * resolution + tIx] ?? 0;
      const topWaterY = (waterLevel[tIz * resolution + tIx] ?? wf.topYNorm) * maxElev;

      // Skip submerged underwater drops inside deep lake basins so waterfalls never float mid-lake
      if (topWaterDepth > 0.004 || wf.topYNorm * maxElev <= topWaterY - 0.5) continue;

      const topX = (wf.topNx - 0.5) * size;
      const topZ = (wf.topNz - 0.5) * size;
      const topY = wf.topYNorm * maxElev + 1.3;
      const botX = (wf.bottomNx - 0.5) * size;
      const botZ = (wf.bottomNz - 0.5) * size;

      const bIx = Math.max(0, Math.min(resolution - 1, Math.round(wf.bottomNx * (resolution - 1))));
      const bIz = Math.max(0, Math.min(resolution - 1, Math.round(wf.bottomNz * (resolution - 1))));
      const baseWaterY = (waterLevel[bIz * resolution + bIx] ?? wf.bottomYNorm) * maxElev;
      const botY = Math.max(wf.bottomYNorm * maxElev + 0.3, baseWaterY + 0.12);
      if (topY - botY < 4.5) continue;

      const dx = botX - topX;
      const dz = botZ - topZ;
      const horizLen = Math.hypot(dx, dz) || 1;
      const fwdX = dx / horizLen;
      const fwdZ = dz / horizLen;
      const sideX = -fwdZ;
      const sideZ = fwdX;

      // 3D curved & laterally arched waterfall curtain (12 vertical × 6 horizontal segments)
      const vSegs = 12;
      const hSegs = 6;
      const cols = hSegs + 1;
      const positions: number[] = [];
      const uvs: number[] = [];
      const indices: number[] = [];

      for (let s = 0; s <= vSegs; s++) {
        const t = s / vSegs; // 0 = crest, 1 = plunge
        const arch = Math.sin(t * Math.PI) * Math.min(4.8, 1.8 + wf.dropMeters * 0.06);
        const cx = topX + dx * t + fwdX * arch;
        const cz = topZ + dz * t + fwdZ * arch;
        const cy = topY - (topY - botY) * (t * t * 0.68 + t * 0.32);
        const halfW = wf.widthMeters * 0.5 * (0.86 + 0.34 * t);
        const bowDepth = Math.min(2.2, wf.widthMeters * 0.16) * Math.sin(t * Math.PI * 0.85 + 0.15);

        for (let c = 0; c <= hSegs; c++) {
          const u = c / hSegs;
          const across = (u - 0.5) * 2.0;
          const lateralBow = Math.cos(across * Math.PI * 0.5) * bowDepth;
          positions.push(
            cx + sideX * across * halfW + fwdX * lateralBow,
            cy,
            cz + sideZ * across * halfW + fwdZ * lateralBow,
          );
          uvs.push(u, 1 - t);
        }

        if (s < vSegs) {
          const base = s * cols;
          for (let c = 0; c < hSegs; c++) {
            const a = base + c;
            const b = a + 1;
            const d = a + cols;
            const e = d + 1;
            indices.push(a, b, d, b, e, d);
          }
        }
      }

      const curtainGeo = new THREE.BufferGeometry();
      curtainGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      curtainGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      curtainGeo.setIndex(indices);
      curtainGeo.computeVertexNormals();

      const curtainMesh = new THREE.Mesh(curtainGeo, this.waterfallMatBundle.material);
      curtainMesh.renderOrder = 3;
      this.waterfallGroup.add(curtainMesh);

      // Animated turbulent impact-pool foam disc seamlessly integrated on receiving water
      const splashRadius = Math.max(wf.widthMeters * 1.68, 10.5);
      const splashGeo = new THREE.PlaneGeometry(splashRadius * 2, splashRadius * 2);
      splashGeo.rotateX(-Math.PI / 2);
      const splashMesh = new THREE.Mesh(splashGeo, this.waterfallSplashBundle.material);
      splashMesh.position.set(botX + fwdX * 1.4, botY + 0.22, botZ + fwdZ * 1.4);
      splashMesh.renderOrder = 4;
      this.waterfallGroup.add(splashMesh);

      // GPU-driven ballistic splash droplets + buoyant rising mist puffs
      const dropletCount = Math.floor(particlesPerFall * 0.56);
      for (let p = 0; p < particlesPerFall; p++) {
        const isMist = p >= dropletCount;
        const spreadAngle = nextRand() * Math.PI * 2;
        const radialOffset = nextRand() * wf.widthMeters * 0.58;
        const ox = botX + fwdX * 1.2 + Math.cos(spreadAngle) * radialOffset;
        const oz = botZ + fwdZ * 1.2 + Math.sin(spreadAngle) * radialOffset;
        const oy = botY + 0.5 + (isMist ? nextRand() * 2.2 : 0);

        mistPositions.push(ox, oy, oz);
        if (!isMist) {
          const outSpeed = 2.6 + nextRand() * 5.2;
          const upSpeed = 5.5 + nextRand() * Math.min(9.5, 4.0 + wf.dropMeters * 0.14);
          mistVelocities.push(
            Math.cos(spreadAngle) * outSpeed + fwdX * 2.2,
            upSpeed,
            Math.sin(spreadAngle) * outSpeed + fwdZ * 2.2,
          );
          mistParams.push(nextRand(), 0.9 + nextRand() * 0.75, 0);
        } else {
          const driftSpeed = 1.2 + nextRand() * 3.0;
          mistVelocities.push(
            Math.cos(spreadAngle) * driftSpeed + fwdX * 1.6,
            1.8 + nextRand() * 2.6,
            Math.sin(spreadAngle) * driftSpeed + fwdZ * 1.6,
          );
          mistParams.push(nextRand(), 2.2 + nextRand() * 1.8, 1);
        }
      }
    }

    if (mistPositions.length > 0) {
      const mistGeo = new THREE.BufferGeometry();
      mistGeo.setAttribute('position', new THREE.Float32BufferAttribute(mistPositions, 3));
      mistGeo.setAttribute('aVelocity', new THREE.Float32BufferAttribute(mistVelocities, 3));
      mistGeo.setAttribute('aParams', new THREE.Float32BufferAttribute(mistParams, 3));
      const mistPoints = new THREE.Points(mistGeo, this.waterfallMistBundle.material);
      mistPoints.renderOrder = 5;
      mistPoints.frustumCulled = false;
      this.waterfallGroup.add(mistPoints);
    }
  }

  private rebuildRoads(spec: WorldSpec, world: GeneratedWorld): void {
    this.clearGroup(this.roadGroup);
    const size = spec.dimensions.sizeMeters;
    const maxElev = spec.dimensions.maxElevationMeters;

    for (const road of world.roads) {
      const geometry = buildRibbonGeometry(road.points, world, size, maxElev, 0.85, true);
      if (!geometry) continue;

      const roadHex =
        road.kind === 'highway' ? '#aba59a' : road.kind === 'stone_road' ? '#bdb4a4' : '#b89460';
      const material = new THREE.MeshStandardMaterial({
        color: roadHex,
        roughness: 0.94,
        metalness: 0.02,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });

      const mesh = new THREE.Mesh(geometry, material);
      mesh.receiveShadow = true;
      this.roadGroup.add(mesh);
    }
  }

  private rebuildSettlements(spec: WorldSpec, world: GeneratedWorld): void {
    this.clearGroup(this.settlementGroup, false);
    const size = spec.dimensions.sizeMeters;
    const maxElev = spec.dimensions.maxElevationMeters;

    const buckets: Record<BuildingKind, (typeof world.settlements)[number]['buildings']> = {
      keep: [],
      tower: [],
      wall_segment: [],
      hall: [],
      house: [],
      barn: [],
    };

    for (const settlement of world.settlements) {
      for (const b of settlement.buildings) {
        buckets[b.kind].push(b);
      }
    }

    const dummy = new THREE.Object3D();
    (Object.keys(buckets) as BuildingKind[]).forEach((kind) => {
      const items = buckets[kind];
      if (items.length === 0) return;

      const mesh = new THREE.InstancedMesh(
        this.buildingGeometries[kind],
        this.buildingMaterial,
        items.length,
      );
      mesh.castShadow = true;
      mesh.receiveShadow = true;

      for (let i = 0; i < items.length; i++) {
        const b = items[i]!;
        dummy.position.set((b.nx - 0.5) * size, b.yNorm * maxElev, (b.nz - 0.5) * size);
        dummy.rotation.set(0, b.rotationY, 0);
        dummy.scale.set(b.scaleX, b.scaleY, b.scaleZ);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      }

      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      this.settlementGroup.add(mesh);
    });
  }

  private rebuildScatter(spec: WorldSpec, world: GeneratedWorld): void {
    this.clearGroup(this.scatterGroup, false);
    this.scatterChunks = [];
    const { scatter } = world;
    if (scatter.count === 0) return;

    const stride = this.qualityProfile === 'performance' ? 2 : 1;
    const size = spec.dimensions.sizeMeters;
    const maxElev = spec.dimensions.maxElevationMeters;
    const isDesert = spec.geography.category === 'desert';
    const divs = SCATTER_CHUNK_DIVISIONS;
    const bucketCount = divs * divs * 4;
    const buckets: number[][] = Array.from({ length: bucketCount }, () => []);

    for (let i = 0; i < scatter.count; i += stride) {
      const k = scatter.kinds[i] ?? 0;
      if (k < 0 || k >= 4) continue;
      const cx = Math.min(divs - 1, Math.max(0, Math.floor(scatter.nx[i]! * divs)));
      const cz = Math.min(divs - 1, Math.max(0, Math.floor(scatter.nz[i]! * divs)));
      buckets[(cz * divs + cx) * 4 + k]!.push(i);
    }

    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();

    for (let cz = 0; cz < divs; cz++) {
      for (let cx = 0; cx < divs; cx++) {
        for (let k = 0; k < 4; k++) {
          const items = buckets[(cz * divs + cx) * 4 + k]!;
          if (items.length === 0) continue;

          const geo = k === SCATTER_KIND.ROCK && isDesert ? this.desertRockGeometry : this.scatterGeometries[k]!;
          const mat = k === SCATTER_KIND.ROCK ? this.rockMaterial : this.foliageMaterial;
          const mesh = new THREE.InstancedMesh(geo, mat, items.length);
          mesh.castShadow = k !== SCATTER_KIND.BUSH;
          mesh.receiveShadow = true;
          mesh.frustumCulled = true;

          let sumX = 0;
          let sumY = 0;
          let sumZ = 0;

          for (let j = 0; j < items.length; j++) {
            const i = items[j]!;
            const s = scatter.scale[i] ?? 1;
            const sink = k === SCATTER_KIND.ROCK ? 0.95 : 0.45;
            const wx = (scatter.nx[i]! - 0.5) * size;
            const wy = scatter.yNorm[i]! * maxElev - sink;
            const wz = (scatter.nz[i]! - 0.5) * size;
            sumX += wx;
            sumY += wy;
            sumZ += wz;

            dummy.position.set(wx, wy, wz);
            dummy.rotation.set(0, scatter.rotationY[i] ?? 0, 0);
            dummy.scale.set(s, s * (0.92 + ((i * 37) % 10) * 0.025), s);
            dummy.updateMatrix();
            mesh.setMatrixAt(j, dummy.matrix);

            const shade = 0.85 + ((i * 53) % 30) * 0.01;
            if (k === SCATTER_KIND.OAK) {
              const warm = ((i * 29) % 10) * 0.025;
              tint.setRGB(shade * (1 + warm), shade * (1.05 + warm * 0.5), shade * 0.9);
            } else {
              tint.setRGB(shade, shade, shade);
            }
            mesh.setColorAt(j, tint);
          }

          mesh.instanceMatrix.needsUpdate = true;
          if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
          mesh.computeBoundingBox();
          mesh.computeBoundingSphere();
          this.scatterGroup.add(mesh);

          this.scatterChunks.push({
            mesh,
            center: new THREE.Vector3(sumX / items.length, sumY / items.length, sumZ / items.length),
            kind: k,
          });
        }
      }
    }

    this.updateChunkLods(true);
  }

  /**
   * Lightweight distance-culled instanced grass tufts on suitable meadow/foothill slopes.
   * Purely presentation-side (preserves deterministic generation checksums & scatter counts).
   */
  private rebuildGrassTufts(spec: WorldSpec, world: GeneratedWorld): void {
    this.clearGroup(this.grassGroup, false);
    this.grassChunks = [];

    const category = spec.geography.category;
    if (category === 'desert') return;

    const { resolution, sizeMeters, maxElevationMeters, seaLevelNormalized, heights, slopes, waterDepth, moisture, biomes } =
      world.terrain;
    const waterEnabled = spec.geography.waterEnabled;
    const snowLine = spec.geography.snowCoverage > 0.02 && category !== 'tropical'
      ? 0.94 - spec.geography.snowCoverage * 0.58
      : 2.0;

    // Modest total budget scaled by quality profile for smooth RX 570 performance
    const maxAttempts =
      this.qualityProfile === 'performance' ? 2800 : this.qualityProfile === 'balanced' ? 6800 : 10500;
    const divs = GRASS_CHUNK_DIVISIONS;
    const buckets: Array<Array<{ x: number; y: number; z: number; s: number; rot: number; dry: number }>> =
      Array.from({ length: divs * divs }, () => []);

    // Deterministic FNV hash from world seed
    let rng = 2166136261;
    for (let i = 0; i < spec.seed.length; i++) {
      rng ^= spec.seed.charCodeAt(i);
      rng = Math.imul(rng, 16777619);
    }
    const nextRand = () => {
      rng = (Math.imul(rng ^ (rng >>> 15), 2246822519) + 3266489917) | 0;
      return (rng >>> 0) / 4294967296;
    };

    const plainsIdx = BIOME_INDEX_BY_ID.plains;
    const forestIdx = BIOME_INDEX_BY_ID.forest;
    const highlandIdx = BIOME_INDEX_BY_ID.highland;

    for (let a = 0; a < maxAttempts; a++) {
      const nx = 0.02 + nextRand() * 0.96;
      const nz = 0.02 + nextRand() * 0.96;
      const ix = Math.min(resolution - 1, Math.round(nx * (resolution - 1)));
      const iz = Math.min(resolution - 1, Math.round(nz * (resolution - 1)));
      const idx = iz * resolution + ix;

      const b = biomes[idx] ?? plainsIdx;
      if (b !== plainsIdx && b !== forestIdx && b !== highlandIdx) continue;
      if (waterEnabled && (waterDepth[idx] ?? 0) > 0.002) continue;

      const h = heights[idx] ?? 0;
      const aboveSea = waterEnabled ? (h - seaLevelNormalized) / Math.max(1 - seaLevelNormalized, 0.01) : h;
      if (waterEnabled && aboveSea < 0.045) continue;
      if (aboveSea > Math.min(0.62, snowLine - 0.06)) continue;

      const slp = slopes[idx] ?? 0;
      if (slp > 0.34) continue;

      const wx = (nx - 0.5) * sizeMeters;
      const wz = (nz - 0.5) * sizeMeters;
      // Organic patchy clustering so tufts grow in irregular meadow pockets, not uniform carpet
      const cluster =
        Math.sin(wx * 0.031 + wz * 0.019) * Math.cos(wz * 0.027 - wx * 0.014) * 0.5 + 0.5;
      if (cluster < 0.28) continue;

      const wy = sampleTerrainHeightNormalized(world, nx, nz) * maxElevationMeters - 0.14;
      const cx = Math.min(divs - 1, Math.floor(nx * divs));
      const cz = Math.min(divs - 1, Math.floor(nz * divs));
      const scale = (1.1 + nextRand() * 1.15) * (0.85 + (moisture[idx] ?? 0.5) * 0.35);
      buckets[cz * divs + cx]!.push({
        x: wx,
        y: wy,
        z: wz,
        s: scale,
        rot: nextRand() * Math.PI * 2,
        dry: Math.max(0, 1 - (moisture[idx] ?? 0.5)) * 0.55 + nextRand() * 0.25,
      });
    }

    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();

    for (let cz = 0; cz < divs; cz++) {
      for (let cx = 0; cx < divs; cx++) {
        const items = buckets[cz * divs + cx]!;
        if (items.length === 0) continue;

        const mesh = new THREE.InstancedMesh(
          this.grassTuftGeometry,
          this.grassTuftMatBundle.material,
          items.length,
        );
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        mesh.frustumCulled = true;

        let sumX = 0;
        let sumY = 0;
        let sumZ = 0;
        for (let j = 0; j < items.length; j++) {
          const item = items[j]!;
          sumX += item.x;
          sumY += item.y;
          sumZ += item.z;
          dummy.position.set(item.x, item.y, item.z);
          dummy.rotation.set(0, item.rot, 0);
          dummy.scale.set(item.s, item.s * (0.82 + (j % 5) * 0.09), item.s);
          dummy.updateMatrix();
          mesh.setMatrixAt(j, dummy.matrix);

          const warm = item.dry * 0.28;
          const luma = 0.86 + ((j * 37) % 24) * 0.01;
          if (category === 'temperate') {
            tint.setRGB(luma * (1.02 + warm), luma * 1.08, luma * 0.84);
          } else if (category === 'tropical') {
            tint.setRGB(luma * 0.82, luma * 1.08, luma * 0.84);
          } else {
            tint.setRGB(luma * (0.90 + warm), luma * 1.02, luma * 0.88);
          }
          mesh.setColorAt(j, tint);
        }

        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.computeBoundingBox();
        mesh.computeBoundingSphere();
        this.grassGroup.add(mesh);

        this.grassChunks.push({
          mesh,
          center: new THREE.Vector3(sumX / items.length, sumY / items.length, sumZ / items.length),
        });
      }
    }

    this.updateChunkLods(true);
  }

  private rebuildOverlays(spec: WorldSpec, world: GeneratedWorld, selected: SelectedEntity): void {
    this.clearGroup(this.overlayGroup);
    this.overlayGroup.visible = this.showOverlays;

    const size = spec.dimensions.sizeMeters;
    const maxElev = spec.dimensions.maxElevationMeters;
    const seaY = spec.geography.waterEnabled
      ? spec.dimensions.seaLevelNormalized * maxElev
      : 0;

    for (const region of spec.regions) {
      const isSelected = selected.kind === 'region' && selected.id === region.id;
      const pts: THREE.Vector3[] = [];
      const lift = isSelected ? 7 : 4;

      if (region.shape.type === 'circle') {
        const segments = 64;
        for (let i = 0; i <= segments; i++) {
          const theta = (i / segments) * Math.PI * 2;
          const nx = Math.max(0, Math.min(1, region.shape.cx + Math.cos(theta) * region.shape.radius));
          const nz = Math.max(0, Math.min(1, region.shape.cz + Math.sin(theta) * region.shape.radius));
          const h = Math.max(seaY, sampleTerrainHeightNormalized(world, nx, nz) * maxElev);
          pts.push(new THREE.Vector3((nx - 0.5) * size, h + lift, (nz - 0.5) * size));
        }
      } else {
        const { minX, minZ, maxX, maxZ } = region.shape;
        const corners: Array<[number, number]> = [
          [minX, minZ],
          [maxX, minZ],
          [maxX, maxZ],
          [minX, maxZ],
          [minX, minZ],
        ];
        const perEdge = 16;
        for (let e = 0; e < corners.length - 1; e++) {
          const [x0, z0] = corners[e]!;
          const [x1, z1] = corners[e + 1]!;
          for (let s = 0; s < perEdge; s++) {
            const t = s / perEdge;
            const nx = x0 + (x1 - x0) * t;
            const nz = z0 + (z1 - z0) * t;
            const h = Math.max(seaY, sampleTerrainHeightNormalized(world, nx, nz) * maxElev);
            pts.push(new THREE.Vector3((nx - 0.5) * size, h + lift, (nz - 0.5) * size));
          }
        }
        pts.push(pts[0]!.clone());
      }

      const geometry = new THREE.BufferGeometry().setFromPoints(pts);
      const material = new THREE.LineBasicMaterial({
        color: isSelected ? '#f59e0b' : region.locked ? '#a1a1aa' : '#38bdf8',
        transparent: true,
        opacity: isSelected ? 0.98 : 0.55,
      });
      this.overlayGroup.add(new THREE.Line(geometry, material));
    }

    // Subtle procedural geographical region outlines when region overlays are enabled
    for (const geoRegion of world.geoRegions) {
      const pts: THREE.Vector3[] = [];
      const segments = 48;
      const rNorm = geoRegion.radiusMeters / size;
      for (let i = 0; i <= segments; i++) {
        const theta = (i / segments) * Math.PI * 2;
        const nx = Math.max(0, Math.min(1, geoRegion.nx + Math.cos(theta) * rNorm));
        const nz = Math.max(0, Math.min(1, geoRegion.nz + Math.sin(theta) * rNorm));
        const h = Math.max(seaY, sampleTerrainHeightNormalized(world, nx, nz) * maxElev);
        pts.push(new THREE.Vector3((nx - 0.5) * size, h + 5, (nz - 0.5) * size));
      }
      const geometry = new THREE.BufferGeometry().setFromPoints(pts);
      const material = new THREE.LineBasicMaterial({
        color: geoRegion.isCore ? '#fbbf24' : '#34d399',
        transparent: true,
        opacity: geoRegion.isCore ? 0.65 : 0.42,
      });
      this.overlayGroup.add(new THREE.Line(geometry, material));
    }
  }

  private pickTerrainHit(clientX: number, clientY: number): THREE.Intersection | null {
    if (this.terrainChunks.length === 0) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.terrainGroup.children, false);
    return hits[0] ?? null;
  }

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (!this.currentSpec || !this.currentWorld || !this.callbacks.onHoverSample) return;
    const hit = this.pickTerrainHit(event.clientX, event.clientY);
    if (!hit) {
      this.callbacks.onHoverSample(null);
      return;
    }

    const size = this.currentSpec.dimensions.sizeMeters;
    const maxElev = this.currentSpec.dimensions.maxElevationMeters;
    const nx = Math.max(0, Math.min(1, hit.point.x / size + 0.5));
    const nz = Math.max(0, Math.min(1, hit.point.z / size + 0.5));
    const res = this.currentWorld.terrain.resolution;
    const ix = Math.round(nx * (res - 1));
    const iz = Math.round(nz * (res - 1));
    const idx = iz * res + ix;
    const slope = this.currentWorld.terrain.slopes[idx] ?? 0;
    const moisture = this.currentWorld.terrain.moisture[idx] ?? 0;
    const depth = (this.currentWorld.terrain.waterDepth[idx] ?? 0) * maxElev;
    const biome = getBiomeByIndex(this.currentWorld.terrain.biomes[idx] ?? 3);

    this.callbacks.onHoverSample({
      nx,
      nz,
      worldX: hit.point.x,
      worldZ: hit.point.z,
      elevationMeters: hit.point.y,
      slopeDeg: Math.atan(slope) * (180 / Math.PI),
      moisturePct: moisture * 100,
      waterDepthMeters: depth,
      biomeLabel: biome.label,
    });
  };

  private readonly handlePointerDown = (event: PointerEvent): void => {
    this.pointerDownPos = { x: event.clientX, y: event.clientY };
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (!this.pointerDownPos || !this.currentSpec || !this.callbacks.onSelectEntity) return;
    const dist = Math.hypot(
      event.clientX - this.pointerDownPos.x,
      event.clientY - this.pointerDownPos.y,
    );
    this.pointerDownPos = null;
    if (dist > 5) return;

    const hit = this.pickTerrainHit(event.clientX, event.clientY);
    if (!hit) return;

    const size = this.currentSpec.dimensions.sizeMeters;
    const nx = Math.max(0, Math.min(1, hit.point.x / size + 0.5));
    const nz = Math.max(0, Math.min(1, hit.point.z / size + 0.5));

    let bestRegion: RegionSpec | null = null;
    let bestWeight = 0.05;
    for (const region of this.currentSpec.regions) {
      const w = evaluateRegionWeight(region, nx, nz);
      if (w > bestWeight) {
        bestWeight = w;
        bestRegion = region;
      }
    }

    if (bestRegion) {
      this.callbacks.onSelectEntity({ kind: 'region', id: bestRegion.id });
    } else {
      this.callbacks.onSelectEntity({ kind: 'world', id: this.currentSpec.id });
    }
  };

  private readonly handlePointerLeave = (): void => {
    this.callbacks.onHoverSample?.(null);
  };

  private handleResize(): void {
    if (this.disposed) return;
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.waterReflection.resize(width, height);
    this.waterfallMistBundle.uniforms.uPixelRatio.value = this.renderer.getPixelRatio();
  }

  private readonly animate = (): void => {
    if (this.disposed) return;
    this.animFrameId = requestAnimationFrame(this.animate);
    const elapsedSec = (performance.now() - this.startClockMs) * 0.001;

    this.sky.setTime(elapsedSec);
    this.grassTuftMatBundle.uTime.value = elapsedSec;
    this.oceanMatBundle.uniforms.uTime.value = elapsedSec;
    this.lakeMatBundle.uniforms.uTime.value = elapsedSec;
    this.riverMatBundle.uniforms.uTime.value = elapsedSec;
    this.waterfallMatBundle.uniforms.uTime.value = elapsedSec;
    this.waterfallSplashBundle.uniforms.uTime.value = elapsedSec;
    this.waterfallMistBundle.uniforms.uTime.value = elapsedSec;

    this.controls.update();
    this.updateChunkLods();

    if (this.currentSpec?.geography.waterEnabled) {
      const hidden: Array<THREE.Object3D | null> = [
        this.waterMesh,
        this.lakeMesh,
        this.riverGroup,
        this.waterfallGroup,
        this.overlayGroup,
        this.grassGroup,
      ];
      if (this.waterReflection.shouldSkipBushesInReflection()) {
        for (let i = 0; i < this.scatterChunks.length; i++) {
          const sc = this.scatterChunks[i]!;
          if (sc.kind === SCATTER_KIND.BUSH) hidden.push(sc.mesh);
        }
      }
      this.waterReflection.update(this.renderer, this.scene, this.camera, hidden);

      const hasPlanar = this.waterReflection.hasActivePlane ? 1 : 0;
      const planeY = this.waterReflection.activePlaneY;
      const reflMat = this.waterReflection.textureMatrix;

      this.oceanMatBundle.uniforms.uHasPlanarReflect.value = hasPlanar;
      this.oceanMatBundle.uniforms.uReflectPlaneY.value = planeY;
      this.oceanMatBundle.uniforms.uReflectMatrix.value.copy(reflMat);

      this.lakeMatBundle.uniforms.uHasPlanarReflect.value = hasPlanar;
      this.lakeMatBundle.uniforms.uReflectPlaneY.value = planeY;
      this.lakeMatBundle.uniforms.uReflectMatrix.value.copy(reflMat);

      this.riverMatBundle.uniforms.uHasPlanarReflect.value = hasPlanar;
      this.riverMatBundle.uniforms.uReflectPlaneY.value = planeY;
      this.riverMatBundle.uniforms.uReflectMatrix.value.copy(reflMat);
    }

    this.renderer.render(this.scene, this.camera);
  };

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.animFrameId);
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener('pointermove', this.handlePointerMove);
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.removeEventListener('pointerup', this.handlePointerUp);
    this.renderer.domElement.removeEventListener('pointerleave', this.handlePointerLeave);

    this.clearGroup(this.terrainGroup, false);
    this.terrainChunks = [];
    this.scatterChunks = [];
    if (this.skirtMesh) this.skirtMesh.geometry.dispose();
    if (this.waterMesh) {
      this.waterMesh.geometry.dispose();
    }
    if (this.lakeMesh) {
      this.lakeMesh.geometry.dispose();
    }
    this.clearGroup(this.riverGroup, false);
    this.clearGroup(this.waterfallGroup, false);
    this.oceanMatBundle.dispose();
    this.lakeMatBundle.dispose();
    this.riverMatBundle.dispose();
    this.waterfallMatBundle.material.dispose();
    this.waterfallSplashBundle.material.dispose();
    this.waterfallMistBundle.material.dispose();
    this.waterReflection.dispose();
    this.terrainWaterMap?.dispose();
    this.terrainWaterMap = null;
    this.clearGroup(this.roadGroup);
    this.clearGroup(this.settlementGroup, false);
    this.clearGroup(this.scatterGroup, false);
    this.clearGroup(this.grassGroup, false);
    this.grassChunks = [];
    this.clearGroup(this.overlayGroup);

    this.scatterGeometries.forEach((g) => g.dispose());
    this.desertRockGeometry.dispose();
    this.grassTuftGeometry.dispose();
    this.grassTuftMatBundle.material.dispose();
    Object.values(this.buildingGeometries).forEach((g) => g.dispose());
    this.terrainMatBundle.dispose();
    this.skirtMaterial.dispose();
    this.foliageMaterial.dispose();
    this.rockMaterial.dispose();
    this.buildingMaterial.dispose();
    this.sky.mesh.geometry.dispose();
    this.sky.mesh.material.dispose();

    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
