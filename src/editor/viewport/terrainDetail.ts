import * as THREE from 'three';
import type { GeneratedWorld, QualityProfile } from '../../core';
import type { TerrainShaderUniforms } from './terrainShader';

interface ReliefQuality {
  /** Displacement fades out completely at this distance from the camera. */
  radiusMeters: number;
  spacingMeters: number;
  maxChunks: number;
}

export const RELIEF_QUALITY: Record<QualityProfile, ReliefQuality> = {
  performance: { radiusMeters: 0, spacingMeters: 0, maxChunks: 0 },
  balanced: { radiusMeters: 260, spacingMeters: 1.7, maxChunks: 10 },
  quality: { radiusMeters: 420, spacingMeters: 1.25, maxChunks: 20 },
};

/** Keeps vertex indices within 16 bits. */
const MAX_QUADS_PER_SIDE = 128;
const ROCK_TEXTURE_TILE_METERS = 33;
const ROCK_TEXTURE_SIZE = 512;
/** Slope (1 - normal.y) below which the shader never displaces. */
const MIN_ROCK_SLOPE = 0.16;

export interface BaseChunk {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
}

interface DetailChunk {
  base: BaseChunk['mesh'];
  bounds: THREE.Box3;
  mask: Float32Array;
  detail: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null;
  distance: number;
}

/**
 * Marks where rock may be displaced: 1 on open ground, 0 along roads, rivers, buildings, water
 * and the world edge, whose meshes sit directly on the undisplaced terrain.
 */
export function buildDisplacementMask(world: GeneratedWorld): Float32Array {
  const { resolution: res, sizeMeters, waterDepth } = world.terrain;
  const cell = sizeMeters / (res - 1);
  const mask = new Float32Array(res * res).fill(1);

  const clear = (nx: number, nz: number, radiusMeters: number) => {
    const cx = nx * (res - 1);
    const cz = nz * (res - 1);
    const inner = radiusMeters / cell + 1;
    const outer = inner + Math.max(1, 6 / cell);
    for (let z = Math.max(0, Math.floor(cz - outer)); z <= Math.min(res - 1, Math.ceil(cz + outer)); z++) {
      for (let x = Math.max(0, Math.floor(cx - outer)); x <= Math.min(res - 1, Math.ceil(cx + outer)); x++) {
        const keep = Math.min(1, Math.max(0, (Math.hypot(x - cx, z - cz) - inner) / (outer - inner)));
        const i = z * res + x;
        if (keep < mask[i]!) mask[i] = keep;
      }
    }
  };
  for (const path of [...world.roads, ...world.rivers]) {
    for (const p of path.points) clear(p.nx, p.nz, p.widthMeters * 0.5);
  }
  for (const settlement of world.settlements) {
    for (const b of settlement.buildings) clear(b.nx, b.nz, Math.max(b.scaleX, b.scaleZ) * 0.75);
  }

  for (let z = 0; z < res; z++) {
    for (let x = 0; x < res; x++) {
      const i = z * res + x;
      if (x === 0 || z === 0 || x === res - 1 || z === res - 1) {
        mask[i] = 0;
        continue;
      }
      if (waterDepth[i]! <= 0) continue;
      mask[i] = mask[i - 1] = mask[i + 1] = mask[i - res] = mask[i + res] = 0;
    }
  }
  return mask;
}

/**
 * Splits every quad of a terrain chunk into n×n smaller ones. New vertices stay on the original
 * triangles, so the surface is unchanged until the shader displaces it.
 */
export function subdivideChunk(
  base: THREE.BufferGeometry,
  mask: Float32Array,
  quads: number,
  n: number,
): THREE.BufferGeometry {
  const side = quads + 1;
  const fine = quads * n;
  const fineSide = fine + 1;
  const gridCount = fineSide * fineSide;
  const count = gridCount + fineSide * 4;
  const names = ['position', 'normal', 'aTerrainData', 'aTerrainMeta'] as const;
  const geometry = new THREE.BufferGeometry();

  const interpolate = (source: ArrayLike<number>, size: number): Float32Array => {
    const out = new Float32Array(count * size);
    for (let z = 0; z < fineSide; z++) {
      const qz = Math.min(quads - 1, Math.floor(z / n));
      const v = z / n - qz;
      for (let x = 0; x < fineSide; x++) {
        const qx = Math.min(quads - 1, Math.floor(x / n));
        const u = x / n - qx;
        const a = qz * side + qx;
        const upper = u + v <= 1;
        // Same diagonal split as the base mesh: triangles (a, c, b) and (b, c, d)
        const wa = upper ? 1 - u - v : 0;
        const wb = upper ? u : 1 - v;
        const wc = upper ? v : 1 - u;
        const wd = upper ? 0 : u + v - 1;
        const target = (z * fineSide + x) * size;
        for (let k = 0; k < size; k++) {
          out[target + k] =
            source[a * size + k]! * wa +
            source[(a + 1) * size + k]! * wb +
            source[(a + side) * size + k]! * wc +
            source[(a + side + 1) * size + k]! * wd;
        }
      }
    }
    return out;
  };

  // Short skirts hide hairline gaps where a detailed chunk meets a coarse one
  const edges: number[][] = [[], [], [], []];
  for (let i = 0; i < fineSide; i++) {
    edges[0]!.push(i);
    edges[1]!.push(fine * fineSide + i);
    edges[2]!.push(i * fineSide);
    edges[3]!.push(i * fineSide + fine);
  }
  const copySkirts = (data: Float32Array, size: number) => {
    edges.forEach((edge, e) =>
      edge.forEach((source, i) => {
        data.copyWithin((gridCount + e * fineSide + i) * size, source * size, (source + 1) * size);
      }),
    );
  };

  for (const name of names) {
    const attribute = base.getAttribute(name) as THREE.BufferAttribute;
    const data = interpolate(attribute.array, attribute.itemSize);
    copySkirts(data, attribute.itemSize);
    if (name === 'position') {
      for (let i = gridCount; i < count; i++) data[i * 3 + 1]! -= 2;
    }
    geometry.setAttribute(name, new THREE.BufferAttribute(data, attribute.itemSize));
  }
  // Skirt vertices keep a zero mask, so they stay put below the surface
  geometry.setAttribute('aDisplace', new THREE.BufferAttribute(interpolate(mask, 1), 1));

  const indices = new Uint16Array((fine * fine + fine * 4) * 6);
  let k = 0;
  for (let z = 0; z < fine; z++) {
    for (let x = 0; x < fine; x++) {
      const a = z * fineSide + x;
      indices.set([a, a + fineSide, a + 1, a + 1, a + fineSide, a + fineSide + 1], k);
      k += 6;
    }
  }
  edges.forEach((edge, e) => {
    const outward = e === 0 || e === 3;
    for (let i = 0; i < fine; i++) {
      const t0 = edge[i]!;
      const t1 = edge[i + 1]!;
      const s0 = gridCount + e * fineSide + i;
      indices.set(outward ? [t0, t1, s0, t1, s0 + 1, s0] : [t0, s0, t1, t1, s0, s0 + 1], k);
      k += 6;
    }
  });
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));

  geometry.computeBoundingSphere();
  geometry.boundingSphere!.radius += 6;
  return geometry;
}

/**
 * Swaps rocky terrain chunks near the camera for finely tessellated versions that the terrain
 * shader displaces. Displacement always fades to zero before the first chunk that lacks detail,
 * so chunks appear without popping and never crack against their neighbors.
 */
export class TerrainDetailManager {
  public readonly group = new THREE.Group();
  private chunks: DetailChunk[] = [];
  private quads = 1;
  private step = 1;
  private quality = RELIEF_QUALITY.balanced;
  private radius = 0;

  constructor(
    private readonly material: THREE.MeshStandardMaterial,
    private readonly uniforms: TerrainShaderUniforms,
  ) {}

  public setQualityProfile(profile: QualityProfile): void {
    this.quality = RELIEF_QUALITY[profile];
    this.releaseDetail();
  }

  public setWorld(world: GeneratedWorld, baseChunks: readonly BaseChunk[], quads: number): void {
    this.releaseDetail();
    const { resolution, sizeMeters } = world.terrain;
    this.quads = quads;
    this.step = sizeMeters / (resolution - 1);
    const divisions = (resolution - 1) / quads;
    const side = quads + 1;
    const worldMask = buildDisplacementMask(world);

    this.chunks = [];
    baseChunks.forEach(({ mesh }, index) => {
      const x0 = (index % divisions) * quads;
      const z0 = Math.floor(index / divisions) * quads;
      const normals = mesh.geometry.getAttribute('normal');
      const mask = new Float32Array(side * side);
      let rocky = false;
      for (let z = 0; z < side; z++) {
        for (let x = 0; x < side; x++) {
          const i = z * side + x;
          mask[i] = worldMask[(z0 + z) * resolution + x0 + x]!;
          rocky ||= mask[i]! > 0 && 1 - normals.getY(i) > MIN_ROCK_SLOPE;
        }
      }
      if (!rocky) return;
      const bounds = mesh.geometry.boundingBox!.clone();
      this.chunks.push({ base: mesh, bounds, mask, detail: null, distance: 0 });
    });
  }

  /** Call once per frame; builds at most one chunk per call to avoid hitches. */
  public update(cameraPosition: THREE.Vector3): void {
    const { radiusMeters, maxChunks, spacingMeters } = this.quality;
    if (radiusMeters <= 0 || this.chunks.length === 0) {
      this.uniforms.uReliefRadius.value = 0;
      return;
    }
    for (const chunk of this.chunks) chunk.distance = chunk.bounds.distanceToPoint(cameraPosition);
    this.chunks.sort((a, b) => a.distance - b.distance);

    const maxSplit = Math.floor(MAX_QUADS_PER_SIDE / this.quads);
    const split = Math.max(1, Math.min(maxSplit, Math.round(this.step / spacingMeters)));
    let limit = radiusMeters;
    let built = false;
    this.chunks.forEach((chunk, i) => {
      const wanted = i < maxChunks && chunk.distance < radiusMeters;
      if (wanted && !chunk.detail && !built) {
        built = true;
        const geometry = subdivideChunk(chunk.base.geometry, chunk.mask, this.quads, split);
        chunk.detail = new THREE.Mesh(geometry, this.material);
        chunk.detail.castShadow = true;
        chunk.detail.receiveShadow = true;
        this.group.add(chunk.detail);
      } else if (chunk.detail && (i >= maxChunks * 2 || chunk.distance > radiusMeters * 1.6)) {
        this.release(chunk);
      }
      const active = wanted && chunk.detail !== null;
      if (!active) limit = Math.min(limit, chunk.distance);
      if (chunk.detail) chunk.detail.visible = active;
      // Hidden base chunks still answer pointer picking, which ignores visibility
      chunk.base.visible = !active;
    });

    // Shrink at once to stay crack-free, grow gradually so relief rises smoothly
    this.radius = limit < this.radius ? limit : this.radius + (limit - this.radius) * 0.12;
    this.uniforms.uReliefRadius.value = this.radius;
    this.uniforms.uReliefCenter.value.copy(cameraPosition);
    const texelMeters = ROCK_TEXTURE_TILE_METERS / ROCK_TEXTURE_SIZE;
    this.uniforms.uReliefLod.value = Math.max(0, Math.log2(this.step / split / texelMeters));
  }

  public dispose(): void {
    this.releaseDetail();
    this.chunks = [];
  }

  private release(chunk: DetailChunk): void {
    if (!chunk.detail) return;
    this.group.remove(chunk.detail);
    chunk.detail.geometry.dispose();
    chunk.detail = null;
    chunk.base.visible = true;
  }

  private releaseDetail(): void {
    this.chunks.forEach((chunk) => this.release(chunk));
    this.radius = 0;
    this.uniforms.uReliefRadius.value = 0;
  }
}
