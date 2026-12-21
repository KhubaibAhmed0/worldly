import { describe, expect, it } from 'vitest';
import { createAlpineValleySpec, createMedievalIslandSpec } from '../src/core';
import { generateWorld } from '../src/generation';

describe('Terrain boundary and spatial invariants', () => {
  it('keeps all height values within [0, 1] and submerges island borders below sea level', () => {
    const spec = createMedievalIslandSpec();
    spec.dimensions.resolution = 129;
    const world = generateWorld(spec);
    const { heights, resolution, seaLevelNormalized } = world.terrain;

    for (let i = 0; i < heights.length; i++) {
      const h = heights[i]!;
      expect(Number.isFinite(h)).toBe(true);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThanOrEqual(1);
    }

    for (let i = 0; i < resolution; i++) {
      expect(heights[i]!).toBeLessThan(seaLevelNormalized);
      expect(heights[(resolution - 1) * resolution + i]!).toBeLessThan(seaLevelNormalized);
      expect(heights[i * resolution]!).toBeLessThan(seaLevelNormalized);
      expect(heights[i * resolution + (resolution - 1)]!).toBeLessThan(seaLevelNormalized);
    }
  });

  it('raises local elevation for a mountain region without perturbing far corners', () => {
    const baseSpec = createMedievalIslandSpec();
    baseSpec.dimensions.resolution = 129;
    baseSpec.regions = [];
    const baseWorld = generateWorld(baseSpec);

    const raisedSpec = structuredClone(baseSpec);
    raisedSpec.regions = [
      {
        id: 'reg_peak',
        name: 'Test Peak',
        kind: 'mountain_range',
        shape: { type: 'circle', cx: 0.5, cz: 0.5, radius: 0.16, falloff: 0.5 },
        elevationDelta: 0.35,
        locked: false,
      },
    ];
    const raisedWorld = generateWorld(raisedSpec);

    const res = 129;
    const centerIdx = 64 * res + 64;
    const cornerIdx = 10 * res + 10;

    expect(raisedWorld.terrain.heights[centerIdx]!).toBeGreaterThan(
      baseWorld.terrain.heights[centerIdx]! + 0.15,
    );
    expect(raisedWorld.terrain.heights[cornerIdx]!).toBeCloseTo(
      baseWorld.terrain.heights[cornerIdx]!,
      6,
    );
  });

  it('generates higher perimeter rim than center for valley archetype', () => {
    const spec = createAlpineValleySpec();
    spec.dimensions.resolution = 129;
    const world = generateWorld(spec);
    const res = 129;
    const center = world.terrain.heights[64 * res + 64]!;
    const rimSamples = [
      world.terrain.heights[2 * res + 64]!,
      world.terrain.heights[126 * res + 64]!,
      world.terrain.heights[64 * res + 2]!,
      world.terrain.heights[64 * res + 126]!,
    ];
    const avgRim = rimSamples.reduce((a, b) => a + b, 0) / rimSamples.length;
    expect(avgRim).toBeGreaterThan(center + 0.1);
  });
});
