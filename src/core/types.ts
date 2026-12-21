import type { BiomeId, WorldSpec } from './schema';

export type ViewportMode = 'shaded' | 'elevation' | 'moisture' | 'slope';

export interface BiomeDefinition {
  id: BiomeId;
  index: number;
  label: string;
  rgb: readonly [number, number, number];
}

export const BIOME_DEFINITIONS: readonly BiomeDefinition[] = [
  { id: 'deep_water', index: 0, label: 'Deep Water', rgb: [0.06, 0.16, 0.30] },
  { id: 'shallow_water', index: 1, label: 'Shallow Water', rgb: [0.12, 0.34, 0.48] },
  { id: 'beach', index: 2, label: 'Coast / Beach', rgb: [0.76, 0.70, 0.52] },
  { id: 'plains', index: 3, label: 'Plains', rgb: [0.40, 0.56, 0.28] },
  { id: 'forest', index: 4, label: 'Forest', rgb: [0.18, 0.39, 0.20] },
  { id: 'desert', index: 5, label: 'Desert', rgb: [0.78, 0.65, 0.40] },
  { id: 'tundra', index: 6, label: 'Tundra', rgb: [0.52, 0.57, 0.50] },
  { id: 'highland', index: 7, label: 'Highlands', rgb: [0.36, 0.44, 0.29] },
  { id: 'mountain', index: 8, label: 'Mountain Rock', rgb: [0.43, 0.42, 0.41] },
  { id: 'snow', index: 9, label: 'Alpine Snow', rgb: [0.90, 0.93, 0.96] },
] as const;

export const BIOME_INDEX_BY_ID: Record<BiomeId, number> = Object.fromEntries(
  BIOME_DEFINITIONS.map((b) => [b.id, b.index]),
) as Record<BiomeId, number>;

export function getBiomeByIndex(index: number): BiomeDefinition {
  return BIOME_DEFINITIONS[index] ?? BIOME_DEFINITIONS[3]!;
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
  landFraction: number;
  lakeFraction: number;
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
  stats: WorldStats;
}

export interface SelectedEntity {
  kind: 'world' | 'region' | 'settlement' | 'river' | 'road';
  id: string;
}
