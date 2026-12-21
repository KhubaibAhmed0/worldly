import { GENERATOR_VERSION, SCHEMA_VERSION, type WorldSpec } from './schema';

const INITIAL_TIMESTAMP = '2026-01-01T00:00:00.000Z';

export function createMedievalIslandSpec(): WorldSpec {
  return {
    schemaVersion: SCHEMA_VERSION,
    generatorVersion: GENERATOR_VERSION,
    id: 'world_medieval_island',
    name: 'Aurelia — Medieval Fantasy Island',
    seed: 'aurelia-42',
    createdAt: INITIAL_TIMESTAMP,
    updatedAt: INITIAL_TIMESTAMP,
    dimensions: {
      sizeMeters: 1024,
      resolution: 257,
      maxElevationMeters: 240,
      seaLevelNormalized: 0.22,
    },
    geography: {
      archetype: 'island',
      roughness: 0.56,
      noiseFrequency: 2.6,
      octaves: 5,
      erosionIterations: 8,
      moistureBias: 0.08,
      temperatureBias: 0.0,
    },
    regions: [
      {
        id: 'reg_north_mountains',
        name: 'Northern Frostspine Range',
        kind: 'mountain_range',
        shape: { type: 'circle', cx: 0.5, cz: 0.22, radius: 0.28, falloff: 0.55 },
        elevationDelta: 0.34,
        vegetationDensity: 0.15,
        locked: false,
      },
      {
        id: 'reg_east_forest',
        name: 'Whispering Eastwoods',
        kind: 'forest',
        shape: { type: 'circle', cx: 0.72, cz: 0.52, radius: 0.24, falloff: 0.5 },
        elevationDelta: 0.04,
        biomeOverride: 'forest',
        vegetationDensity: 0.85,
        locked: false,
      },
      {
        id: 'reg_central_valley',
        name: 'Central River Valley',
        kind: 'valley',
        shape: { type: 'rect', minX: 0.36, minZ: 0.34, maxX: 0.62, maxZ: 0.72, falloff: 0.45 },
        elevationDelta: -0.1,
        vegetationDensity: 0.45,
        locked: false,
      },
    ],
    rivers: [
      {
        id: 'riv_silverflow',
        name: 'Silverflow River',
        source: { x: 0.48, z: 0.27 },
        target: { x: 0.51, z: 0.82 },
        widthMeters: 16,
        depthMeters: 5,
        locked: false,
      },
    ],
    settlements: [
      {
        id: 'set_capital',
        name: 'Highport Capital',
        tier: 'capital',
        position: { x: 0.54, z: 0.77 },
        radiusMeters: 95,
        fortified: true,
        constraints: { preferCoast: true, maxSlope: 0.25 },
        locked: false,
      },
      {
        id: 'set_north_village',
        name: 'Pinewatch',
        tier: 'village',
        position: { x: 0.41, z: 0.43 },
        radiusMeters: 42,
        fortified: false,
        constraints: { preferRiver: true, maxSlope: 0.3 },
        locked: false,
      },
      {
        id: 'set_east_village',
        name: 'Oakhaven',
        tier: 'village',
        position: { x: 0.69, z: 0.55 },
        radiusMeters: 38,
        fortified: false,
        locked: false,
      },
      {
        id: 'set_west_village',
        name: 'Millbrook',
        tier: 'village',
        position: { x: 0.33, z: 0.61 },
        radiusMeters: 40,
        fortified: false,
        locked: false,
      },
    ],
    roads: [
      {
        id: 'road_kingsway',
        name: 'The Kingsway',
        fromSettlementId: 'set_capital',
        toSettlementId: 'set_north_village',
        kind: 'stone_road',
        locked: false,
      },
      {
        id: 'road_east_trail',
        name: 'Eastwood Road',
        fromSettlementId: 'set_capital',
        toSettlementId: 'set_east_village',
        kind: 'dirt_path',
        locked: false,
      },
      {
        id: 'road_west_trail',
        name: 'Millbrook Track',
        fromSettlementId: 'set_capital',
        toSettlementId: 'set_west_village',
        kind: 'dirt_path',
        locked: false,
      },
    ],
    environment: {
      sunAzimuthDeg: 135,
      sunElevationDeg: 38,
      fogDensity: 0.00045,
      waterTintHex: '#1d5d7a',
    },
  };
}

export function createAlpineValleySpec(): WorldSpec {
  return {
    schemaVersion: SCHEMA_VERSION,
    generatorVersion: GENERATOR_VERSION,
    id: 'world_alpine_valley',
    name: 'Valdoria — Alpine Basin',
    seed: 'valdoria-99',
    createdAt: INITIAL_TIMESTAMP,
    updatedAt: INITIAL_TIMESTAMP,
    dimensions: {
      sizeMeters: 1024,
      resolution: 257,
      maxElevationMeters: 340,
      seaLevelNormalized: 0.16,
    },
    geography: {
      archetype: 'valley',
      roughness: 0.65,
      noiseFrequency: 2.9,
      octaves: 6,
      erosionIterations: 10,
      moistureBias: 0.05,
      temperatureBias: -0.22,
    },
    regions: [
      {
        id: 'reg_lake_core',
        name: 'Mirror Tarn Basin',
        kind: 'lake_basin',
        shape: { type: 'circle', cx: 0.5, cz: 0.52, radius: 0.2, falloff: 0.6 },
        elevationDelta: -0.24,
        locked: false,
      },
      {
        id: 'reg_alpine_forest',
        name: 'Spruce Timberline',
        kind: 'forest',
        shape: { type: 'circle', cx: 0.35, cz: 0.6, radius: 0.22, falloff: 0.5 },
        biomeOverride: 'forest',
        vegetationDensity: 0.75,
        locked: false,
      },
    ],
    rivers: [],
    settlements: [
      {
        id: 'set_tarnwatch',
        name: 'Tarnwatch',
        tier: 'town',
        position: { x: 0.44, z: 0.64 },
        radiusMeters: 60,
        fortified: true,
        locked: false,
      },
    ],
    roads: [],
    environment: {
      sunAzimuthDeg: 210,
      sunElevationDeg: 30,
      fogDensity: 0.00055,
      waterTintHex: '#1b4f6e',
    },
  };
}

export function createArchipelagoSpec(): WorldSpec {
  return {
    schemaVersion: SCHEMA_VERSION,
    generatorVersion: GENERATOR_VERSION,
    id: 'world_archipelago',
    name: 'Shattered Isles',
    seed: 'sunken-77',
    createdAt: INITIAL_TIMESTAMP,
    updatedAt: INITIAL_TIMESTAMP,
    dimensions: {
      sizeMeters: 1536,
      resolution: 257,
      maxElevationMeters: 200,
      seaLevelNormalized: 0.31,
    },
    geography: {
      archetype: 'archipelago',
      roughness: 0.58,
      noiseFrequency: 3.8,
      octaves: 5,
      erosionIterations: 6,
      moistureBias: 0.14,
      temperatureBias: 0.15,
    },
    regions: [
      {
        id: 'reg_volcanic_spire',
        name: 'Cinder Peak',
        kind: 'mountain_range',
        shape: { type: 'circle', cx: 0.62, cz: 0.38, radius: 0.19, falloff: 0.55 },
        elevationDelta: 0.32,
        locked: false,
      },
      {
        id: 'reg_dune_atoll',
        name: 'Sunbaked Atoll',
        kind: 'desert',
        shape: { type: 'circle', cx: 0.32, cz: 0.68, radius: 0.18, falloff: 0.5 },
        elevationDelta: 0.14,
        biomeOverride: 'desert',
        locked: false,
      },
    ],
    rivers: [],
    settlements: [],
    roads: [],
    environment: {
      sunAzimuthDeg: 115,
      sunElevationDeg: 48,
      fogDensity: 0.00035,
      waterTintHex: '#14728a',
    },
  };
}

export interface WorldPreset {
  id: string;
  label: string;
  create: () => WorldSpec;
}

export const WORLD_PRESETS: readonly WorldPreset[] = [
  { id: 'medieval_island', label: 'Medieval Fantasy Island', create: createMedievalIslandSpec },
  { id: 'alpine_valley', label: 'Alpine Basin', create: createAlpineValleySpec },
  { id: 'archipelago', label: 'Shattered Archipelago', create: createArchipelagoSpec },
];
