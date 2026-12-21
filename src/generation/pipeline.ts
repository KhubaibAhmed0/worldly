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
import { computeSlopes, enforceIslandPerimeter, synthesizeBaseHeightmap } from './terrain';

export function generateWorld(spec: WorldSpec): GeneratedWorld {
  const validation = validateWorldSpec(spec);
  if (!validation.ok) {
    const details = validation.issues.map((i) => `${i.path}: ${i.message}`).join('; ');
    throw new Error(`Invalid WorldSpec cannot be generated: ${details}`);
  }

  const validSpec = validation.data;
  const startMs = performance.now();
  const res = validSpec.dimensions.resolution;
  const seaLevel = validSpec.dimensions.seaLevelNormalized;
  const maxElev = validSpec.dimensions.maxElevationMeters;

  const heights = synthesizeBaseHeightmap(validSpec);
  applyErosion(heights, validSpec);
  enforceIslandPerimeter(heights, validSpec);

  const slopes = computeSlopes(heights, validSpec);
  const hydrology = computeHydrology(heights, validSpec);
  const biomes = classifyBiomes(
    {
      heights,
      slopes,
      waterDepth: hydrology.waterDepth,
      moisture: hydrology.moisture,
      temperature: hydrology.temperature,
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
    if (h >= seaLevel) landCells++;
  }

  const terrain: TerrainGrid = {
    resolution: res,
    sizeMeters: validSpec.dimensions.sizeMeters,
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
    stats: {
      vertexCount: count,
      triangleCount: (res - 1) * (res - 1) * 2,
      landFraction: landCells / count,
      lakeFraction: hydrology.lakeFraction,
      minElevationMeters: minH * maxElev,
      maxElevationMeters: maxH * maxElev,
      generationTimeMs: Math.round((performance.now() - startMs) * 100) / 100,
      checksum: hashFloat32Array(heights),
    },
  };
}
