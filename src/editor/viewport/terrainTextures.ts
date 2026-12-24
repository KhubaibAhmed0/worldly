import * as THREE from 'three';

export const TERRAIN_LAYER = {
  GRASS: 0,
  ROCK: 1,
  DIRT: 2,
  SAND: 3,
  SCREE: 4,
  SNOW: 5,
} as const;

export const TERRAIN_LAYER_COUNT = 6;

export interface TerrainLayerData {
  /** RGBA8: R,G,B = sRGB albedo, A = baked cavity ambient occlusion [0..255] */
  albedoAO: Uint8Array;
  /** RGBA8: R,G = tangent normal XY [0..255], B = roughness [0..255], A = height [0..255] */
  normalRoughHeight: Uint8Array;
}

export interface TerrainTextureSet {
  albedoAOArray: THREE.DataArrayTexture;
  normalRoughArray: THREE.DataArrayTexture;
  size: number;
  layerCount: number;
  dispose: () => void;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function hash2iRaw(x: number, y: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) * 2.3283064365386963e-10;
}

function hash2i(ix: number, iy: number, periodX: number, periodY: number, seed: number): number {
  const x = ((ix % periodX) + periodX) % periodX;
  const y = ((iy % periodY) + periodY) % periodY;
  return hash2iRaw(x, y, seed);
}

function tileNoise(u: number, v: number, fx: number, fy: number, seed: number): number {
  const x = u * fx;
  const y = v * fy;
  const ix = x | 0;
  const iy = y | 0;
  const tx = x - ix;
  const ty = y - iy;
  const sx = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
  const sy = ty * ty * ty * (ty * (ty * 6 - 15) + 10);

  // u, v are guaranteed in [0, 1), so ix is in [0, fx - 1]
  const x0 = ix >= fx ? ix - fx : ix;
  const y0 = iy >= fy ? iy - fy : iy;
  const x1 = x0 + 1 === fx ? 0 : x0 + 1;
  const y1 = y0 + 1 === fy ? 0 : y0 + 1;

  const a = hash2iRaw(x0, y0, seed);
  const b = hash2iRaw(x1, y0, seed);
  const c = hash2iRaw(x0, y1, seed);
  const d = hash2iRaw(x1, y1, seed);
  return a + (b - a) * sx + (c + (d - c) * sx - (a + (b - a) * sx)) * sy;
}

function tileFbm(
  u: number,
  v: number,
  baseFx: number,
  baseFy: number,
  octaves: number,
  seed: number,
  persistence = 0.5,
): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let fx = baseFx;
  let fy = baseFy;
  for (let o = 0; o < octaves; o++) {
    sum += tileNoise(u, v, fx, fy, seed + o * 101) * amp;
    norm += amp;
    amp *= persistence;
    fx *= 2;
    fy *= 2;
  }
  return sum / norm;
}

function tileRidged(
  u: number,
  v: number,
  baseFx: number,
  baseFy: number,
  octaves: number,
  seed: number,
): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let fx = baseFx;
  let fy = baseFy;
  for (let o = 0; o < octaves; o++) {
    const n = tileNoise(u, v, fx, fy, seed + o * 131);
    const r = 1 - Math.abs(n * 2 - 1);
    sum += r * r * amp;
    norm += amp;
    amp *= 0.52;
    fx *= 2;
    fy *= 2;
  }
  return sum / norm;
}

interface VoronoiGrid {
  cx: number;
  cy: number;
  px: Float32Array;
  py: Float32Array;
  val: Float32Array;
  tiltX: Float32Array;
  tiltY: Float32Array;
}

function makeVoronoiGrid(cx: number, cy: number, jitter: number, seed: number): VoronoiGrid {
  const n = cx * cy;
  const px = new Float32Array(n);
  const py = new Float32Array(n);
  const val = new Float32Array(n);
  const tiltX = new Float32Array(n);
  const tiltY = new Float32Array(n);
  for (let y = 0; y < cy; y++) {
    for (let x = 0; x < cx; x++) {
      const i = y * cx + x;
      px[i] = 0.5 + (hash2i(x, y, cx, cy, seed) - 0.5) * jitter;
      py[i] = 0.5 + (hash2i(x, y, cx, cy, seed + 19) - 0.5) * jitter;
      val[i] = hash2i(x, y, cx, cy, seed + 47);
      const ang = hash2i(x, y, cx, cy, seed + 83) * Math.PI * 2;
      tiltX[i] = Math.cos(ang);
      tiltY[i] = Math.sin(ang);
    }
  }
  return { cx, cy, px, py, val, tiltX, tiltY };
}

function sampleVoronoi(
  grid: VoronoiGrid,
  u: number,
  v: number,
  out: { d1: number; edge: number; val: number; facet: number },
): void {
  const gx = u * grid.cx;
  const gy = v * grid.cy;
  const ix = gx | 0;
  const iy = gy | 0;
  const fx = gx - ix;
  const fy = gy - iy;
  const gcx = grid.cx;
  const gcy = grid.cy;
  const pxArr = grid.px;
  const pyArr = grid.py;

  let d1 = 9;
  let d2 = 9;
  let bestIdx = 0;
  let bestDx = 0;
  let bestDy = 0;

  for (let oy = -1; oy <= 1; oy++) {
    let cy = iy + oy;
    if (cy < 0) cy += gcy;
    else if (cy >= gcy) cy -= gcy;
    const row = cy * gcx;
    for (let ox = -1; ox <= 1; ox++) {
      let cx = ix + ox;
      if (cx < 0) cx += gcx;
      else if (cx >= gcx) cx -= gcx;
      const idx = row + cx;
      const dx = ox + pxArr[idx]! - fx;
      const dy = oy + pyArr[idx]! - fy;
      const distSq = dx * dx + dy * dy;
      if (distSq < d1) {
        d2 = d1;
        d1 = distSq;
        bestIdx = idx;
        bestDx = dx;
        bestDy = dy;
      } else if (distSq < d2) {
        d2 = distSq;
      }
    }
  }

  const sd1 = Math.sqrt(d1);
  const sd2 = Math.sqrt(d2);
  out.d1 = sd1;
  out.edge = sd2 - sd1;
  out.val = grid.val[bestIdx]!;
  out.facet = bestDx * grid.tiltX[bestIdx]! + bestDy * grid.tiltY[bestIdx]!;
}

function packLayerOutputs(
  size: number,
  rBuf: Float32Array,
  gBuf: Float32Array,
  bBuf: Float32Array,
  roughBuf: Float32Array,
  heightBuf: Float32Array,
  normalStrength: number,
  aoStrength: number,
): TerrainLayerData {
  const count = size * size;
  const albedoAO = new Uint8Array(count * 4);
  const normalRoughHeight = new Uint8Array(count * 4);
  const mask = size - 1;
  const isPow2 = (size & mask) === 0;
  const wrap = isPow2
    ? (c: number) => c & mask
    : (c: number) => ((c % size) + size) % size;

  const hAt = (x: number, y: number) => heightBuf[wrap(y) * size + wrap(x)]!;

  for (let y = 0; y < size; y++) {
    const ym = wrap(y - 1);
    const yp = wrap(y + 1);
    const ym2 = wrap(y - 3);
    const yp2 = wrap(y + 3);
    const ym6 = wrap(y - 7);
    const yp6 = wrap(y + 7);
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const xm = wrap(x - 1);
      const xp = wrap(x + 1);
      const idx = row + x;
      const h = heightBuf[idx]!;

      // Seamless Sobel gradient for crisp tangent-space normal
      const gx =
        heightBuf[ym * size + xp]! +
        2 * heightBuf[row + xp]! +
        heightBuf[yp * size + xp]! -
        (heightBuf[ym * size + xm]! + 2 * heightBuf[row + xm]! + heightBuf[yp * size + xm]!);
      const gy =
        heightBuf[yp * size + xm]! +
        2 * heightBuf[yp * size + x]! +
        heightBuf[yp * size + xp]! -
        (heightBuf[ym * size + xm]! + 2 * heightBuf[ym * size + x]! + heightBuf[ym * size + xp]!);

      const nx = -gx * normalStrength;
      const ny = -gy * normalStrength;
      const invLen = 1 / Math.hypot(nx, ny, 1);

      // Multi-ring cavity AO so crevices, cracks and grass roots darken naturally
      const xm2 = wrap(x - 3);
      const xp2 = wrap(x + 3);
      const xm6 = wrap(x - 7);
      const xp6 = wrap(x + 7);
      const localAvg =
        (hAt(xm2, y) +
          hAt(xp2, y) +
          hAt(x, ym2) +
          hAt(x, yp2) +
          hAt(xm6, ym6) +
          hAt(xp6, ym6) +
          hAt(xm6, yp6) +
          hAt(xp6, yp6)) *
        0.125;
      const cavity = clamp01(1 - Math.max(0, localAvg - h) * aoStrength);
      const ao = clamp01(0.42 + 0.58 * cavity * (0.65 + 0.35 * h));

      const p = idx * 4;
      albedoAO[p] = Math.round(clamp01(rBuf[idx]!) * 255);
      albedoAO[p + 1] = Math.round(clamp01(gBuf[idx]!) * 255);
      albedoAO[p + 2] = Math.round(clamp01(bBuf[idx]!) * 255);
      albedoAO[p + 3] = Math.round(ao * 255);

      normalRoughHeight[p] = Math.round(clamp01(nx * invLen * 0.5 + 0.5) * 255);
      normalRoughHeight[p + 1] = Math.round(clamp01(ny * invLen * 0.5 + 0.5) * 255);
      normalRoughHeight[p + 2] = Math.round(clamp01(roughBuf[idx]!) * 255);
      normalRoughHeight[p + 3] = Math.round(clamp01(h) * 255);
    }
  }

  return { albedoAO, normalRoughHeight };
}

function generateGrassLayer(size: number): TerrainLayerData {
  const count = size * size;
  const rBuf = new Float32Array(count);
  const gBuf = new Float32Array(count);
  const bBuf = new Float32Array(count);
  const roughBuf = new Float32Array(count);
  const heightBuf = new Float32Array(count);

  // Pass 1: Organic soil/moss turf bed with irregular bare-soil micro-patches
  for (let y = 0; y < size; y++) {
    const v = y / size;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = row + x;
      const patch = tileFbm(u, v, 4, 4, 3, 101, 0.55);
      const clump = tileFbm(u, v, 12, 12, 3, 211, 0.52);
      const grit = tileFbm(u, v, 36, 36, 2, 307, 0.55);

      // Irregular exposed soil pockets (~15% area) break up uniform green paint
      const soilPocket = smoothstep(0.61, 0.76, patch * 0.62 + clump * 0.38);
      const baseR = lerp(0.20 + patch * 0.10, 0.40 + grit * 0.08, soilPocket);
      const baseG = lerp(0.30 + patch * 0.14 - (1 - clump) * 0.06, 0.31 + grit * 0.06, soilPocket);
      const baseB = lerp(0.13 + clump * 0.05, 0.21 + grit * 0.04, soilPocket);

      rBuf[idx] = baseR * (0.82 + grit * 0.30);
      gBuf[idx] = baseG * (0.82 + grit * 0.30);
      bBuf[idx] = baseB * (0.82 + grit * 0.30);
      heightBuf[idx] = lerp(0.18 + clump * 0.18 + grit * 0.08, 0.12 + grit * 0.10, soilPocket);
      roughBuf[idx] = lerp(0.90, 0.96, soilPocket);
    }
  }

  // Pass 2: Stamp thousands of toroidally-wrapped tapered curved grass blades & tufts
  const tuftCount = Math.round((size * size) / 18);
  let rng = 0x9e3779b9;
  const nextRand = () => {
    rng = (Math.imul(rng ^ (rng >>> 15), 2246822519) + 3266489917) | 0;
    return (rng >>> 0) / 4294967296;
  };

  const scale = size / 512;
  const wrapCoord = (c: number) => ((c % size) + size) % size;

  for (let t = 0; t < tuftCount; t++) {
    const cx = nextRand() * size;
    const cy = nextRand() * size;
    const u0 = cx / size;
    const v0 = cy / size;
    const pocket = tileNoise(u0, v0, 4, 4, 101) * 0.62 + tileNoise(u0, v0, 12, 12, 211) * 0.38;
    if (pocket > 0.69 && nextRand() < 0.80) continue;

    const windAng = tileNoise(u0, v0, 3, 3, 555) * Math.PI * 2;
    const dryBias = nextRand() < 0.20 ? 1 : 0; // Subtle dry golden straw wisps
    const toneShift = (nextRand() - 0.5) * 0.18;
    const bladesInTuft = 3 + Math.floor(nextRand() * 4);

    for (let b = 0; b < bladesInTuft; b++) {
      const ang = windAng + (nextRand() - 0.5) * 2.4;
      const curve = (nextRand() - 0.5) * 0.95;
      const len = (6.0 + nextRand() * 13.0) * scale;
      const steps = Math.max(4, Math.ceil(len * 1.25));
      const rootX = cx + (nextRand() - 0.5) * 4.2 * scale;
      const rootY = cy + (nextRand() - 0.5) * 4.2 * scale;
      const baseH = 0.24 + nextRand() * 0.14;
      const tipH = 0.72 + nextRand() * 0.27;

      const tipR = dryBias ? 0.62 + toneShift : 0.38 + toneShift * 0.95;
      const tipG = dryBias ? 0.55 + toneShift * 0.6 : 0.59 + toneShift;
      const tipB = dryBias ? 0.27 + toneShift * 0.4 : 0.20 + toneShift * 0.5;
      const rootR = tipR * 0.44;
      const rootG = tipG * 0.48;
      const rootB = tipB * 0.52;

      for (let s = 0; s <= steps; s++) {
        const frac = s / steps;
        const a = ang + curve * frac;
        const dist = frac * len;
        const px = rootX + Math.cos(a) * dist;
        const py = rootY + Math.sin(a) * dist;
        const h = lerp(baseH, tipH, Math.pow(frac, 0.68));
        const halfW = (1.18 - frac * 0.78) * scale;

        const rCol = lerp(rootR, tipR, frac);
        const gCol = lerp(rootG, tipG, frac);
        const bCol = lerp(rootB, tipB, frac);
        const rough = lerp(0.93, 0.74, frac);

        const ix = Math.round(px);
        const iy = Math.round(py);
        const rad = halfW > 0.85 ? 1 : 0;

        for (let oy = -rad; oy <= rad; oy++) {
          const wy = wrapCoord(iy + oy);
          const row = wy * size;
          for (let ox = -rad; ox <= rad; ox++) {
            const wx = wrapCoord(ix + ox);
            const idx = row + wx;
            const falloff = ox === 0 && oy === 0 ? 1.0 : 0.62;
            const sampleH = h * (0.85 + 0.15 * falloff);
            if (sampleH >= heightBuf[idx]! - 0.06) {
              const blend = sampleH > heightBuf[idx]! ? 0.86 * falloff : 0.36 * falloff;
              rBuf[idx] = lerp(rBuf[idx]!, rCol, blend);
              gBuf[idx] = lerp(gBuf[idx]!, gCol, blend);
              bBuf[idx] = lerp(bBuf[idx]!, bCol, blend);
              roughBuf[idx] = lerp(roughBuf[idx]!, rough, blend);
              if (sampleH > heightBuf[idx]!) heightBuf[idx] = sampleH;
            }
          }
        }
      }
    }
  }

  return packLayerOutputs(size, rBuf, gBuf, bBuf, roughBuf, heightBuf, 3.8, 2.5);
}

function generateRockLayer(size: number): TerrainLayerData {
  const count = size * size;
  const rBuf = new Float32Array(count);
  const gBuf = new Float32Array(count);
  const bBuf = new Float32Array(count);
  const roughBuf = new Float32Array(count);
  const heightBuf = new Float32Array(count);

  // Sparse heavily-warped fracture plates (natural craggy granite/cliff faces, never masonry/cobbles!)
  const macroCrags = makeVoronoiGrid(4, 3, 0.92, 401);
  const medJoints = makeVoronoiGrid(9, 7, 0.94, 509);
  const v1 = { d1: 0, edge: 0, val: 0, facet: 0 };
  const v2 = { d1: 0, edge: 0, val: 0, facet: 0 };

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = row + x;

      // Strong multi-scale domain warp turns straight cell borders into organic jagged rock fissures
      const warpU =
        (tileFbm(u, v, 3, 3, 3, 701, 0.56) - 0.5) * 0.24 +
        (tileNoise(u, v, 12, 12, 719) - 0.5) * 0.055;
      const warpV =
        (tileFbm(u, v, 3, 3, 3, 733, 0.56) - 0.5) * 0.22 +
        (tileNoise(u, v, 12, 12, 751) - 0.5) * 0.055;
      const wu = (((u + warpU) % 1) + 1) % 1;
      const wv = (((v + warpV) % 1) + 1) % 1;

      sampleVoronoi(macroCrags, wu, wv, v1);
      sampleVoronoi(medJoints, (((u + warpU * 0.85) % 1) + 1) % 1, (((v + warpV * 0.85) % 1) + 1) % 1, v2);

      // Natural irregular geological bedding (organic warped multi-frequency layers, NOT regular brick lines!)
      const bedWarp = tileFbm(u, v, 3, 3, 3, 811, 0.55) * 0.34;
      const bedV = (((v + bedWarp) % 1) + 1) % 1;
      const strataBroad = tileFbm(u, bedV, 2, 5, 3, 829, 0.52);
      const strataFine = tileFbm(u, bedV, 3, 14, 2, 853, 0.5);
      const strataLedge = smoothstep(0.32, 0.68, strataBroad * 0.65 + strataFine * 0.35);

      // Irregular selective crevices (only deeper fractures appear, never uniform grid grout)
      const fissureZone = tileFbm(u, v, 4, 4, 2, 881, 0.5);
      const primaryCrevice = smoothstep(0.012, 0.085, v1.edge);
      const secondaryCrevice = lerp(1.0, smoothstep(0.01, 0.065, v2.edge), smoothstep(0.35, 0.72, fissureZone));
      const crackMask = primaryCrevice * (0.62 + 0.38 * secondaryCrevice);

      // Sharp ridged cliff planes + weathered rough micro-pitting
      const ridgedA = tileRidged(wu, wv, 6, 5, 3, 907);
      const ridgedB = tileRidged(u, v, 16, 16, 2, 929);
      const microGrain = tileFbm(u, v, 40, 40, 2, 947, 0.55);

      // Angular natural rock planes dominated by ridged crags & bedding ledges
      const cragPlane = 0.5 + (v1.val - 0.5) * 0.26 + v1.facet * 0.28 + v2.facet * 0.14;
      const rawH =
        ridgedA * 0.36 +
        cragPlane * 0.24 +
        strataLedge * 0.19 +
        ridgedB * 0.13 +
        microGrain * 0.08;
      const shapedH = 0.5 + (rawH - 0.5) * 1.32;
      const h = clamp01(shapedH * (0.42 + 0.58 * crackMask));
      heightBuf[idx] = h;

      // Natural mineral variation: subtle warm iron oxidation, cool slate facets, pale weathered edges
      const warmMineral = smoothstep(0.42, 0.84, strataBroad * 0.55 + v1.val * 0.45);
      const paleEdge = smoothstep(0.66, 0.92, ridgedA * 0.6 + ridgedB * 0.4);
      const baseTone = 0.38 + h * 0.40 + (strataFine - 0.5) * 0.11;
      const creviceShade = 0.58 + 0.42 * crackMask;

      rBuf[idx] = (baseTone + warmMineral * 0.065 + paleEdge * 0.075) * creviceShade;
      gBuf[idx] = (baseTone + warmMineral * 0.028 + paleEdge * 0.070) * creviceShade;
      bBuf[idx] = (baseTone - warmMineral * 0.022 + paleEdge * 0.060) * creviceShade;

      roughBuf[idx] = clamp01(0.93 - crackMask * 0.12 + (microGrain - 0.5) * 0.12 - paleEdge * 0.05);
    }
  }

  return packLayerOutputs(size, rBuf, gBuf, bBuf, roughBuf, heightBuf, 4.1, 2.3);
}

function generateDirtLayer(size: number): TerrainLayerData {
  const count = size * size;
  const rBuf = new Float32Array(count);
  const gBuf = new Float32Array(count);
  const bBuf = new Float32Array(count);
  const roughBuf = new Float32Array(count);
  const heightBuf = new Float32Array(count);

  const clods = makeVoronoiGrid(18, 18, 0.9, 1103);
  const pebbles = makeVoronoiGrid(34, 34, 0.92, 1217);
  const vc = { d1: 0, edge: 0, val: 0, facet: 0 };
  const vp = { d1: 0, edge: 0, val: 0, facet: 0 };

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = row + x;

      const broad = tileFbm(u, v, 4, 4, 3, 1301, 0.55);
      const med = tileFbm(u, v, 12, 12, 3, 1361, 0.52);
      const fine = tileFbm(u, v, 44, 44, 3, 1423, 0.55);
      sampleVoronoi(clods, u, v, vc);
      sampleVoronoi(pebbles, u, v, vp);

      const clodH = smoothstep(0.02, 0.25, vc.edge) * (0.45 + 0.55 * vc.val);
      // Sparse embedded small stones (~8% of cells)
      const isPebble = vp.val > 0.84 ? smoothstep(0.32, 0.10, vp.d1) : 0;

      const h = clamp01(broad * 0.28 + med * 0.24 + clodH * 0.24 + fine * 0.16 + isPebble * 0.24);
      heightBuf[idx] = h;

      // Rich granular loam: warm clay crests, dark damp humus pockets, grey-tan pebbles
      const humus = smoothstep(0.35, 0.72, 1 - broad * 0.65 - med * 0.35);
      const soilR = lerp(0.50, 0.33, humus) + (fine - 0.5) * 0.12;
      const soilG = lerp(0.41, 0.26, humus) + (fine - 0.5) * 0.10;
      const soilB = lerp(0.31, 0.19, humus) + (fine - 0.5) * 0.08;

      const pebTone = 0.54 + (vp.val - 0.84) * 1.1;
      rBuf[idx] = lerp(soilR, pebTone * 1.03, isPebble * 0.85);
      gBuf[idx] = lerp(soilG, pebTone * 0.99, isPebble * 0.85);
      bBuf[idx] = lerp(soilB, pebTone * 0.94, isPebble * 0.85);
      roughBuf[idx] = clamp01(lerp(0.92 + (1 - fine) * 0.06, 0.78, isPebble));
    }
  }

  return packLayerOutputs(size, rBuf, gBuf, bBuf, roughBuf, heightBuf, 2.9, 2.0);
}

function generateSandLayer(size: number): TerrainLayerData {
  const count = size * size;
  const rBuf = new Float32Array(count);
  const gBuf = new Float32Array(count);
  const bBuf = new Float32Array(count);
  const roughBuf = new Float32Array(count);
  const heightBuf = new Float32Array(count);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = row + x;

      const driftWarp = tileFbm(u, v, 3, 3, 3, 1511, 0.55) * 0.52;
      // Gentle curved wind-sculpted sand ripples
      const phase1 = (u * 9 + v * 3 + driftWarp * 3.8) * Math.PI * 2;
      const ripple1 = 0.5 + 0.5 * Math.sin(phase1 + 0.38 * Math.sin(phase1));
      const phase2 = (u * 4 - v * 2 + driftWarp * 2.2) * Math.PI * 2;
      const ripple2 = 0.5 + 0.5 * Math.sin(phase2);

      const broad = tileFbm(u, v, 4, 4, 2, 1583, 0.5);
      const grain = tileFbm(u, v, 64, 64, 2, 1621, 0.6);
      const sparkle = hash2i(x, y, size, size, 1699);

      const h = clamp01(ripple1 * 0.36 + ripple2 * 0.16 + broad * 0.28 + grain * 0.20);
      heightBuf[idx] = h;

      // Subtle warm golden crests vs slightly deeper ochre troughs + mineral specks
      const speck = sparkle > 0.94 ? 0.08 : sparkle < 0.07 ? -0.10 : 0;
      const crest = ripple1 * 0.55 + broad * 0.45;
      rBuf[idx] = 0.74 + crest * 0.13 + (grain - 0.5) * 0.06 + speck;
      gBuf[idx] = 0.65 + crest * 0.12 + (grain - 0.5) * 0.06 + speck * 0.9;
      bBuf[idx] = 0.49 + crest * 0.10 + (grain - 0.5) * 0.05 + speck * 0.8;
      roughBuf[idx] = clamp01(0.84 - (sparkle > 0.92 ? 0.20 : 0) - crest * 0.06);
    }
  }

  return packLayerOutputs(size, rBuf, gBuf, bBuf, roughBuf, heightBuf, 2.2, 1.4);
}

function generateScreeLayer(size: number): TerrainLayerData {
  const count = size * size;
  const rBuf = new Float32Array(count);
  const gBuf = new Float32Array(count);
  const bBuf = new Float32Array(count);
  const roughBuf = new Float32Array(count);
  const heightBuf = new Float32Array(count);

  // Fine-to-medium angular loose rock chips & scree gravel (small realistic scale, never giant hexagons!)
  const stonesM = makeVoronoiGrid(18, 18, 0.94, 1801);
  const stonesS = makeVoronoiGrid(34, 34, 0.94, 1907);
  const stonesXS = makeVoronoiGrid(56, 56, 0.92, 2011);
  const vM = { d1: 0, edge: 0, val: 0, facet: 0 };
  const vS = { d1: 0, edge: 0, val: 0, facet: 0 };
  const vXS = { d1: 0, edge: 0, val: 0, facet: 0 };

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = row + x;

      const grit = tileFbm(u, v, 36, 36, 2, 2111, 0.55);
      const dust = tileFbm(u, v, 6, 6, 3, 2153, 0.5);
      // Domain warp breaks geometric Voronoi edges into jagged broken talus stones
      const wu = (((u + (grit - 0.5) * 0.032) % 1) + 1) % 1;
      const wv = (((v + (dust - 0.5) * 0.032) % 1) + 1) % 1;

      sampleVoronoi(stonesM, wu, wv, vM);
      sampleVoronoi(stonesS, wu, wv, vS);
      sampleVoronoi(stonesXS, u, v, vXS);

      const hM = (vM.val > 0.48 ? smoothstep(0.03, 0.20, vM.edge) : 0) * (0.48 + vM.val * 0.26 + vM.facet * 0.14);
      const hS = (vS.val > 0.25 ? smoothstep(0.025, 0.18, vS.edge) : 0) * (0.38 + vS.val * 0.26 + vS.facet * 0.12);
      const hXS = smoothstep(0.02, 0.16, vXS.edge) * (0.28 + vXS.val * 0.22 + vXS.facet * 0.09);
      const hDust = 0.22 + dust * 0.14 + grit * 0.12;

      let h = hDust;
      let stoneTone = 0.45 + dust * 0.09;
      let warm = 0.02;
      let isStone = 0;

      if (hXS > h) {
        h = hXS;
        stoneTone = 0.40 + vXS.val * 0.24;
        warm = (vXS.val - 0.5) * 0.05;
        isStone = 0.68;
      }
      if (hS > h) {
        h = hS;
        stoneTone = 0.39 + vS.val * 0.27;
        warm = (vS.val - 0.5) * 0.07;
        isStone = 0.85;
      }
      if (hM > h) {
        h = hM;
        stoneTone = 0.40 + vM.val * 0.28;
        warm = (vM.val - 0.5) * 0.08;
        isStone = 1.0;
      }

      const finalH = clamp01(h + (grit - 0.5) * 0.09);
      heightBuf[idx] = finalH;

      const creviceShade = 0.68 + 0.32 * smoothstep(0.16, 0.48, finalH);
      const tone = (stoneTone + (grit - 0.5) * 0.09) * creviceShade;
      rBuf[idx] = tone + warm;
      gBuf[idx] = tone + warm * 0.45;
      bBuf[idx] = tone - warm * 0.35;
      roughBuf[idx] = clamp01(lerp(0.95, 0.84, isStone) + (grit - 0.5) * 0.08);
    }
  }

  return packLayerOutputs(size, rBuf, gBuf, bBuf, roughBuf, heightBuf, 3.6, 2.1);
}

function generateSnowLayer(size: number): TerrainLayerData {
  const count = size * size;
  const rBuf = new Float32Array(count);
  const gBuf = new Float32Array(count);
  const bBuf = new Float32Array(count);
  const roughBuf = new Float32Array(count);
  const heightBuf = new Float32Array(count);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = row + x;

      const warp = tileFbm(u, v, 3, 3, 2, 2309, 0.5) * 0.25;
      // Soft wind-carved snow sastrugi pillows + gentle powdery undulations
      const drift = tileFbm((u + warp) % 1, v, 4, 8, 3, 2371, 0.5);
      const powder = tileFbm(u, v, 14, 14, 3, 2437, 0.52);
      const frost = tileFbm(u, v, 48, 48, 2, 2503, 0.55);
      const glint = hash2i(x, y, size, size, 2579);

      const h = clamp01(drift * 0.54 + powder * 0.32 + frost * 0.14);
      heightBuf[idx] = h;

      // Soft clean snow: cool pale sky-tint in hollows, luminous crisp crests
      const crest = smoothstep(0.28, 0.78, h);
      rBuf[idx] = lerp(0.84, 0.97, crest) + (frost - 0.5) * 0.025;
      gBuf[idx] = lerp(0.89, 0.98, crest) + (frost - 0.5) * 0.022;
      bBuf[idx] = lerp(0.95, 1.00, crest) + (frost - 0.5) * 0.015;
      // Wind-crusted crests & micro-crystals have crisper specular glint than soft powder troughs
      roughBuf[idx] = clamp01(lerp(0.68, 0.44, crest) - (glint > 0.93 ? 0.16 : 0));
    }
  }

  return packLayerOutputs(size, rBuf, gBuf, bBuf, roughBuf, heightBuf, 1.6, 1.1);
}

/**
 * Pure deterministic procedural generator for all 6 seamless terrain PBR layers.
 * Exposed for unit testing and offline inspection without requiring a WebGL context.
 */
export function buildTerrainTextureBuffers(size = 512): {
  albedoAO: Uint8Array;
  normalRoughHeight: Uint8Array;
  layers: TerrainLayerData[];
} {
  const layers: TerrainLayerData[] = [
    generateGrassLayer(size),
    generateRockLayer(size),
    generateDirtLayer(size),
    generateSandLayer(size),
    generateScreeLayer(size),
    generateSnowLayer(size),
  ];

  const layerBytes = size * size * 4;
  const albedoAO = new Uint8Array(layerBytes * TERRAIN_LAYER_COUNT);
  const normalRoughHeight = new Uint8Array(layerBytes * TERRAIN_LAYER_COUNT);

  for (let i = 0; i < TERRAIN_LAYER_COUNT; i++) {
    albedoAO.set(layers[i]!.albedoAO, i * layerBytes);
    normalRoughHeight.set(layers[i]!.normalRoughHeight, i * layerBytes);
  }

  return { albedoAO, normalRoughHeight, layers };
}

/**
 * Creates a pair of hardware-mipmapped WebGL2 DataArrayTextures (RGBA8) covering
 * Grass, Rock, Dirt, Sand, Scree, and Snow (~16.7 MB VRAM total at 512x512).
 */
export function createTerrainTextureSet(size = 512, maxAnisotropy = 8): TerrainTextureSet {
  const { albedoAO, normalRoughHeight } = buildTerrainTextureBuffers(size);

  const configureArrayTex = (data: Uint8Array): THREE.DataArrayTexture => {
    const tex = new THREE.DataArrayTexture(data, size, size, TERRAIN_LAYER_COUNT);
    tex.format = THREE.RGBAFormat;
    tex.type = THREE.UnsignedByteType;
    // Keep RGBA8 linear-upload so WebGL2 generateMipmap works without SRGB8_ALPHA8 warnings;
    // sRGB -> linear conversion for albedo is performed accurately in the fragment shader.
    tex.colorSpace = THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = Math.max(1, Math.min(8, maxAnisotropy));
    tex.needsUpdate = true;
    return tex;
  };

  const albedoAOArray = configureArrayTex(albedoAO);
  const normalRoughArray = configureArrayTex(normalRoughHeight);

  return {
    albedoAOArray,
    normalRoughArray,
    size,
    layerCount: TERRAIN_LAYER_COUNT,
    dispose: () => {
      albedoAOArray.dispose();
      normalRoughArray.dispose();
    },
  };
}
