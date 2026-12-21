import { createNoise2D, type NoiseFunction2D } from 'simplex-noise';
import { createPrng, deriveSeed, type RegionSpec, type WorldSpec } from '../core';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (denom <= 1e-6) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / denom, 0, 1);
  return t * t * (3 - 2 * t);
}

export function evaluateRegionWeight(region: RegionSpec, nx: number, nz: number): number {
  const { shape } = region;
  if (shape.type === 'circle') {
    const dx = nx - shape.cx;
    const dz = nz - shape.cz;
    const dist = Math.hypot(dx, dz);
    if (dist >= shape.radius) return 0;
    const inner = shape.radius * (1 - shape.falloff);
    return 1 - smoothstep(inner, shape.radius, dist);
  }

  const { minX, minZ, maxX, maxZ, falloff } = shape;
  if (nx < minX || nx > maxX || nz < minZ || nz > maxZ) return 0;
  const halfW = (maxX - minX) * 0.5;
  const halfH = (maxZ - minZ) * 0.5;
  const edgeDistX = Math.min(nx - minX, maxX - nx) / Math.max(halfW * falloff, 1e-4);
  const edgeDistZ = Math.min(nz - minZ, maxZ - nz) / Math.max(halfH * falloff, 1e-4);
  return smoothstep(0, 1, edgeDistX) * smoothstep(0, 1, edgeDistZ);
}

function sampleFbm(
  noise: NoiseFunction2D,
  x: number,
  z: number,
  octaves: number,
  persistence: number,
): number {
  let sum = 0;
  let amp = 1;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += noise(x * freq, z * freq) * amp;
    norm += amp;
    amp *= persistence;
    freq *= 2.02;
  }
  return norm > 0 ? sum / norm : 0;
}

function sampleRidged(
  noise: NoiseFunction2D,
  x: number,
  z: number,
  octaves: number,
  persistence: number,
): number {
  let sum = 0;
  let amp = 1;
  let freq = 1;
  let norm = 0;
  let weight = 1;
  for (let i = 0; i < octaves; i++) {
    let n = 1 - Math.abs(noise(x * freq, z * freq));
    n = n * n * weight;
    weight = clamp(n * 1.6, 0.25, 1);
    sum += n * amp;
    norm += amp;
    amp *= persistence;
    freq *= 2.05;
  }
  return norm > 0 ? sum / norm : 0;
}

function computeArchetypeEnvelope(
  archetype: WorldSpec['geography']['archetype'],
  nx: number,
  nz: number,
  macroNoise: NoiseFunction2D,
): { multiplier: number; offset: number } {
  const dx = (nx - 0.5) * 2;
  const dz = (nz - 0.5) * 2;
  const radial = Math.hypot(dx, dz);

  switch (archetype) {
    case 'island': {
      const warp = macroNoise(nx * 2.1, nz * 2.1) * 0.16;
      const mask = 1 - smoothstep(0.45, 0.96, radial + warp);
      return { multiplier: 0.22 + mask * 0.88, offset: (mask - 0.55) * 0.22 };
    }
    case 'archipelago': {
      const lobes = (macroNoise(nx * 3.1 + 7.3, nz * 3.1 - 4.1) + 1) * 0.5;
      const edgeFade = 1 - smoothstep(0.68, 1.02, radial);
      const mask = lobes * edgeFade;
      return { multiplier: 0.28 + mask * 0.92, offset: (mask - 0.5) * 0.28 };
    }
    case 'valley': {
      const rim = smoothstep(0.28, 0.96, radial);
      return { multiplier: 0.5 + rim * 0.55, offset: -0.06 + rim * 0.36 };
    }
    case 'continent': {
      const southCoast = smoothstep(0.74, 0.98, nz);
      const westCoast = smoothstep(0.78, 1.0, 1 - nx);
      const coastDrop = Math.max(southCoast, westCoast);
      return { multiplier: 0.72 + (1 - coastDrop) * 0.28, offset: 0.12 - coastDrop * 0.34 };
    }
  }
}

export function enforceIslandPerimeter(heights: Float32Array, spec: WorldSpec): void {
  if (spec.geography.archetype !== 'island') return;
  const res = spec.dimensions.resolution;
  const seaLevel = spec.dimensions.seaLevelNormalized;
  const edgeFloor = Math.max(0.02, seaLevel * 0.35);

  for (let iz = 0; iz < res; iz++) {
    const nz = iz / (res - 1);
    for (let ix = 0; ix < res; ix++) {
      const nx = ix / (res - 1);
      const edgeDist = Math.min(nx, 1 - nx, nz, 1 - nz);
      if (edgeDist >= 0.075) continue;
      const borderFade = smoothstep(0, 0.075, edgeDist);
      const idx = iz * res + ix;
      heights[idx] = clamp(edgeFloor + (heights[idx]! - edgeFloor) * borderFade, 0, 1);
    }
  }
}

export function synthesizeBaseHeightmap(spec: WorldSpec): Float32Array {
  const res = spec.dimensions.resolution;
  const heights = new Float32Array(res * res);

  const baseNoise = createNoise2D(createPrng(deriveSeed(spec.seed, 'terrain_base')));
  const ridgeNoise = createNoise2D(createPrng(deriveSeed(spec.seed, 'terrain_ridge')));
  const warpNoise = createNoise2D(createPrng(deriveSeed(spec.seed, 'terrain_warp')));
  const macroNoise = createNoise2D(createPrng(deriveSeed(spec.seed, 'terrain_macro')));

  const regionNoises = spec.regions.map((region) =>
    createNoise2D(createPrng(deriveSeed(spec.seed, `region:${region.seedSalt ?? region.id}`))),
  );

  const freq = spec.geography.noiseFrequency;
  const octaves = spec.geography.octaves;
  const persistence = 0.36 + spec.geography.roughness * 0.28;

  for (let iz = 0; iz < res; iz++) {
    const nz = iz / (res - 1);
    for (let ix = 0; ix < res; ix++) {
      const nx = ix / (res - 1);
      const idx = iz * res + ix;

      const wx = warpNoise(nx * 1.9, nz * 1.9) * 0.09;
      const wz = warpNoise(nx * 1.9 + 11.4, nz * 1.9 - 6.2) * 0.09;
      const sx = (nx + wx) * freq;
      const sz = (nz + wz) * freq;

      const fbm = (sampleFbm(baseNoise, sx, sz, octaves, persistence) + 1) * 0.5;
      const ridged = sampleRidged(
        ridgeNoise,
        sx * 0.85,
        sz * 0.85,
        Math.max(2, octaves - 1),
        persistence,
      );
      const ridgeBlend = smoothstep(0.42, 0.82, fbm) * (0.25 + spec.geography.roughness * 0.45);
      let h = fbm * (1 - ridgeBlend) + ridged * ridgeBlend;

      const env = computeArchetypeEnvelope(spec.geography.archetype, nx, nz, macroNoise);
      h = h * env.multiplier + env.offset;

      for (let r = 0; r < spec.regions.length; r++) {
        const region = spec.regions[r]!;
        const w = evaluateRegionWeight(region, nx, nz);
        if (w <= 0) continue;

        if (region.elevationDelta !== undefined) {
          h += region.elevationDelta * w;
        }
        if (region.kind === 'mountain_range') {
          const rNoise = regionNoises[r]!;
          const ridgeBoost = sampleRidged(rNoise, nx * freq * 1.4, nz * freq * 1.4, 4, 0.52);
          h += ridgeBoost * 0.24 * w;
        } else if (region.kind === 'lake_basin') {
          h -= 0.12 * w;
        }
      }

      heights[idx] = clamp(h, 0, 1);
    }
  }

  enforceIslandPerimeter(heights, spec);
  return heights;
}

export function computeSlopes(heights: Float32Array, spec: WorldSpec): Float32Array {
  const res = spec.dimensions.resolution;
  const slopes = new Float32Array(res * res);
  const cellSizeMeters = spec.dimensions.sizeMeters / (res - 1);
  const elevScale = spec.dimensions.maxElevationMeters;

  for (let iz = 0; iz < res; iz++) {
    const zPrev = Math.max(0, iz - 1);
    const zNext = Math.min(res - 1, iz + 1);
    for (let ix = 0; ix < res; ix++) {
      const xPrev = Math.max(0, ix - 1);
      const xNext = Math.min(res - 1, ix + 1);
      const idx = iz * res + ix;

      const dhdx =
        ((heights[iz * res + xNext]! - heights[iz * res + xPrev]!) * elevScale) /
        ((xNext - xPrev) * cellSizeMeters);
      const dhdz =
        ((heights[zNext * res + ix]! - heights[zPrev * res + ix]!) * elevScale) /
        ((zNext - zPrev) * cellSizeMeters);
      slopes[idx] = Math.hypot(dhdx, dhdz);
    }
  }

  return slopes;
}
