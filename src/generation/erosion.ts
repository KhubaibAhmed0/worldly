import { createPrng, deriveSeed, type WorldSpec } from '../core';

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function sampleHeightAndGradient(
  heights: Float32Array,
  res: number,
  x: number,
  z: number,
): { h: number; gx: number; gz: number } {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const u = x - x0;
  const v = z - z0;
  const idx = z0 * res + x0;

  const h00 = heights[idx]!;
  const h10 = heights[idx + 1]!;
  const h01 = heights[idx + res]!;
  const h11 = heights[idx + res + 1]!;

  const gx = (h10 - h00) * (1 - v) + (h11 - h01) * v;
  const gz = (h01 - h00) * (1 - u) + (h11 - h10) * u;
  const h =
    h00 * (1 - u) * (1 - v) + h10 * u * (1 - v) + h01 * (1 - u) * v + h11 * u * v;

  return { h, gx, gz };
}

// Radial 3x3 Gaussian-like erosion kernel weights (eliminates 1-cell grid striations)
const BRUSH_OFFSETS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 0.36],
  [-1, 0, 0.11],
  [1, 0, 0.11],
  [0, -1, 0.11],
  [0, 1, 0.11],
  [-1, -1, 0.05],
  [1, -1, 0.05],
  [-1, 1, 0.05],
  [1, 1, 0.05],
];

export function applyErosion(heights: Float32Array, spec: WorldSpec): void {
  const iterations = spec.geography.erosionIterations;
  if (iterations <= 0) return;

  const res = spec.dimensions.resolution;
  const seaLevel = spec.geography.waterEnabled ? spec.dimensions.seaLevelNormalized : 0.0;
  const cellMeters = spec.dimensions.sizeMeters / (res - 1);
  const elevScale = spec.dimensions.maxElevationMeters;

  // 1. Deterministic hydraulic droplet erosion with radial brush & longer downhill reach
  const rng = createPrng(deriveSeed(spec.seed, 'hydraulic_erosion'));
  const effectiveResScale = Math.min(res, 384);
  const dropletCount = Math.round(iterations * effectiveResScale * 3.0);
  const maxSteps = 60;
  const inertia = 0.26;
  const capacityFactor = 4.1;
  const minCapacity = 0.0016;
  const erodeRate = 0.27;
  const depositRate = 0.28;
  const evaporateRate = 0.021;

  for (let d = 0; d < dropletCount; d++) {
    let px = 2 + rng() * (res - 5);
    let pz = 2 + rng() * (res - 5);
    let dx = 0;
    let dz = 0;
    let speed = 1;
    let water = 1;
    let sediment = 0;

    for (let step = 0; step < maxSteps; step++) {
      const ix = Math.floor(px);
      const iz = Math.floor(pz);
      if (ix < 2 || ix >= res - 3 || iz < 2 || iz >= res - 3) break;

      const { h: oldH, gx, gz } = sampleHeightAndGradient(heights, res, px, pz);
      if (oldH <= seaLevel) break;

      dx = dx * inertia - gx * (1 - inertia);
      dz = dz * inertia - gz * (1 - inertia);
      const len = Math.hypot(dx, dz);
      if (len < 1e-6) break;
      dx /= len;
      dz /= len;

      const nx = px + dx;
      const nz = pz + dz;
      if (nx < 2 || nx >= res - 3 || nz < 2 || nz >= res - 3) break;

      const { h: newH } = sampleHeightAndGradient(heights, res, nx, nz);
      const deltaH = newH - oldH;
      const capacity = Math.max(-deltaH * speed * water * capacityFactor, minCapacity);

      if (sediment > capacity || deltaH > 0) {
        const deposit =
          deltaH > 0 ? Math.min(deltaH, sediment) : (sediment - capacity) * depositRate;
        sediment -= deposit;
        const u = px - ix;
        const v = pz - iz;
        const idx = iz * res + ix;
        heights[idx] = clamp01(heights[idx]! + deposit * (1 - u) * (1 - v));
        heights[idx + 1] = clamp01(heights[idx + 1]! + deposit * u * (1 - v));
        heights[idx + res] = clamp01(heights[idx + res]! + deposit * (1 - u) * v);
        heights[idx + res + 1] = clamp01(heights[idx + res + 1]! + deposit * u * v);
      } else {
        const erode = Math.min((capacity - sediment) * erodeRate, -deltaH);
        sediment += erode;
        for (let b = 0; b < BRUSH_OFFSETS.length; b++) {
          const [ox, oz, w] = BRUSH_OFFSETS[b]!;
          const bIdx = (iz + oz) * res + (ix + ox);
          heights[bIdx] = clamp01(heights[bIdx]! - erode * w);
        }
      }

      speed = Math.sqrt(Math.max(0.05, speed * speed - deltaH * 4.2));
      water *= 1 - evaporateRate;
      px = nx;
      pz = nz;
    }
  }

  // 2. Isotropic 8-neighbor, elevation-aware thermal talus relaxation:
  // preserves steep bedrock cliffs & arêtes on upper ridges while building smooth scree aprons at bases
  const baseTalusDeg =
    spec.geography.mountainStyle === 'mesas' || spec.geography.mountainStyle === 'layered_ridges'
      ? 52
      : spec.geography.mountainStyle === 'rounded_ranges'
        ? 35
        : 45;
  const bedrockTalus = (Math.tan(((baseTalusDeg + 7) * Math.PI) / 180) * cellMeters) / Math.max(elevScale, 1);
  const screeTalus = (Math.tan((Math.max(24, baseTalusDeg - 9) * Math.PI) / 180) * cellMeters) / Math.max(elevScale, 1);
  const thermalPasses = Math.max(1, Math.min(6, Math.ceil(iterations / 5)));
  const scratch = new Float32Array(heights.length);
  const diagScale = Math.SQRT2;
  const rockHeightThreshold = Math.max(seaLevel + 0.26, 0.42);

  for (let pass = 0; pass < thermalPasses; pass++) {
    scratch.set(heights);
    for (let iz = 1; iz < res - 1; iz++) {
      const row = iz * res;
      for (let ix = 1; ix < res - 1; ix++) {
        const idx = row + ix;
        const h = heights[idx]!;
        const rockBlend =
          h <= rockHeightThreshold
            ? 0
            : h >= rockHeightThreshold + 0.22
              ? 1
              : (h - rockHeightThreshold) / 0.22;
        const talus = screeTalus + (bedrockTalus - screeTalus) * rockBlend;
        const talusDiag = talus * diagScale;

        const d0 = h - heights[idx - 1]!;
        const d1 = h - heights[idx + 1]!;
        const d2 = h - heights[idx - res]!;
        const d3 = h - heights[idx + res]!;
        const d4 = h - heights[idx - res - 1]!;
        const d5 = h - heights[idx - res + 1]!;
        const d6 = h - heights[idx + res - 1]!;
        const d7 = h - heights[idx + res + 1]!;

        let maxExcess = 0;
        let totalExcess = 0;
        const e0 = d0 > talus ? d0 - talus : 0;
        const e1 = d1 > talus ? d1 - talus : 0;
        const e2 = d2 > talus ? d2 - talus : 0;
        const e3 = d3 > talus ? d3 - talus : 0;
        const e4 = d4 > talusDiag ? (d4 - talusDiag) * 0.7071 : 0;
        const e5 = d5 > talusDiag ? (d5 - talusDiag) * 0.7071 : 0;
        const e6 = d6 > talusDiag ? (d6 - talusDiag) * 0.7071 : 0;
        const e7 = d7 > talusDiag ? (d7 - talusDiag) * 0.7071 : 0;

        totalExcess = e0 + e1 + e2 + e3 + e4 + e5 + e6 + e7;
        if (totalExcess <= 0) continue;

        maxExcess = Math.max(e0, e1, e2, e3, e4, e5, e6, e7);
        const transfer = 0.28 * maxExcess;
        scratch[idx] = clamp01(scratch[idx]! - transfer);
        const scale = transfer / totalExcess;
        if (e0 > 0) scratch[idx - 1] = clamp01(scratch[idx - 1]! + e0 * scale);
        if (e1 > 0) scratch[idx + 1] = clamp01(scratch[idx + 1]! + e1 * scale);
        if (e2 > 0) scratch[idx - res] = clamp01(scratch[idx - res]! + e2 * scale);
        if (e3 > 0) scratch[idx + res] = clamp01(scratch[idx + res]! + e3 * scale);
        if (e4 > 0) scratch[idx - res - 1] = clamp01(scratch[idx - res - 1]! + e4 * scale);
        if (e5 > 0) scratch[idx - res + 1] = clamp01(scratch[idx - res + 1]! + e5 * scale);
        if (e6 > 0) scratch[idx + res - 1] = clamp01(scratch[idx + res - 1]! + e6 * scale);
        if (e7 > 0) scratch[idx + res + 1] = clamp01(scratch[idx + res + 1]! + e7 * scale);
      }
    }
    heights.set(scratch);
  }
}
