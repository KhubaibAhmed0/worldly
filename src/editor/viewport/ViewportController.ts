import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  getBiomeByIndex,
  type GeneratedWorld,
  type RegionSpec,
  type SelectedEntity,
  type ViewportMode,
  type WorldSpec,
} from '../../core';
import { evaluateRegionWeight } from '../../generation';
import type { TerrainSample } from '../state/useWorldStore';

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

  const hx0 = h00 + (h10 - h00) * tx;
  const hx1 = h01 + (h11 - h01) * tx;
  return hx0 + (hx1 - hx0) * tz;
}

function lerpRgb(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number,
): [number, number, number] {
  const k = Math.max(0, Math.min(1, t));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

function computeVertexColor(
  mode: ViewportMode,
  h: number,
  seaLevel: number,
  maxElev: number,
  slope: number,
  moisture: number,
  flow: number,
  biomeIndex: number,
): [number, number, number] {
  if (mode === 'elevation') {
    const stops: Array<{ t: number; rgb: readonly [number, number, number] }> = [
      { t: 0.0, rgb: [0.06, 0.14, 0.34] },
      { t: seaLevel, rgb: [0.14, 0.45, 0.56] },
      { t: seaLevel + 0.05, rgb: [0.27, 0.58, 0.32] },
      { t: 0.52, rgb: [0.76, 0.68, 0.35] },
      { t: 0.76, rgb: [0.56, 0.34, 0.24] },
      { t: 1.0, rgb: [0.95, 0.96, 0.98] },
    ];
    let rgb: [number, number, number] = [0.5, 0.5, 0.5];
    for (let i = 0; i < stops.length - 1; i++) {
      const s0 = stops[i]!;
      const s1 = stops[i + 1]!;
      if (h <= s1.t || i === stops.length - 2) {
        const span = Math.max(s1.t - s0.t, 1e-4);
        rgb = lerpRgb(s0.rgb, s1.rgb, (h - s0.t) / span);
        break;
      }
    }
    const elevM = h * maxElev;
    const contour = Math.abs((elevM % 20) - 10) > 9.3 ? 0.78 : 1;
    return [rgb[0] * contour, rgb[1] * contour, rgb[2] * contour];
  }

  if (mode === 'moisture') {
    if (h < seaLevel) return [0.07, 0.2, 0.36];
    const dry: [number, number, number] = [0.78, 0.62, 0.32];
    const mid: [number, number, number] = [0.22, 0.56, 0.42];
    const wet: [number, number, number] = [0.12, 0.44, 0.78];
    const base = moisture < 0.5 ? lerpRgb(dry, mid, moisture * 2) : lerpRgb(mid, wet, (moisture - 0.5) * 2);
    if (flow > 0.55) {
      return lerpRgb(base, [0.18, 0.72, 0.96], Math.min(1, (flow - 0.55) * 2.2));
    }
    return base;
  }

  if (mode === 'slope') {
    if (h < seaLevel) return [0.08, 0.16, 0.26];
    const deg = Math.atan(slope) * (180 / Math.PI);
    const flat: [number, number, number] = [0.18, 0.62, 0.36];
    const medium: [number, number, number] = [0.86, 0.66, 0.18];
    const steep: [number, number, number] = [0.84, 0.22, 0.22];
    if (deg < 16) return lerpRgb(flat, medium, deg / 16);
    return lerpRgb(medium, steep, Math.min(1, (deg - 16) / 22));
  }

  // Shaded biome mode with slope rock & subtle valley drainage accents
  const biome = getBiomeByIndex(biomeIndex);
  const rockBlend = Math.max(0, Math.min(1, (slope - 0.58) * 1.45));
  const shade = 0.88 + h * 0.2;
  let r = (biome.rgb[0] * (1 - rockBlend) + 0.41 * rockBlend) * shade;
  let g = (biome.rgb[1] * (1 - rockBlend) + 0.40 * rockBlend) * shade;
  let b = (biome.rgb[2] * (1 - rockBlend) + 0.39 * rockBlend) * shade;

  if (h >= seaLevel && flow > 0.64) {
    const streamT = Math.min(0.65, (flow - 0.64) * 1.8);
    r = r * (1 - streamT) + 0.12 * streamT;
    g = g * (1 - streamT) + 0.40 * streamT;
    b = b * (1 - streamT) + 0.56 * streamT;
  }

  return [Math.min(1, r), Math.min(1, g), Math.min(1, b)];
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
  private readonly fog: THREE.FogExp2;
  private readonly overlayGroup: THREE.Group;
  private readonly markerGroup: THREE.Group;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly resizeObserver: ResizeObserver;

  private terrainMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null = null;
  private waterMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> | null = null;
  private lakeMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null = null;
  private currentSpec: WorldSpec | null = null;
  private currentWorld: GeneratedWorld | null = null;
  private wireframe = false;
  private showOverlays = true;
  private viewMode: ViewportMode = 'shaded';
  private animFrameId = 0;
  private pointerDownPos: { x: number; y: number } | null = null;
  private disposed = false;

  constructor(container: HTMLElement, callbacks: ViewportCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#0f1722');
    this.fog = new THREE.FogExp2('#0f1722', 0.00045);
    this.scene.fog = this.fog;

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);

    this.camera = new THREE.PerspectiveCamera(48, width / height, 2, 9000);
    this.camera.position.set(620, 440, 680);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.maxPolarAngle = Math.PI * 0.485;
    this.controls.minDistance = 80;
    this.controls.maxDistance = 3200;

    this.hemiLight = new THREE.HemisphereLight('#c7e1ff', '#273129', 0.65);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight('#fff4de', 1.85);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 2.0;
    this.scene.add(this.sunLight);

    this.overlayGroup = new THREE.Group();
    this.markerGroup = new THREE.Group();
    this.scene.add(this.overlayGroup);
    this.scene.add(this.markerGroup);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.renderer.domElement.addEventListener('pointermove', this.handlePointerMove);
    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.addEventListener('pointerup', this.handlePointerUp);
    this.renderer.domElement.addEventListener('pointerleave', this.handlePointerLeave);

    this.animate();
  }

  public setWorld(spec: WorldSpec, world: GeneratedWorld, selected: SelectedEntity): void {
    this.currentSpec = spec;
    this.currentWorld = world;

    this.updateEnvironment(spec);
    this.rebuildTerrain(world);
    this.rebuildWater(spec);
    this.rebuildLakes(spec, world);
    this.rebuildOverlays(spec, world, selected);
    this.rebuildMarkers(spec, world, selected);
  }

  public setSelection(selected: SelectedEntity): void {
    if (this.currentSpec && this.currentWorld) {
      this.rebuildOverlays(this.currentSpec, this.currentWorld, selected);
      this.rebuildMarkers(this.currentSpec, this.currentWorld, selected);
    }
  }

  public setWireframe(wireframe: boolean): void {
    this.wireframe = wireframe;
    if (this.terrainMesh) {
      this.terrainMesh.material.wireframe = wireframe;
    }
  }

  public setShowOverlays(show: boolean): void {
    this.showOverlays = show;
    this.overlayGroup.visible = show;
  }

  public setViewMode(mode: ViewportMode): void {
    if (this.viewMode === mode) return;
    this.viewMode = mode;
    if (this.currentWorld && this.terrainMesh) {
      this.recolorTerrain(this.currentWorld);
    }
  }

  public resetCamera(): void {
    const size = this.currentSpec?.dimensions.sizeMeters ?? 1024;
    const elev = this.currentSpec?.dimensions.maxElevationMeters ?? 240;
    this.controls.target.set(0, elev * 0.25, 0);
    this.camera.position.set(size * 0.62, Math.max(size * 0.42, elev * 1.8), size * 0.68);
    this.controls.update();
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
    this.camera.position.set(worldX + size * 0.22, elev + size * 0.24, worldZ + size * 0.24);
    this.controls.update();
  }

  private updateEnvironment(spec: WorldSpec): void {
    const azRad = THREE.MathUtils.degToRad(spec.environment.sunAzimuthDeg);
    const elRad = THREE.MathUtils.degToRad(spec.environment.sunElevationDeg);
    const dist = spec.dimensions.sizeMeters * 1.1;

    this.sunLight.position.set(
      Math.cos(elRad) * Math.sin(azRad) * dist,
      Math.sin(elRad) * dist,
      Math.cos(elRad) * Math.cos(azRad) * dist,
    );

    const half = spec.dimensions.sizeMeters * 0.65;
    this.sunLight.shadow.camera.left = -half;
    this.sunLight.shadow.camera.right = half;
    this.sunLight.shadow.camera.top = half;
    this.sunLight.shadow.camera.bottom = -half;
    this.sunLight.shadow.camera.near = 20;
    this.sunLight.shadow.camera.far = dist * 2.5;
    this.sunLight.shadow.camera.updateProjectionMatrix();

    this.fog.density = spec.environment.fogDensity;
  }

  private recolorTerrain(world: GeneratedWorld): void {
    if (!this.terrainMesh) return;
    const colorAttr = this.terrainMesh.geometry.getAttribute('color');
    if (!(colorAttr instanceof THREE.BufferAttribute)) return;

    const {
      resolution,
      maxElevationMeters,
      seaLevelNormalized,
      heights,
      slopes,
      moisture,
      flowAccumulation,
      biomes,
    } = world.terrain;
    const colors = colorAttr.array as Float32Array;
    const count = resolution * resolution;

    for (let idx = 0; idx < count; idx++) {
      const [r, g, b] = computeVertexColor(
        this.viewMode,
        heights[idx] ?? 0,
        seaLevelNormalized,
        maxElevationMeters,
        slopes[idx] ?? 0,
        moisture[idx] ?? 0.5,
        flowAccumulation[idx] ?? 0,
        biomes[idx] ?? 3,
      );
      colors[idx * 3] = r;
      colors[idx * 3 + 1] = g;
      colors[idx * 3 + 2] = b;
    }

    colorAttr.needsUpdate = true;
  }

  private rebuildTerrain(world: GeneratedWorld): void {
    if (this.terrainMesh) {
      this.scene.remove(this.terrainMesh);
      this.terrainMesh.geometry.dispose();
      this.terrainMesh.material.dispose();
      this.terrainMesh = null;
    }

    const {
      resolution,
      sizeMeters,
      maxElevationMeters,
      seaLevelNormalized,
      heights,
      slopes,
      moisture,
      flowAccumulation,
      biomes,
    } = world.terrain;
    const vertexCount = resolution * resolution;
    const positions = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 3);
    const halfSize = sizeMeters * 0.5;
    const step = sizeMeters / (resolution - 1);

    for (let iz = 0; iz < resolution; iz++) {
      const z = -halfSize + iz * step;
      for (let ix = 0; ix < resolution; ix++) {
        const x = -halfSize + ix * step;
        const idx = iz * resolution + ix;
        const h = heights[idx] ?? 0;

        positions[idx * 3] = x;
        positions[idx * 3 + 1] = h * maxElevationMeters;
        positions[idx * 3 + 2] = z;

        const [r, g, b] = computeVertexColor(
          this.viewMode,
          h,
          seaLevelNormalized,
          maxElevationMeters,
          slopes[idx] ?? 0,
          moisture[idx] ?? 0.5,
          flowAccumulation[idx] ?? 0,
          biomes[idx] ?? 3,
        );
        colors[idx * 3] = r;
        colors[idx * 3 + 1] = g;
        colors[idx * 3 + 2] = b;
      }
    }

    const quadCount = (resolution - 1) * (resolution - 1);
    const indices = new Uint32Array(quadCount * 6);
    let ptr = 0;
    for (let iz = 0; iz < resolution - 1; iz++) {
      for (let ix = 0; ix < resolution - 1; ix++) {
        const a = iz * resolution + ix;
        const b = a + 1;
        const c = a + resolution;
        const d = c + 1;
        indices[ptr++] = a;
        indices[ptr++] = c;
        indices[ptr++] = b;
        indices[ptr++] = b;
        indices[ptr++] = c;
        indices[ptr++] = d;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeVertexNormals();

    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.02,
      wireframe: this.wireframe,
      flatShading: false,
    });

    this.terrainMesh = new THREE.Mesh(geometry, material);
    this.terrainMesh.receiveShadow = true;
    this.terrainMesh.castShadow = true;
    this.scene.add(this.terrainMesh);
  }

  private rebuildWater(spec: WorldSpec): void {
    if (this.waterMesh) {
      this.scene.remove(this.waterMesh);
      this.waterMesh.geometry.dispose();
      this.waterMesh.material.dispose();
      this.waterMesh = null;
    }

    const size = spec.dimensions.sizeMeters;
    const seaY = spec.dimensions.seaLevelNormalized * spec.dimensions.maxElevationMeters;
    const geometry = new THREE.PlaneGeometry(size, size, 1, 1);
    geometry.rotateX(-Math.PI / 2);

    const material = new THREE.MeshStandardMaterial({
      color: new THREE.Color(spec.environment.waterTintHex),
      roughness: 0.22,
      metalness: 0.15,
      transparent: true,
      opacity: 0.78,
    });

    this.waterMesh = new THREE.Mesh(geometry, material);
    this.waterMesh.position.y = seaY;
    this.waterMesh.receiveShadow = true;
    this.scene.add(this.waterMesh);
  }

  private rebuildLakes(spec: WorldSpec, world: GeneratedWorld): void {
    if (this.lakeMesh) {
      this.scene.remove(this.lakeMesh);
      this.lakeMesh.geometry.dispose();
      this.lakeMesh.material.dispose();
      this.lakeMesh = null;
    }

    const { resolution, sizeMeters, maxElevationMeters, seaLevelNormalized, heights, waterLevel, waterDepth } =
      world.terrain;
    const halfSize = sizeMeters * 0.5;
    const step = sizeMeters / (resolution - 1);
    const positions: number[] = [];

    const isLakeCell = (idx: number) =>
      (heights[idx] ?? 0) >= seaLevelNormalized && (waterDepth[idx] ?? 0) > 0.005;

    for (let iz = 0; iz < resolution - 1; iz++) {
      for (let ix = 0; ix < resolution - 1; ix++) {
        const a = iz * resolution + ix;
        const b = a + 1;
        const c = a + resolution;
        const d = c + 1;

        let surfaceNorm = -1;
        if (isLakeCell(a)) surfaceNorm = Math.max(surfaceNorm, waterLevel[a] ?? 0);
        if (isLakeCell(b)) surfaceNorm = Math.max(surfaceNorm, waterLevel[b] ?? 0);
        if (isLakeCell(c)) surfaceNorm = Math.max(surfaceNorm, waterLevel[c] ?? 0);
        if (isLakeCell(d)) surfaceNorm = Math.max(surfaceNorm, waterLevel[d] ?? 0);
        if (surfaceNorm < 0) continue;

        const y = surfaceNorm * maxElevationMeters;
        const x0 = -halfSize + ix * step;
        const x1 = x0 + step;
        const z0 = -halfSize + iz * step;
        const z1 = z0 + step;

        positions.push(x0, y, z0, x0, y, z1, x1, y, z0, x1, y, z0, x0, y, z1, x1, y, z1);
      }
    }

    if (positions.length === 0) return;

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.computeVertexNormals();

    const lakeColor = new THREE.Color(spec.environment.waterTintHex).offsetHSL(0.02, 0.08, 0.06);
    const material = new THREE.MeshStandardMaterial({
      color: lakeColor,
      roughness: 0.16,
      metalness: 0.2,
      transparent: true,
      opacity: 0.84,
      side: THREE.DoubleSide,
    });

    this.lakeMesh = new THREE.Mesh(geometry, material);
    this.lakeMesh.receiveShadow = true;
    this.scene.add(this.lakeMesh);
  }

  private clearGroup(group: THREE.Group): void {
    while (group.children.length > 0) {
      const child = group.children[0]!;
      group.remove(child);
      if ('geometry' in child && child.geometry instanceof THREE.BufferGeometry) {
        child.geometry.dispose();
      }
      if ('material' in child) {
        const mat = child.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat instanceof THREE.Material) mat.dispose();
      }
    }
  }

  private rebuildOverlays(spec: WorldSpec, world: GeneratedWorld, selected: SelectedEntity): void {
    this.clearGroup(this.overlayGroup);
    this.overlayGroup.visible = this.showOverlays;

    const size = spec.dimensions.sizeMeters;
    const maxElev = spec.dimensions.maxElevationMeters;
    const seaY = spec.dimensions.seaLevelNormalized * maxElev;

    for (const region of spec.regions) {
      const isSelected = selected.kind === 'region' && selected.id === region.id;
      const pts: THREE.Vector3[] = [];
      const lift = isSelected ? 6 : 3.5;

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
  }

  private rebuildMarkers(spec: WorldSpec, world: GeneratedWorld, selected: SelectedEntity): void {
    this.clearGroup(this.markerGroup);
    const size = spec.dimensions.sizeMeters;
    const maxElev = spec.dimensions.maxElevationMeters;
    const seaY = spec.dimensions.seaLevelNormalized * maxElev;

    for (const settlement of spec.settlements) {
      const isSelected = selected.kind === 'settlement' && selected.id === settlement.id;
      const nx = settlement.position.x;
      const nz = settlement.position.z;
      const y = Math.max(seaY, sampleTerrainHeightNormalized(world, nx, nz) * maxElev);
      const height = settlement.tier === 'capital' ? 28 : settlement.tier === 'town' ? 20 : 14;
      const radius = settlement.tier === 'capital' ? 11 : 7;

      const geo = new THREE.CylinderGeometry(radius * 0.55, radius, height, 6);
      const mat = new THREE.MeshStandardMaterial({
        color: isSelected ? '#f59e0b' : settlement.fortified ? '#e4e4e7' : '#d6b48a',
        roughness: 0.55,
        metalness: 0.15,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set((nx - 0.5) * size, y + height * 0.5, (nz - 0.5) * size);
      mesh.castShadow = true;
      this.markerGroup.add(mesh);
    }
  }

  private pickTerrainHit(clientX: number, clientY: number): THREE.Intersection | null {
    if (!this.terrainMesh) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObject(this.terrainMesh, false);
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
  }

  private readonly animate = (): void => {
    if (this.disposed) return;
    this.animFrameId = requestAnimationFrame(this.animate);
    this.controls.update();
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

    if (this.terrainMesh) {
      this.terrainMesh.geometry.dispose();
      this.terrainMesh.material.dispose();
    }
    if (this.waterMesh) {
      this.waterMesh.geometry.dispose();
      this.waterMesh.material.dispose();
    }
    if (this.lakeMesh) {
      this.lakeMesh.geometry.dispose();
      this.lakeMesh.material.dispose();
    }
    this.clearGroup(this.overlayGroup);
    this.clearGroup(this.markerGroup);
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
