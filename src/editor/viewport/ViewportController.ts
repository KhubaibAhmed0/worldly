import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  getBiomeByIndex,
  type GeneratedWorld,
  type RegionSpec,
  type SelectedEntity,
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
  private currentSpec: WorldSpec | null = null;
  private currentWorld: GeneratedWorld | null = null;
  private wireframe = false;
  private showOverlays = true;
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

  private rebuildTerrain(world: GeneratedWorld): void {
    if (this.terrainMesh) {
      this.scene.remove(this.terrainMesh);
      this.terrainMesh.geometry.dispose();
      this.terrainMesh.material.dispose();
      this.terrainMesh = null;
    }

    const { resolution, sizeMeters, maxElevationMeters, heights, slopes, biomes } = world.terrain;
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
        const slope = slopes[idx] ?? 0;
        const biome = getBiomeByIndex(biomes[idx] ?? 3);

        positions[idx * 3] = x;
        positions[idx * 3 + 1] = h * maxElevationMeters;
        positions[idx * 3 + 2] = z;

        const rockBlend = Math.max(0, Math.min(1, (slope - 0.55) * 1.4));
        const shade = 0.88 + h * 0.2;
        const r = (biome.rgb[0] * (1 - rockBlend) + 0.41 * rockBlend) * shade;
        const g = (biome.rgb[1] * (1 - rockBlend) + 0.40 * rockBlend) * shade;
        const b = (biome.rgb[2] * (1 - rockBlend) + 0.39 * rockBlend) * shade;

        colors[idx * 3] = Math.min(1, r);
        colors[idx * 3 + 1] = Math.min(1, g);
        colors[idx * 3 + 2] = Math.min(1, b);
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
    const nx = Math.max(0, Math.min(1, hit.point.x / size + 0.5));
    const nz = Math.max(0, Math.min(1, hit.point.z / size + 0.5));
    const res = this.currentWorld.terrain.resolution;
    const ix = Math.round(nx * (res - 1));
    const iz = Math.round(nz * (res - 1));
    const idx = iz * res + ix;
    const slope = this.currentWorld.terrain.slopes[idx] ?? 0;
    const biome = getBiomeByIndex(this.currentWorld.terrain.biomes[idx] ?? 3);

    this.callbacks.onHoverSample({
      nx,
      nz,
      worldX: hit.point.x,
      worldZ: hit.point.z,
      elevationMeters: hit.point.y,
      slopeDeg: Math.atan(slope) * (180 / Math.PI),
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
    this.clearGroup(this.overlayGroup);
    this.clearGroup(this.markerGroup);
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
