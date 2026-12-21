import { describe, expect, it } from 'vitest';
import { createMedievalIslandSpec } from '../src/core';
import { generateWorld } from '../src/generation';

describe('Deterministic generation', () => {
  it('produces bit-identical heightmaps and checksums for identical specs', () => {
    const specA = createMedievalIslandSpec();
    specA.dimensions.resolution = 129;
    const specB = structuredClone(specA);

    const worldA = generateWorld(specA);
    const worldB = generateWorld(specB);

    expect(worldA.stats.checksum).toBe(worldB.stats.checksum);
    expect(worldA.terrain.heights).toEqual(worldB.terrain.heights);
    expect(worldA.terrain.waterDepth).toEqual(worldB.terrain.waterDepth);
    expect(worldA.terrain.flowAccumulation).toEqual(worldB.terrain.flowAccumulation);
    expect(worldA.terrain.moisture).toEqual(worldB.terrain.moisture);
    expect(worldA.terrain.biomes).toEqual(worldB.terrain.biomes);
  });

  it('changes terrain deterministically when seed changes', () => {
    const specA = createMedievalIslandSpec();
    specA.dimensions.resolution = 129;
    const specB = { ...structuredClone(specA), seed: 'different-seed-101' };

    const worldA = generateWorld(specA);
    const worldB = generateWorld(specB);

    expect(worldA.stats.checksum).not.toBe(worldB.stats.checksum);
  });

  it('scales cleanly across supported 2^n + 1 resolutions', () => {
    const spec129 = createMedievalIslandSpec();
    spec129.dimensions.resolution = 129;
    const spec257 = createMedievalIslandSpec();
    spec257.dimensions.resolution = 257;

    const w129 = generateWorld(spec129);
    const w257 = generateWorld(spec257);

    expect(w129.terrain.heights.length).toBe(129 * 129);
    expect(w257.terrain.heights.length).toBe(257 * 257);
    expect(Math.abs(w129.stats.landFraction - w257.stats.landFraction)).toBeLessThan(0.05);
  });

  it('refuses to generate an invalid WorldSpec', () => {
    const bad = createMedievalIslandSpec();
    // @ts-expect-error deliberate runtime boundary test
    bad.dimensions.resolution = 200;
    expect(() => generateWorld(bad)).toThrow(/Invalid WorldSpec/);
  });
});
