import { describe, expect, it } from 'vitest';
import { applyWorldActionBatch, createMedievalIslandSpec } from '../src/core';

describe('WorldAction atomic validation & lock enforcement', () => {
  it('applies valid semantic edit batches cleanly', () => {
    const spec = createMedievalIslandSpec();
    const res = applyWorldActionBatch(spec, [
      {
        type: 'CREATE_REGION',
        region: {
          id: 'reg_south_dunes',
          name: 'Southern Dunes',
          kind: 'desert',
          shape: { type: 'circle', cx: 0.25, cz: 0.78, radius: 0.14, falloff: 0.5 },
          biomeOverride: 'desert',
          elevationDelta: 0.08,
          locked: false,
        },
      },
      {
        type: 'MOVE_ENTITY',
        entityKind: 'settlement',
        entityId: 'set_capital',
        position: { x: 0.58, z: 0.8 },
      },
      {
        type: 'REGENERATE_REGION',
        regionId: 'reg_north_mountains',
        newSalt: 'reroll-2',
      },
    ]);

    expect(res.ok).toBe(true);
    expect(res.appliedSummaries).toHaveLength(3);
    expect(res.spec.regions.some((r) => r.id === 'reg_south_dunes')).toBe(true);
    expect(res.spec.settlements.find((s) => s.id === 'set_capital')?.position).toEqual({
      x: 0.58,
      z: 0.8,
    });
    expect(res.spec.regions.find((r) => r.id === 'reg_north_mountains')?.seedSalt).toBe('reroll-2');
  });

  it('rolls back entire batch atomically if any action fails validation', () => {
    const spec = createMedievalIslandSpec();
    const res = applyWorldActionBatch(spec, [
      {
        type: 'MODIFY_TERRAIN',
        patch: { seaLevelNormalized: 0.35 },
      },
      {
        type: 'MOVE_ENTITY',
        entityKind: 'region',
        entityId: 'reg_does_not_exist',
        position: { x: 0.5, z: 0.5 },
      },
    ]);

    expect(res.ok).toBe(false);
    expect(res.rejected).toHaveLength(1);
    expect(res.spec).toBe(spec);
    expect(res.spec.dimensions.seaLevelNormalized).toBe(0.22);
  });

  it('refuses to move, modify, or delete locked entities', () => {
    const spec = createMedievalIslandSpec();
    spec.regions[0]!.locked = true;

    const moveRes = applyWorldActionBatch(spec, [
      {
        type: 'MOVE_ENTITY',
        entityKind: 'region',
        entityId: spec.regions[0]!.id,
        position: { x: 0.2, z: 0.2 },
      },
    ]);
    expect(moveRes.ok).toBe(false);
    expect(moveRes.rejected[0]?.reason).toMatch(/locked/i);

    const delRes = applyWorldActionBatch(spec, [
      {
        type: 'DELETE_ENTITY',
        entityKind: 'region',
        entityId: spec.regions[0]!.id,
      },
    ]);
    expect(delRes.ok).toBe(false);
    expect(delRes.spec.regions).toHaveLength(spec.regions.length);
  });

  it('removes attached unlocked roads when deleting an unlocked settlement', () => {
    const spec = createMedievalIslandSpec();
    const res = applyWorldActionBatch(spec, [
      {
        type: 'DELETE_ENTITY',
        entityKind: 'settlement',
        entityId: 'set_west_village',
      },
    ]);

    expect(res.ok).toBe(true);
    expect(res.spec.settlements.some((s) => s.id === 'set_west_village')).toBe(false);
    expect(res.spec.roads.some((r) => r.toSettlementId === 'set_west_village')).toBe(false);
  });
});
