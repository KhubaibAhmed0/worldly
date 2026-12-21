import { describe, expect, it } from 'vitest';
import {
  WORLD_PRESETS,
  createMedievalIslandSpec,
  parseWorldSpecJson,
  serializeWorldSpec,
  validateWorldSpec,
} from '../src/core';

describe('WorldSpec schema validation', () => {
  it('validates all built-in presets and survives JSON roundtrip', () => {
    for (const preset of WORLD_PRESETS) {
      const spec = preset.create();
      const validated = validateWorldSpec(spec);
      expect(validated.ok).toBe(true);

      const roundtrip = parseWorldSpecJson(serializeWorldSpec(spec));
      expect(roundtrip.ok).toBe(true);
      if (roundtrip.ok) {
        expect(roundtrip.data).toEqual(spec);
      }
    }
  });

  it('rejects malformed JSON safely without throwing', () => {
    const res = parseWorldSpecJson('{ broken json ');
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues[0]?.path).toBe('<json>');
    }
  });

  it('rejects non-(2^n + 1) terrain resolutions', () => {
    const spec = createMedievalIslandSpec();
    const mutated = { ...spec, dimensions: { ...spec.dimensions, resolution: 256 } };
    const res = validateWorldSpec(mutated);
    expect(res.ok).toBe(false);
  });

  it('rejects duplicate region IDs and invalid rect bounds', () => {
    const spec = createMedievalIslandSpec();
    const dupRegion = structuredClone(spec.regions[0]!);
    const dupRes = validateWorldSpec({ ...spec, regions: [...spec.regions, dupRegion] });
    expect(dupRes.ok).toBe(false);

    const badRect = validateWorldSpec({
      ...spec,
      regions: [
        {
          id: 'reg_bad_rect',
          name: 'Inverted',
          kind: 'valley',
          shape: { type: 'rect', minX: 0.7, maxX: 0.2, minZ: 0.1, maxZ: 0.5, falloff: 0.3 },
          locked: false,
        },
      ],
    });
    expect(badRect.ok).toBe(false);
  });

  it('rejects roads referencing missing or identical settlements', () => {
    const spec = createMedievalIslandSpec();
    const missingRef = validateWorldSpec({
      ...spec,
      roads: [
        {
          id: 'road_dangling',
          name: 'Nowhere',
          fromSettlementId: 'set_capital',
          toSettlementId: 'set_nonexistent',
          kind: 'dirt_path',
          locked: false,
        },
      ],
    });
    expect(missingRef.ok).toBe(false);

    const selfLoop = validateWorldSpec({
      ...spec,
      roads: [
        {
          id: 'road_loop',
          name: 'Loop',
          fromSettlementId: 'set_capital',
          toSettlementId: 'set_capital',
          kind: 'stone_road',
          locked: false,
        },
      ],
    });
    expect(selfLoop.ok).toBe(false);
  });
});
