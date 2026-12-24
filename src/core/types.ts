import type { BiomeId, RoadKind, SettlementTier, WorldSpec } from './schema';

export type ViewportMode = 'shaded' | 'elevation' | 'moisture' | 'slope';
export type QualityProfile = 'performance' | 'balanced' | 'quality';
export type CameraPreset = 'vista' | 'aerial' | 'overview';

export const GEO_REGION_TYPES = [
  'mountain_range',
  'alpine_valley',
  'forested_hills',
  'rocky_highlands',
  'river_basin',
  'plateau',
  'canyon',
  'lakeside',
  'coastal',
  'snow_highlands',
] as const;

export type GeoRegionType = (typeof GEO_REGION_TYPES)[number];

export interface GeneratedGeoRegion {
  id: string;
  name: string;
  type: GeoRegionType;
  cellX: number;
  cellZ: number;
  isCore: boolean;
  centerWx: number;
  centerWz: number;
  nx: number;
  nz: number;
  radiusMeters: number;
  axisAngleRad: number;
  meanElevationNorm: number;
}

export interface BiomeDefinition {
  id: BiomeId;
  index: number;
  label: string;
  rgb: readonly [number, number, number];
}

export const BIOME_DEFINITIONS: readonly BiomeDefinition[] = [
  { id: 'deep_water', index: 0, label: 'Deep Water', rgb: [0.05, 0.25, 0.48] },
  { id: 'shallow_water', index: 1, label: 'Turquoise Shallows', rgb: [0.12, 0.56, 0.72] },
  { id: 'beach', index: 2, label: 'Sand / Shore', rgb: [0.86, 0.78, 0.58] },
  { id: 'plains', index: 3, label: 'Meadow', rgb: [0.38, 0.64, 0.24] },
  { id: 'forest', index: 4, label: 'Woodland', rgb: [0.22, 0.48, 0.20] },
  { id: 'desert', index: 5, label: 'Sandstone / Desert', rgb: [0.82, 0.61, 0.37] },
  { id: 'tundra', index: 6, label: 'Alpine Heath', rgb: [0.50, 0.58, 0.48] },
  { id: 'highland', index: 7, label: 'Highland Slope', rgb: [0.35, 0.50, 0.28] },
  { id: 'mountain', index: 8, label: 'Granite Cliff', rgb: [0.52, 0.51, 0.50] },
  { id: 'snow', index: 9, label: 'Alpine Snow', rgb: [0.94, 0.96, 0.99] },
] as const;

export const BIOME_INDEX_BY_ID: Record<BiomeId, number> = Object.fromEntries(
  BIOME_DEFINITIONS.map((b) => [b.id, b.index]),
) as Record<BiomeId, number>;

export function getBiomeByIndex(index: number): BiomeDefinition {
  return BIOME_DEFINITIONS[index] ?? BIOME_DEFINITIONS[3]!;
}

export interface RiverPoint {
  nx: number;
  nz: number;
  yNorm: number;
  widthMeters: number;
}

export interface GeneratedRiver {
  id: string;
  name: string;
  widthMeters: number;
  depthMeters: number;
  points: RiverPoint[];
}

export interface GeneratedWaterfall {
  id: string;
  riverId: string;
  topNx: number;
  topNz: number;
  topYNorm: number;
  bottomNx: number;
  bottomNz: number;
  bottomYNorm: number;
  widthMeters: number;
  dropMeters: number;
}

export type BuildingKind = 'keep' | 'tower' | 'wall_segment' | 'hall' | 'house' | 'barn';

export interface BuildingPlacement {
  kind: BuildingKind;
  nx: number;
  nz: number;
  yNorm: number;
  rotationY: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
}

export interface GeneratedSettlement {
  id: string;
  name: string;
  tier: SettlementTier;
  fortified: boolean;
  center: { nx: number; nz: number; yNorm: number };
  radiusMeters: number;
  buildings: BuildingPlacement[];
}

export interface RoadPoint {
  nx: number;
  nz: number;
  yNorm: number;
  widthMeters: number;
}

export interface GeneratedRoad {
  id: string;
  name: string;
  kind: RoadKind;
  fromSettlementId: string;
  toSettlementId: string;
  points: RoadPoint[];
}

export const SCATTER_KIND = {
  PINE: 0,
  OAK: 1,
  BUSH: 2,
  ROCK: 3,
  PALM: 4,
  BIRCH: 5,
  FERN: 6,
  DRY_SHRUB: 7,
  CACTUS: 8,
} as const;

export interface ScatterBuffer {
  count: number;
  kinds: Uint8Array;
  nx: Float32Array;
  nz: Float32Array;
  yNorm: Float32Array;
  scale: Float32Array;
  rotationY: Float32Array;
}

export interface TerrainGrid {
  resolution: 129 | 257 | 513;
  sizeMeters: number;
  maxElevationMeters: number;
  seaLevelNormalized: number;
  heights: Float32Array;
  slopes: Float32Array;
  waterLevel: Float32Array;
  waterDepth: Float32Array;
  flowAccumulation: Float32Array;
  moisture: Float32Array;
  temperature: Float32Array;
  biomes: Uint8Array;
}

export interface WorldStats {
  vertexCount: number;
  triangleCount: number;
  worldAreaKm2: number;
  geoRegionCount: number;
  mountainRangeCount: number;
  lakeCount: number;
  landFraction: number;
  lakeFraction: number;
  riverCount: number;
  waterfallCount: number;
  settlementCount: number;
  buildingCount: number;
  roadCount: number;
  vegetationCount: number;
  minElevationMeters: number;
  maxElevationMeters: number;
  generationTimeMs: number;
  checksum: string;
}

export interface GeneratedWorld {
  schemaVersion: WorldSpec['schemaVersion'];
  generatorVersion: string;
  seed: string;
  terrain: TerrainGrid;
  geoRegions: GeneratedGeoRegion[];
  rivers: GeneratedRiver[];
  waterfalls: GeneratedWaterfall[];
  settlements: GeneratedSettlement[];
  roads: GeneratedRoad[];
  scatter: ScatterBuffer;
  stats: WorldStats;
}

export interface SelectedEntity {
  kind: 'world' | 'region' | 'settlement' | 'river' | 'road';
  id: string;
}
