import type { GeneratedRiver, GeneratedWaterfall, GeneratedWorld } from '../core';

/** Fastest current the field stores, in metres per second. */
export const MAX_FLOW_SPEED = 4;

/** Surface currents of all water in a world, on a square grid covering the terrain. */
export interface FlowField {
  resolution: number;
  /** Current along world X and Z in metres per second. */
  velocityX: Float32Array;
  velocityZ: Float32Array;
  /** How broken up the surface is, from 0 (smooth) to 1 (white water). */
  turbulence: Float32Array;
}

/** One river cross-section with everything needed to describe the current around it. */
export interface RiverFlowSample {
  x: number;
  /** Height of the river line in metres. */
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
  halfWidth: number;
  speed: number;
  /** Signed bend in 1/metres; positive bends toward (-dirZ, dirX). */
  curvature: number;
  turbulence: number;
  /** Seconds the water needs to get here from the source. */
  travelSeconds: number;
  /** Part of a pool rather than of a channel. */
  inPool: boolean;
}

/** Flat ground can make a river path wind over itself until it finds a way out; that is a pool. */
export interface RiverPool {
  y: number;
  center: { x: number; z: number };
  radius: number;
  /** Overlapping discs that together cover the pool. */
  discs: Array<{ x: number; z: number; radius: number }>;
}

export interface RiverCourse {
  samples: RiverFlowSample[];
  pools: RiverPool[];
}

const LAKE_DRIFT_SPEED = 0.24;
/** How far a river's current reaches into open water before it has faded, in metres. */
const JET_LENGTH = 85;
const JET_SPREAD = 0.2;
const RAPIDS_DECAY = 32;

const clamp = (v: number, min: number, max: number) => (v < min ? min : v > max ? max : v);
const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Water runs faster on steeper ground, but never stands still inside a channel. */
export const riverSpeed = (slope: number) => clamp(0.9 + 4.8 * Math.sqrt(Math.max(0, slope)), 0.9, 3.6);

/** Some detected drops lie on a lake bed. Only those whose lip is above water are waterfalls to the eye. */
export function isWaterfallVisible(fall: GeneratedWaterfall, world: GeneratedWorld): boolean {
  const { resolution: r, waterDepth, waterLevel, maxElevationMeters } = world.terrain;
  const cell = clamp(Math.round(fall.topNz * (r - 1)), 0, r - 1) * r + clamp(Math.round(fall.topNx * (r - 1)), 0, r - 1);
  const belowSurface = (waterLevel[cell] ?? fall.topYNorm) - fall.topYNorm;
  return (waterDepth[cell] ?? 0) <= 0.004 && belowSurface * maxElevationMeters < 0.5;
}

/** Speed, bend and white water along a river, with stretches that wind over themselves turned into pools. */
export function sampleRiverFlow(river: GeneratedRiver, world: GeneratedWorld): RiverCourse {
  const { sizeMeters, maxElevationMeters } = world.terrain;
  const falls = world.waterfalls.filter((fall) => fall.riverId === river.id && isWaterfallVisible(fall, world));
  const { points } = river;
  const last = points.length - 1;
  const samples: RiverFlowSample[] = [];
  let turbulence = 0;
  let travelSeconds = 0;

  for (let i = 0; i <= last; i++) {
    const p = points[i]!;
    // A wide window averages out steps left by the terrain grid
    const before = points[Math.max(0, i - 4)]!;
    const after = points[Math.min(last, i + 4)]!;
    const dx = (after.nx - before.nx) * sizeMeters;
    const dz = (after.nz - before.nz) * sizeMeters;
    const run = Math.hypot(dx, dz) || 1;
    const slope = ((before.yNorm - after.yNorm) * maxElevationMeters) / run;
    const speed = riverSpeed(slope);

    const prev = samples[i - 1];
    const x = (p.nx - 0.5) * sizeMeters;
    const z = (p.nz - 0.5) * sizeMeters;
    const step = prev ? Math.hypot(x - prev.x, z - prev.z) : 0;
    if (prev) travelSeconds += (step * 2) / (speed + prev.speed);

    const belowFall = falls.some((fall) => Math.hypot(fall.bottomNx - p.nx, fall.bottomNz - p.nz) * sizeMeters < fall.widthMeters);
    turbulence = Math.max(smoothstep(0.14, 0.65, slope) * 0.8, turbulence * Math.exp(-step / RAPIDS_DECAY), belowFall ? 1 : 0);

    samples.push({
      x, y: p.yNorm * maxElevationMeters, z, dirX: dx / run, dirZ: dz / run, halfWidth: p.widthMeters * 0.54, speed, curvature: 0, turbulence, travelSeconds,
      inPool: false,
    });
  }

  for (let i = 0; i <= last; i++) {
    const a = samples[Math.max(0, i - 3)]!;
    const b = samples[Math.min(last, i + 3)]!;
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length > 1) samples[i]!.curvature = clamp((a.dirX * b.dirZ - a.dirZ * b.dirX) / length, -0.08, 0.08);
  }
  return gatherPools(samples);
}

function gatherPools(samples: RiverFlowSample[]): RiverCourse {
  const along = new Float32Array(samples.length);
  for (let i = 1; i < samples.length; i++) {
    along[i] = along[i - 1]! + Math.hypot(samples[i]!.x - samples[i - 1]!.x, samples[i]!.z - samples[i - 1]!.z);
  }
  const course: RiverCourse = { samples: [], pools: [] };
  let poolStart = -1;
  let poolEnd = -1;
  const finishPool = () => {
    if (poolStart < 0) return;
    const discs = samples.slice(poolStart, poolEnd + 1).map(({ x, z, halfWidth }) => ({ x, z, radius: halfWidth }));
    const center = { x: 0, z: 0 };
    for (const disc of discs) {
      center.x += disc.x / discs.length;
      center.z += disc.z / discs.length;
    }
    const radius = Math.max(...discs.map((d) => Math.hypot(d.x - center.x, d.z - center.z) + d.radius));
    // The surface settles at the level where the river leaves
    course.pools.push({ y: samples[poolEnd]!.y, center, radius, discs });
    poolStart = poolEnd = -1;
  };

  for (let i = 0; i < samples.length; i++) {
    const a = samples[i]!;
    let loopEnd = -1;
    for (let j = samples.length - 1; j > i; j--) {
      const b = samples[j]!;
      const widths = a.halfWidth + b.halfWidth;
      if (along[j]! - along[i]! < widths * 3) break;
      if (Math.abs(a.x - b.x) < widths && Math.hypot(a.x - b.x, a.z - b.z) < widths * 0.8) {
        loopEnd = j;
        break;
      }
    }
    if (loopEnd > 0) {
      if (poolStart < 0) poolStart = i;
      poolEnd = Math.max(poolEnd, loopEnd);
      course.samples.push({ ...a, inPool: true });
      i = loopEnd - 1;
    } else {
      const inPool = poolStart >= 0 && along[i]! - along[poolEnd]! < a.halfWidth;
      if (!inPool) finishPool();
      course.samples.push(inPool ? { ...a, inPool } : a);
    }
  }
  finishPool();
  return course;
}

/** Lets currents run on into lakes and the sea: spreading, slowing, and gathering again at an outlet. */
function extendIntoOpenWater(samples: RiverFlowSample[], isOpenWater: (x: number, z: number) => boolean): RiverFlowSample[] {
  const path = samples.map((sample) => ({ ...sample }));
  const end = path[path.length - 1]!;
  for (let d = 10; d <= JET_LENGTH * 2; d += 10) {
    const x = end.x + end.dirX * d;
    const z = end.z + end.dirZ * d;
    if (!isOpenWater(x, z)) break;
    path.push({ ...end, x, z, curvature: 0 });
  }

  const distance = new Float32Array(path.length).fill(Infinity);
  const sweep = (from: number, to: number, dir: 1 | -1) => {
    let sinceChannel = Infinity;
    for (let i = from; i !== to; i += dir) {
      const s = path[i]!;
      const prev = path[i - dir];
      sinceChannel = isOpenWater(s.x, s.z) ? sinceChannel + (prev ? Math.hypot(s.x - prev.x, s.z - prev.z) : 0) : 0;
      distance[i] = Math.min(distance[i]!, sinceChannel);
    }
  };
  sweep(0, path.length, 1);
  sweep(path.length - 1, -1, -1);

  return path.map((s, i) => {
    const d = distance[i]!;
    if (d === 0) return s;
    if (!Number.isFinite(d)) return { ...s, speed: 0, turbulence: 0 };
    const spread = 1 + (d * JET_SPREAD) / s.halfWidth;
    return {
      ...s,
      halfWidth: Math.min(s.halfWidth * spread, 60),
      speed: (s.speed / Math.sqrt(spread)) * Math.exp(-d / JET_LENGTH),
      turbulence: s.turbulence * Math.exp(-d / RAPIDS_DECAY),
      curvature: 0,
    };
  });
}

/**
 * Derives surface currents from the finished world: a slow circulation along the shores of lakes
 * and the sea, river currents that are faster on the outside of bends, their outflow into open
 * water, and the outward push of waterfalls. It only reads the world, so generation is unaffected.
 */
export function buildFlowField(world: GeneratedWorld, resolution = world.terrain.sizeMeters > 1600 ? 1024 : 512): FlowField {
  const count = resolution * resolution;
  const field: FlowField = {
    resolution,
    velocityX: new Float32Array(count),
    velocityZ: new Float32Array(count),
    turbulence: new Float32Array(count),
  };
  const { terrain } = world;
  const size = terrain.sizeMeters;
  const texel = size / resolution;
  const toWorld = (i: number) => (i + 0.5) * texel - size / 2;
  const cellAt = (x: number, z: number) => {
    const r = terrain.resolution;
    const ix = clamp(Math.round((x / size + 0.5) * (r - 1)), 0, r - 1);
    const iz = clamp(Math.round((z / size + 0.5) * (r - 1)), 0, r - 1);
    return iz * r + ix;
  };
  const isOpenWater = (x: number, z: number) => (terrain.waterDepth[cellAt(x, z)] ?? 0) > 0.003;

  addShoreCirculation(field, world);

  /** Calls `visit` for every texel within a radius of a point. */
  const forTexels = (x0: number, z0: number, x1: number, z1: number, radius: number, visit: (index: number, x: number, z: number) => void) => {
    const from = (v: number) => clamp(Math.floor((v - radius + size / 2) / texel), 0, resolution - 1);
    const to = (v: number) => clamp(Math.ceil((v + radius + size / 2) / texel), 0, resolution - 1);
    for (let iz = from(Math.min(z0, z1)); iz <= to(Math.max(z0, z1)); iz++) {
      for (let ix = from(Math.min(x0, x1)); ix <= to(Math.max(x0, x1)); ix++) visit(iz * resolution + ix, toWorld(ix), toWorld(iz));
    }
  };

  // Per texel: distance to the nearest river section in half-widths, then its current and strength
  const nearest = new Float32Array(count).fill(Infinity);
  const current = new Float32Array(world.rivers.length > 0 ? count * 4 : 0);

  for (const river of world.rivers) {
    if (river.points.length < 2) continue;
    const course = sampleRiverFlow(river, world);
    for (const pool of course.pools) {
      // A slow eddy; the river passing through is laid over it below
      forTexels(pool.center.x, pool.center.z, pool.center.x, pool.center.z, pool.radius, (index, x, z) => {
        const dx = x - pool.center.x;
        const dz = z - pool.center.z;
        const spin = (0.5 * (1 - smoothstep(0.55, 1, Math.hypot(dx, dz) / pool.radius))) / pool.radius;
        field.velocityX[index] = -dz * spin * 1.6;
        field.velocityZ[index] = dx * spin * 1.6;
      });
    }
    const path = extendIntoOpenWater(course.samples, isOpenWater);
    const touched: number[] = [];

    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i]!;
      const b = path[i + 1]!;
      if (a.speed <= 0.02 && b.speed <= 0.02) continue;
      const ex = b.x - a.x;
      const ez = b.z - a.z;
      const lengthSq = ex * ex + ez * ez || 1;
      // Reaches past the banks, so filtering at the water's edge still finds the current
      const reach = Math.max(a.halfWidth, b.halfWidth) * 1.5 + texel;

      forTexels(a.x, a.z, b.x, b.z, reach, (index, x, z) => {
        const t = clamp(((x - a.x) * ex + (z - a.z) * ez) / lengthSq, 0, 1);
        const offX = x - (a.x + ex * t);
        const offZ = z - (a.z + ez * t);
        const halfWidth = a.halfWidth + (b.halfWidth - a.halfWidth) * t;
        const offset = Math.sqrt(offX * offX + offZ * offZ) / halfWidth;
        if (offset > 1.5 || offset >= nearest[index]!) return;
        if (nearest[index] === Infinity) touched.push(index);
        nearest[index] = offset;

        let dirX = a.dirX + (b.dirX - a.dirX) * t;
        let dirZ = a.dirZ + (b.dirZ - a.dirZ) * t;
        const norm = Math.sqrt(dirX * dirX + dirZ * dirZ) || 1;
        dirX /= norm;
        dirZ /= norm;
        const side = clamp((-dirZ * offX + dirX * offZ) / halfWidth, -1, 1);
        const bend = clamp((a.curvature + (b.curvature - a.curvature) * t) * halfWidth, -0.7, 0.7);
        // Bends throw the current outward: faster and rougher there, slack on the inside
        const outside = -side * bend;
        const speed = (a.speed + (b.speed - a.speed) * t) * clamp(1 + outside * 0.9, 0.4, 1.5);
        const drift = -bend * 0.3 * (1 - side * side);
        const strength = 1 - smoothstep(0.75, 1.5, offset);
        const turbulence = Math.max(a.turbulence + (b.turbulence - a.turbulence) * t, Math.max(0, outside) * 0.6);
        const at = index * 4;
        current[at] = (dirX - dirZ * drift) * speed;
        current[at + 1] = (dirZ + dirX * drift) * speed;
        current[at + 2] = turbulence * strength;
        current[at + 3] = strength;
      });
    }

    for (const index of touched) {
      const at = index * 4;
      const strength = current[at + 3]!;
      field.velocityX[index] = field.velocityX[index]! * (1 - strength) + current[at]! * strength;
      field.velocityZ[index] = field.velocityZ[index]! * (1 - strength) + current[at + 1]! * strength;
      field.turbulence[index] = Math.max(field.turbulence[index]!, current[at + 2]!);
      nearest[index] = Infinity;
    }
  }

  for (const fall of world.waterfalls) {
    if (!isWaterfallVisible(fall, world)) continue;
    const x0 = (fall.bottomNx - 0.5) * size;
    const z0 = (fall.bottomNz - 0.5) * size;
    const radius = Math.max(fall.widthMeters * 2, 16);
    forTexels(x0, z0, x0, z0, radius, (index, x, z) => {
      const distance = Math.hypot(x - x0, z - z0);
      const strength = 1 - smoothstep(0.1, 1, distance / radius);
      if (strength <= 0) return;
      const push = (1.8 * strength * Math.min(1, distance / 3)) / Math.max(distance, 1e-3);
      field.velocityX[index] = field.velocityX[index]! + (x - x0) * push;
      field.velocityZ[index] = field.velocityZ[index]! + (z - z0) * push;
      field.turbulence[index] = Math.max(field.turbulence[index]!, strength);
    });
  }

  return field;
}

/** Slow drift that follows depth contours, so it circles a lake and never runs into the shore. */
function addShoreCirculation(field: FlowField, world: GeneratedWorld): void {
  const { resolution: r, waterDepth, maxElevationMeters, sizeMeters } = world.terrain;
  const cell = sizeMeters / (r - 1);
  let depth = waterDepth.map((d) => Math.sqrt(d * maxElevationMeters));
  // Broad depth shapes only; following every bump on the lake bed would look like noise
  for (let pass = 0; pass < 4; pass++) {
    const smooth = new Float32Array(depth.length);
    for (let iz = 0; iz < r; iz++) {
      for (let ix = 0; ix < r; ix++) {
        const i = iz * r + ix;
        const w = Math.max(0, ix - 2);
        const e = Math.min(r - 1, ix + 2);
        const n = Math.max(0, iz - 2);
        const s = Math.min(r - 1, iz + 2);
        smooth[i] = (depth[i]! + depth[iz * r + w]! + depth[iz * r + e]! + depth[n * r + ix]! + depth[s * r + ix]!) / 5;
      }
    }
    depth = smooth;
  }

  const driftX = new Float32Array(depth.length);
  const driftZ = new Float32Array(depth.length);
  for (let iz = 1; iz < r - 1; iz++) {
    for (let ix = 1; ix < r - 1; ix++) {
      const i = iz * r + ix;
      if (depth[i]! <= 0.02) continue;
      const gx = (depth[i + 1]! - depth[i - 1]!) / (2 * cell);
      const gz = (depth[i + r]! - depth[i - r]!) / (2 * cell);
      const scale = LAKE_DRIFT_SPEED / (Math.sqrt(gx * gx + gz * gz) + 0.02);
      driftX[i] = gz * scale;
      driftZ[i] = -gx * scale;
    }
  }

  const n = field.resolution;
  for (let iz = 0; iz < n; iz++) {
    const gz = ((iz + 0.5) / n) * (r - 1);
    const z0 = Math.min(r - 2, Math.floor(gz));
    const tz = gz - z0;
    for (let ix = 0; ix < n; ix++) {
      const gx = ((ix + 0.5) / n) * (r - 1);
      const x0 = Math.min(r - 2, Math.floor(gx));
      const tx = gx - x0;
      const i = z0 * r + x0;
      if (waterDepth[i]! + waterDepth[i + 1]! + waterDepth[i + r]! + waterDepth[i + r + 1]! <= 0) continue;
      const blend = (g: Float32Array) =>
        (g[i]! * (1 - tx) + g[i + 1]! * tx) * (1 - tz) + (g[i + r]! * (1 - tx) + g[i + r + 1]! * tx) * tz;
      field.velocityX[iz * n + ix] = blend(driftX);
      field.velocityZ[iz * n + ix] = blend(driftZ);
    }
  }
}
