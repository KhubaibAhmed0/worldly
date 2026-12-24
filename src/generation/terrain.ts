import { buttressFactor, MIN_PEAK_FALLOFF, createButtress, type PeakButtress } from './buttress';
import { createNoise2D, type NoiseFunction2D } from 'simplex-noise';
import {
  REFERENCE_WORLD_SIZE_METERS,
  createPrng,
  deriveSeed,
  type MountainStyle,
  type RegionSpec,
  type WorldSpec,
} from '../core';
import {
  buildGeoRegionField,
  evaluateGeoRegionField,
  type GeoRegionField,
} from './regions';

export interface RegionalClimateMaps {
  moistureOffset: Float32Array;
  temperatureOffset: Float32Array;
  snowBias: Float32Array;
  vegetationMultiplier: Float32Array;
  rockDensity: Float32Array;
}

export interface TerrainSynthesisOutput {
  heights: Float32Array;
  regionField: GeoRegionField;
  regionalMaps: RegionalClimateMaps;
}

interface MacroMassifPeak {
  tAlong: number; // position along spine [-1, 1]
  offsetAcross: number; // normalized reference units
  rAlong: number;
  rAcross: number;
  height: number;
  sharpness: number;
  buttress: PeakButtress;
}

interface MacroLateralSpur {
  tAlong: number;
  cosS: number;
  sinS: number;
  length: number;
  width: number;
  height: number;
}

interface MacroRangeChain {
  cx: number;
  cz: number;
  cosA: number;
  sinA: number;
  halfLen: number;
  spineWidth: number;
  spineHeight: number;
  curvature: number;
  curveFreq: number;
  curvePhase: number;
  asymmetry: number; // >0 steeper on across<0 side, gentler foothills on across>0 side
  foothillAmp: number;
  peaks: MacroMassifPeak[];
  spurs: MacroLateralSpur[];
}

interface MacroPlateau {
  cx: number;
  cz: number;
  cosA: number;
  sinA: number;
  rx: number;
  rz: number;
  height: number;
  rimSharpness: number;
  tiltX: number;
  tiltZ: number;
  phase: number;
}

interface MacroValleyCorridor {
  cx: number;
  cz: number;
  cosA: number;
  sinA: number;
  halfLen: number;
  width: number;
  depth: number;
  meanderAmp: number;
  meanderFreq: number;
  phase: number;
  steepWalls: boolean;
}

interface MacroDepression {
  cx: number;
  cz: number;
  rx: number;
  rz: number;
  depth: number;
  rimHeight: number;
  rimWidth: number;
}

interface MacroCorePlan {
  category: WorldSpec['geography']['category'];
  archetype: WorldSpec['geography']['archetype'];
  blueprint: number;
  baseOffset: number;
  hillAmp: number;
  terraceBase: number;
  terraceSteps: number;
  ranges: MacroRangeChain[];
  plateaus: MacroPlateau[];
  valleys: MacroValleyCorridor[];
  depressions: MacroDepression[];
  islandAngle: number;
  islandEccentricity: number;
  islandLobePhase: number;
}

function softClipPeak(h: number): number {
  if (h <= 0) return 0;
  if (h <= 0.74) return h;
  return 0.74 + Math.tanh((h - 0.74) * 2.05) * 0.25;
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

function smoothTerrace(h: number, steps: number, sharpness: number): number {
  const scaled = h * steps;
  const floorVal = Math.floor(scaled);
  const frac = scaled - floorVal;
  const k = clamp(sharpness, 0.05, 0.92);
  const eased = smoothstep(0.5 - (1 - k) * 0.5, 0.5 + (1 - k) * 0.5, frac);
  return (floorVal + eased) / steps;
}

export function evaluateRegionWeight(region: RegionSpec, nx: number, nz: number): number {
  const { shape } = region;
  if (shape.type === 'circle') {
    const dx = nx - shape.cx;
    const dz = nz - shape.cz;
    const dist = Math.hypot(dx, dz);
    if (dist >= shape.radius) return 0;
    const inner = shape.radius * (1 - shape.falloff);
    return 1 - smoothstep(inner, shape.radius, dist);
  }

  const { minX, minZ, maxX, maxZ, falloff } = shape;
  if (nx < minX || nx > maxX || nz < minZ || nz > maxZ) return 0;
  const halfW = (maxX - minX) * 0.5;
  const halfH = (maxZ - minZ) * 0.5;
  const edgeDistX = Math.min(nx - minX, maxX - nx) / Math.max(halfW * falloff, 1e-4);
  const edgeDistZ = Math.min(nz - minZ, maxZ - nz) / Math.max(halfH * falloff, 1e-4);
  return smoothstep(0, 1, edgeDistX) * smoothstep(0, 1, edgeDistZ);
}

function sampleFbm(
  noise: NoiseFunction2D,
  x: number,
  z: number,
  octaves: number,
  persistence: number,
): number {
  let sum = 0;
  let amp = 1;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += noise(x * freq, z * freq) * amp;
    norm += amp;
    amp *= persistence;
    freq *= 2.03;
  }
  return norm > 0 ? sum / norm : 0;
}

const _fbmDualOut = { fbm01: 0.5, rolling01: 0.5 };

/**
 * Computes both standard fBm and billow-blended rolling hills in a single simplex pass,
 * cutting per-vertex noise evaluations nearly in half.
 */
function sampleFbmAndRolling(
  noise: NoiseFunction2D,
  x: number,
  z: number,
  octaves: number,
  persistence: number,
): void {
  let fbmSum = 0;
  let fbmAmp = 1;
  let fbmNorm = 0;
  let rollSum = 0;
  let rollAmp = 1;
  let rollNorm = 0;
  let freq = 1;
  const rollOctaves = Math.max(3, octaves - 1);

  for (let i = 0; i < octaves; i++) {
    const n = noise(x * freq, z * freq);
    fbmSum += n * fbmAmp;
    fbmNorm += fbmAmp;
    fbmAmp *= persistence;

    if (i < rollOctaves) {
      const billow = 1 - Math.abs(n);
      const mixed = n * 0.55 + (billow * billow * 2 - 1) * 0.45;
      rollSum += mixed * rollAmp;
      rollNorm += rollAmp;
      rollAmp *= 0.48;
    }
    freq *= 2.03;
  }

  _fbmDualOut.fbm01 = fbmNorm > 0 ? (fbmSum / fbmNorm + 1) * 0.5 : 0.5;
  _fbmDualOut.rolling01 = rollNorm > 0 ? (rollSum / rollNorm + 1) * 0.5 : 0.5;
}

/**
 * Slope-weighted ridged multifractal (Swiss-inspired): sharpens ridge crests and carves
 * branching lateral ribs while progressively damping fine-octave chatter on gentler slopes.
 */
function sampleRidged(
  noise: NoiseFunction2D,
  x: number,
  z: number,
  octaves: number,
  persistence: number,
): number {
  let sum = 0;
  let amp = 1;
  let freq = 1;
  let norm = 0;
  let weight = 1;
  for (let i = 0; i < octaves; i++) {
    // Rotate each octave slightly to eliminate axial simplex alignment
    const rx = x * freq + i * 1.73;
    const rz = z * freq - i * 1.19;
    let n = 1 - Math.abs(noise(rx, rz));
    n = n * n;
    const contrib = n * weight;
    weight = clamp(0.24 + contrib * 1.55, 0.22, 1.0);
    sum += contrib * amp;
    norm += amp;
    amp *= persistence;
    freq *= 2.07;
  }
  return norm > 0 ? sum / norm : 0;
}

function shapeMountain(
  style: MountainStyle,
  ridged: number,
  fbm01: number,
  detail: number,
): number {
  switch (style) {
    case 'sharp_peaks':
      return Math.pow(clamp(ridged, 0, 1), 1.24) * 0.76 + fbm01 * 0.24 + detail * 0.06;
    case 'rounded_ranges':
      return fbm01 * 0.66 + Math.sqrt(clamp(ridged, 0, 1)) * 0.34 + detail * 0.04;
    case 'layered_ridges': {
      const raw = ridged * 0.56 + fbm01 * 0.44;
      return smoothTerrace(raw, 5.5, 0.68) * 0.62 + raw * 0.38 + detail * 0.04;
    }
    case 'eroded_peaks':
      return Math.pow(clamp(ridged, 0, 1), 1.38) * 0.82 + fbm01 * 0.18 + detail * 0.09;
    case 'mesas': {
      const raw = fbm01 * 0.62 + ridged * 0.38;
      return smoothTerrace(raw, 4.2, 0.82) * 0.78 + raw * 0.22;
    }
  }
}

function rotPt(
  lx: number,
  lz: number,
  cosR: number,
  sinR: number,
  mirrorX: number,
): { x: number; z: number } {
  const mx = lx * mirrorX;
  return {
    x: 0.5 + mx * cosR - lz * sinR,
    z: 0.5 + mx * sinR + lz * cosR,
  };
}

function createRangeChain(
  rng: () => number,
  cx: number,
  cz: number,
  angle: number,
  halfLen: number,
  spineWidth: number,
  spineHeight: number,
  peakCount: number,
  spurCount: number,
  foothillAmp = 0.095,
): MacroRangeChain {
  const peaks: MacroMassifPeak[] = [];
  for (let i = 0; i < peakCount; i++) {
    const tBase = peakCount === 1 ? 0 : (i / (peakCount - 1) - 0.5) * 1.48;
    const tAlong = clamp(tBase + (rng() - 0.5) * 0.18, -0.8, 0.8);
    const centerBias = 1 - Math.abs(tAlong) * 0.28;
    peaks.push({
      tAlong,
      offsetAcross: (rng() - 0.5) * spineWidth * 0.48,
      rAlong: halfLen * (0.32 + rng() * 0.24),
      rAcross: spineWidth * (0.86 + rng() * 0.46),
      height: spineHeight * centerBias * (0.86 + rng() * 0.36),
      sharpness: 1.12 + rng() * 0.48,
      buttress: createButtress(angle + tAlong * 9 + i * 2.3),
    });
  }

  const spurs: MacroLateralSpur[] = [];
  for (let s = 0; s < spurCount; s++) {
    const tBase = spurCount === 1 ? 0 : (s / (spurCount - 1) - 0.5) * 1.4;
    const side = s % 2 === 0 ? 1 : -1;
    const spurAngle = side * (0.72 + rng() * 0.52);
    spurs.push({
      tAlong: clamp(tBase + (rng() - 0.5) * 0.24, -0.82, 0.82),
      cosS: Math.cos(spurAngle),
      sinS: Math.sin(spurAngle),
      length: spineWidth * (1.25 + rng() * 0.95),
      width: spineWidth * (0.34 + rng() * 0.24),
      height: spineHeight * (0.42 + rng() * 0.22),
    });
  }

  return {
    cx,
    cz,
    cosA: Math.cos(angle),
    sinA: Math.sin(angle),
    halfLen,
    spineWidth,
    spineHeight,
    curvature: (rng() - 0.5) * spineWidth * 1.35,
    curveFreq: 1.15 + rng() * 0.85,
    curvePhase: rng() * Math.PI * 2,
    asymmetry: (rng() < 0.5 ? 1 : -1) * (0.2 + rng() * 0.28),
    foothillAmp,
    peaks,
    spurs,
  };
}

function createPlateau(
  rng: () => number,
  cx: number,
  cz: number,
  rx: number,
  rz: number,
  angle: number,
  height: number,
  rimSharpness = 0.72,
): MacroPlateau {
  return {
    cx,
    cz,
    cosA: Math.cos(angle),
    sinA: Math.sin(angle),
    rx,
    rz,
    height,
    rimSharpness,
    tiltX: (rng() - 0.5) * 0.06,
    tiltZ: (rng() - 0.5) * 0.06,
    phase: rng() * Math.PI * 2,
  };
}

/**
 * Generates a deterministic, seed-specific geographical composition in physical reference units
 * (1.0 unit = 1280m, centered at (0.5, 0.5)). Different seeds pick distinct macro blueprints,
 * orientations, mountain range curves, spurs, plateaus, valleys, and basins.
 */
function buildMacroCorePlan(spec: WorldSpec): MacroCorePlan {
  const rng = createPrng(deriveSeed(spec.seed, 'macro_core_plan'));
  const category = spec.geography.category;
  const archetype = spec.geography.archetype;
  const blueprint = Math.floor(rng() * 4);
  const mirrorX = rng() < 0.5 ? 1 : -1;
  const rotAngle = rng() * Math.PI * 2;
  const cosR = Math.cos(rotAngle);
  const sinR = Math.sin(rotAngle);

  const ranges: MacroRangeChain[] = [];
  const plateaus: MacroPlateau[] = [];
  const valleys: MacroValleyCorridor[] = [];
  const depressions: MacroDepression[] = [];

  const addRotatedRange = (
    lx: number,
    lz: number,
    localAngle: number,
    halfLen: number,
    width: number,
    height: number,
    peaks: number,
    spurs: number,
    foothillAmp = 0.1,
  ) => {
    const p = rotPt(lx, lz, cosR, sinR, mirrorX);
    const effectiveAngle = mirrorX < 0 ? Math.PI - localAngle + rotAngle : localAngle + rotAngle;
    ranges.push(
      createRangeChain(rng, p.x, p.z, effectiveAngle, halfLen, width, height, peaks, spurs, foothillAmp),
    );
  };

  const addRotatedPlateau = (
    lx: number,
    lz: number,
    rx: number,
    rz: number,
    localAngle: number,
    height: number,
    rimSharpness = 0.72,
  ) => {
    const p = rotPt(lx, lz, cosR, sinR, mirrorX);
    const effectiveAngle = mirrorX < 0 ? Math.PI - localAngle + rotAngle : localAngle + rotAngle;
    plateaus.push(createPlateau(rng, p.x, p.z, rx, rz, effectiveAngle, height, rimSharpness));
  };

  const addRotatedValley = (
    lx: number,
    lz: number,
    localAngle: number,
    halfLen: number,
    width: number,
    depth: number,
    meanderAmp: number,
    steepWalls = false,
  ) => {
    const p = rotPt(lx, lz, cosR, sinR, mirrorX);
    const effectiveAngle = mirrorX < 0 ? Math.PI - localAngle + rotAngle : localAngle + rotAngle;
    valleys.push({
      cx: p.x,
      cz: p.z,
      cosA: Math.cos(effectiveAngle),
      sinA: Math.sin(effectiveAngle),
      halfLen,
      width,
      depth,
      meanderAmp,
      meanderFreq: 2.1 + rng() * 1.4,
      phase: rng() * Math.PI * 2,
      steepWalls,
    });
  };

  const addRotatedDepression = (
    lx: number,
    lz: number,
    rx: number,
    rz: number,
    depth: number,
    rimHeight: number,
    rimWidth = 0.11,
  ) => {
    const p = rotPt(lx, lz, cosR, sinR, mirrorX);
    depressions.push({ cx: p.x, cz: p.z, rx, rz, depth, rimHeight, rimWidth });
  };

  if (category === 'alpine') {
    if (blueprint === 0) {
      // Crescent Glacial Amphitheater: grand curved primary range + opposing rocky flank + upland plateau bench
      addRotatedRange(0.0, -0.34, 0.06, 0.44, 0.16, 0.62, 4, 4, 0.11);
      addRotatedRange(-0.37, 0.08, 1.46, 0.34, 0.14, 0.46, 3, 3, 0.09);
      addRotatedRange(0.38, 0.12, 1.66, 0.32, 0.14, 0.48, 3, 2, 0.09);
      addRotatedRange(0.04, 0.42, -0.08, 0.34, 0.12, 0.28, 2, 2, 0.08);
      addRotatedPlateau(0.24, -0.04, 0.16, 0.13, 0.35, 0.22, 0.62);
      addRotatedValley(0.0, 0.04, Math.PI * 0.5, 0.32, 0.16, 0.12, 0.05);
    } else if (blueprint === 1) {
      // Twin Parallel Ranges & Broad Central Rift Valley with moraine passes
      addRotatedRange(-0.34, -0.02, 1.52, 0.46, 0.16, 0.60, 4, 4, 0.11);
      addRotatedRange(0.35, 0.02, 1.58, 0.45, 0.16, 0.56, 4, 4, 0.11);
      addRotatedRange(0.0, -0.43, 0.05, 0.30, 0.13, 0.38, 3, 2, 0.08);
      addRotatedRange(0.0, 0.44, -0.06, 0.30, 0.12, 0.30, 2, 2, 0.07);
      addRotatedPlateau(-0.16, 0.18, 0.15, 0.12, -0.4, 0.19, 0.60);
      addRotatedValley(0.0, 0.0, Math.PI * 0.5, 0.36, 0.18, 0.13, 0.065);
    } else if (blueprint === 2) {
      // Tri-Massif Basin & Elevated Alpine Tableland (Y-shaped glacial confluence)
      addRotatedRange(-0.24, -0.32, -0.58, 0.38, 0.16, 0.62, 4, 3, 0.10);
      addRotatedRange(0.28, -0.28, 0.62, 0.36, 0.15, 0.56, 3, 3, 0.10);
      addRotatedRange(-0.04, 0.40, 0.08, 0.40, 0.15, 0.46, 3, 3, 0.09);
      addRotatedPlateau(0.34, 0.18, 0.20, 0.16, 0.22, 0.27, 0.64);
      addRotatedPlateau(-0.35, 0.14, 0.17, 0.14, -0.35, 0.23, 0.60);
      addRotatedValley(0.0, 0.0, 0.0, 0.26, 0.15, 0.12, 0.045);
    } else {
      // Grand S-Curve Divide & Stepped Escarpment Rim
      addRotatedRange(-0.06, -0.36, 0.18, 0.48, 0.17, 0.65, 5, 4, 0.12);
      addRotatedRange(-0.40, 0.06, 1.38, 0.34, 0.14, 0.44, 3, 2, 0.09);
      addRotatedRange(0.08, 0.41, -0.14, 0.40, 0.14, 0.40, 3, 3, 0.09);
      addRotatedPlateau(0.36, 0.02, 0.19, 0.24, 0.1, 0.30, 0.66);
      addRotatedValley(-0.02, 0.02, 0.22, 0.34, 0.17, 0.13, 0.06);
    }

    if (spec.geography.waterEnabled) {
      const tarnX = (rng() - 0.5) * 0.12;
      const tarnZ = (rng() - 0.5) * 0.12;
      addRotatedDepression(tarnX, tarnZ, 0.105 + rng() * 0.03, 0.09 + rng() * 0.025, 0.16, 0.11, 0.12);
    }

    return {
      category,
      archetype,
      blueprint,
      baseOffset: spec.dimensions.seaLevelNormalized + 0.105,
      hillAmp: 0.065,
      terraceBase: 0.18,
      terraceSteps: 6,
      ranges,
      plateaus,
      valleys,
      depressions,
      islandAngle: rotAngle,
      islandEccentricity: 1,
      islandLobePhase: 0,
    };
  }

  if (category === 'temperate') {
    if (blueprint === 0) {
      // Meandering River Valley & Flanking Curved Ridge Chains
      addRotatedRange(-0.34, -0.10, 1.48, 0.44, 0.17, 0.42, 4, 3, 0.12);
      addRotatedRange(0.36, 0.06, 1.62, 0.42, 0.17, 0.36, 3, 3, 0.12);
      addRotatedRange(0.02, -0.38, 0.12, 0.36, 0.15, 0.50, 4, 3, 0.10);
      addRotatedPlateau(0.24, -0.22, 0.16, 0.13, 0.25, 0.22, 0.68);
      addRotatedValley(0.0, 0.05, Math.PI * 0.5, 0.52, 0.17, 0.11, 0.085);
    } else if (blueprint === 1) {
      // Elevated Heartland Plateau & Escarpment Rim overlooking Green Vale
      addRotatedPlateau(-0.24, -0.18, 0.26, 0.22, 0.28, 0.30, 0.78);
      addRotatedRange(-0.18, -0.38, 0.24, 0.36, 0.15, 0.46, 3, 3, 0.11);
      addRotatedRange(0.38, 0.18, 1.32, 0.34, 0.16, 0.32, 3, 3, 0.12);
      addRotatedValley(0.14, 0.12, 0.88, 0.50, 0.19, 0.10, 0.08);
    } else if (blueprint === 2) {
      // Twin Rolling Uplands & Winding Vale with Rocky Headland
      addRotatedRange(-0.26, -0.28, -0.45, 0.42, 0.17, 0.48, 4, 4, 0.13);
      addRotatedRange(0.28, 0.26, -0.42, 0.40, 0.18, 0.34, 3, 3, 0.13);
      addRotatedPlateau(0.30, -0.24, 0.17, 0.14, -0.3, 0.24, 0.74);
      addRotatedValley(0.0, 0.0, -0.44, 0.54, 0.19, 0.11, 0.075);
    } else {
      // Sweeping Diagonal Foothill Range & Terraced Basin
      addRotatedRange(0.0, -0.32, 0.36, 0.48, 0.17, 0.52, 4, 4, 0.13);
      addRotatedPlateau(-0.30, 0.22, 0.21, 0.16, 0.4, 0.23, 0.72);
      addRotatedRange(0.36, 0.26, 0.65, 0.30, 0.16, 0.28, 3, 2, 0.11);
      addRotatedValley(0.04, 0.16, 0.34, 0.48, 0.18, 0.10, 0.07);
    }

    if (spec.geography.waterEnabled) {
      addRotatedDepression(0.04, 0.12, 0.11, 0.09, 0.075, 0.04, 0.1);
    }

    return {
      category,
      archetype,
      blueprint,
      baseOffset: spec.dimensions.seaLevelNormalized + 0.075,
      hillAmp: 0.095,
      terraceBase: 0.26,
      terraceSteps: 5,
      ranges,
      plateaus,
      valleys,
      depressions,
      islandAngle: rotAngle,
      islandEccentricity: 1,
      islandLobePhase: 0,
    };
  }

  if (category === 'desert') {
    if (blueprint === 0) {
      // Winding Grand Gorge & Stepped Mesa Plateaus
      addRotatedPlateau(-0.28, -0.06, 0.28, 0.36, 0.12, 0.38, 0.86);
      addRotatedPlateau(0.30, 0.04, 0.28, 0.36, -0.1, 0.36, 0.86);
      addRotatedRange(-0.26, -0.32, 0.25, 0.28, 0.12, 0.34, 3, 2, 0.06);
      addRotatedValley(0.0, 0.0, Math.PI * 0.5, 0.58, 0.125, 0.34, 0.095, true);
      addRotatedValley(0.22, -0.04, 0.24, 0.28, 0.075, 0.22, 0.04, true);
    } else if (blueprint === 1) {
      // Monument Buttes & Broad Arid Escarpment Basin
      addRotatedPlateau(-0.26, -0.24, 0.18, 0.15, 0.4, 0.42, 0.88);
      addRotatedPlateau(0.28, -0.18, 0.17, 0.16, -0.3, 0.39, 0.88);
      addRotatedPlateau(0.06, 0.32, 0.24, 0.15, 0.15, 0.34, 0.84);
      addRotatedRange(-0.34, 0.24, 1.15, 0.32, 0.13, 0.38, 3, 3, 0.08);
      addRotatedValley(0.0, 0.02, 0.12, 0.52, 0.18, 0.16, 0.08, true);
    } else if (blueprint === 2) {
      // Twin Sandstone Rim Cliffs & Badlands Wash
      addRotatedPlateau(-0.32, 0.0, 0.22, 0.42, 0.08, 0.40, 0.87);
      addRotatedPlateau(0.34, 0.0, 0.22, 0.42, -0.08, 0.36, 0.85);
      addRotatedRange(0.26, -0.24, 1.48, 0.34, 0.13, 0.32, 3, 3, 0.07);
      addRotatedValley(0.0, 0.0, Math.PI * 0.5, 0.56, 0.15, 0.28, 0.075, true);
    } else {
      // Stepped Tablelands & Forked Canyon Network
      addRotatedPlateau(0.0, -0.02, 0.44, 0.42, 0.2, 0.37, 0.84);
      addRotatedRange(-0.30, -0.30, -0.5, 0.30, 0.12, 0.30, 3, 2, 0.06);
      addRotatedValley(0.02, 0.0, 1.32, 0.58, 0.11, 0.32, 0.085, true);
      addRotatedValley(-0.18, 0.08, 0.22, 0.32, 0.08, 0.24, 0.045, true);
    }

    return {
      category,
      archetype,
      blueprint,
      baseOffset: 0.17,
      hillAmp: 0.055,
      terraceBase: 0.54,
      terraceSteps: 6,
      ranges,
      plateaus,
      valleys,
      depressions,
      islandAngle: rotAngle,
      islandEccentricity: 1,
      islandLobePhase: 0,
    };
  }

  if (category === 'tropical') {
    if (blueprint === 0) {
      // Volcanic Ridge Crescent & Emerald Lagoon Basin
      addRotatedRange(0.0, -0.30, 0.08, 0.46, 0.15, 0.62, 5, 4, 0.10);
      addRotatedRange(0.34, 0.08, 1.54, 0.32, 0.13, 0.46, 3, 3, 0.09);
      addRotatedRange(-0.34, 0.02, 1.42, 0.30, 0.13, 0.42, 3, 3, 0.09);
      addRotatedValley(-0.02, 0.14, Math.PI * 0.5, 0.36, 0.17, 0.12, 0.06);
      if (spec.geography.waterEnabled) {
        addRotatedDepression(0.0, 0.22, 0.18, 0.14, 0.20, 0.03, 0.1);
      }
    } else if (blueprint === 1) {
      // Twin Karst Ridge Chains & Lush Central Gorge
      addRotatedRange(-0.28, -0.04, 1.45, 0.44, 0.14, 0.58, 4, 4, 0.09);
      addRotatedRange(0.30, 0.02, 1.62, 0.44, 0.14, 0.55, 4, 4, 0.09);
      addRotatedPlateau(0.0, -0.34, 0.18, 0.13, 0.1, 0.28, 0.78);
      addRotatedValley(0.0, 0.04, Math.PI * 0.5, 0.48, 0.15, 0.15, 0.075, true);
      if (spec.geography.waterEnabled) {
        addRotatedDepression(0.02, 0.24, 0.16, 0.13, 0.18, 0.03, 0.1);
      }
    } else if (blueprint === 2) {
      // Highland Jungle Caldera Plateau & Plunging Cliffs
      addRotatedPlateau(-0.10, -0.18, 0.26, 0.22, 0.22, 0.38, 0.82);
      addRotatedRange(-0.08, -0.34, 0.18, 0.40, 0.14, 0.56, 4, 4, 0.10);
      addRotatedRange(0.36, 0.10, 1.38, 0.30, 0.13, 0.40, 3, 2, 0.08);
      addRotatedValley(0.10, 0.18, 0.72, 0.40, 0.16, 0.13, 0.06);
      if (spec.geography.waterEnabled) {
        addRotatedDepression(0.12, 0.24, 0.16, 0.13, 0.19, 0.02, 0.1);
      }
    } else {
      // Sweeping Coastal Spine & Cascade Foothills
      addRotatedRange(-0.04, -0.12, 0.48, 0.48, 0.15, 0.60, 5, 5, 0.11);
      addRotatedPlateau(0.32, -0.22, 0.16, 0.14, -0.3, 0.30, 0.76);
      addRotatedValley(0.18, 0.20, 0.48, 0.42, 0.16, 0.12, 0.065);
      if (spec.geography.waterEnabled) {
        addRotatedDepression(0.22, 0.24, 0.17, 0.14, 0.19, 0.02, 0.1);
      }
    }

    return {
      category,
      archetype,
      blueprint,
      baseOffset: spec.dimensions.seaLevelNormalized + 0.075,
      hillAmp: 0.075,
      terraceBase: 0.26,
      terraceSteps: 6,
      ranges,
      plateaus,
      valleys,
      depressions,
      islandAngle: rotAngle,
      islandEccentricity: 1,
      islandLobePhase: 0,
    };
  }

  // Island & Archipelago: seed-varied island spine, foothills, elevated bench, and sheltered lowland valley
  addRotatedRange(0.0, -0.12, 0.22, 0.30, 0.12, 0.36, 3, 3, 0.08);
  addRotatedPlateau(-0.14, 0.08, 0.14, 0.11, -0.3, 0.16, 0.7);
  addRotatedValley(0.04, 0.10, 1.25, 0.28, 0.12, 0.07, 0.045);

  return {
    category,
    archetype,
    blueprint,
    baseOffset: spec.dimensions.seaLevelNormalized - 0.08,
    hillAmp: 0.06,
    terraceBase: 0.14,
    terraceSteps: 6,
    ranges,
    plateaus,
    valleys,
    depressions,
    islandAngle: rotAngle,
    islandEccentricity: 0.84 + rng() * 0.32,
    islandLobePhase: rng() * Math.PI * 2,
  };
}

const _rangeOut = { height: 0, foothill: 0, cliff: 0 };
const _plateauOut = { height: 0, rimCliff: 0, mask: 0 };
const _coreOut: MacroSample = {
  baseHeight: 0,
  mountainMask: 0,
  cliffMask: 0,
  hillMask: 0,
  terraceStrength: 0,
  terraceSteps: 6,
};

function fastPow14(x: number): number {
  return x * Math.sqrt(x);
}

function evaluateRangeChain(range: MacroRangeChain, wx: number, wz: number): void {
  const dx = wx - range.cx;
  const dz = wz - range.cz;
  const bound = range.halfLen + range.spineWidth * 2.6;
  if (Math.abs(dx) > bound && Math.abs(dz) > bound) {
    _rangeOut.height = 0;
    _rangeOut.foothill = 0;
    _rangeOut.cliff = 0;
    return;
  }

  const along = dx * range.cosA + dz * range.sinA;
  const acrossRaw = -dx * range.sinA + dz * range.cosA;
  const tSpine = along / range.halfLen;

  // Curved tectonic spine axis
  const bend = Math.sin(tSpine * range.curveFreq + range.curvePhase) * range.curvature;
  const across = acrossRaw - bend;

  // Asymmetric cross-section: steeper rocky scarp on one side, gentler broad foothill flank on the other
  const isScarpSide = across * range.asymmetry < 0;
  const asymFactor = isScarpSide
    ? 1 - Math.abs(range.asymmetry) * 0.32
    : 1 + Math.abs(range.asymmetry) * 0.58;
  const invAsym = 1 / asymFactor;

  // Continuous curved ridge spine with natural saddles and strong shoulder continuity
  const acrossNorm = (across * invAsym) / (range.spineWidth * 1.08);
  const alongFade = 1 - smoothstep(0.76, 1.35, Math.abs(tSpine));
  const saddleMod = 0.78 + 0.22 * Math.cos(tSpine * 4.2 + range.curvePhase);
  const spine =
    (range.spineHeight * 0.75 * saddleMod * alongFade) /
    fastPow14(1 + acrossNorm * acrossNorm * 1.75);

  // Distinct massif peaks along the spine (flared concave profiles, never cones)
  let peakMass = 0;
  for (let i = 0; i < range.peaks.length; i++) {
    const p = range.peaks[i]!;
    const pa = (along - p.tAlong * range.halfLen) / p.rAlong;
    const pb = ((across - p.offsetAcross) * invAsym) / p.rAcross;
    // Uneven buttresses around the summit keep peaks from reading as cones
    const raw = pa * pa + pb * pb;
    if (raw > 14.2 || p.height <= peakMass * (1 + raw * MIN_PEAK_FALLOFF)) continue;
    const d2 = raw * buttressFactor(p.buttress, pa, pb, raw);
    if (d2 > 6.5) continue;
    const base = 1 + d2 * 1.38;
    const massif = p.height / (base * (1 + (p.sharpness - 1) * (Math.sqrt(base) - 1) * 1.7));
    if (massif > peakMass) peakMass = massif;
  }

  // Branching lateral ridge spurs descending into foothills
  let spurMass = 0;
  for (let s = 0; s < range.spurs.length; s++) {
    const sp = range.spurs[s]!;
    const sAlong = along - sp.tAlong * range.halfLen;
    const proj = sAlong * sp.cosS + across * sp.sinS;
    if (proj < -sp.width * 0.7 || proj > sp.length * 1.45) continue;
    const perp = -sAlong * sp.sinS + across * sp.cosS;
    const tLen = clamp(proj / sp.length, 0, 1.4);
    const taper = 1 - smoothstep(0.06, 1.15, tLen);
    const widthHere = sp.width * (0.68 + tLen * 0.75);
    const pw = perp / widthHere;
    const val = (sp.height * taper) / fastPow14(1 + pw * pw * 1.65);
    if (val > spurMass) spurMass = val;
  }

  // Connected broad foothill apron wrapping around the range base
  const footA = along / (range.halfLen * 1.32);
  const footB = (across * invAsym) / (range.spineWidth * 2.15);
  const foothill = range.foothillAmp / (1 + footA * footA + footB * footB);

  const height = Math.max(peakMass, spine, spurMass) + spine * 0.18 + foothill;
  _rangeOut.height = height;
  _rangeOut.foothill = foothill;
  _rangeOut.cliff = smoothstep(0.14, 0.56, height) * (isScarpSide ? 0.92 : 0.42);
}

function evaluatePlateau(p: MacroPlateau, wx: number, wz: number): void {
  const dx = wx - p.cx;
  const dz = wz - p.cz;
  const lx = dx * p.cosA + dz * p.sinA;
  const lz = -dx * p.sinA + dz * p.cosA;
  const rxNorm = lx / p.rx;
  const rzNorm = lz / p.rz;
  const radialSq = rxNorm * rxNorm + rzNorm * rzNorm;
  if (radialSq > 3.0625) {
    _plateauOut.height = 0;
    _plateauOut.rimCliff = 0;
    _plateauOut.mask = 0;
    return;
  }

  const radial = Math.sqrt(radialSq);
  const angle = Math.atan2(rzNorm, rxNorm);
  const rimWarp =
    1 + 0.18 * Math.sin(angle * 3 + p.phase) + 0.12 * Math.cos(angle * 5 - p.phase * 1.4);
  const wr = radial / rimWarp;

  const rimStart = 0.56 + (p.rimSharpness - 0.6) * 0.35;
  const rimEnd = rimStart + (1 - p.rimSharpness) * 0.55 + 0.14;
  const crown = 1 - smoothstep(rimStart, rimEnd, wr);
  const scree = (1 - smoothstep(rimEnd - 0.04, rimEnd + 0.38, wr)) * 0.075;
  const tilt = clamp(rxNorm, -1, 1) * p.tiltX + clamp(rzNorm, -1, 1) * p.tiltZ;
  const rimCliff =
    smoothstep(rimStart - 0.06, (rimStart + rimEnd) * 0.5, wr) *
    (1 - smoothstep((rimStart + rimEnd) * 0.5, rimEnd + 0.08, wr));

  _plateauOut.height = crown * Math.max(0.05, p.height + tilt) + scree;
  _plateauOut.rimCliff = clamp(rimCliff * 1.15, 0, 1);
  _plateauOut.mask = crown;
}

interface MacroSample {
  baseHeight: number;
  mountainMask: number;
  cliffMask: number;
  hillMask: number;
  terraceStrength: number;
  terraceSteps: number;
}

/**
 * Evaluates the seed-driven central macro geography in world-space reference units
 * (ux = wx / 1280 + 0.5, uz = wz / 1280 + 0.5), keeping physical dimensions invariant
 * when World Size expands while producing genuinely distinct landscapes for every seed.
 */
function evaluateCoreComposition(
  plan: MacroCorePlan,
  spec: WorldSpec,
  ux: number,
  uz: number,
  macroNoise: NoiseFunction2D,
  warpNoise: NoiseFunction2D,
): MacroSample {
  const seaLevel = spec.dimensions.seaLevelNormalized;
  // The finer warp octave breaks peak outlines into irregular shoulders instead of round cones
  const fineWarp = warpNoise(ux * 6.3 + 2.7, uz * 6.3) * 0.022;
  const warpX = warpNoise(ux * 1.9, uz * 1.9) * 0.068 + fineWarp;
  const warpZ = warpNoise(ux * 1.9 + 9.4, uz * 1.9 - 5.1) * 0.068 - fineWarp;
  const wx = ux + warpX;
  const wz = uz + warpZ;

  // Evaluate mountain ranges with smooth maximum blending so adjacent ranges join seamlessly
  let rangeHeight = 0;
  let foothillSum = 0;
  let cliffMask = 0;
  for (let i = 0; i < plan.ranges.length; i++) {
    evaluateRangeChain(plan.ranges[i]!, wx, wz);
    const hMax = Math.max(rangeHeight, _rangeOut.height);
    const hMin = Math.min(rangeHeight, _rangeOut.height);
    rangeHeight = hMax + hMin * 0.16;
    foothillSum += _rangeOut.foothill;
    if (_rangeOut.cliff > cliffMask) cliffMask = _rangeOut.cliff;
  }

  // Evaluate elevated plateaus & mesas
  let plateauHeight = 0;
  let plateauMask = 0;
  for (let i = 0; i < plan.plateaus.length; i++) {
    evaluatePlateau(plan.plateaus[i]!, wx, wz);
    if (_plateauOut.height > plateauHeight) plateauHeight = _plateauOut.height;
    if (_plateauOut.rimCliff > cliffMask) cliffMask = _plateauOut.rimCliff;
    if (_plateauOut.mask > plateauMask) plateauMask = _plateauOut.mask;
  }

  // Keep plateaus as elevated benches beside ranges rather than stacking into flat-topped sky monoliths
  const benchSuppression =
    plan.category === 'desert' ? 1 : 1 - smoothstep(0.30, 0.58, rangeHeight) * 0.72;
  const effectivePlateau = plateauHeight * benchSuppression;
  const landformH = Math.max(rangeHeight, effectivePlateau) + Math.min(rangeHeight, effectivePlateau) * 0.14;

  // Carve curved valleys & canyons between mountain formations
  let valleyFactor = 0;
  let valleyCarve = 0;
  let canyonCliff = 0;
  for (let i = 0; i < plan.valleys.length; i++) {
    const v = plan.valleys[i]!;
    const dx = wx - v.cx;
    const dz = wz - v.cz;
    const along = dx * v.cosA + dz * v.sinA;
    const across = -dx * v.sinA + dz * v.cosA;
    const lenFade = 1 - smoothstep(v.halfLen * 0.65, v.halfLen * 1.25, Math.abs(along));
    if (lenFade <= 0.001) continue;
    const meander =
      Math.sin((along / v.halfLen) * v.meanderFreq + v.phase) * v.meanderAmp +
      macroNoise(wx * 2.2, wz * 2.2) * 0.025;
    const dist = Math.abs(across - meander);
    const innerW = v.steepWalls ? v.width * 0.42 : v.width * 0.4;
    const outerW = v.steepWalls ? v.width * 1.05 : v.width * 1.85;
    const carveW = (1 - smoothstep(innerW, outerW, dist)) * lenFade;
    if (carveW > valleyFactor) valleyFactor = carveW;
    valleyCarve = Math.max(valleyCarve, carveW * v.depth);

    if (v.steepWalls) {
      const wallBand =
        smoothstep(innerW * 0.85, (innerW + outerW) * 0.52, dist) *
        (1 - smoothstep((innerW + outerW) * 0.52, outerW * 1.08, dist)) *
        lenFade;
      if (wallBand > canyonCliff) canyonCliff = wallBand;
    }
  }

  if (canyonCliff > cliffMask) cliffMask = canyonCliff;

  // Natural rolling hills & depressions in lowlands and foothill transitions
  const macroH1 = macroNoise(wx * 2.35, wz * 2.35);
  const macroH2 = macroNoise(wx * 4.8 + 3.1, wz * 4.8 - 2.4);
  const rollingHills = ((macroH1 * 0.68 + macroH2 * 0.32) + 1) * 0.5;
  const hillMask = clamp((1 - smoothstep(0.18, 0.55, rangeHeight)) * (1 - valleyFactor * 0.45), 0.12, 1);
  const hillLift = (rollingHills - 0.35) * plan.hillAmp * (0.45 + foothillSum * 2.2 + hillMask * 0.55);

  // Enclosed natural depressions / glacial tarns / coastal lagoons
  let depressionDelta = 0;
  for (let i = 0; i < plan.depressions.length; i++) {
    const d = plan.depressions[i]!;
    const dist = Math.hypot((ux - d.cx) / d.rx, (uz - d.cz) / d.rz);
    if (dist > 2.8) continue;
    const bowl = Math.exp(-dist * dist * 1.45) * d.depth;
    const rim = Math.exp(-((dist - 1.38) ** 2) / Math.max(0.08, d.rimWidth * 2.4)) * d.rimHeight;
    depressionDelta += rim - bowl;
  }

  if (plan.category === 'island' || plan.archetype === 'island' || plan.archetype === 'archipelago') {
    const islandScale = 1024 / REFERENCE_WORLD_SIZE_METERS;
    const rx = ((ux - 0.5) / islandScale) * 2;
    const rz = ((uz - 0.5) / islandScale) * 2;
    const cI = Math.cos(plan.islandAngle);
    const sI = Math.sin(plan.islandAngle);
    const ix = (rx * cI + rz * sI) * plan.islandEccentricity;
    const iz = (-rx * sI + rz * cI) / plan.islandEccentricity;
    const radial = Math.hypot(ix, iz);
    const coastWarp =
      macroNoise(ux * 2.1, uz * 2.1) * 0.16 +
      0.06 * Math.sin(Math.atan2(iz, ix) * 3 + plan.islandLobePhase);

    if (plan.archetype === 'archipelago') {
      const lobes = (macroNoise(ux * 3.1 + 7.3, uz * 3.1 - 4.1) + 1) * 0.5;
      const edgeFade = 1 - smoothstep(0.66, 1.05, radial);
      const mask = lobes * edgeFade;
      _coreOut.baseHeight = seaLevel - 0.06 + mask * (0.36 + landformH * 0.45 + hillLift);
      _coreOut.mountainMask = clamp(mask * (0.65 + landformH * 1.1), 0.08, 1);
      _coreOut.cliffMask = clamp(cliffMask * mask, 0, 1);
      _coreOut.hillMask = hillMask;
      _coreOut.terraceStrength = 0.12;
      _coreOut.terraceSteps = 6;
      return _coreOut;
    }

    const islandMask = 1 - smoothstep(0.44, 0.94, radial + coastWarp);
    const interiorH = 0.24 + landformH * 0.62 + hillLift - valleyCarve * 0.65;
    _coreOut.baseHeight = seaLevel - 0.08 + islandMask * interiorH;
    _coreOut.mountainMask = clamp(islandMask * (0.35 + landformH * 1.45), 0.08, 1);
    _coreOut.cliffMask = clamp(cliffMask * islandMask, 0, 1);
    _coreOut.hillMask = hillMask;
    _coreOut.terraceStrength = 0.12 + plateauMask * 0.22;
    _coreOut.terraceSteps = 6;
    return _coreOut;
  }

  // For canyon / desert worlds, carve directly through elevated plateau formations
  const effectiveCarve =
    plan.category === 'desert' ? valleyCarve * (0.35 + landformH * 1.45) : valleyCarve;

  let baseHeight = plan.baseOffset + landformH * 0.72 + hillLift - effectiveCarve + depressionDelta;
  if (plan.category === 'alpine') {
    baseHeight = Math.max(seaLevel + 0.02, baseHeight);
  } else if (plan.category === 'desert') {
    const windDunes =
      Math.sin(ux * 16 + uz * 8 + warpX * 14) * 0.01 * (1 - clamp(landformH * 1.8, 0, 1));
    baseHeight = Math.max(0.08, baseHeight + windDunes);
  }

  const mountainMask = clamp(
    (rangeHeight * 1.35 + plateauMask * 0.35 + foothillSum * 0.85) * (1 - valleyFactor * 0.68),
    0.06,
    1,
  );
  const terraceStrength = clamp(
    plan.terraceBase * (0.45 + plateauMask * 0.65 + canyonCliff * 0.55) * (1 - valleyFactor * 0.45),
    0,
    0.72,
  );

  _coreOut.baseHeight = baseHeight;
  _coreOut.mountainMask = mountainMask;
  _coreOut.cliffMask = clamp(cliffMask, 0, 1);
  _coreOut.hillMask = hillMask;
  _coreOut.terraceStrength = terraceStrength;
  _coreOut.terraceSteps = plan.terraceSteps;
  return _coreOut;
}

/**
 * Localized, rock-strata-warped escarpment and cliff formation:
 * Breaks uniform contour bands into organic rocky ledges, cliff outcrops, and
 * smooth scree/grass transitions using tilted geological bedding + rock-hardness noise.
 */
function applyGeologicalCliffs(
  h: number,
  wx: number,
  wz: number,
  cliffMask: number,
  terraceStrength: number,
  terraceSteps: number,
  mountainStyle: MountainStyle,
  escarpmentNoise: NoiseFunction2D,
  strataNoise: NoiseFunction2D,
): number {
  // Preserve natural sculpted alpine peaks instead of flattening high summits into horizontal tables
  const summitPreserve = mountainStyle === 'mesas' ? 1 : 1 - smoothstep(0.56, 0.78, h);
  const combinedStrength = Math.max(terraceStrength, cliffMask * 0.36) * summitPreserve;
  if (combinedStrength <= 0.015) return h;

  // Tilted, undulating geological strata prevent horizontal "wedding cake" rings
  const strataWarp = strataNoise(wx * 0.0018, wz * 0.0018) * 0.14;
  // Rock-hardness modulation creates natural gaps, ramps, and varied cliff outcrops
  const hardnessRaw = (escarpmentNoise(wx * 0.0029 + 4.1, wz * 0.0029 - 2.3) + 1) * 0.5;
  const cliffContinuity = smoothstep(0.18, 0.78, hardnessRaw);
  const localStrength = clamp(combinedStrength * (0.30 + 0.70 * cliffContinuity), 0, 0.74);
  if (localStrength <= 0.01) return h;

  const steps = Math.max(3, Math.round(terraceSteps));
  const sharpness = clamp(0.60 + cliffContinuity * 0.24, 0.54, 0.86);
  const warpedH = clamp(h + strataWarp, 0, 1);
  const terraced = smoothTerrace(warpedH, steps, sharpness) - strataWarp;

  return h * (1 - localStrength) + terraced * localStrength;
}

export function enforceIslandPerimeter(heights: Float32Array, spec: WorldSpec): void {
  if (spec.geography.archetype !== 'island' && spec.geography.category !== 'island') return;
  const res = spec.dimensions.resolution;
  const seaLevel = spec.dimensions.seaLevelNormalized;
  const edgeFloor = Math.max(0.02, seaLevel * 0.35);

  for (let iz = 0; iz < res; iz++) {
    const nz = iz / (res - 1);
    for (let ix = 0; ix < res; ix++) {
      const nx = ix / (res - 1);
      const edgeDist = Math.min(nx, 1 - nx, nz, 1 - nz);
      if (edgeDist >= 0.08) continue;
      const borderFade = smoothstep(0, 0.08, edgeDist);
      const idx = iz * res + ix;
      heights[idx] = clamp(edgeFloor + (heights[idx]! - edgeFloor) * borderFade, 0, 1);
    }
  }
}

/**
 * Full 3-scale hierarchical terrain synthesis:
 *   1. Macro scale: seed-driven geographical composition (mountain ranges, valleys, plateaus, basins) + tectonic folds
 *   2. Regional scale: smoothly blended domain-warped Voronoi geographical regions aligned with tectonic strike
 *   3. Local scale: domain-warped slope-weighted ridged arêtes, rolling hills, geological cliffs & subtle surface detail
 *
 * All procedural layers evaluate in physical world meters (wx, wz) centered at (0, 0),
 * so expanding World Size preserves central geography and generates new outer formations.
 */
export function synthesizeTerrain(spec: WorldSpec): TerrainSynthesisOutput {
  const res = spec.dimensions.resolution;
  const count = res * res;
  const heights = new Float32Array(count);
  const sizeMeters = spec.dimensions.sizeMeters;
  const seaLevel = spec.dimensions.seaLevelNormalized;
  const waterEnabled = spec.geography.waterEnabled;
  const isIsland = spec.geography.category === 'island' || spec.geography.archetype === 'island';

  const regionField = buildGeoRegionField(spec);
  const macroPlan = buildMacroCorePlan(spec);
  const regionalMaps: RegionalClimateMaps = {
    moistureOffset: new Float32Array(count),
    temperatureOffset: new Float32Array(count),
    snowBias: new Float32Array(count),
    vegetationMultiplier: new Float32Array(count),
    rockDensity: new Float32Array(count),
  };

  const baseNoise = createNoise2D(createPrng(deriveSeed(spec.seed, 'terrain_base')));
  const ridgeNoise = createNoise2D(createPrng(deriveSeed(spec.seed, 'terrain_ridge')));
  const detailNoise = createNoise2D(createPrng(deriveSeed(spec.seed, 'terrain_detail')));
  const warpNoise = createNoise2D(createPrng(deriveSeed(spec.seed, 'terrain_warp')));
  const macroNoise = createNoise2D(createPrng(deriveSeed(spec.seed, 'terrain_macro')));
  const tectonicNoise = createNoise2D(createPrng(deriveSeed(spec.seed, 'terrain_tectonic')));
  const escarpmentNoise = createNoise2D(createPrng(deriveSeed(spec.seed, 'terrain_escarpment')));

  const regionNoises = spec.regions.map((region) =>
    createNoise2D(createPrng(deriveSeed(spec.seed, `region:${region.seedSalt ?? region.id}`))),
  );

  const freq = spec.geography.noiseFrequency;
  const octaves = spec.geography.octaves;
  const baseRoughness = spec.geography.roughness;
  const mountainIntensity = spec.geography.mountainIntensity;
  const surfaceDetail = spec.geography.surfaceDetail;
  const mountainStyle = spec.geography.mountainStyle;

  for (let iz = 0; iz < res; iz++) {
    const nz = iz / (res - 1);
    const wz = (nz - 0.5) * sizeMeters;
    const uz = wz / REFERENCE_WORLD_SIZE_METERS + 0.5;

    for (let ix = 0; ix < res; ix++) {
      const nx = ix / (res - 1);
      const wx = (nx - 0.5) * sizeMeters;
      const ux = wx / REFERENCE_WORLD_SIZE_METERS + 0.5;
      const idx = iz * res + ix;

      // Domain warp in physical meters so region borders & ridges curve organically
      const warpMetersX = warpNoise(wx * 0.00145, wz * 0.00145) * 125;
      const warpMetersZ = warpNoise(wx * 0.00145 + 17.3, wz * 0.00145 - 11.8) * 125;

      // Scale 1 (Macro): Continent-scale tectonic waves & directional ridge belts
      const tectonicWave = tectonicNoise(wx * 0.00052, wz * 0.00052) * 0.072;
      const tectonicBelt =
        (1 - Math.abs(tectonicNoise(wx * 0.0004 + 5.2, wz * 0.0004 - 3.7))) * 0.082 - 0.032;

      // Scale 2 (Regional): Smoothly blended geographical region lattice
      const reg = evaluateGeoRegionField(
        regionField,
        wx,
        wz,
        warpMetersX,
        warpMetersZ,
        seaLevel,
        waterEnabled,
      );

      regionalMaps.moistureOffset[idx] = reg.moistureOffset;
      regionalMaps.temperatureOffset[idx] = reg.temperatureOffset;
      regionalMaps.snowBias[idx] = reg.snowBias;
      regionalMaps.vegetationMultiplier[idx] = reg.vegetationMultiplier;
      regionalMaps.rockDensity[idx] = reg.rockDensity;

      // Core seed-driven macro geography blended seamlessly with surrounding outer regions
      let baseHeight: number;
      let mountainMask: number;
      let cliffMask: number;
      let hillMask: number;
      let terraceStrength: number;
      let terraceSteps: number;

      if (reg.coreWeight > 0.005) {
        const core = evaluateCoreComposition(macroPlan, spec, ux, uz, macroNoise, warpNoise);
        const cw = reg.coreWeight;
        const outerH = isIsland
          ? evaluateIslandOuterHeight(reg.regionalHeight, wx, wz, sizeMeters, seaLevel, macroNoise)
          : reg.regionalHeight + tectonicWave + tectonicBelt;
        baseHeight = core.baseHeight * cw + outerH * (1 - cw);
        mountainMask = core.mountainMask * cw + reg.mountainMask * (1 - cw);
        cliffMask = core.cliffMask * cw + reg.cliffMask * (1 - cw);
        hillMask = core.hillMask * cw + (1 - reg.mountainMask) * (1 - cw);
        terraceStrength = core.terraceStrength * cw + reg.terraceStrength * (1 - cw);
        terraceSteps = core.terraceSteps * cw + reg.terraceSteps * (1 - cw);
      } else {
        baseHeight = isIsland
          ? evaluateIslandOuterHeight(reg.regionalHeight, wx, wz, sizeMeters, seaLevel, macroNoise)
          : reg.regionalHeight + tectonicWave + tectonicBelt;
        mountainMask = reg.mountainMask;
        cliffMask = reg.cliffMask;
        hillMask = clamp(1 - reg.mountainMask * 0.85, 0.15, 1);
        terraceStrength = reg.terraceStrength;
        terraceSteps = reg.terraceSteps;
      }

      // Scale 3 (Medium + Small): Domain-warped ridged arêtes, rolling hills, & subtle micro-relief
      const localRough = clamp(baseRoughness * reg.roughnessScale, 0.12, 0.96);
      const persistence = 0.38 + localRough * 0.23;
      const localWarpAmp = 0.075 + localRough * 0.055;
      const lwx = warpNoise(ux * 1.75, uz * 1.75) * localWarpAmp;
      const lwz = warpNoise(ux * 1.75 + 11.4, uz * 1.75 - 6.2) * localWarpAmp;
      const sx = (ux + lwx) * freq;
      const sz = (uz + lwz) * freq;

      // Medium-scale rolling hills & valley swells + standard fBm in one simplex pass
      sampleFbmAndRolling(baseNoise, sx, sz, octaves, persistence);
      const fbm01 = _fbmDualOut.fbm01;
      const rolling01 = _fbmDualOut.rolling01;
      const ridged = sampleRidged(ridgeNoise, sx * 0.86, sz * 0.86, Math.max(3, octaves), persistence);

      // Small-scale surface irregularities modulated by elevation/rock exposure (clean valleys, craggy crests)
      const detailExposure = 0.16 + 0.84 * smoothstep(0.14, 0.68, Math.max(mountainMask, cliffMask));
      const secDetail =
        sampleFbm(detailNoise, (ux + lwx * 0.4) * freq * 3.1, (uz + lwz * 0.4) * freq * 3.1, 3, 0.46) *
        surfaceDetail *
        reg.detailScale;

      const shapedMtn = shapeMountain(mountainStyle, ridged, fbm01, secDetail);
      const hillUndulation = (rolling01 - 0.5) * 0.068 * hillMask * (0.45 + baseRoughness * 0.55);

      let h =
        baseHeight +
        (shapedMtn - 0.37) * (0.14 + mountainIntensity * 0.44) * mountainMask +
        hillUndulation +
        secDetail * 0.026 * detailExposure;

      // Localized rock-strata cliffs & escarpments with natural breaks into softer terrain
      h = applyGeologicalCliffs(
        h,
        wx,
        wz,
        cliffMask,
        terraceStrength,
        terraceSteps,
        mountainStyle,
        escarpmentNoise,
        tectonicNoise,
      );

      // Explicit user/AI semantic override regions (preserved in normalized spec space)
      for (let r = 0; r < spec.regions.length; r++) {
        const region = spec.regions[r]!;
        const w = evaluateRegionWeight(region, nx, nz);
        if (w <= 0) continue;

        if (region.elevationDelta !== undefined) {
          h += region.elevationDelta * w;
        }
        if (region.kind === 'mountain_range') {
          const rNoise = regionNoises[r]!;
          const ridgeBoost = sampleRidged(rNoise, ux * freq * 1.35, uz * freq * 1.35, 4, 0.52);
          h += ridgeBoost * 0.22 * mountainIntensity * w;
        } else if (region.kind === 'lake_basin') {
          h -= 0.14 * w;
        }
      }

      heights[idx] = clamp(softClipPeak(h), 0, 1);
    }
  }

  enforceIslandPerimeter(heights, spec);
  return { heights, regionField, regionalMaps };
}

/**
 * Shapes outer expanded regions of Island / Archipelago worlds into coherent satellite islands,
 * peninsulas, straits, and coastal shelves rather than stretching one central landmass.
 */
function evaluateIslandOuterHeight(
  regionalHeight: number,
  wx: number,
  wz: number,
  sizeMeters: number,
  seaLevel: number,
  macroNoise: NoiseFunction2D,
): number {
  const half = sizeMeters * 0.5;
  const edgeNorm = Math.max(Math.abs(wx), Math.abs(wz)) / Math.max(half, 1);
  const archipelagoMask = (macroNoise(wx * 0.0016 + 3.1, wz * 0.0016 - 2.7) + 1) * 0.5;
  const outerLand = smoothstep(0.34, 0.72, archipelagoMask) * (1 - smoothstep(0.76, 0.96, edgeNorm));
  const seaFloor = seaLevel - 0.08;
  return seaFloor + (Math.max(regionalHeight, seaLevel + 0.08) - seaFloor) * outerLand;
}

export function synthesizeBaseHeightmap(spec: WorldSpec): Float32Array {
  return synthesizeTerrain(spec).heights;
}

export function computeSlopes(heights: Float32Array, spec: WorldSpec): Float32Array {
  const res = spec.dimensions.resolution;
  const slopes = new Float32Array(res * res);
  const cellSizeMeters = spec.dimensions.sizeMeters / (res - 1);
  const elevScale = spec.dimensions.maxElevationMeters;

  for (let iz = 0; iz < res; iz++) {
    const zPrev = Math.max(0, iz - 1);
    const zNext = Math.min(res - 1, iz + 1);
    for (let ix = 0; ix < res; ix++) {
      const xPrev = Math.max(0, ix - 1);
      const xNext = Math.min(res - 1, ix + 1);
      const idx = iz * res + ix;

      const dhdx =
        ((heights[iz * res + xNext]! - heights[iz * res + xPrev]!) * elevScale) /
        ((xNext - xPrev) * cellSizeMeters);
      const dhdz =
        ((heights[zNext * res + ix]! - heights[zPrev * res + ix]!) * elevScale) /
        ((zNext - zPrev) * cellSizeMeters);
      slopes[idx] = Math.hypot(dhdx, dhdz);
    }
  }

  return slopes;
}
