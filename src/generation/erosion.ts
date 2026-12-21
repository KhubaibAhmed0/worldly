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

export function applyErosion(heights: Float32Array, spec: WorldSpec): void {
  const iterations = spec.geography.erosionIterations;
  if (iterations <= 0) return;

  const res = spec.dimensions.resolution;
  const seaLevel = spec.dimensions.seaLevelNormalized;

  // 1. Deterministic droplet hydraulic erosion (proportional to grid & iterations)
  const rng = createPrng(deriveSeed(spec.seed, 'hydraulic_erosion'));
  const dropletCount = Math.round(iterations * res * 2.2);
  const maxSteps = 28;
  const inertia = 0.25;
  const capacityFactor = 3.2;
  const minCapacity = 0.002;
  const erodeRate = 0.28;
  const depositRate = 0.28;
  const evaporateRate = 0.03;

  for (let d = 0; d < dropletCount; d++) {
    let px = 1 + rng() * (res - 3);
    let pz = 1 + rng() * (res - 3);
    let dx = 0;
    let dz = 0;
    let speed = 1;
    let water = 1;
    let sediment = 0;

    for (let step = 0; step < maxSteps; step++) {
      const ix = Math.floor(px);
      const iz = Math.floor(pz);
      if (ix < 1 || ix >= res - 2 || iz < 1 || iz >= res - 2) break;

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
      if (nx < 1 || nx >= res - 2 || nz < 1 || nz >= res - 2) break;

      const { h: newH } = sampleHeightAndGradient(heights, res, nx, nz);
      const deltaH = newH - oldH;
      const capacity = Math.max(-deltaH * speed * water * capacityFactor, minCapacity);

      const u = px - ix;
      const v = pz - iz;
      const idx = iz * res + ix;
      const w00 = (1 - u) * (1 - v);
      const w10 = u * (1 - v);
      const w01 = (1 - u) * v;
      const w11 = u * v;

      if (sediment > capacity || deltaH > 0) {
        const deposit = deltaH > 0 ? Math.min(deltaH, sediment) : (sediment - capacity) * depositRate;
        sediment -= deposit;
        heights[idx] = clamp01(heights[idx]! + deposit * w00);
        heights[idx + 1] = clamp01(heights[idx + 1]! + deposit * w10);
        heights[idx + res] = clamp01(heights[idx + res]! + deposit * w01);
        heights[idx + res + 1] = clamp01(heights[idx + res + 1]! + deposit * w11);
      } else {
        const erode = Math.min((capacity - sediment) * erodeRate, -deltaH);
        sediment += erode;
        heights[idx] = clamp01(heights[idx]! - erode * w00);
        heights[idx + 1] = clamp01(heights[idx + 1]! - erode * w10);
        heights[idx + res] = clamp01(heights[idx + res]! - erode * w01);
        heights[idx + res + 1] = clamp01(heights[idx + res + 1]! - erode * w11);
      }

      speed = Math.sqrt(Math.max(0.05, speed * speed - deltaH * 4));
      water *= 1 - evaporateRate;
      px = nx;
      pz = nz;
    }
  }

  // 2. Thermal talus relaxation to soften unnaturally steep noise spikes
  const thermalPasses = Math.max(1, Math.min(8, Math.ceil(iterations / 4)));
  const talus = 0.018 * (257 / res);
  const scratch = new Float32Array(heights.length);

  for (let pass = 0; pass < thermalPasses; pass++) {
    scratch.set(heights);
    for (let iz = 1; iz < res - 1; iz++) {
      const row = iz * res;
      for (let ix = 1; ix < res - 1; ix++) {
        const idx = row + ix;
        const h = heights[idx]!;
        const n0 = heights[idx - 1]!;
        const n1 = heights[idx + 1]!;
        const n2 = heights[idx - res]!;
        const n3 = heights[idx + res]!;

        let maxDiff = 0;
        let totalExcess = 0;
        const d0 = h - n0;
        const d1 = h - n1;
        const d2 = h - n2;
        const d3 = h - n3;

        if (d0 > talus) {
          totalExcess += d0 - talus;
          if (d0 > maxDiff) maxDiff = d0;
        }
        if (d1 > talus) {
          totalExcess += d1 - talus;
          if (d1 > maxDiff) maxDiff = d1;
        }
        if (d2 > talus) {
          totalExcess += d2 - talus;
          if (d2 > maxDiff) maxDiff = d2;
        }
        if (d3 > talus) {
          totalExcess += d3 - talus;
          if (d3 > maxDiff) maxDiff = d3;
        }

        if (totalExcess <= 0) continue;

        const transfer = 0.35 * (maxDiff - talus);
        scratch[idx] = clamp01(scratch[idx]! - transfer);
        const scale = transfer / totalExcess;
        if (d0 > talus) scratch[idx - 1] = clamp01(scratch[idx - 1]! + (d0 - talus) * scale);
        if (d1 > talus) scratch[idx + 1] = clamp01(scratch[idx + 1]! + (d1 - talus) * scale);
        if (d2 > talus) scratch[idx - res] = clamp01(scratch[idx - res]! + (d2 - talus) * scale);
        if (d3 > talus) scratch[idx + res] = clamp01(scratch[idx + res]! + (d3 - talus) * scale);
      }
    }
    heights.set(scratch);
  }
}
