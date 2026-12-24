import {
  hashFloat32Array,
  validateWorldSpec,
  type GeneratedWorld,
  type TerrainGrid,
  type WorldSpec,
} from '../core';
import { classifyBiomes } from './biomes';
import { applyErosion } from './erosion';
import { computeHydrology } from './hydrology';
import { finalizeGeneratedRegions } from './regions';
import { generateRivers } from './rivers';
import { generateRoads } from './roads';
import { generateScatter } from './scatter';
import { sculptGullies, sculptMesaCliffs, sharpenCrests } from './sculpt';
import { generateSettlements } from './settlements';
import { computeSlopes, enforceIslandPerimeter, synthesizeTerrain } from './terrain';
import { detectWaterfalls } from './waterfalls';

export function generateWorld(spec: WorldSpec): GeneratedWorld {
  const validation = validateWorldSpec(spec);
  if (!validation.ok) {
    const details = validation.issues.map((i) => `${i.path}: ${i.message}`).join('; ');
    throw new Error(`Invalid WorldSpec cannot be generated: ${details}`);
  }

  const validSpec = validation.data;
  const startMs = performance.now();
  const res = validSpec.dimensions.resolution;
  const sizeMeters = validSpec.dimensions.sizeMeters;
  const seaLevel = validSpec.dimensions.seaLevelNormalized;
  const maxElev = validSpec.dimensions.maxElevationMeters;
  const waterEnabled = validSpec.geography.waterEnabled;

  // 1. Hierarchical 3-scale world-space terrain synthesis + regional composition + erosion
  const { heights, regionField, regionalMaps } = synthesizeTerrain(validSpec);
  sharpenCrests(heights, validSpec);
  sculptGullies(heights, validSpec);
  applyErosion(heights, validSpec);
  sculptMesaCliffs(heights, validSpec);
  enforceIslandPerimeter(heights, validSpec);

  // 2. Pre-hydrology & watershed-aware river generation (explicit spec rivers + expanded regional network)
  let rivers: GeneratedWorld['rivers'] = [];
  let riverMask: Uint8Array = new Uint8Array(res * res);
  if (waterEnabled) {
    const preHydro = computeHydrology(heights, validSpec, regionalMaps);
    const riverRes = generateRivers(
      heights,
      preHydro.waterLevel,
      validSpec,
      regionField,
      preHydro.flowAccumulation,
    );
    rivers = riverRes.rivers;
    riverMask = riverRes.riverMask;
  }

  // 3. Detect cliff waterfalls along all carved river paths
  const waterfalls = detectWaterfalls(rivers, validSpec);

  // 4. Optional settlements (preserved for worlds that define them)
  const { settlements, settlementMask } = generateSettlements(heights, riverMask, validSpec);

  // 5. Final slopes, hydrology, regional metadata, and climate biomes
  enforceIslandPerimeter(heights, validSpec);
  const slopes = computeSlopes(heights, validSpec);
  const hydrology = computeHydrology(heights, validSpec, regionalMaps);
  const geoRegions = finalizeGeneratedRegions(regionField, heights, res, sizeMeters);
  const biomes = classifyBiomes(
    {
      heights,
      slopes,
      waterDepth: hydrology.waterDepth,
      moisture: hydrology.moisture,
      temperature: hydrology.temperature,
      regionalMaps,
    },
    validSpec,
  );

  // 6. Optional A* roads connecting settlements
  const { roads, roadMask } = generateRoads(heights, slopes, riverMask, settlements, validSpec);

  // 7. World-space clustered vegetation and rock formation scatter
  const scatter = generateScatter(
    {
      heights,
      slopes,
      waterDepth: hydrology.waterDepth,
      moisture: hydrology.moisture,
      temperature: hydrology.temperature,
      biomes,
      riverMask,
      roadMask,
      settlementMask,
      regionalMaps,
    },
    validSpec,
  );

  let minH = 1;
  let maxH = 0;
  let landCells = 0;
  const count = res * res;
  for (let i = 0; i < count; i++) {
    const h = heights[i]!;
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
    if (!waterEnabled || h >= seaLevel) landCells++;
  }

  const buildingCount = settlements.reduce((sum, s) => sum + s.buildings.length, 0);
  const mountainRangeCount = geoRegions.filter(
    (r) => r.type === 'mountain_range' || r.type === 'snow_highlands' || r.type === 'rocky_highlands',
  ).length;

  const terrain: TerrainGrid = {
    resolution: res,
    sizeMeters,
    maxElevationMeters: maxElev,
    seaLevelNormalized: seaLevel,
    heights,
    slopes,
    waterLevel: hydrology.waterLevel,
    waterDepth: hydrology.waterDepth,
    flowAccumulation: hydrology.flowAccumulation,
    moisture: hydrology.moisture,
    temperature: hydrology.temperature,
    biomes,
  };

  return {
    schemaVersion: validSpec.schemaVersion,
    generatorVersion: validSpec.generatorVersion,
    seed: validSpec.seed,
    terrain,
    geoRegions,
    rivers,
    waterfalls,
    settlements,
    roads,
    scatter,
    stats: {
      vertexCount: count,
      triangleCount: (res - 1) * (res - 1) * 2,
      worldAreaKm2: Math.round(((sizeMeters * sizeMeters) / 1_000_000) * 100) / 100,
      geoRegionCount: geoRegions.length,
      mountainRangeCount,
      lakeCount: hydrology.lakeCount,
      landFraction: landCells / count,
      lakeFraction: hydrology.lakeFraction,
      riverCount: rivers.length,
      waterfallCount: waterfalls.length,
      settlementCount: settlements.length,
      buildingCount,
      roadCount: roads.length,
      vegetationCount: scatter.count,
      minElevationMeters: minH * maxElev,
      maxElevationMeters: maxH * maxElev,
      generationTimeMs: Math.round((performance.now() - startMs) * 100) / 100,
      checksum: hashFloat32Array(heights),
    },
  };
}
