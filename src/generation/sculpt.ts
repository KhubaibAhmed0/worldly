import { createNoise2D } from 'simplex-noise';
import { createPrng, deriveSeed, hashString, type LandscapeCategory, type WorldSpec } from '../core';

const GULLY_STRENGTH: Record<LandscapeCategory, number> = {
  alpine: 1,
  tropical: 0.9,
  temperate: 0.8,
  island: 0.7,
  desert: 0.4,
};

/** Gully spacing and relief per octave, in meters. */
const GULLY_OCTAVES = [
  { wavelength: 105, relief: 13 },
  { wavelength: 48, relief: 6.5 },
  { wavelength: 23, relief: 2.8 },
] as const;

const TAU = Math.PI * 2;

/** Cosine over one turn; the gully loop evaluates it dozens of times per vertex. */
const WAVE_STEPS = 1024;
const WAVE = Float64Array.from({ length: WAVE_STEPS }, (_, i) => Math.cos((i / WAVE_STEPS) * TAU));

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function cellJitter(seed: number, cx: number, cz: number): number {
  let h = (seed ^ Math.imul(cx, 374761393) ^ Math.imul(cz, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Box blur with clamped edges, run along rows and then columns. */
function boxBlur(source: Float32Array, res: number, radius: number): Float32Array {
  const pass = (input: Float32Array, stride: number, lineStride: number): Float32Array => {
    const out = new Float32Array(input.length);
    for (let line = 0; line < res; line++) {
      const start = line * lineStride;
      const at = (i: number) => input[start + Math.max(0, Math.min(res - 1, i)) * stride]!;
      let sum = 0;
      for (let i = -radius; i <= radius; i++) sum += at(i);
      for (let i = 0; i < res; i++) {
        out[start + i * stride] = sum / (radius * 2 + 1);
        sum += at(i + radius + 1) - at(i - radius);
      }
    }
    return out;
  };
  return pass(pass(source, 1, res), res, 1);
}

/** Raises ground that stands above its surroundings, turning domed summits into pointed crests. */
export function sharpenCrests(heights: Float32Array, spec: WorldSpec): void {
  if (spec.geography.mountainStyle === 'mesas') return;
  const res = spec.dimensions.resolution;
  const cell = spec.dimensions.sizeMeters / (res - 1);
  const start = spec.dimensions.seaLevelNormalized + 0.2;
  const amount = 0.7 + spec.geography.mountainIntensity * 0.9;
  const surroundings = boxBlur(heights, res, Math.max(1, Math.round(62 / cell)));
  for (let i = 0; i < heights.length; i++) {
    const h = heights[i]!;
    const rise = h - surroundings[i]!;
    if (rise <= 0) continue;
    // Taper near the height limit so tall summits are never cut flat
    const gain = rise * amount * smoothstep(start, start + 0.25, h);
    const headroom = 1 - h;
    heights[i] = h + (headroom * gain) / (headroom + gain + 1e-6);
  }
}

/**
 * Carves branching ridges and gullies that run down the fall line of steep ground.
 * Each octave sums wave packets oriented across the local slope; finer octaves follow the
 * slope left by coarser ones, which makes side gullies branch off the main ones.
 */
export function sculptGullies(heights: Float32Array, spec: WorldSpec): void {
  const res = spec.dimensions.resolution;
  const size = spec.dimensions.sizeMeters;
  const maxElev = spec.dimensions.maxElevationMeters;
  const cell = size / (res - 1);
  const half = size * 0.5;
  const strength =
    GULLY_STRENGTH[spec.geography.category] * (0.45 + spec.geography.mountainIntensity * 0.7);
  const seed = hashString(deriveSeed(spec.seed, 'gullies'));
  // Packet centers are fixed per lattice cell, so look them up instead of hashing per vertex
  const octaves = GULLY_OCTAVES.filter((o) => o.wavelength >= cell * 3.2).map((octave, o) => {
    const min = Math.floor(-half / octave.wavelength) - 1;
    const side = Math.floor(half / octave.wavelength) + 2 - min;
    const centerX = new Float64Array(side * side);
    const centerZ = new Float64Array(side * side);
    for (let j = 0; j < side; j++) {
      for (let i = 0; i < side; i++) {
        centerX[j * side + i] = min + i + 0.25 + cellJitter(seed + o * 101, min + i, min + j) * 0.5;
        centerZ[j * side + i] = min + j + 0.25 + cellJitter(seed + o * 101 + 53, min + i, min + j) * 0.5;
      }
    }
    return { ...octave, min, side, centerX, centerZ };
  });
  const reach = Math.max(1, Math.round(12 / cell));
  const source = heights.slice();

  for (let iz = 0; iz < res; iz++) {
    const z0 = Math.max(0, iz - reach);
    const z1 = Math.min(res - 1, iz + reach);
    const wz = iz * cell - half;
    for (let ix = 0; ix < res; ix++) {
      const x0 = Math.max(0, ix - reach);
      const x1 = Math.min(res - 1, ix + reach);
      const idx = iz * res + ix;
      let gx = ((source[iz * res + x1]! - source[iz * res + x0]!) * maxElev) / ((x1 - x0) * cell);
      let gz = ((source[z1 * res + ix]! - source[z0 * res + ix]!) * maxElev) / ((z1 - z0) * cell);
      const mask = smoothstep(0.2, 0.8, Math.sqrt(gx * gx + gz * gz)) * strength;
      if (mask <= 0.01) continue;

      const wx = ix * cell - half;
      let delta = 0;
      for (let o = 0; o < octaves.length; o++) {
        const { wavelength, relief, min, side, centerX, centerZ } = octaves[o]!;
        const len = Math.sqrt(gx * gx + gz * gz) || 1;
        const ax = -gz / len;
        const az = gx / len;
        const px = wx / wavelength;
        const pz = wz / wavelength;
        const cx = Math.floor(px);
        const cz = Math.floor(pz);
        let sum = 0;
        let slopeSum = 0;
        let weight = 0;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const c = (cz + dz - min) * side + cx + dx - min;
            const ox = px - centerX[c]!;
            const oz = pz - centerZ[c]!;
            const falloff = 1.3 - (ox * ox + oz * oz);
            if (falloff <= 0) continue;
            const w = falloff * falloff;
            // Offset keeps the index positive before masking; a quarter turn back gives the sine
            const step = ((ox * ax + oz * az + 8) * WAVE_STEPS) | 0;
            sum += WAVE[step & (WAVE_STEPS - 1)]! * w;
            slopeSum -= WAVE[(step - WAVE_STEPS / 4) & (WAVE_STEPS - 1)]! * w;
            weight += w;
          }
        }
        if (weight <= 0) continue;
        const amp = relief * mask;
        delta += (sum / weight) * amp;
        const steer = (slopeSum / weight) * amp * (TAU / wavelength);
        gx += ax * steer;
        gz += az * steer;
      }
      heights[idx] = clamp01(source[idx]! + delta / maxElev);
    }
  }
}

/**
 * Steps mesa-style terrain into hard cliff bands separated by sloping debris ledges.
 * Runs after erosion, whose talus relaxation would otherwise melt the cliffs into mounds.
 */
export function sculptMesaCliffs(heights: Float32Array, spec: WorldSpec): void {
  if (spec.geography.mountainStyle !== 'mesas') return;
  const res = spec.dimensions.resolution;
  const size = spec.dimensions.sizeMeters;
  const cell = size / (res - 1);
  const half = size * 0.5;
  const noise = createNoise2D(createPrng(deriveSeed(spec.seed, 'mesa_strata')));
  const band = Math.min(0.16, 36 / spec.dimensions.maxElevationMeters);
  const ledge = 0.58;
  const ledgeRise = 0.2;
  const floor = spec.geography.waterEnabled ? spec.dimensions.seaLevelNormalized + 0.03 : 0.16;

  for (let iz = 0; iz < res; iz++) {
    const wz = iz * cell - half;
    for (let ix = 0; ix < res; ix++) {
      const idx = iz * res + ix;
      const h = heights[idx]!;
      const mask = smoothstep(floor + 0.05, floor + 0.11, h);
      if (mask <= 0) continue;
      const wx = ix * cell - half;
      const tilt = noise(wx * 0.0013, wz * 0.0013) * 0.022;
      const hardness = 0.72 + 0.22 * noise(wx * 0.006 + 9.1, wz * 0.006 - 4.7);
      const t = (h + tilt) / band;
      const base = Math.floor(t);
      const f = t - base;
      const stepped =
        f < ledge
          ? (f / ledge) * ledgeRise
          : ledgeRise + smoothstep(ledge, 1, f) * (1 - ledgeRise);
      const target = (base + stepped) * band - tilt;
      heights[idx] = clamp01(h + (target - h) * mask * hardness);
    }
  }
}
