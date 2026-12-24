import { describe, expect, it } from 'vitest';
import { createMedievalIslandSpec } from '../src/core';
import { generateWorld } from '../src/generation';

describe('Phase 3 world architecture & spatial constraints', () => {
  it('generates downhill rivers whose water surface never flows uphill', () => {
    const spec = createMedievalIslandSpec();
    spec.dimensions.resolution = 129;
    const world = generateWorld(spec);

    expect(world.rivers.length).toBe(1);
    const river = world.rivers[0]!;
    expect(river.points.length).toBeGreaterThan(8);

    for (let i = 1; i < river.points.length; i++) {
      expect(river.points[i]!.yNorm).toBeLessThanOrEqual(river.points[i - 1]!.yNorm + 1e-4);
    }
  });

  it('places all settlement buildings strictly above sea level and fortifies the capital', () => {
    const spec = createMedievalIslandSpec();
    spec.dimensions.resolution = 129;
    const world = generateWorld(spec);
    const sea = spec.dimensions.seaLevelNormalized;

    expect(world.settlements.length).toBe(4);
    const capital = world.settlements.find((s) => s.id === 'set_capital');
    expect(capital).toBeDefined();
    expect(capital!.buildings.some((b) => b.kind === 'keep')).toBe(true);
    expect(capital!.buildings.some((b) => b.kind === 'tower')).toBe(true);
    expect(capital!.buildings.some((b) => b.kind === 'wall_segment')).toBe(true);

    for (const settlement of world.settlements) {
      expect(settlement.buildings.length).toBeGreaterThan(0);
      for (const b of settlement.buildings) {
        expect(b.yNorm).toBeGreaterThan(sea);
      }
    }
  });

  it('relocates a settlement anchored in deep ocean onto dry land', () => {
    const spec = createMedievalIslandSpec();
    spec.dimensions.resolution = 129;
    spec.settlements = [
      {
        id: 'set_wet_anchor',
        name: 'Relocated Port',
        tier: 'village',
        position: { x: 0.08, z: 0.5 },
        radiusMeters: 40,
        fortified: false,
        locked: false,
      },
    ];
    spec.roads = [];

    const world = generateWorld(spec);
    const placed = world.settlements[0]!;
    expect(placed.center.yNorm).toBeGreaterThan(spec.dimensions.seaLevelNormalized);
    for (const b of placed.buildings) {
      expect(b.yNorm).toBeGreaterThan(spec.dimensions.seaLevelNormalized);
    }
  });

  it('connects road endpoints accurately to their settlements', () => {
    const spec = createMedievalIslandSpec();
    spec.dimensions.resolution = 129;
    const world = generateWorld(spec);

    expect(world.roads.length).toBe(3);
    for (const road of world.roads) {
      const from = world.settlements.find((s) => s.id === road.fromSettlementId)!;
      const to = world.settlements.find((s) => s.id === road.toSettlementId)!;
      const start = road.points[0]!;
      const end = road.points[road.points.length - 1]!;

      expect(Math.hypot(start.nx - from.center.nx, start.nz - from.center.nz)).toBeLessThan(0.03);
      expect(Math.hypot(end.nx - to.center.nx, end.nz - to.center.nz)).toBeLessThan(0.03);
    }
  });

  it('places deterministic vegetation strictly above sea level and outside water', () => {
    const spec = createMedievalIslandSpec();
    spec.dimensions.resolution = 129;
    const worldA = generateWorld(spec);
    const worldB = generateWorld(structuredClone(spec));

    expect(worldA.scatter.count).toBeGreaterThan(200);
    expect(worldA.scatter.count).toBe(worldB.scatter.count);
    expect(worldA.scatter.nx).toEqual(worldB.scatter.nx);
    expect(worldA.scatter.kinds).toEqual(worldB.scatter.kinds);

    for (let i = 0; i < worldA.scatter.count; i++) {
      expect(worldA.scatter.yNorm[i]!).toBeGreaterThan(spec.dimensions.seaLevelNormalized);
    }
  });
});
