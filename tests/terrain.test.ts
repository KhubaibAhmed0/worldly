import { describe, expect, it } from 'vitest';
import {
  createAlpineValleySpec,
  createDesertCanyonSpec,
  createMedievalIslandSpec,
  createTemperateValleySpec,
  createTropicalMountainsSpec,
} from '../src/core';
import { generateWorld } from '../src/generation';

function pearson(a: Float32Array, b: Float32Array): number {
  const n = a.length;
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < n; i++) {
    meanA += a[i]!;
    meanB += b[i]!;
  }
  meanA /= n;
  meanB /= n;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i]! - meanA;
    const db = b[i]! - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  return num / Math.max(1e-9, Math.sqrt(denA * denB));
}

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

  it('produces genuinely distinct macro terrain layouts across 4 different seeds (Popper falsification)', () => {
    const seeds = ['frostpeak-alpha', 'ironridge-beta', 'sunvale-gamma', 'stormcrag-delta'];
    const worlds = seeds.map((seed) => {
      const spec = createAlpineValleySpec();
      spec.seed = seed;
      spec.dimensions.resolution = 129;
      return generateWorld(spec);
    });

    // Determinism check: repeating seed 0 reproduces bit-identical heights
    const repeatSpec = createAlpineValleySpec();
    repeatSpec.seed = seeds[0]!;
    repeatSpec.dimensions.resolution = 129;
    const repeatWorld = generateWorld(repeatSpec);
    expect(repeatWorld.stats.checksum).toBe(worlds[0]!.stats.checksum);

    // Every pair of different seeds must have distinct spatial layouts (not the same fixed peaks with minor noise)
    let maxPairCorr = -1;
    for (let i = 0; i < worlds.length; i++) {
      for (let j = i + 1; j < worlds.length; j++) {
        const corr = pearson(worlds[i]!.terrain.heights, worlds[j]!.terrain.heights);
        if (corr > maxPairCorr) maxPairCorr = corr;
        expect(Math.abs(corr)).toBeLessThan(0.68);
      }
    }

    // All 4 seeds must span valleys, rolling hills, and steep cliffs/ridges
    for (const w of worlds) {
      const { slopes, heights } = w.terrain;
      let gentleCount = 0;
      let hillCount = 0;
      let steepCount = 0;
      let minH = 1;
      let maxH = 0;
      for (let i = 0; i < slopes.length; i++) {
        const deg = (Math.atan(slopes[i]!) * 180) / Math.PI;
        if (deg < 14) gentleCount++;
        else if (deg < 30) hillCount++;
        else steepCount++;
        const h = heights[i]!;
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
      }
      const n = slopes.length;
      expect(maxH - minH).toBeGreaterThan(0.45);
      expect(gentleCount / n).toBeGreaterThan(0.12);
      expect(hillCount / n).toBeGreaterThan(0.15);
      expect(steepCount / n).toBeGreaterThan(0.05);
    }
    expect(maxPairCorr).toBeLessThan(0.68);
  });

  it('produces diverse seed layouts across temperate, desert, and tropical categories and supports 513 resolution', () => {
    const factories = [createTemperateValleySpec, createDesertCanyonSpec, createTropicalMountainsSpec];
    for (const factory of factories) {
      const specA = factory();
      specA.seed = 'variety-seed-one';
      specA.dimensions.resolution = 129;
      const specB = factory();
      specB.seed = 'variety-seed-two';
      specB.dimensions.resolution = 129;

      const worldA = generateWorld(specA);
      const worldB = generateWorld(specB);
      const corr = pearson(worldA.terrain.heights, worldB.terrain.heights);
      expect(Math.abs(corr)).toBeLessThan(0.68);
    }

    // High-resolution 513x513 generation stays fast and bounded
    const hiSpec = createAlpineValleySpec();
    hiSpec.dimensions.resolution = 513;
    const hiWorld = generateWorld(hiSpec);
    expect(hiWorld.terrain.heights.length).toBe(513 * 513);
    expect(hiWorld.stats.generationTimeMs).toBeLessThan(2500);
  });
});
