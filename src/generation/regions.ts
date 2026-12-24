import { buttressFactor, MIN_PEAK_FALLOFF, createButtress, type PeakButtress } from './buttress';
import {
  REGION_CELL_SIZE_METERS,
  createPrng,
  deriveSeed,
  type GeoRegionType,
  type GeneratedGeoRegion,
  type LandscapeCategory,
  type WorldSpec,
} from '../core';

export interface RegionSubPeak {
  offsetAlong: number; // meters along ridge axis
  offsetAcross: number; // meters perpendicular to ridge axis
  radiusAlong: number;
  radiusAcross: number;
  height: number; // normalized elevation contribution
  sharpness: number; // 1.1 (broad massif) to 1.8 (pyramidal ridge)
  buttress: PeakButtress;
}

export interface RegionLateralSpur {
  offsetAlong: number;
  side: number; // -1 or +1
  // Direction relative to the ridge axis
  cos: number;
  sin: number;
  length: number;
  width: number;
  height: number;
}

export interface InternalGeoRegion extends GeneratedGeoRegion {
  axisCos: number;
  axisSin: number;
  elongation: number;
  spineCurvature: number;
  asymmetry: number;
  subPeaks: RegionSubPeak[];
  spurs: RegionLateralSpur[];
  ridgeHeight: number;
  basinDepth: number;
  plateauHeight: number;
  canyonDepth: number;
  roughnessScale: number;
  detailScale: number;
  terraceStrength: number;
  terraceSteps: number;
  moistureOffset: number;
  temperatureOffset: number;
  snowBias: number;
  vegetationMultiplier: number;
  rockDensity: number;
  seedSalt: number;
  inBounds: boolean;
}

export interface GeoRegionField {
  cellSize: number;
  minCellX: number;
  maxCellX: number;
  minCellZ: number;
  maxCellZ: number;
  gridWidth: number;
  cells: InternalGeoRegion[];
  visibleRegions: InternalGeoRegion[];
}

export interface GeoRegionSample {
  regionalHeight: number;
  mountainMask: number;
  cliffMask: number;
  roughnessScale: number;
  detailScale: number;
  terraceStrength: number;
  terraceSteps: number;
  moistureOffset: number;
  temperatureOffset: number;
  snowBias: number;
  vegetationMultiplier: number;
  rockDensity: number;
  coreWeight: number;
  dominantType: GeoRegionType;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (denom <= 1e-6) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / denom, 0, 1);
  return t * t * (3 - 2 * t);
}

const REGION_NAME_PREFIXES: Record<GeoRegionType, readonly string[]> = {
  mountain_range: [
    'Frostspine', 'Ironcrest', 'Stormpeak', 'Granite', 'Highspire',
    'Shatterhorn', 'Cragwall', 'Dragonback', 'Cloudpiercer', 'Thunder',
  ],
  alpine_valley: [
    'Silver', 'Glacier', 'Whispering', 'Sunlit', 'Cloudrest',
    'Windmere', 'Starlight', 'Pinehaven', 'Snowmelt', 'Highmeadow',
  ],
  forested_hills: [
    'Emerald', 'Timber', 'Mossbrook', 'Cedar', 'Verdant',
    'Fernwood', 'Briar', 'Greenbough', 'Alder', 'Thornridge',
  ],
  rocky_highlands: [
    'Basalt', 'Cairn', 'Greyrock', 'Stoneridge', 'Scree',
    'Boulder', 'Flint', 'Shale', 'Obsidian', 'Gritstone',
  ],
  river_basin: [
    'Clearwater', 'Willow', 'Alluvial', 'Rushmere', 'Rivulet',
    'Greenbend', 'Swiftbrook', 'Meadowrun', 'Silverford', 'Driftvale',
  ],
  plateau: [
    'Skyrim', 'Sunmesa', 'Tabletop', 'Highstep', 'Windtable',
    'Crestflat', 'Cloudstep', 'Overlook', 'Rimrock', 'Crownflat',
  ],
  canyon: [
    'Redrock', 'Sundown', 'Ochre', 'Splitstone', 'Copper',
    'Deepgorge', 'Rustwall', 'Sienna', 'Drycreek', 'Sunscarp',
  ],
  lakeside: [
    'Azure', 'Mirror', 'Sapphire', 'Mistwater', 'Crystal',
    'Tarn', 'Stillwater', 'Blueglint', 'Clearpool', 'Loch',
  ],
  coastal: [
    'Saltwind', 'Cove', 'Tidewater', 'Driftshore', 'Seacliff',
    'Baywatch', 'Breaker', 'Gullpoint', 'Harbor', 'Shellbay',
  ],
  snow_highlands: [
    'Whitehorn', 'Glacial', 'Rimecrest', 'Permafrost', 'Snowveil',
    'Icecrown', 'Winterfang', 'Frostfall', 'Hoarpeak', 'Coldspire',
  ],
};

const REGION_NAME_SUFFIXES: Record<GeoRegionType, readonly string[]> = {
  mountain_range: ['Range', 'Peaks', 'Massif', 'Ridge', 'Spires', 'Heights'],
  alpine_valley: ['Valley', 'Vale', 'Hollow', 'Glen', 'Dale', 'Pass'],
  forested_hills: ['Hills', 'Woods', 'Uplands', 'Timberlands', 'Weald', 'Knolls'],
  rocky_highlands: ['Highlands', 'Crags', 'Barrens', 'Fells', 'Tors', 'Moor'],
  river_basin: ['Basin', 'Lowlands', 'Floodplain', 'Reach', 'Bottoms', 'Flats'],
  plateau: ['Plateau', 'Mesa', 'Tableland', 'Shelf', 'Bench', 'Terrace'],
  canyon: ['Canyon', 'Gorge', 'Chasm', 'Gulch', 'Ravine', 'Narrows'],
  lakeside: ['Basin', 'Tarn', 'Mere', 'Lakes', 'Shores', 'Waters'],
  coastal: ['Coast', 'Shore', 'Headlands', 'Sound', 'Point', 'Bight'],
  snow_highlands: ['Highlands', 'Cirque', 'Snowfields', 'Alps', 'Glaciers', 'Crest'],
};

const CORE_TYPE_BY_CATEGORY: Record<LandscapeCategory, GeoRegionType> = {
  alpine: 'alpine_valley',
  temperate: 'river_basin',
  desert: 'canyon',
  tropical: 'mountain_range',
  island: 'coastal',
};

const CATEGORY_POOLS: Record<LandscapeCategory, readonly GeoRegionType[]> = {
  alpine: [
    'mountain_range',
    'mountain_range',
    'snow_highlands',
    'snow_highlands',
    'alpine_valley',
    'forested_hills',
    'rocky_highlands',
    'river_basin',
    'plateau',
    'lakeside',
  ],
  temperate: [
    'forested_hills',
    'forested_hills',
    'river_basin',
    'mountain_range',
    'mountain_range',
    'plateau',
    'alpine_valley',
    'rocky_highlands',
    'lakeside',
    'coastal',
  ],
  desert: [
    'canyon',
    'canyon',
    'plateau',
    'plateau',
    'rocky_highlands',
    'mountain_range',
    'river_basin',
    'alpine_valley',
  ],
  tropical: [
    'mountain_range',
    'mountain_range',
    'forested_hills',
    'forested_hills',
    'river_basin',
    'canyon',
    'plateau',
    'lakeside',
    'coastal',
  ],
  island: [
    'coastal',
    'mountain_range',
    'forested_hills',
    'lakeside',
    'river_basin',
    'rocky_highlands',
    'alpine_valley',
  ],
};

function pickRegionType(
  category: LandscapeCategory,
  waterEnabled: boolean,
  cellX: number,
  cellZ: number,
  rng: () => number,
  neighborTypes: readonly GeoRegionType[],
): GeoRegionType {
  if (cellX === 0 && cellZ === 0) return CORE_TYPE_BY_CATEGORY[category];

  let pool = CATEGORY_POOLS[category].filter((t) => {
    if (!waterEnabled && (t === 'lakeside' || t === 'coastal')) return false;
    return true;
  });
  if (pool.length === 0) pool = ['rocky_highlands', 'mountain_range', 'plateau'];

  // Guarantee high-contrast geography in Ring 1 (immediately surrounding the core)
  // so Medium worlds always exhibit mountains, valleys/basins, and varied terrain.
  const ring = Math.max(Math.abs(cellX), Math.abs(cellZ));
  if (ring === 1 && cellX !== 0 && cellZ === 0 && category !== 'desert') {
    const highlandChoices = pool.filter(
      (t) => t === 'mountain_range' || t === 'snow_highlands' || t === 'rocky_highlands' || t === 'plateau',
    );
    if (highlandChoices.length > 0 && rng() < 0.65) {
      pool = highlandChoices;
    }
  } else if (ring === 1 && cellX === 0 && cellZ === -1 && category !== 'desert') {
    const rangeChoices = pool.filter((t) => t === 'mountain_range' || t === 'snow_highlands');
    if (rangeChoices.length > 0) {
      pool = rangeChoices;
    }
  } else if (ring === 1 && cellX === 0 && cellZ === 1 && waterEnabled && category !== 'island') {
    const basinChoices = pool.filter(
      (t) => t === 'lakeside' || t === 'river_basin' || t === 'forested_hills' || t === 'alpine_valley',
    );
    if (basinChoices.length > 0 && rng() < 0.75) {
      pool = basinChoices;
    }
  }

  // Prefer types not already used by closer neighbors to prevent repetitive clustering
  const nonRepeating = pool.filter((t) => !neighborTypes.includes(t));
  const candidates = nonRepeating.length > 0 ? nonRepeating : pool;
  return candidates[Math.floor(rng() * candidates.length)]!;
}

function buildRegionCell(
  spec: WorldSpec,
  cellX: number,
  cellZ: number,
  neighborTypes: readonly GeoRegionType[],
  usedNames: Set<string>,
  tectonicStrikeRad: number,
): InternalGeoRegion {
  const isCore = cellX === 0 && cellZ === 0;
  const rng = createPrng(deriveSeed(spec.seed, `geo_region:${cellX}:${cellZ}`));
  const L = REGION_CELL_SIZE_METERS;
  const sizeMeters = spec.dimensions.sizeMeters;
  const half = sizeMeters * 0.5;

  const jitterX = isCore ? 0 : (rng() - 0.5) * L * 0.52;
  const jitterZ = isCore ? 0 : (rng() - 0.5) * L * 0.52;
  const centerWx = cellX * L + jitterX;
  const centerWz = cellZ * L + jitterZ;

  const type = pickRegionType(
    spec.geography.category,
    spec.geography.waterEnabled,
    cellX,
    cellZ,
    rng,
    neighborTypes,
  );

  const prefixes = REGION_NAME_PREFIXES[type];
  const suffixes = REGION_NAME_SUFFIXES[type];
  let name = isCore
    ? `${prefixes[Math.floor(rng() * prefixes.length)]!} Heartlands`
    : `${prefixes[Math.floor(rng() * prefixes.length)]!} ${suffixes[Math.floor(rng() * suffixes.length)]!}`;
  if (!isCore && usedNames.has(name)) {
    for (let attempt = 0; attempt < 16 && usedNames.has(name); attempt++) {
      const pIdx = Math.floor(rng() * prefixes.length);
      const sIdx = Math.floor(rng() * suffixes.length);
      name = `${prefixes[pIdx]!} ${suffixes[sIdx]!}`;
    }
    if (usedNames.has(name)) {
      const dir = cellZ < 0 ? 'North' : cellZ > 0 ? 'South' : cellX > 0 ? 'East' : 'West';
      name = `${dir} ${name}`;
    }
  }
  usedNames.add(name);

  const isDirectional =
    type === 'mountain_range' ||
    type === 'snow_highlands' ||
    type === 'rocky_highlands' ||
    type === 'canyon' ||
    type === 'alpine_valley';
  const axisAngleRad = isDirectional
    ? tectonicStrikeRad + (rng() < 0.2 ? Math.PI * 0.5 : 0) + (rng() - 0.5) * 1.15
    : rng() * Math.PI;
  const elongation =
    type === 'mountain_range' || type === 'canyon' || type === 'alpine_valley'
      ? 1.7 + rng() * 0.9
      : 1.05 + rng() * 0.45;
  const radiusMeters = L * (0.48 + rng() * 0.14);
  const spineCurvature = (rng() - 0.5) * 0.42;
  const asymmetry = 0.22 + rng() * 0.28;

  const subPeaks: RegionSubPeak[] = [];
  const spurs: RegionLateralSpur[] = [];
  if (
    !isCore &&
    (type === 'mountain_range' || type === 'snow_highlands' || type === 'rocky_highlands')
  ) {
    const peakCount = type === 'mountain_range' ? 3 + Math.floor(rng() * 3) : 2 + Math.floor(rng() * 2);
    const span = radiusMeters * 1.24;
    for (let i = 0; i < peakCount; i++) {
      const t = peakCount === 1 ? 0 : (i / (peakCount - 1) - 0.5) * 2;
      const offsetAlong = t * span * 0.74 + (rng() - 0.5) * 80;
      const offsetAcross = (rng() - 0.5) * radiusMeters * 0.34;
      const baseH =
        type === 'mountain_range'
          ? 0.48 + rng() * 0.26
          : type === 'snow_highlands'
            ? 0.54 + rng() * 0.24
            : 0.32 + rng() * 0.2;
      subPeaks.push({
        offsetAlong,
        offsetAcross,
        radiusAlong: 135 + rng() * 115,
        radiusAcross: 95 + rng() * 85,
        height: baseH * (1 - Math.abs(t) * 0.16),
        sharpness: 1.15 + rng() * 0.65,
        buttress: createButtress(offsetAlong * 0.05 + i * 2.3),
      });
    }

    const spurCount = type === 'mountain_range' ? 3 : 2;
    for (let s = 0; s < spurCount; s++) {
      const t = (s / Math.max(1, spurCount - 1) - 0.5) * 1.35 + (rng() - 0.5) * 0.25;
      const side = (s % 2 === 0 ? 1 : -1) * (rng() < 0.8 ? 1 : -1);
      const angle = side * (0.78 + rng() * 0.48);
      spurs.push({
        offsetAlong: t * radiusMeters * 0.82,
        side,
        cos: Math.cos(angle),
        sin: Math.sin(angle),
        length: radiusMeters * (0.58 + rng() * 0.36),
        width: 82 + rng() * 48,
        height: (type === 'rocky_highlands' ? 0.22 : 0.30) + rng() * 0.14,
      });
    }
  }

  let ridgeHeight = 0.08;
  let basinDepth = 0;
  let plateauHeight = 0;
  let canyonDepth = 0;
  let roughnessScale = 1.0;
  let detailScale = 1.0;
  let terraceStrength = 0.08;
  let terraceSteps = 6;
  let moistureOffset = 0;
  let temperatureOffset = 0;
  let snowBias = 0;
  let vegetationMultiplier = 1.0;
  let rockDensity = 1.0;

  switch (type) {
    case 'mountain_range':
      ridgeHeight = 0.52 + rng() * 0.14;
      roughnessScale = 1.24;
      detailScale = 1.25;
      terraceStrength = spec.geography.category === 'desert' ? 0.42 : 0.14;
      terraceSteps = 7;
      moistureOffset = 0.04;
      temperatureOffset = -0.14;
      snowBias = 0.18;
      vegetationMultiplier = 0.48;
      rockDensity = 1.85;
      break;
    case 'snow_highlands':
      ridgeHeight = 0.58 + rng() * 0.14;
      roughnessScale = 1.18;
      detailScale = 1.15;
      terraceStrength = 0.12;
      moistureOffset = 0.08;
      temperatureOffset = -0.28;
      snowBias = 0.34;
      vegetationMultiplier = 0.24;
      rockDensity = 1.7;
      break;
    case 'alpine_valley':
      ridgeHeight = 0.16;
      basinDepth = 0.09 + rng() * 0.04;
      roughnessScale = 0.78;
      detailScale = 0.85;
      moistureOffset = 0.12;
      temperatureOffset = -0.02;
      vegetationMultiplier = 1.2;
      rockDensity = 0.85;
      break;
    case 'forested_hills':
      ridgeHeight = 0.18 + rng() * 0.08;
      roughnessScale = 0.76;
      detailScale = 0.85;
      terraceStrength = 0.06;
      moistureOffset = 0.24;
      temperatureOffset = 0.04;
      snowBias = -0.10;
      vegetationMultiplier = 1.7;
      rockDensity = 0.7;
      break;
    case 'rocky_highlands':
      ridgeHeight = 0.36 + rng() * 0.12;
      roughnessScale = 1.32;
      detailScale = 1.38;
      terraceStrength = 0.24;
      terraceSteps = 6;
      moistureOffset = -0.08;
      temperatureOffset = -0.06;
      vegetationMultiplier = 0.45;
      rockDensity = 2.3;
      break;
    case 'river_basin':
      ridgeHeight = 0.06;
      basinDepth = 0.09 + rng() * 0.04;
      roughnessScale = 0.65;
      detailScale = 0.75;
      moistureOffset = 0.24;
      temperatureOffset = 0.06;
      snowBias = -0.12;
      vegetationMultiplier = 1.35;
      rockDensity = 0.65;
      break;
    case 'plateau':
      plateauHeight = 0.36 + rng() * 0.12;
      ridgeHeight = 0.12;
      roughnessScale = 0.85;
      detailScale = 1.10;
      terraceStrength = 0.64;
      terraceSteps = 5;
      moistureOffset = -0.08;
      temperatureOffset = -0.02;
      vegetationMultiplier = 0.72;
      rockDensity = 1.55;
      break;
    case 'canyon':
      plateauHeight = 0.36 + rng() * 0.10;
      canyonDepth = 0.28 + rng() * 0.08;
      ridgeHeight = 0.14;
      roughnessScale = 1.12;
      detailScale = 1.30;
      terraceStrength = 0.60;
      terraceSteps = 6;
      moistureOffset = -0.14;
      temperatureOffset = 0.08;
      vegetationMultiplier = 0.42;
      rockDensity = 2.1;
      break;
    case 'lakeside':
      ridgeHeight = 0.09;
      basinDepth = 0.15 + rng() * 0.04;
      roughnessScale = 0.68;
      detailScale = 0.78;
      moistureOffset = 0.28;
      temperatureOffset = 0.03;
      snowBias = -0.10;
      vegetationMultiplier = 1.35;
      rockDensity = 0.75;
      break;
    case 'coastal':
      ridgeHeight = 0.08;
      basinDepth = 0.14 + rng() * 0.05;
      roughnessScale = 0.72;
      detailScale = 0.85;
      moistureOffset = 0.18;
      temperatureOffset = 0.08;
      snowBias = -0.16;
      vegetationMultiplier = 0.92;
      rockDensity = 0.95;
      break;
  }

  // Visible inside world bounds (core always visible; outer regions visible if their center lies inside the world)
  const margin = Math.min(45, sizeMeters * 0.03);
  const inBounds =
    isCore ||
    (Math.abs(centerWx) <= half - margin && Math.abs(centerWz) <= half - margin);

  return {
    id: `geo_${cellX}_${cellZ}`,
    name,
    type,
    cellX,
    cellZ,
    isCore,
    centerWx,
    centerWz,
    nx: clamp(centerWx / sizeMeters + 0.5, 0, 1),
    nz: clamp(centerWz / sizeMeters + 0.5, 0, 1),
    radiusMeters,
    axisAngleRad,
    axisCos: Math.cos(axisAngleRad),
    axisSin: Math.sin(axisAngleRad),
    meanElevationNorm: 0.3,
    elongation,
    spineCurvature,
    asymmetry,
    subPeaks,
    spurs,
    ridgeHeight,
    basinDepth,
    plateauHeight,
    canyonDepth,
    roughnessScale,
    detailScale,
    terraceStrength,
    terraceSteps,
    moistureOffset,
    temperatureOffset,
    snowBias,
    vegetationMultiplier,
    rockDensity,
    seedSalt: rng() * 1000,
    inBounds,
  };
}

/**
 * Builds the deterministic world-space Voronoi geographical region field.
 * Cells are indexed by integer world-lattice coordinates (cellX, cellZ) centered at (0, 0),
 * so expanding World Size preserves all inner regions and reveals new surrounding regions.
 */
export function buildGeoRegionField(spec: WorldSpec): GeoRegionField {
  const L = REGION_CELL_SIZE_METERS;
  const half = spec.dimensions.sizeMeters * 0.5;
  // Always pad by +1 cell outside world borders so boundary blending is smooth & size-invariant
  const maxRing = Math.max(1, Math.ceil(half / L) + 1);
  const minCellX = -maxRing;
  const maxCellX = maxRing;
  const minCellZ = -maxRing;
  const maxCellZ = maxRing;
  const gridWidth = maxCellX - minCellX + 1;

  const cells = new Array<InternalGeoRegion>(gridWidth * gridWidth);
  const getCell = (cx: number, cz: number): InternalGeoRegion | undefined => {
    if (cx < minCellX || cx > maxCellX || cz < minCellZ || cz > maxCellZ) return undefined;
    return cells[(cz - minCellZ) * gridWidth + (cx - minCellX)];
  };

  // Build cells in ascending Chebyshev ring order so inner-neighbor diversity never depends on maxRing (world size)
  const strikeRng = createPrng(deriveSeed(spec.seed, 'tectonic_strike'));
  const tectonicStrikeRad = strikeRng() * Math.PI;
  const usedNames = new Set<string>();
  for (let ring = 0; ring <= maxRing; ring++) {
    for (let cz = -ring; cz <= ring; cz++) {
      for (let cx = -ring; cx <= ring; cx++) {
        if (Math.max(Math.abs(cx), Math.abs(cz)) !== ring) continue;

        const neighborTypes: GeoRegionType[] = [];
        const candidates: Array<[number, number]> = [
          [cx - 1, cz],
          [cx + 1, cz],
          [cx, cz - 1],
          [cx, cz + 1],
        ];
        for (const [nx, nz] of candidates) {
          const existing = getCell(nx, nz);
          if (existing) neighborTypes.push(existing.type);
        }

        const cell = buildRegionCell(spec, cx, cz, neighborTypes, usedNames, tectonicStrikeRad);
        cells[(cz - minCellZ) * gridWidth + (cx - minCellX)] = cell;
      }
    }
  }

  // Only list the core region for compact Small worlds (<= 1024m), and all in-bounds regions for larger worlds
  const visibleRegions = cells
    .filter((c) => (spec.dimensions.sizeMeters <= 1024 ? c.isCore : c.inBounds))
    .sort((a, b) => {
      if (a.isCore !== b.isCore) return a.isCore ? -1 : 1;
      return Math.hypot(a.centerWx, a.centerWz) - Math.hypot(b.centerWx, b.centerWz);
    });

  return {
    cellSize: L,
    minCellX,
    maxCellX,
    minCellZ,
    maxCellZ,
    gridWidth,
    cells,
    visibleRegions,
  };
}

const _outerOut = { height: 0, mountainMask: 0, cliffMask: 0 };

function fastPow15(x: number): number {
  return x * Math.sqrt(x);
}

/**
 * Evaluates a single non-core geographical region's local landform shape in world meters.
 * Writes directly into `_outerOut` to avoid millions of per-vertex heap allocations.
 */
function evaluateOuterRegionLandform(
  cell: InternalGeoRegion,
  wx: number,
  wz: number,
  seaLevel: number,
  waterEnabled: boolean,
): void {
  const dx = wx - cell.centerWx;
  const dz = wz - cell.centerWz;
  const { axisCos: cosA, axisSin: sinA } = cell;
  const along = dx * cosA + dz * sinA;
  const across = -dx * sinA + dz * cosA;
  const r = cell.radiusMeters;
  const invR = 1 / r;
  // Ranges shape themselves along their spine and need neither of these
  const isRange = cell.type === 'mountain_range' || cell.type === 'snow_highlands' || cell.type === 'rocky_highlands';
  const radialNorm = isRange ? 0 : Math.hypot(dx, dz) * invR;
  const envelope = isRange ? 0 : Math.exp(-radialNorm * radialNorm * 1.1);

  switch (cell.type) {
    case 'mountain_range':
    case 'snow_highlands':
    case 'rocky_highlands': {
      // Curved mountain range spine with asymmetric scarp/backslope, varied massifs, and branching lateral spurs
      const spineBend = Math.sin(along * invR * 1.5 + cell.seedSalt) * cell.spineCurvature * r;
      const acrossBent = across - spineBend;
      const asymScale = acrossBent >= 0 ? 1.0 + cell.asymmetry : 1.0 - cell.asymmetry * 0.52;
      const invAsym = 1 / asymScale;

      let peakMass = 0;
      for (let i = 0; i < cell.subPeaks.length; i++) {
        const p = cell.subPeaks[i]!;
        const pa = (along - p.offsetAlong) / p.radiusAlong;
        const pb = ((acrossBent - p.offsetAcross) * invAsym) / p.radiusAcross;
        const raw = pa * pa + pb * pb;
        if (raw > 14.2 || p.height <= peakMass * (1 + raw * MIN_PEAK_FALLOFF)) continue;
        const d2 = raw * buttressFactor(p.buttress, pa, pb, raw);
        if (d2 > 6.5) continue;
        // Flared concave massif base (avoids smooth Gaussian blobs and sharp cones)
        const base = 1 + d2 * 1.35;
        const massif = p.height / (base * (1 + (p.sharpness - 1) * (Math.sqrt(base) - 1) * 1.7));
        if (massif > peakMass) peakMass = massif;
      }

      // Connecting curved crest spine with gentle saddle modulation
      const alongNorm = along * invR * 0.952;
      const acrossNorm = acrossBent * invR * 2.94 * invAsym;
      const saddleWave = 0.78 + 0.22 * Math.cos(along * invR * 4.4 + cell.seedSalt);
      const spine =
        (cell.ridgeHeight * 0.62 * saddleWave) /
        fastPow15(1 + alongNorm * alongNorm * 1.1 + acrossNorm * acrossNorm * 1.85);

      // Radiating lateral spurs descending smoothly into connected foothills
      let spurMass = 0;
      for (let s = 0; s < cell.spurs.length; s++) {
        const sp = cell.spurs[s]!;
        const sAlong = along - sp.offsetAlong;
        const proj = sAlong * sp.cos + acrossBent * sp.sin;
        if (proj <= -sp.width * 0.6 || proj >= sp.length * 1.45) continue;
        const perp = -sAlong * sp.sin + acrossBent * sp.cos;
        const tLen = clamp(proj / sp.length, 0, 1.4);
        const taper = 1 - smoothstep(0.05, 1.15, tLen);
        const widthHere = sp.width * (0.72 + tLen * 0.68);
        const pw = perp / widthHere;
        const val = (sp.height * taper) / fastPow15(1 + pw * pw * 1.6);
        if (val > spurMass) spurMass = val;
      }

      // Connected foothill apron wrapping the range base
      const fa = along * invR * 0.74;
      const fb = acrossBent * invR * 1.176;
      const foothillApron =
        (0.11 / (1 + fa * fa + fb * fb)) *
        (0.85 + 0.15 * Math.sin(along * 0.015 + across * 0.012 + cell.seedSalt));

      const mass = Math.max(peakMass, spine, spurMass) + spine * 0.24 + foothillApron;
      const scarpMask = smoothstep(0.12, 0.55, mass) * (acrossBent < 0 ? 0.85 : 0.45);
      _outerOut.height = seaLevel + 0.065 + mass;
      _outerOut.mountainMask = clamp(mass * 1.85 + 0.14, 0.1, 1.0);
      _outerOut.cliffMask = clamp(scarpMask, 0, 1);
      return;
    }

    case 'plateau': {
      // Irregular rimrock mesa/tableland with gently tilted rolling crown and scree apron
      const angle = Math.atan2(across, along);
      const rimWarp =
        1 +
        0.2 * Math.sin(angle * 3 + cell.seedSalt) +
        0.13 * Math.cos(angle * 5 - cell.seedSalt * 1.6);
      const warpedR = radialNorm / rimWarp;
      const flatTop = 1 - smoothstep(0.52, 0.84, warpedR);
      const screeApron = (1 - smoothstep(0.75, 1.22, warpedR)) * 0.09;
      const crownTilt = along * invR * 0.035 + Math.sin(across * 0.014 + cell.seedSalt) * 0.018;
      const rimBand = smoothstep(0.46, 0.66, warpedR) * (1 - smoothstep(0.72, 0.94, warpedR));
      _outerOut.height = seaLevel + 0.065 + flatTop * (cell.plateauHeight + crownTilt) + screeApron;
      _outerOut.mountainMask = clamp(flatTop * 0.42 + rimBand * 0.72 + 0.1, 0.08, 0.85);
      _outerOut.cliffMask = clamp(rimBand * 1.05 + flatTop * 0.22, 0, 1);
      return;
    }

    case 'canyon': {
      const meander =
        Math.sin(along * 0.0085 + cell.seedSalt) * 95 +
        Math.cos(along * 0.0042 - cell.seedSalt * 0.7) * 42;
      const distFromGorge = Math.abs(across - meander);
      const mainWall = smoothstep(48, 150, distFromGorge);
      // Optional side slot-gorge branching off the main canyon
      const sideDist = Math.abs(along - Math.sin(across * 0.01 + cell.seedSalt) * 55);
      const sideBranch = across > meander ? smoothstep(32, 105, sideDist) : 1;
      const wall = mainWall * (0.28 + 0.72 * sideBranch);
      const plateau = (1 - smoothstep(0.68, 1.28, radialNorm)) * cell.plateauHeight;
      const rimBand = smoothstep(0.08, 0.45, wall) * (1 - smoothstep(0.68, 0.96, wall));
      _outerOut.height = Math.max(0.075, seaLevel + 0.035 + plateau * wall + (1 - wall) * 0.018);
      _outerOut.mountainMask = clamp(wall * 0.7 + 0.12, 0.1, 0.9);
      _outerOut.cliffMask = clamp(rimBand * 1.15 + wall * 0.35, 0, 1);
      return;
    }

    case 'lakeside': {
      // Smooth concave glacial basin kept cleanly above seaLevel with enclosing moraine rim
      const bowl = Math.exp(-radialNorm * radialNorm * 2.3) * cell.basinDepth;
      const rim =
        Math.exp(-((radialNorm - 0.8) ** 2) / 0.15) *
        (0.14 + 0.03 * Math.sin(Math.atan2(across, along) * 3 + cell.seedSalt));
      _outerOut.height = waterEnabled
        ? Math.max(seaLevel + 0.025, seaLevel + 0.13 + rim - bowl)
        : seaLevel + 0.13 + rim - bowl * 0.55;
      _outerOut.mountainMask = clamp(0.1 + rim * 2.1, 0.06, 0.62);
      _outerOut.cliffMask = clamp(rim * 1.4, 0, 0.45);
      return;
    }

    case 'alpine_valley': {
      // Sculpted glacial U-valley with sinuous floor, alluvial bench, and rising flanking walls
      const valleyMeander = Math.sin(along * 0.0065 + cell.seedSalt) * 65;
      const vDist = Math.abs(across - valleyMeander);
      const floorCut = (1 - smoothstep(75, 225, vDist)) * Math.exp(-((along * invR * 0.87) ** 2));
      const sideWalls = smoothstep(135, 345, vDist) * envelope * 0.27;
      const moraineSwell =
        Math.sin(along * 0.014 + cell.seedSalt) * 0.018 * (1 - floorCut * 0.5) * envelope;
      _outerOut.height = seaLevel + 0.088 + sideWalls + moraineSwell - floorCut * cell.basinDepth;
      _outerOut.mountainMask = clamp(0.12 + sideWalls * 2.2 * (1 - floorCut * 0.65), 0.06, 0.85);
      _outerOut.cliffMask = clamp(sideWalls * 1.9, 0, 0.65);
      return;
    }

    case 'river_basin': {
      const broadFloor = Math.exp(-radialNorm * radialNorm * 1.45) * cell.basinDepth;
      const gentlyRolling =
        (1 - Math.exp(-radialNorm * radialNorm * 1.45)) *
        envelope *
        (0.11 + 0.035 * Math.sin(along * 0.012 + cell.seedSalt) * Math.cos(across * 0.011));
      _outerOut.height = seaLevel + 0.072 + gentlyRolling - broadFloor * 0.72;
      _outerOut.mountainMask = clamp(0.1 + gentlyRolling * 1.65, 0.05, 0.5);
      _outerOut.cliffMask = 0.08;
      return;
    }

    case 'forested_hills': {
      // Overlapping rolling hill swells with natural saddles and shallow depressions
      const a1 = (along - r * 0.28) * invR * 1.785;
      const b1 = (across + r * 0.12) * invR * 2.174;
      const a2 = (along + r * 0.3) * invR * 1.923;
      const b2 = (across - r * 0.18) * invR * 2.0;
      const ah = (along + r * 0.02) * invR * 3.125;
      const bh = (across + r * 0.15) * invR * 3.125;
      const hill1 = Math.exp(-(a1 * a1 + b1 * b1)) * 0.16;
      const hill2 = Math.exp(-(a2 * a2 + b2 * b2)) * 0.14;
      const hollow = Math.exp(-(ah * ah + bh * bh)) * 0.04;
      const swell = Math.max(hill1, hill2) + (hill1 + hill2) * 0.2 - hollow;
      _outerOut.height = seaLevel + 0.08 + swell * (0.85 + 0.15 * Math.cos(along * 0.01 + cell.seedSalt));
      _outerOut.mountainMask = clamp(0.2 + swell * 1.45, 0.1, 0.58);
      _outerOut.cliffMask = clamp(swell * 0.9, 0, 0.28);
      return;
    }

    case 'coastal': {
      const coves = Math.sin(along * 0.008 + cell.seedSalt) * 0.05;
      const headland = Math.max(0, Math.cos(along * 0.011 - cell.seedSalt)) * envelope * 0.09;
      _outerOut.height = waterEnabled
        ? seaLevel - 0.03 + (1 - envelope) * 0.1 + coves + headland
        : seaLevel + 0.06 + coves + headland;
      _outerOut.mountainMask = clamp(0.16 + headland * 1.8, 0.1, 0.55);
      _outerOut.cliffMask = clamp(headland * 3.5, 0, 0.6);
      return;
    }
  }
}

const _regionSampleOut: GeoRegionSample = {
  regionalHeight: 0,
  mountainMask: 0,
  cliffMask: 0,
  roughnessScale: 1,
  detailScale: 1,
  terraceStrength: 0,
  terraceSteps: 6,
  moistureOffset: 0,
  temperatureOffset: 0,
  snowBias: 0,
  vegetationMultiplier: 1,
  rockDensity: 1,
  coreWeight: 0,
  dominantType: 'alpine_valley',
};

/**
 * Evaluates smoothly blended regional properties at physical world meters (wx, wz).
 * Uses domain-warped Gaussian Voronoi weights across the 3x3 local cell neighborhood -> O(1) per vertex!
 * Returns a shared scratch object — consume immediately before the next call.
 */
export function evaluateGeoRegionField(
  field: GeoRegionField,
  wx: number,
  wz: number,
  warpMetersX: number,
  warpMetersZ: number,
  seaLevel: number,
  waterEnabled: boolean,
): GeoRegionSample {
  const L = field.cellSize;
  const qx = wx + warpMetersX;
  const qz = wz + warpMetersZ;
  const baseCx = Math.round(qx / L);
  const baseCz = Math.round(qz / L);

  // Tighter Gaussian blending preserves bold snow-capped mountain range heights while keeping organic transitions
  const sigma = L * 0.34;
  const invTwoSigmaSq = 1 / (2 * sigma * sigma);
  const maxDistSq = 11.0 * sigma * sigma; // exp(-5.5) ≈ 0.004

  let weightSum = 0;
  let outerWeightSum = 0;
  let coreRawWeight = 0;

  let regionalHeight = 0;
  let mountainMask = 0;
  let cliffMask = 0;
  let roughnessScale = 0;
  let detailScale = 0;
  let terraceStrength = 0;
  let terraceSteps = 0;
  let moistureOffset = 0;
  let temperatureOffset = 0;
  let snowBias = 0;
  let vegetationMultiplier = 0;
  let rockDensity = 0;

  let bestWeight = -1;
  let dominantType: GeoRegionType = 'alpine_valley';

  for (let dz = -1; dz <= 1; dz++) {
    const cz = baseCz + dz;
    if (cz < field.minCellZ || cz > field.maxCellZ) continue;
    const rowOffset = (cz - field.minCellZ) * field.gridWidth;

    for (let dx = -1; dx <= 1; dx++) {
      const cx = baseCx + dx;
      if (cx < field.minCellX || cx > field.maxCellX) continue;
      const cell = field.cells[rowOffset + (cx - field.minCellX)]!;
      const ddx = qx - cell.centerWx;
      const ddz = qz - cell.centerWz;
      const distSq = ddx * ddx + ddz * ddz;
      if (distSq > maxDistSq) continue;
      const w = Math.exp(-distSq * invTwoSigmaSq);

      weightSum += w;
      if (w > bestWeight) {
        bestWeight = w;
        dominantType = cell.type;
      }

      if (cell.isCore) {
        coreRawWeight += w;
      } else {
        evaluateOuterRegionLandform(cell, qx, qz, seaLevel, waterEnabled);
        regionalHeight += _outerOut.height * w;
        mountainMask += _outerOut.mountainMask * w;
        cliffMask += _outerOut.cliffMask * w;
        outerWeightSum += w;
      }

      roughnessScale += cell.roughnessScale * w;
      detailScale += cell.detailScale * w;
      terraceStrength += cell.terraceStrength * w;
      terraceSteps += cell.terraceSteps * w;
      moistureOffset += cell.moistureOffset * w;
      temperatureOffset += cell.temperatureOffset * w;
      snowBias += cell.snowBias * w;
      vegetationMultiplier += cell.vegetationMultiplier * w;
      rockDensity += cell.rockDensity * w;
    }
  }

  const invW = weightSum > 1e-6 ? 1 / weightSum : 1;
  const invOuter = outerWeightSum > 1e-6 ? 1 / outerWeightSum : 1;

  // Core envelope: stays strong within the central ~420m radius and smoothly hands off to outer regions
  const coreRadial = Math.hypot(wx, wz);
  const spatialCoreMask = 1 - smoothstep(360, 620, coreRadial);
  const coreWeight = clamp(Math.max(coreRawWeight * invW, spatialCoreMask * 0.92), 0, 1);

  _regionSampleOut.regionalHeight = outerWeightSum > 1e-6 ? regionalHeight * invOuter : seaLevel + 0.14;
  _regionSampleOut.mountainMask = outerWeightSum > 1e-6 ? mountainMask * invOuter : 0.35;
  _regionSampleOut.cliffMask = outerWeightSum > 1e-6 ? cliffMask * invOuter : 0.25;
  _regionSampleOut.roughnessScale = roughnessScale * invW;
  _regionSampleOut.detailScale = detailScale * invW;
  _regionSampleOut.terraceStrength = terraceStrength * invW;
  _regionSampleOut.terraceSteps = terraceSteps * invW;
  _regionSampleOut.moistureOffset = moistureOffset * invW;
  _regionSampleOut.temperatureOffset = temperatureOffset * invW;
  _regionSampleOut.snowBias = snowBias * invW;
  _regionSampleOut.vegetationMultiplier = vegetationMultiplier * invW;
  _regionSampleOut.rockDensity = rockDensity * invW;
  _regionSampleOut.coreWeight = coreWeight;
  _regionSampleOut.dominantType = dominantType;
  return _regionSampleOut;
}

/**
 * Updates each visible region's measured mean elevation after terrain synthesis/erosion
 * and exports clean serializable GeneratedGeoRegion summaries.
 */
export function finalizeGeneratedRegions(
  field: GeoRegionField,
  heights: Float32Array,
  res: number,
  sizeMeters: number,
): GeneratedGeoRegion[] {
  return field.visibleRegions.map((r) => {
    const cx = clamp(Math.round(r.nx * (res - 1)), 0, res - 1);
    const cz = clamp(Math.round(r.nz * (res - 1)), 0, res - 1);
    const sampleRadius = Math.max(2, Math.round((r.radiusMeters * 0.35 / sizeMeters) * (res - 1)));
    let sum = 0;
    let count = 0;
    for (let dz = -sampleRadius; dz <= sampleRadius; dz += 2) {
      const iz = cz + dz;
      if (iz < 0 || iz >= res) continue;
      for (let dx = -sampleRadius; dx <= sampleRadius; dx += 2) {
        const ix = cx + dx;
        if (ix < 0 || ix >= res) continue;
        sum += heights[iz * res + ix]!;
        count++;
      }
    }
    const meanElevationNorm = count > 0 ? sum / count : heights[cz * res + cx]!;
    r.meanElevationNorm = meanElevationNorm;

    return {
      id: r.id,
      name: r.name,
      type: r.type,
      cellX: r.cellX,
      cellZ: r.cellZ,
      isCore: r.isCore,
      centerWx: Math.round(r.centerWx),
      centerWz: Math.round(r.centerWz),
      nx: r.nx,
      nz: r.nz,
      radiusMeters: Math.round(r.radiusMeters),
      axisAngleRad: r.axisAngleRad,
      meanElevationNorm,
    };
  });
}
