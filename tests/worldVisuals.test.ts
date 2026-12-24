import { describe, expect, it } from 'vitest';
import { SCATTER_KIND, WORLD_PRESETS, createAlpineValleySpec, createDesertCanyonSpec } from '../src/core';
import { findVista } from '../src/editor/viewport/vistaCamera';
import { generateWorld, sculptGullies, sculptMesaCliffs, sharpenCrests, synthesizeTerrain } from '../src/generation';

const worlds = WORLD_PRESETS.map((preset) => {
  const spec = preset.create();
  spec.dimensions.resolution = 129;
  return { spec, world: generateWorld(spec) };
});

describe('World visuals', () => {
  it('sculpts deterministic heights that stay inside the valid range', () => {
    for (const create of [createAlpineValleySpec, createDesertCanyonSpec]) {
      const spec = create();
      spec.dimensions.resolution = 129;
      const run = () => {
        const { heights } = synthesizeTerrain(spec);
        const before = heights.slice();
        sharpenCrests(heights, spec);
        sculptGullies(heights, spec);
        sculptMesaCliffs(heights, spec);
        expect(heights).not.toEqual(before);
        return heights;
      };
      const heights = run();
      expect(heights).toEqual(run());
      expect(heights.every((h) => h >= 0 && h <= 1)).toBe(true);
    }
  });

  it('plants species that suit each landscape', () => {
    for (const { spec, world } of worlds) {
      const kinds = new Set(world.scatter.kinds);
      const category = spec.geography.category;
      expect(kinds.has(SCATTER_KIND.PALM)).toBe(category === 'tropical');
      expect(kinds.has(SCATTER_KIND.CACTUS)).toBe(category === 'desert');
      expect(kinds.has(SCATTER_KIND.PINE)).toBe(category !== 'tropical' && category !== 'desert');
      expect(kinds.has(SCATTER_KIND.ROCK)).toBe(true);
    }
  });

  it('opens every preset from above dry ground with nothing in front of the target', () => {
    for (const { spec, world } of worlds) {
      const { position, target } = findVista(world, spec.environment.sunAzimuthDeg);
      const { resolution: res, sizeMeters, maxElevationMeters, heights, waterDepth } = world.terrain;
      const indexAt = (x: number, z: number) =>
        Math.round((z / sizeMeters + 0.5) * (res - 1)) * res + Math.round((x / sizeMeters + 0.5) * (res - 1));

      const camera = indexAt(position[0], position[2]);
      expect(position[1]).toBeGreaterThan(heights[camera]! * maxElevationMeters + 20);
      expect(waterDepth[camera]!).toBeLessThanOrEqual(0.002);
      for (let t = 0; t < 0.85; t += 0.05) {
        const at = position.map((p, i) => p + (target[i]! - p) * t);
        expect(at[1]!).toBeGreaterThan(heights[indexAt(at[0]!, at[2]!)]! * maxElevationMeters);
      }
    }
  });
});
