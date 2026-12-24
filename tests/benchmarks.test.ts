import { describe, expect, it } from 'vitest';
import {
  createAlpineValleySpec,
  createDesertCanyonSpec,
  createTemperateValleySpec,
  createTropicalMountainsSpec,
} from '../src/core';
import { detectWaterfalls, generateWorld } from '../src/generation';

describe('Terrain Overhaul — 4 visual benchmarks, optional water & waterfalls', () => {
  it('generates all 4 landscape benchmarks with distinct deterministic topographies', () => {
    const specs = [
      createAlpineValleySpec(),
      createTemperateValleySpec(),
      createDesertCanyonSpec(),
      createTropicalMountainsSpec(),
    ];

    const checksums = new Set<string>();
    for (const spec of specs) {
      spec.dimensions.resolution = 129;
      const world = generateWorld(spec);
      expect(world.terrain.heights.length).toBe(129 * 129);
      expect(world.stats.maxElevationMeters - world.stats.minElevationMeters).toBeGreaterThan(80);
      checksums.add(world.stats.checksum);
    }

    expect(checksums.size).toBe(4);
  });

  it('produces strictly dry terrain with zero water, lakes, rivers, or waterfalls when waterEnabled is false', () => {
    const desert = createDesertCanyonSpec();
    desert.dimensions.resolution = 129;
    expect(desert.geography.waterEnabled).toBe(false);

    const world = generateWorld(desert);
    expect(world.stats.lakeFraction).toBe(0);
    expect(world.rivers).toHaveLength(0);
    expect(world.waterfalls).toHaveLength(0);
    for (let i = 0; i < world.terrain.waterDepth.length; i++) {
      expect(world.terrain.waterDepth[i]).toBe(0);
    }

    // Falsification check: turning waterEnabled off on Alpine also strips all water
    const dryAlpine = createAlpineValleySpec();
    dryAlpine.dimensions.resolution = 129;
    dryAlpine.geography.waterEnabled = false;
    const dryWorld = generateWorld(dryAlpine);
    expect(dryWorld.stats.lakeFraction).toBe(0);
    expect(dryWorld.rivers).toHaveLength(0);
    expect(dryWorld.waterfalls).toHaveLength(0);
  });

  it('detects steep cliff waterfalls accurately and ignores gentle slopes', () => {
    const spec = createAlpineValleySpec();
    spec.dimensions.sizeMeters = 1000;
    spec.dimensions.maxElevationMeters = 400;

    // River plunging 40m over 20m horizontal run (slope = 2.0) -> must emit 1 waterfall
    const cliffRiver = {
      id: 'riv_cliff',
      name: 'Cliff Drop',
      widthMeters: 16,
      depthMeters: 4,
      points: [
        { nx: 0.5, nz: 0.2, yNorm: 0.6, widthMeters: 14 },
        { nx: 0.5, nz: 0.22, yNorm: 0.59, widthMeters: 14 },
        { nx: 0.5, nz: 0.24, yNorm: 0.49, widthMeters: 14 },
        { nx: 0.5, nz: 0.26, yNorm: 0.48, widthMeters: 14 },
      ],
    };
    const falls = detectWaterfalls([cliffRiver], spec);
    expect(falls).toHaveLength(1);
    expect(falls[0]!.dropMeters).toBeGreaterThanOrEqual(35);

    // Gentle valley river (2m drop per 40m run) -> zero waterfalls
    const gentleRiver = {
      id: 'riv_gentle',
      name: 'Gentle Stream',
      widthMeters: 16,
      depthMeters: 4,
      points: [
        { nx: 0.5, nz: 0.2, yNorm: 0.3, widthMeters: 14 },
        { nx: 0.5, nz: 0.24, yNorm: 0.295, widthMeters: 14 },
        { nx: 0.5, nz: 0.28, yNorm: 0.29, widthMeters: 14 },
        { nx: 0.5, nz: 0.32, yNorm: 0.285, widthMeters: 14 },
      ],
    };
    expect(detectWaterfalls([gentleRiver], spec)).toHaveLength(0);
  });
});
