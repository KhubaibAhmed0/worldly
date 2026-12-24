import { describe, expect, it } from 'vitest';
import {
  WORLD_SIZE_PRESETS,
  createAlpineValleySpec,
  createDesertCanyonSpec,
  createMedievalIslandSpec,
  createTemperateValleySpec,
  createTropicalMountainsSpec,
} from '../src/core';
import { generateWorld, synthesizeTerrain } from '../src/generation';

function sampleBilinearHeight(heights: Float32Array, res: number, nx: number, nz: number): number {
  const fx = Math.max(0, Math.min(res - 1, nx * (res - 1)));
  const fz = Math.max(0, Math.min(res - 1, nz * (res - 1)));
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const x1 = Math.min(res - 1, x0 + 1);
  const z1 = Math.min(res - 1, z0 + 1);
  const tx = fx - x0;
  const tz = fz - z0;
  const h00 = heights[z0 * res + x0]!;
  const h10 = heights[z0 * res + x1]!;
  const h01 = heights[z1 * res + x0]!;
  const h11 = heights[z1 * res + x1]!;
  return (h00 + (h10 - h00) * tx) * (1 - tz) + (h01 + (h11 - h01) * tx) * tz;
}

function pearson(a: readonly number[], b: readonly number[]): number {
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

describe('Intelligent World Expansion System', () => {
  it('progressively expands physical area, region count, diversity, rivers & vegetation across S/M/L/XL', () => {
    const results = WORLD_SIZE_PRESETS.map((preset) => {
      const spec = createAlpineValleySpec();
      spec.dimensions.resolution = 129;
      spec.dimensions.sizeMeters = preset.sizeMeters;
      return { preset, world: generateWorld(spec) };
    });

    const [small, medium, large, veryLarge] = results as [
      (typeof results)[number],
      (typeof results)[number],
      (typeof results)[number],
      (typeof results)[number],
    ];

    // 1. Physical area grows strictly
    expect(small.world.stats.worldAreaKm2).toBeLessThan(medium.world.stats.worldAreaKm2);
    expect(medium.world.stats.worldAreaKm2).toBeLessThan(large.world.stats.worldAreaKm2);
    expect(large.world.stats.worldAreaKm2).toBeLessThan(veryLarge.world.stats.worldAreaKm2);

    // 2. Geographical region count & diversity expand progressively
    expect(small.world.stats.geoRegionCount).toBe(1);
    expect(medium.world.stats.geoRegionCount).toBeGreaterThanOrEqual(4);
    expect(large.world.stats.geoRegionCount).toBeGreaterThan(medium.world.stats.geoRegionCount);
    expect(veryLarge.world.stats.geoRegionCount).toBeGreaterThan(large.world.stats.geoRegionCount);

    const uniqueTypesLarge = new Set(large.world.geoRegions.map((r) => r.type)).size;
    const uniqueTypesXL = new Set(veryLarge.world.geoRegions.map((r) => r.type)).size;
    expect(uniqueTypesLarge).toBeGreaterThanOrEqual(4);
    expect(uniqueTypesXL).toBeGreaterThanOrEqual(5);

    // 3. Mountain ranges & highland formations increase
    expect(large.world.stats.mountainRangeCount).toBeGreaterThanOrEqual(2);
    expect(veryLarge.world.stats.mountainRangeCount).toBeGreaterThan(large.world.stats.mountainRangeCount);

    // 4. River networks expand and remain strictly downhill
    expect(small.world.stats.riverCount).toBeGreaterThanOrEqual(1);
    expect(medium.world.stats.riverCount).toBeGreaterThan(small.world.stats.riverCount);
    expect(large.world.stats.riverCount).toBeGreaterThan(medium.world.stats.riverCount);
    expect(veryLarge.world.stats.riverCount).toBeGreaterThanOrEqual(large.world.stats.riverCount);

    for (const river of veryLarge.world.rivers) {
      for (let i = 1; i < river.points.length; i++) {
        expect(river.points[i]!.yNorm).toBeLessThanOrEqual(river.points[i - 1]!.yNorm + 1e-4);
      }
    }

    // 5. Vegetation/rock placement scales with expanded area without overcrowding
    expect(medium.world.stats.vegetationCount).toBeGreaterThan(small.world.stats.vegetationCount);
    expect(large.world.stats.vegetationCount).toBeGreaterThan(medium.world.stats.vegetationCount);
    expect(veryLarge.world.stats.vegetationCount).toBeGreaterThan(large.world.stats.vegetationCount);

    // 6. All 4 sizes produce distinct terrain checksums (not stretched duplicates)
    const checksums = new Set(results.map((r) => r.world.stats.checksum));
    expect(checksums.size).toBe(4);
  });

  it('preserves central landscape identity in physical meters while rejecting simple terrain stretching (Popper falsification)', () => {
    const smallSpec = createAlpineValleySpec();
    smallSpec.dimensions.resolution = 257;
    smallSpec.dimensions.sizeMeters = 768;

    const largeSpec = createAlpineValleySpec();
    largeSpec.dimensions.resolution = 257;
    largeSpec.dimensions.sizeMeters = 2560;

    // Compare pre-erosion base terrain at fixed physical meters [-300m, +300m]^2
    const smallBase = synthesizeTerrain(smallSpec);
    const largeBase = synthesizeTerrain(largeSpec);

    const physicalSmall: number[] = [];
    const physicalLarge: number[] = [];
    let absDiffSum = 0;

    for (let wz = -300; wz <= 300; wz += 40) {
      for (let wx = -300; wx <= 300; wx += 40) {
        const hs = sampleBilinearHeight(
          smallBase.heights,
          257,
          wx / smallSpec.dimensions.sizeMeters + 0.5,
          wz / smallSpec.dimensions.sizeMeters + 0.5,
        );
        const hl = sampleBilinearHeight(
          largeBase.heights,
          257,
          wx / largeSpec.dimensions.sizeMeters + 0.5,
          wz / largeSpec.dimensions.sizeMeters + 0.5,
        );
        physicalSmall.push(hs);
        physicalLarge.push(hl);
        absDiffSum += Math.abs(hs - hl);
      }
    }

    const physicalCorr = pearson(physicalSmall, physicalLarge);
    const meanAbsDiff = absDiffSum / physicalSmall.length;
    expect(physicalCorr).toBeGreaterThan(0.98);
    expect(meanAbsDiff).toBeLessThan(0.015);

    // Falsification check: normalized UV [0, 1] comparison must NOT look like a stretched copy!
    const uvSmall: number[] = [];
    const uvLarge: number[] = [];
    for (let iz = 16; iz < 240; iz += 16) {
      for (let ix = 16; ix < 240; ix += 16) {
        uvSmall.push(smallBase.heights[iz * 257 + ix]!);
        uvLarge.push(largeBase.heights[iz * 257 + ix]!);
      }
    }
    const uvCorr = pearson(uvSmall, uvLarge);
    expect(uvCorr).toBeLessThan(0.6);

    // Stable regional identity: every Medium region persists identically inside Very Large
    const medSpec = createAlpineValleySpec();
    medSpec.dimensions.resolution = 129;
    medSpec.dimensions.sizeMeters = 1536;
    const xlSpec = createAlpineValleySpec();
    xlSpec.dimensions.resolution = 129;
    xlSpec.dimensions.sizeMeters = 3840;

    const medWorld = generateWorld(medSpec);
    const xlWorld = generateWorld(xlSpec);
    const xlById = new Map(xlWorld.geoRegions.map((r) => [r.id, r]));

    for (const reg of medWorld.geoRegions) {
      const match = xlById.get(reg.id);
      expect(match).toBeDefined();
      expect(match!.name).toBe(reg.name);
      expect(match!.type).toBe(reg.type);
      expect(match!.centerWx).toBe(reg.centerWx);
      expect(match!.centerWz).toBe(reg.centerWz);
    }
  });

  it('keeps expanded dry Desert Canyon worlds strictly water-free with zero lake/coastal regions', () => {
    const spec = createDesertCanyonSpec();
    spec.dimensions.resolution = 129;
    spec.dimensions.sizeMeters = 3840;
    const world = generateWorld(spec);

    expect(world.stats.geoRegionCount).toBeGreaterThanOrEqual(12);
    expect(world.stats.lakeCount).toBe(0);
    expect(world.stats.lakeFraction).toBe(0);
    expect(world.rivers).toHaveLength(0);
    expect(world.waterfalls).toHaveLength(0);
    expect(
      world.geoRegions.some((r) => r.type === 'lakeside' || r.type === 'coastal'),
    ).toBe(false);
  });

  it('deterministically expands all 5 categories at Large size within performance budget', () => {
    const factories = [
      createAlpineValleySpec,
      createTemperateValleySpec,
      createDesertCanyonSpec,
      createTropicalMountainsSpec,
      createMedievalIslandSpec,
    ];

    for (const create of factories) {
      const specA = create();
      specA.dimensions.resolution = 129;
      specA.dimensions.sizeMeters = 2560;
      const specB = structuredClone(specA);

      const worldA = generateWorld(specA);
      const worldB = generateWorld(specB);

      expect(worldA.stats.checksum).toBe(worldB.stats.checksum);
      expect(worldA.stats.geoRegionCount).toBeGreaterThanOrEqual(7);
      expect(worldA.stats.generationTimeMs).toBeLessThan(2000);
    }
  });
});
