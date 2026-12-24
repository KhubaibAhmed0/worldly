import * as THREE from 'three';
import type { GeneratedRiver, GeneratedWorld } from '../../core';
import { isWaterfallVisible, sampleRiverFlow, type RiverFlowSample, type RiverPool } from '../../generation';
import { sampleTerrainHeightNormalized } from './terrainHeight';

/** Height of the river surface above the generated river line. */
const RIVER_SURFACE_OFFSET = 0.78;
/** River sections drawn past the shoreline, fading out, so a river melts into its lake. */
const MOUTH_SECTIONS = 4;

export interface RiverSection extends RiverFlowSample {
  /** 0 where the river is fully visible, 1 where it has dissolved into open water. */
  fade: number;
}

export interface RiverSurfaces {
  /** Visible stretches of channel: not the parts that fall as waterfalls or run through a lake. */
  reaches: RiverSection[][];
  pools: RiverPool[];
}

export function findRiverSurfaces(river: GeneratedRiver, world: GeneratedWorld): RiverSurfaces {
  const { resolution: r, sizeMeters, waterDepth, waterLevel, maxElevationMeters: maxElev } = world.terrain;
  const falls = world.waterfalls.filter((fall) => fall.riverId === river.id);
  const { samples, pools: rawPools } = sampleRiverFlow(river, world);
  const pools = rawPools.map((pool) => ({ ...pool, y: pool.y + RIVER_SURFACE_OFFSET }));
  const cellAt = (x: number, z: number) => {
    const ix = Math.max(0, Math.min(r - 1, Math.round((x / sizeMeters + 0.5) * (r - 1))));
    const iz = Math.max(0, Math.min(r - 1, Math.round((z / sizeMeters + 0.5) * (r - 1))));
    return iz * r + ix;
  };
  const isFalling = (i: number) =>
    falls.some((f) => samples[i]!.y < (f.topYNorm - 0.004) * maxElev && samples[i]!.y > (f.bottomYNorm + 0.004) * maxElev);
  const isOpenWater = (i: number) => {
    const s = samples[i]!;
    return s.inPool || (waterDepth[cellAt(s.x, s.z)] ?? 0) > 0.003;
  };

  const section = (i: number, fade: number): RiverSection => {
    const s = samples[i]!;
    const y = s.y + RIVER_SURFACE_OFFSET;
    if (fade === 0) return { ...s, y, fade };
    // Mouth sections lie on the open water instead of following the river line down to its bed
    return { ...s, y: Math.max(y, waterLevel[cellAt(s.x, s.z)]! * maxElev + 0.06), fade };
  };

  /** Extra sections past one end of a channel, dissolving into whatever comes next. */
  const blendOut = (edge: number, step: 1 | -1): RiverSection[] => {
    const next = samples[edge + step];
    if (!next) return [];
    if (isFalling(edge + step)) {
      return [1, 2].filter((k) => samples[edge + k * step]).map((k) => ({ ...section(edge + k * step, 0), fade: k / 2 }));
    }
    const sections: RiverSection[] = [];
    if (next.inPool) {
      // Straight ahead: the winding path inside the pool would twist the ribbon
      const last = section(edge, 0);
      const distanceTo = (p: RiverPool) => Math.hypot(p.center.x - next.x, p.center.z - next.z) - p.radius;
      const pool = pools.reduce((a, b) => (distanceTo(b) < distanceTo(a) ? b : a));
      for (let k = 1; k <= MOUTH_SECTIONS; k++) {
        const ahead = k * step * 3;
        sections.push({
          ...last,
          x: last.x + last.dirX * ahead,
          z: last.z + last.dirZ * ahead,
          y: pool.y + 0.06,
          travelSeconds: last.travelSeconds + ahead / last.speed,
          fade: k / MOUTH_SECTIONS,
        });
      }
      return sections;
    }
    for (let k = 1; k <= MOUTH_SECTIONS; k++) {
      const i = edge + k * step;
      if (!samples[i] || samples[i]!.inPool || !isOpenWater(i)) break;
      sections.push(section(i, k / MOUTH_SECTIONS));
    }
    return sections;
  };

  const reaches: RiverSection[][] = [];
  for (let i = 0; i < samples.length; i++) {
    if (isFalling(i) || isOpenWater(i)) continue;
    const start = i;
    while (i + 1 < samples.length && !isFalling(i + 1) && !isOpenWater(i + 1)) i++;
    const reach = blendOut(start, -1).reverse();
    for (let k = start; k <= i; k++) reach.push(section(k, 0));
    reach.push(...blendOut(i, 1));
    if (start === 0) {
      // A spring starts narrow
      for (let k = 0; k < Math.min(4, reach.length); k++) reach[k]!.halfWidth *= (k + 0.2) / 4;
    }
    if (reach.length >= 2) reaches.push(reach);
  }
  return { reaches, pools };
}

/** Marks terrain grid points covered by rivers and pools, which the lake data does not include. */
export function markRiverCells(world: GeneratedWorld): Uint8Array {
  const { resolution: r, sizeMeters } = world.terrain;
  const covered = new Uint8Array(r * r);
  const cell = sizeMeters / (r - 1);
  const toGrid = (v: number) => (v / sizeMeters + 0.5) * (r - 1);
  const mark = (x: number, z: number, radius: number) => {
    const reach = radius / cell + 0.7;
    const cx = toGrid(x);
    const cz = toGrid(z);
    for (let iz = Math.max(0, Math.ceil(cz - reach)); iz <= Math.min(r - 1, cz + reach); iz++) {
      for (let ix = Math.max(0, Math.ceil(cx - reach)); ix <= Math.min(r - 1, cx + reach); ix++) {
        if ((ix - cx) ** 2 + (iz - cz) ** 2 <= reach * reach) covered[iz * r + ix] = 1;
      }
    }
  };
  for (const river of world.rivers) {
    const { reaches, pools } = findRiverSurfaces(river, world);
    for (const reach of reaches) for (const s of reach) mark(s.x, s.z, s.halfWidth);
    for (const pool of pools) for (const disc of pool.discs) mark(disc.x, disc.z, disc.radius);
  }
  return covered;
}

/**
 * River ribbon with a five-point cross-section. The V coordinate is travel time in seconds, so a
 * pattern scrolled at constant rate moves at the river's true speed and stretches in fast water.
 */
export function buildRiverGeometry(reach: readonly RiverSection[]): THREE.BufferGeometry {
  const across = [-1, -0.52, 0, 0.52, 1] as const;
  const bedDepth = [0.015, 0.28, 0.55, 0.28, 0.015] as const;
  const columns = across.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const depths: number[] = [];
  const turbulence: number[] = [];
  const fades: number[] = [];
  const indices: number[] = [];

  reach.forEach((s, row) => {
    across.forEach((side, column) => {
      positions.push(s.x - s.dirZ * s.halfWidth * side, s.y, s.z + s.dirX * s.halfWidth * side);
      uvs.push(side * 0.5 + 0.5, s.travelSeconds);
      depths.push(bedDepth[column]!);
      turbulence.push(s.turbulence);
      fades.push(s.fade);
      if (row < reach.length - 1 && column < columns - 1) {
        const a = row * columns + column;
        indices.push(a, a + 1, a + columns, a + 1, a + columns + 1, a + columns);
      }
    });
  });

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('aDepth', new THREE.Float32BufferAttribute(depths, 1));
  geometry.setAttribute('aFlowRate', new THREE.Float32BufferAttribute(turbulence, 1));
  geometry.setAttribute('aFade', new THREE.Float32BufferAttribute(fades, 1));
  geometry.setIndex(indices);
  return geometry;
}

/** Grid spacing of pool surfaces, in metres. */
const POOL_CELL = 2.5;

/** Flat surface covering a pool, including any gaps its winding path left in the middle. */
export function buildPoolGeometry(pool: RiverPool, world: GeneratedWorld): THREE.BufferGeometry {
  const side = Math.ceil((pool.radius * 2) / POOL_CELL) + 3;
  const originX = pool.center.x - (side * POOL_CELL) / 2;
  const originZ = pool.center.z - (side * POOL_CELL) / 2;
  const wet = new Uint8Array(side * side);
  for (const disc of pool.discs) {
    const reach = disc.radius + POOL_CELL * 0.5;
    const cells = (v: number, origin: number) => Math.max(1, Math.min(side - 2, Math.floor((v - origin) / POOL_CELL)));
    for (let iz = cells(disc.z - reach, originZ); iz <= cells(disc.z + reach, originZ); iz++) {
      for (let ix = cells(disc.x - reach, originX); ix <= cells(disc.x + reach, originX); ix++) {
        const dx = originX + (ix + 0.5) * POOL_CELL - disc.x;
        const dz = originZ + (iz + 0.5) * POOL_CELL - disc.z;
        if (dx * dx + dz * dz <= reach * reach) wet[iz * side + ix] = 1;
      }
    }
  }
  // Everything not reachable from the border is inside the pool
  const outside = new Uint8Array(side * side);
  const stack = [0];
  outside[0] = 1;
  while (stack.length > 0) {
    const cell = stack.pop()!;
    const ix = cell % side;
    for (const next of [ix > 0 ? cell - 1 : -1, ix < side - 1 ? cell + 1 : -1, cell - side, cell + side]) {
      if (next < 0 || next >= outside.length || outside[next] || wet[next]) continue;
      outside[next] = 1;
      stack.push(next);
    }
  }

  const { sizeMeters, maxElevationMeters } = world.terrain;
  const positions: number[] = [];
  const depths: number[] = [];
  const corners = [0, 0, 0, 1, 1, 0, 1, 0, 0, 1, 1, 1] as const;
  for (let cell = 0; cell < outside.length; cell++) {
    if (outside[cell]) continue;
    for (let c = 0; c < corners.length; c += 2) {
      const x = originX + ((cell % side) + corners[c]!) * POOL_CELL;
      const z = originZ + (Math.floor(cell / side) + corners[c + 1]!) * POOL_CELL;
      const ground = sampleTerrainHeightNormalized(world, x / sizeMeters + 0.5, z / sizeMeters + 0.5) * maxElevationMeters;
      positions.push(x, pool.y, z);
      depths.push(Math.max(0, (pool.y - ground) / 14));
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('aDepth', new THREE.Float32BufferAttribute(depths, 1));
  return geometry;
}

/** Flat surface over every inland lake, reaching one cell under the banks so terrain cuts the shoreline. */
export function buildLakeGeometry(world: GeneratedWorld): THREE.BufferGeometry | null {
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

  if (positions.length === 0) return null;

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('aDepth', new THREE.Float32BufferAttribute(depths, 1));
  geometry.setAttribute('aFlowRate', new THREE.Float32BufferAttribute(flowRates, 1));
  geometry.computeVertexNormals();
  return geometry;
}

export function buildOceanGeometry(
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

const GRAVITY = 9.8;
/** Speed at which water goes over the lip, in metres per second. */
const CREST_SPEED = 2.2;

/** Seconds water needs to fall a distance; patterns placed by this speed up as real water does. */
export const fallSeconds = (meters: number) =>
  (Math.sqrt(CREST_SPEED * CREST_SPEED + 2 * GRAVITY * Math.max(0, meters)) - CREST_SPEED) / GRAVITY;

export interface WaterfallGeometries {
  curtains: THREE.BufferGeometry[];
  splashes: THREE.BufferGeometry[];
  mist: THREE.BufferGeometry | null;
}

export function buildWaterfallGeometries(world: GeneratedWorld, particlesPerFall: number): WaterfallGeometries {
  const { resolution, waterLevel, sizeMeters: size, maxElevationMeters: maxElev } = world.terrain;
  const curtains: THREE.BufferGeometry[] = [];
  const splashes: THREE.BufferGeometry[] = [];
  const mistPositions: number[] = [];
  const mistVelocities: number[] = [];
  const mistParams: number[] = [];

  let rng = 133791;
  const nextRand = () => {
    rng = (Math.imul(rng ^ (rng >>> 15), 2246822519) + 3266489917) | 0;
    return (rng >>> 0) / 4294967296;
  };

  for (const wf of world.waterfalls) {
    if (!isWaterfallVisible(wf, world)) continue;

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
    const flow: number[] = [];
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
        flow.push(across * halfW, fallSeconds(topY - cy));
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
    curtainGeo.setAttribute('aFall', new THREE.Float32BufferAttribute(flow, 2));
    curtainGeo.setIndex(indices);
    curtainGeo.computeVertexNormals();

    const splashRadius = Math.max(wf.widthMeters * 1.68, 10.5);
    const splash = new THREE.PlaneGeometry(splashRadius * 2, splashRadius * 2);
    splash.rotateX(-Math.PI / 2);
    splash.translate(botX + fwdX * 1.4, botY + 0.22, botZ + fwdZ * 1.4);
    curtains.push(curtainGeo);
    splashes.push(splash);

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

  if (mistPositions.length === 0) return { curtains, splashes, mist: null };
  const mist = new THREE.BufferGeometry();
  mist.setAttribute('position', new THREE.Float32BufferAttribute(mistPositions, 3));
  mist.setAttribute('aVelocity', new THREE.Float32BufferAttribute(mistVelocities, 3));
  mist.setAttribute('aParams', new THREE.Float32BufferAttribute(mistParams, 3));
  return { curtains, splashes, mist };
}
