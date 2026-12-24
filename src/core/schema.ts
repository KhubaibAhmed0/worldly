import { z } from 'zod';

export const SCHEMA_VERSION = '1.0.0' as const;
export const GENERATOR_VERSION = '0.4.0' as const;

export const BIOME_IDS = [
  'deep_water',
  'shallow_water',
  'beach',
  'plains',
  'forest',
  'desert',
  'tundra',
  'highland',
  'mountain',
  'snow',
] as const;

export const BiomeIdSchema = z.enum(BIOME_IDS);
export type BiomeId = z.infer<typeof BiomeIdSchema>;

export const LANDSCAPE_CATEGORIES = [
  'alpine',
  'temperate',
  'desert',
  'tropical',
  'island',
] as const;
export const LandscapeCategorySchema = z.enum(LANDSCAPE_CATEGORIES);
export type LandscapeCategory = z.infer<typeof LandscapeCategorySchema>;

export const MOUNTAIN_STYLES = [
  'sharp_peaks',
  'rounded_ranges',
  'layered_ridges',
  'eroded_peaks',
  'mesas',
] as const;
export const MountainStyleSchema = z.enum(MOUNTAIN_STYLES);
export type MountainStyle = z.infer<typeof MountainStyleSchema>;

export const REGION_KINDS = [
  'mountain_range',
  'forest',
  'valley',
  'plains',
  'desert',
  'tundra',
  'coast',
  'lake_basin',
] as const;

export const RegionKindSchema = z.enum(REGION_KINDS);
export type RegionKind = z.infer<typeof RegionKindSchema>;

export const WORLD_ARCHETYPES = ['island', 'continent', 'valley', 'archipelago'] as const;
export const WorldArchetypeSchema = z.enum(WORLD_ARCHETYPES);
export type WorldArchetype = z.infer<typeof WorldArchetypeSchema>;

export const SETTLEMENT_TIERS = ['hamlet', 'village', 'town', 'capital'] as const;
export const SettlementTierSchema = z.enum(SETTLEMENT_TIERS);
export type SettlementTier = z.infer<typeof SettlementTierSchema>;

export const ROAD_KINDS = ['dirt_path', 'stone_road', 'highway'] as const;
export const RoadKindSchema = z.enum(ROAD_KINDS);
export type RoadKind = z.infer<typeof RoadKindSchema>;

const NormalizedCoordSchema = z.number().min(0).max(1);

export const Point2DSchema = z.object({
  x: NormalizedCoordSchema,
  z: NormalizedCoordSchema,
});
export type Point2D = z.infer<typeof Point2DSchema>;

export const CircleShapeSchema = z.object({
  type: z.literal('circle'),
  cx: NormalizedCoordSchema,
  cz: NormalizedCoordSchema,
  radius: z.number().min(0.02).max(0.95),
  falloff: z.number().min(0.01).max(1),
});

export const RectShapeSchema = z
  .object({
    type: z.literal('rect'),
    minX: NormalizedCoordSchema,
    minZ: NormalizedCoordSchema,
    maxX: NormalizedCoordSchema,
    maxZ: NormalizedCoordSchema,
    falloff: z.number().min(0.01).max(1),
  })
  .refine((r) => r.minX < r.maxX && r.minZ < r.maxZ, {
    message: 'Rectangle bounds must satisfy minX < maxX and minZ < maxZ',
  });

export const RegionShapeSchema = z.discriminatedUnion('type', [
  CircleShapeSchema,
  RectShapeSchema,
]);
export type RegionShape = z.infer<typeof RegionShapeSchema>;

export const RegionSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  kind: RegionKindSchema,
  shape: RegionShapeSchema,
  elevationDelta: z.number().min(-0.6).max(0.6).optional(),
  biomeOverride: BiomeIdSchema.optional(),
  vegetationDensity: z.number().min(0).max(1).optional(),
  seedSalt: z.string().max(64).optional(),
  locked: z.boolean().default(false),
});
export type RegionSpec = z.infer<typeof RegionSchema>;

export const RiverSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  source: Point2DSchema,
  target: Point2DSchema.optional(),
  widthMeters: z.number().min(2).max(120),
  depthMeters: z.number().min(0.5).max(40),
  locked: z.boolean().default(false),
});
export type RiverSpec = z.infer<typeof RiverSchema>;

export const SettlementSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  tier: SettlementTierSchema,
  position: Point2DSchema,
  radiusMeters: z.number().min(10).max(400),
  fortified: z.boolean().default(false),
  constraints: z
    .object({
      preferCoast: z.boolean().optional(),
      preferRiver: z.boolean().optional(),
      maxSlope: z.number().min(0.01).max(1).optional(),
    })
    .optional(),
  locked: z.boolean().default(false),
});
export type SettlementSpec = z.infer<typeof SettlementSchema>;

export const RoadSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  fromSettlementId: z.string().min(1).max(64),
  toSettlementId: z.string().min(1).max(64),
  kind: RoadKindSchema,
  waypoints: z.array(Point2DSchema).max(32).optional(),
  locked: z.boolean().default(false),
});
export type RoadSpec = z.infer<typeof RoadSchema>;

export const WorldSpecSchema = z
  .object({
    schemaVersion: z.literal(SCHEMA_VERSION),
    generatorVersion: z.string().min(1).max(32),
    id: z.string().min(1).max(64),
    name: z.string().min(1).max(120),
    seed: z.string().min(1).max(128),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
    dimensions: z.object({
      sizeMeters: z.number().min(256).max(4096),
      resolution: z.union([z.literal(129), z.literal(257), z.literal(513)]),
      maxElevationMeters: z.number().min(40).max(1000),
      seaLevelNormalized: z.number().min(0.02).max(0.7),
    }),
    geography: z.object({
      category: LandscapeCategorySchema.default('alpine'),
      archetype: WorldArchetypeSchema,
      mountainStyle: MountainStyleSchema.default('sharp_peaks'),
      mountainIntensity: z.number().min(0).max(1).default(0.72),
      roughness: z.number().min(0).max(1),
      noiseFrequency: z.number().min(0.5).max(8),
      octaves: z.number().int().min(2).max(7),
      erosionIterations: z.number().int().min(0).max(40),
      surfaceDetail: z.number().min(0).max(1).default(0.65),
      materialVariation: z.number().min(0).max(1).default(0.6),
      snowCoverage: z.number().min(0).max(1).default(0.5),
      waterEnabled: z.boolean().default(true),
      moistureBias: z.number().min(-0.5).max(0.5),
      temperatureBias: z.number().min(-0.5).max(0.5),
    }),
    regions: z.array(RegionSchema).max(64),
    rivers: z.array(RiverSchema).max(32),
    settlements: z.array(SettlementSchema).max(64),
    roads: z.array(RoadSchema).max(128),
    environment: z.object({
      sunAzimuthDeg: z.number().min(0).max(360),
      sunElevationDeg: z.number().min(5).max(85),
      fogDensity: z.number().min(0).max(0.005),
      waterTintHex: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Expected 6-digit hex color'),
    }),
  })
  .superRefine((spec, ctx) => {
    const checkUnique = (items: Array<{ id: string }>, label: string) => {
      const seen = new Set<string>();
      items.forEach((item, index) => {
        if (seen.has(item.id)) {
          ctx.addIssue({
            code: 'custom',
            path: [label, index, 'id'],
            message: `Duplicate ${label} id "${item.id}"`,
          });
        }
        seen.add(item.id);
      });
    };

    checkUnique(spec.regions, 'regions');
    checkUnique(spec.rivers, 'rivers');
    checkUnique(spec.settlements, 'settlements');
    checkUnique(spec.roads, 'roads');

    const settlementIds = new Set(spec.settlements.map((s) => s.id));
    spec.roads.forEach((road, index) => {
      if (road.fromSettlementId === road.toSettlementId) {
        ctx.addIssue({
          code: 'custom',
          path: ['roads', index, 'toSettlementId'],
          message: `Road "${road.id}" cannot connect a settlement to itself`,
        });
      }
      if (!settlementIds.has(road.fromSettlementId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['roads', index, 'fromSettlementId'],
          message: `Road "${road.id}" references missing settlement "${road.fromSettlementId}"`,
        });
      }
      if (!settlementIds.has(road.toSettlementId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['roads', index, 'toSettlementId'],
          message: `Road "${road.id}" references missing settlement "${road.toSettlementId}"`,
        });
      }
    });
  });

export type WorldSpec = z.infer<typeof WorldSpecSchema>;

export const WorldActionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('CREATE_REGION'),
    region: RegionSchema,
  }),
  z.object({
    type: z.literal('MODIFY_TERRAIN'),
    patch: z.object({
      category: LandscapeCategorySchema.optional(),
      archetype: WorldArchetypeSchema.optional(),
      mountainStyle: MountainStyleSchema.optional(),
      mountainIntensity: z.number().min(0).max(1).optional(),
      roughness: z.number().min(0).max(1).optional(),
      noiseFrequency: z.number().min(0.5).max(8).optional(),
      octaves: z.number().int().min(2).max(7).optional(),
      surfaceDetail: z.number().min(0).max(1).optional(),
      materialVariation: z.number().min(0).max(1).optional(),
      snowCoverage: z.number().min(0).max(1).optional(),
      waterEnabled: z.boolean().optional(),
      seaLevelNormalized: z.number().min(0.02).max(0.7).optional(),
      maxElevationMeters: z.number().min(40).max(1000).optional(),
      regionId: z.string().min(1).optional(),
      elevationDelta: z.number().min(-0.6).max(0.6).optional(),
    }),
  }),
  z.object({
    type: z.literal('CHANGE_BIOME'),
    regionId: z.string().min(1),
    biome: BiomeIdSchema,
  }),
  z.object({
    type: z.literal('CREATE_RIVER'),
    river: RiverSchema,
  }),
  z.object({
    type: z.literal('MODIFY_ROAD'),
    road: RoadSchema,
  }),
  z.object({
    type: z.literal('PLACE_SETTLEMENT'),
    settlement: SettlementSchema,
  }),
  z.object({
    type: z.literal('MOVE_ENTITY'),
    entityKind: z.enum(['region', 'settlement', 'river']),
    entityId: z.string().min(1),
    position: Point2DSchema,
  }),
  z.object({
    type: z.literal('DELETE_ENTITY'),
    entityKind: z.enum(['region', 'settlement', 'river', 'road']),
    entityId: z.string().min(1),
  }),
  z.object({
    type: z.literal('REGENERATE_REGION'),
    regionId: z.string().min(1),
    newSalt: z.string().min(1).max(64),
  }),
]);
export type WorldAction = z.infer<typeof WorldActionSchema>;

export interface ValidationIssue {
  path: string;
  message: string;
}

export type ValidationResult<T> =
  | { ok: true; data: T }
  | { ok: false; issues: ValidationIssue[] };

export function validateWorldSpec(input: unknown): ValidationResult<WorldSpec> {
  const result = WorldSpecSchema.safeParse(input);
  if (result.success) {
    return { ok: true, data: result.data };
  }
  return {
    ok: false,
    issues: result.error.issues.map((issue) => ({
      path: issue.path.join('.') || '<root>',
      message: issue.message,
    })),
  };
}

export function parseWorldSpecJson(rawJson: string): ValidationResult<WorldSpec> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      ok: false,
      issues: [
        {
          path: '<json>',
          message: err instanceof Error ? err.message : 'Invalid JSON syntax',
        },
      ],
    };
  }
  return validateWorldSpec(parsed);
}

export function serializeWorldSpec(spec: WorldSpec): string {
  return JSON.stringify(spec, null, 2);
}
