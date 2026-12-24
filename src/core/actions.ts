import {
  WorldActionSchema,
  validateWorldSpec,
  type WorldAction,
  type WorldSpec,
} from './schema';

export interface RejectedAction {
  index: number;
  type: string;
  reason: string;
}

export interface ActionBatchResult {
  ok: boolean;
  spec: WorldSpec;
  appliedSummaries: string[];
  rejected: RejectedAction[];
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function applySingleAction(
  draft: WorldSpec,
  action: WorldAction,
): { ok: true; summary: string } | { ok: false; reason: string } {
  switch (action.type) {
    case 'CREATE_REGION': {
      if (draft.regions.some((r) => r.id === action.region.id)) {
        return { ok: false, reason: `Region "${action.region.id}" already exists` };
      }
      draft.regions.push(action.region);
      return { ok: true, summary: `Created region "${action.region.name}" (${action.region.kind})` };
    }

    case 'MODIFY_TERRAIN': {
      const { patch } = action;
      if (patch.regionId !== undefined) {
        const region = draft.regions.find((r) => r.id === patch.regionId);
        if (!region) {
          return { ok: false, reason: `Region "${patch.regionId}" not found` };
        }
        if (region.locked) {
          return { ok: false, reason: `Region "${region.name}" is locked` };
        }
        if (patch.elevationDelta !== undefined) {
          region.elevationDelta = patch.elevationDelta;
        }
        return { ok: true, summary: `Updated terrain elevation for region "${region.name}"` };
      }

      if (patch.category !== undefined) draft.geography.category = patch.category;
      if (patch.archetype !== undefined) draft.geography.archetype = patch.archetype;
      if (patch.mountainStyle !== undefined) draft.geography.mountainStyle = patch.mountainStyle;
      if (patch.mountainIntensity !== undefined) draft.geography.mountainIntensity = patch.mountainIntensity;
      if (patch.roughness !== undefined) draft.geography.roughness = patch.roughness;
      if (patch.noiseFrequency !== undefined) draft.geography.noiseFrequency = patch.noiseFrequency;
      if (patch.octaves !== undefined) draft.geography.octaves = patch.octaves;
      if (patch.surfaceDetail !== undefined) draft.geography.surfaceDetail = patch.surfaceDetail;
      if (patch.materialVariation !== undefined) draft.geography.materialVariation = patch.materialVariation;
      if (patch.snowCoverage !== undefined) draft.geography.snowCoverage = patch.snowCoverage;
      if (patch.waterEnabled !== undefined) draft.geography.waterEnabled = patch.waterEnabled;
      if (patch.seaLevelNormalized !== undefined) {
        draft.dimensions.seaLevelNormalized = patch.seaLevelNormalized;
      }
      if (patch.maxElevationMeters !== undefined) {
        draft.dimensions.maxElevationMeters = patch.maxElevationMeters;
      }
      return { ok: true, summary: 'Updated global terrain parameters' };
    }

    case 'CHANGE_BIOME': {
      const region = draft.regions.find((r) => r.id === action.regionId);
      if (!region) {
        return { ok: false, reason: `Region "${action.regionId}" not found` };
      }
      if (region.locked) {
        return { ok: false, reason: `Region "${region.name}" is locked` };
      }
      region.biomeOverride = action.biome;
      return { ok: true, summary: `Set biome of "${region.name}" to ${action.biome}` };
    }

    case 'CREATE_RIVER': {
      if (draft.rivers.some((r) => r.id === action.river.id)) {
        return { ok: false, reason: `River "${action.river.id}" already exists` };
      }
      draft.rivers.push(action.river);
      return { ok: true, summary: `Created river "${action.river.name}"` };
    }

    case 'MODIFY_ROAD': {
      const existingIndex = draft.roads.findIndex((r) => r.id === action.road.id);
      if (existingIndex >= 0) {
        const existing = draft.roads[existingIndex]!;
        if (existing.locked) {
          return { ok: false, reason: `Road "${existing.name}" is locked` };
        }
        draft.roads[existingIndex] = action.road;
        return { ok: true, summary: `Updated road "${action.road.name}"` };
      }
      draft.roads.push(action.road);
      return { ok: true, summary: `Created road "${action.road.name}"` };
    }

    case 'PLACE_SETTLEMENT': {
      if (draft.settlements.some((s) => s.id === action.settlement.id)) {
        return { ok: false, reason: `Settlement "${action.settlement.id}" already exists` };
      }
      draft.settlements.push(action.settlement);
      return {
        ok: true,
        summary: `Placed ${action.settlement.tier} "${action.settlement.name}"`,
      };
    }

    case 'MOVE_ENTITY': {
      if (action.entityKind === 'region') {
        const region = draft.regions.find((r) => r.id === action.entityId);
        if (!region) return { ok: false, reason: `Region "${action.entityId}" not found` };
        if (region.locked) return { ok: false, reason: `Region "${region.name}" is locked` };
        if (region.shape.type === 'circle') {
          region.shape.cx = action.position.x;
          region.shape.cz = action.position.z;
        } else {
          const halfW = (region.shape.maxX - region.shape.minX) / 2;
          const halfH = (region.shape.maxZ - region.shape.minZ) / 2;
          const cx = Math.max(halfW, Math.min(1 - halfW, action.position.x));
          const cz = Math.max(halfH, Math.min(1 - halfH, action.position.z));
          region.shape.minX = clamp01(cx - halfW);
          region.shape.maxX = clamp01(cx + halfW);
          region.shape.minZ = clamp01(cz - halfH);
          region.shape.maxZ = clamp01(cz + halfH);
        }
        return { ok: true, summary: `Moved region "${region.name}"` };
      }

      if (action.entityKind === 'settlement') {
        const settlement = draft.settlements.find((s) => s.id === action.entityId);
        if (!settlement) return { ok: false, reason: `Settlement "${action.entityId}" not found` };
        if (settlement.locked) return { ok: false, reason: `Settlement "${settlement.name}" is locked` };
        settlement.position = { ...action.position };
        return { ok: true, summary: `Moved settlement "${settlement.name}"` };
      }

      const river = draft.rivers.find((r) => r.id === action.entityId);
      if (!river) return { ok: false, reason: `River "${action.entityId}" not found` };
      if (river.locked) return { ok: false, reason: `River "${river.name}" is locked` };
      river.source = { ...action.position };
      return { ok: true, summary: `Moved river source "${river.name}"` };
    }

    case 'DELETE_ENTITY': {
      if (action.entityKind === 'region') {
        const target = draft.regions.find((r) => r.id === action.entityId);
        if (!target) return { ok: false, reason: `Region "${action.entityId}" not found` };
        if (target.locked) return { ok: false, reason: `Region "${target.name}" is locked` };
        draft.regions = draft.regions.filter((r) => r.id !== action.entityId);
        return { ok: true, summary: `Deleted region "${target.name}"` };
      }

      if (action.entityKind === 'settlement') {
        const target = draft.settlements.find((s) => s.id === action.entityId);
        if (!target) return { ok: false, reason: `Settlement "${action.entityId}" not found` };
        if (target.locked) return { ok: false, reason: `Settlement "${target.name}" is locked` };
        const attachedLockedRoad = draft.roads.find(
          (r) =>
            r.locked &&
            (r.fromSettlementId === action.entityId || r.toSettlementId === action.entityId),
        );
        if (attachedLockedRoad) {
          return {
            ok: false,
            reason: `Cannot delete "${target.name}" while connected to locked road "${attachedLockedRoad.name}"`,
          };
        }
        draft.settlements = draft.settlements.filter((s) => s.id !== action.entityId);
        draft.roads = draft.roads.filter(
          (r) => r.fromSettlementId !== action.entityId && r.toSettlementId !== action.entityId,
        );
        return { ok: true, summary: `Deleted settlement "${target.name}" and unlinked roads` };
      }

      if (action.entityKind === 'river') {
        const target = draft.rivers.find((r) => r.id === action.entityId);
        if (!target) return { ok: false, reason: `River "${action.entityId}" not found` };
        if (target.locked) return { ok: false, reason: `River "${target.name}" is locked` };
        draft.rivers = draft.rivers.filter((r) => r.id !== action.entityId);
        return { ok: true, summary: `Deleted river "${target.name}"` };
      }

      const target = draft.roads.find((r) => r.id === action.entityId);
      if (!target) return { ok: false, reason: `Road "${action.entityId}" not found` };
      if (target.locked) return { ok: false, reason: `Road "${target.name}" is locked` };
      draft.roads = draft.roads.filter((r) => r.id !== action.entityId);
      return { ok: true, summary: `Deleted road "${target.name}"` };
    }

    case 'REGENERATE_REGION': {
      const region = draft.regions.find((r) => r.id === action.regionId);
      if (!region) return { ok: false, reason: `Region "${action.regionId}" not found` };
      if (region.locked) return { ok: false, reason: `Region "${region.name}" is locked` };
      region.seedSalt = action.newSalt;
      return { ok: true, summary: `Updated regeneration salt for region "${region.name}"` };
    }
  }
}

export function applyWorldActionBatch(
  currentSpec: WorldSpec,
  rawActions: readonly unknown[],
): ActionBatchResult {
  const draft = structuredClone(currentSpec);
  const appliedSummaries: string[] = [];
  const rejected: RejectedAction[] = [];

  for (let i = 0; i < rawActions.length; i++) {
    const raw = rawActions[i];
    const parsed = WorldActionSchema.safeParse(raw);
    if (!parsed.success) {
      rejected.push({
        index: i,
        type:
          typeof raw === 'object' && raw !== null && 'type' in raw
            ? String((raw as { type: unknown }).type)
            : 'UNKNOWN',
        reason: parsed.error.issues
          .map((iss) => `${iss.path.join('.') || '<root>'}: ${iss.message}`)
          .join('; '),
      });
      continue;
    }

    const res = applySingleAction(draft, parsed.data);
    if (res.ok) {
      appliedSummaries.push(res.summary);
    } else {
      rejected.push({ index: i, type: parsed.data.type, reason: res.reason });
    }
  }

  if (rejected.length > 0) {
    return { ok: false, spec: currentSpec, appliedSummaries: [], rejected };
  }

  draft.updatedAt = new Date().toISOString();
  const validated = validateWorldSpec(draft);
  if (!validated.ok) {
    return {
      ok: false,
      spec: currentSpec,
      appliedSummaries: [],
      rejected: validated.issues.map((iss) => ({
        index: -1,
        type: 'WORLD_SPEC_VALIDATION',
        reason: `${iss.path}: ${iss.message}`,
      })),
    };
  }

  return {
    ok: true,
    spec: validated.data,
    appliedSummaries,
    rejected: [],
  };
}
