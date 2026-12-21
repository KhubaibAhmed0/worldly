import { describe, expect, it } from 'vitest';
import { createAlpineValleySpec, createMedievalIslandSpec } from '../src/core';
import { applyErosion, computeHydrology, generateWorld } from '../src/generation';

describe('Phase 2 erosion & priority-flood hydrology', () => {
  it('detects above-sea-level inland lakes in an enclosed basin via priority-flood', () => {
    const spec = createAlpineValleySpec();
    spec.dimensions.resolution = 129;
    const res = spec.dimensions.resolution;

    // Synthetic closed bowl strictly above sea level: rim = 0.65, center = 0.35, seaLevel = 0.16
    const heights = new Float32Array(res * res);
    for (let iz = 0; iz < res; iz++) {
      for (let ix = 0; ix < res; ix++) {
        const dx = (ix - 64) / 64;
        const dz = (iz - 64) / 64;
        const dist = Math.hypot(dx, dz);
        const rim = 0.65;
        const bowl = dist < 0.35 ? 0.35 + (dist / 0.35) * 0.3 : rim;
        heights[iz * res + ix] = bowl;
      }
    }

    const hydro = computeHydrology(heights, spec);
    const centerIdx = 64 * res + 64;

    expect(hydro.lakeFraction).toBeGreaterThan(0.05);
    expect(hydro.waterDepth[centerIdx]!).toBeCloseTo(0.3, 1);
    expect(hydro.waterLevel[centerIdx]!).toBeGreaterThan(heights[centerIdx]!);
  });

  it('produces zero inland lakes and monotonically increasing downhill flow on an inclined plane', () => {
    const spec = createMedievalIslandSpec();
    spec.dimensions.resolution = 129;
    spec.dimensions.seaLevelNormalized = 0.1;
    const res = 129;

    // Strictly tilted plane descending toward +Z (all above seaLevel)
    const heights = new Float32Array(res * res);
    for (let iz = 0; iz < res; iz++) {
      for (let ix = 0; ix < res; ix++) {
        heights[iz * res + ix] = 0.8 - (iz / (res - 1)) * 0.5;
      }
    }

    const hydro = computeHydrology(heights, spec);
    expect(hydro.lakeFraction).toBe(0);

    const upperFlow = hydro.flowAccumulation[10 * res + 64]!;
    const midFlow = hydro.flowAccumulation[60 * res + 64]!;
    const lowerFlow = hydro.flowAccumulation[115 * res + 64]!;
    expect(midFlow).toBeGreaterThan(upperFlow);
    expect(lowerFlow).toBeGreaterThan(midFlow);
  });

  it('softens extreme synthetic spikes during erosion while keeping heights bounded in [0, 1]', () => {
    const spec = createMedievalIslandSpec();
    spec.dimensions.resolution = 129;
    spec.geography.erosionIterations = 12;
    const res = 129;

    const heights = new Float32Array(res * res).fill(0.4);
    const centerIdx = 64 * res + 64;
    heights[centerIdx] = 0.98;

    applyErosion(heights, spec);

    expect(heights[centerIdx]!).toBeLessThan(0.95);
    for (let i = 0; i < heights.length; i++) {
      expect(heights[i]!).toBeGreaterThanOrEqual(0);
      expect(heights[i]!).toBeLessThanOrEqual(1);
    }
  });

  it('ignores single-cell pinhole micro-depressions instead of creating false lakes', () => {
    const spec = createMedievalIslandSpec();
    spec.dimensions.resolution = 129;
    spec.dimensions.seaLevelNormalized = 0.1;
    const res = 129;

    const heights = new Float32Array(res * res).fill(0.5);
    heights[64 * res + 64] = 0.42;
    heights[30 * res + 30] = 0.41;

    const hydro = computeHydrology(heights, spec);
    expect(hydro.lakeFraction).toBe(0);
    expect(hydro.waterDepth[64 * res + 64]!).toBe(0);
  });

  it('generates measurable inland lakes in Alpine Basin preset with erosion enabled', () => {
    const spec = createAlpineValleySpec();
    spec.dimensions.resolution = 129;
    const world = generateWorld(spec);

    expect(world.stats.lakeFraction).toBeGreaterThan(0);
    expect(world.terrain.moisture.length).toBe(129 * 129);
    expect(world.terrain.temperature.length).toBe(129 * 129);
    expect(world.terrain.flowAccumulation.length).toBe(129 * 129);
  });
});
