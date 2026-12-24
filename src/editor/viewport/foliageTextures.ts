import * as THREE from 'three';

/** Cells of the 2×2 foliage atlas. `solid` is fully opaque, for trunks and other unmasked parts. */
export const FOLIAGE_CELL = { leaves: 0, needles: 1, frond: 2, solid: 3 } as const;
export type FoliageCell = (typeof FOLIAGE_CELL)[keyof typeof FOLIAGE_CELL];

/** Alpha test shared by every foliage material; mip levels keep their coverage at this value. */
export const FOLIAGE_ALPHA_TEST = 0.45;

const CELL_SIZE = 256;
const ATLAS_COLUMNS = 2;

export interface MaskLevel {
  data: Uint8Array;
  width: number;
  height: number;
}

interface Leaf {
  /** Position of the stem end and leaf size, in cell units (0..1). */
  x: number;
  y: number;
  angle: number;
  length: number;
  width: number;
  shade: number;
  /** Blades are widest at the base; leaves are widest in the middle. */
  blade?: boolean;
}

function rand(seed: number): number {
  const s = Math.sin(seed * 91.7 + 47.3) * 43758.5453;
  return s - Math.floor(s);
}

function drawLeaf(cell: Uint8Array, leaf: Leaf): void {
  const size = CELL_SIZE;
  const dx = Math.cos(leaf.angle);
  const dy = Math.sin(leaf.angle);
  const x1 = leaf.x + dx * leaf.length;
  const y1 = leaf.y + dy * leaf.length;
  const pad = leaf.width + 1 / size;
  // A two-pixel empty border keeps neighboring atlas cells from bleeding in
  const from = (v: number) => Math.max(2, Math.floor((v - pad) * size));
  const to = (v: number) => Math.min(size - 3, Math.ceil((v + pad) * size));
  for (let py = from(Math.min(leaf.y, y1)); py <= to(Math.max(leaf.y, y1)); py++) {
    for (let px = from(Math.min(leaf.x, x1)); px <= to(Math.max(leaf.x, x1)); px++) {
      const rx = (px + 0.5) / size - leaf.x;
      const ry = (py + 0.5) / size - leaf.y;
      const t = (rx * dx + ry * dy) / leaf.length;
      if (t <= 0 || t >= 1) continue;
      const across = Math.abs(rx * -dy + ry * dx);
      const half = leaf.width * 0.5 * (leaf.blade ? 1 - t * t : Math.sin(Math.PI * t ** 0.8));
      const coverage = Math.min(1, Math.max(0, 0.5 + (half - across) * size));
      if (coverage <= 0) continue;
      const midrib = 1 - Math.min(1, across / Math.max(half, 1e-4));
      const shade = Math.min(1, leaf.shade * (0.8 + 0.12 * t + 0.16 * midrib * midrib));
      const i = (py * size + px) * 4;
      for (let k = 0; k < 3; k++) {
        cell[i + k] = Math.round(cell[i + k]! * (1 - coverage) + shade * 255 * coverage);
      }
      cell[i + 3] = Math.max(cell[i + 3]!, Math.round(coverage * 255));
    }
  }
}

function paintCell(leaves: readonly Leaf[]): Uint8Array {
  const cell = new Uint8Array(CELL_SIZE * CELL_SIZE * 4);
  // Transparent texels share the average leaf shade so edges never pick up a dark fringe
  for (let i = 0; i < cell.length; i += 4) cell.fill(190, i, i + 3);
  leaves.forEach((leaf) => drawLeaf(cell, leaf));
  return cell;
}

/** A spray of broad leaves radiating from the middle; darker leaves lie underneath. */
function leafSpray(): Leaf[] {
  return Array.from({ length: 62 }, (_, i) => {
    const layer = i / 62;
    const around = rand(i) * Math.PI * 2;
    const distance = Math.sqrt(rand(i + 100)) * 0.33 * (1.1 - layer * 0.35);
    return {
      x: 0.5 + Math.cos(around) * distance,
      y: 0.5 + Math.sin(around) * distance,
      angle: around + (rand(i + 200) - 0.5) * 1.7,
      length: 0.13 + rand(i + 300) * 0.05,
      width: 0.062 + rand(i + 400) * 0.02,
      shade: 0.62 + layer * 0.36 + (rand(i + 500) - 0.5) * 0.14,
    };
  });
}

/** Twigs of needles along a central branch that grows from v = 0 to v = 1. */
function needleBranch(): Leaf[] {
  const leaves: Leaf[] = [];
  for (let i = 0; i < 15; i++) {
    const t = i / 15;
    for (const side of [-1, 1]) {
      const reach = 0.42 * (1 - t) ** 0.7 + 0.08;
      const angle = Math.PI / 2 - side * (0.95 - t * 0.35 + (rand(i * 2 + side) - 0.5) * 0.2);
      const y = 0.03 + t * 0.8;
      for (let n = 0; n < 9; n++) {
        const along = (n / 9) * reach;
        for (const needleSide of [-1, 1]) {
          leaves.push({
            x: 0.5 + Math.cos(angle) * along,
            y: y + Math.sin(angle) * along,
            angle: angle + needleSide * 0.55,
            length: 0.075,
            width: 0.02,
            shade: 0.66 + (n / 9) * 0.3 + rand(i * 31 + n) * 0.1,
          });
        }
      }
    }
  }
  leaves.push({ x: 0.5, y: 0.01, angle: Math.PI / 2, length: 0.97, width: 0.04, shade: 0.8, blade: true });
  return leaves;
}

/** Narrow leaflets on both sides of a midrib, for palms and ferns. */
function pinnateFrond(): Leaf[] {
  const leaves: Leaf[] = [];
  for (let i = 0; i < 24; i++) {
    const t = i / 24;
    for (const side of [-1, 1]) {
      leaves.push({
        x: 0.5,
        y: 0.03 + t * 0.86,
        angle: Math.PI / 2 - side * (1.12 - t * 0.6),
        length: 0.49 * Math.sin(Math.PI * (0.2 + t * 0.72)) ** 0.7,
        width: 0.043,
        shade: 0.74 + rand(i * 3 + side) * 0.26,
      });
    }
  }
  leaves.push({ x: 0.5, y: 0.01, angle: Math.PI / 2, length: 0.98, width: 0.035, shade: 1, blade: true });
  return leaves;
}

/** Overlapping grass blades that lean outward from the base of the card. */
function grassBlades(): Leaf[] {
  return Array.from({ length: 26 }, (_, i) => {
    const x = 0.2 + rand(i + 700) * 0.6;
    const lean = (x - 0.5) * 0.75 + (rand(i + 800) - 0.5) * 0.4;
    return {
      x,
      y: 0.005,
      angle: Math.PI / 2 - lean,
      length: 0.5 + rand(i + 900) * 0.45,
      width: 0.03 + rand(i + 950) * 0.018,
      shade: 0.66 + (i / 26) * 0.34,
      blade: true,
    };
  });
}

function coverage(cell: Uint8Array, scale: number): number {
  let covered = 0;
  for (let i = 3; i < cell.length; i += 4) {
    if (cell[i]! * scale >= FOLIAGE_ALPHA_TEST * 255) covered++;
  }
  return covered / (cell.length / 4);
}

/**
 * Halves a cell repeatedly. Plain averaging makes masked leaves vanish with distance, so each
 * level's alpha is rescaled until as much of it passes the alpha test as in the original.
 */
function buildCellMips(cell: Uint8Array): Uint8Array[] {
  const target = coverage(cell, 1);
  const levels = [cell];
  let raw = cell;
  for (let size = CELL_SIZE / 2; size >= 1; size /= 2) {
    const next = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const a = (y * 2 * size * 2 + x * 2) * 4;
        const b = a + size * 2 * 4;
        for (let k = 0; k < 4; k++) {
          next[(y * size + x) * 4 + k] = Math.round((raw[a + k]! + raw[a + 4 + k]! + raw[b + k]! + raw[b + 4 + k]!) / 4);
        }
      }
    }
    raw = next;
    let low = 0;
    let high = 8;
    for (let i = 0; i < 12; i++) {
      const mid = (low + high) / 2;
      if (coverage(next, mid) < target) low = mid;
      else high = mid;
    }
    const scaled = next.slice();
    for (let i = 3; i < scaled.length; i += 4) scaled[i] = Math.min(255, Math.round(scaled[i]! * high));
    levels.push(scaled);
  }
  return levels;
}

function assembleLevels(cells: readonly Uint8Array[], columns: number): MaskLevel[] {
  const chains = cells.map(buildCellMips);
  const rows = cells.length / columns;
  const levels = chains[0]!.map((_, level) => {
    const size = CELL_SIZE >> level;
    const width = size * columns;
    const data = new Uint8Array(width * size * rows * 4);
    chains.forEach((chain, c) => {
      const originX = (c % columns) * size;
      const originY = Math.floor(c / columns) * size;
      for (let y = 0; y < size; y++) {
        data.set(chain[level]!.subarray(y * size * 4, (y + 1) * size * 4), ((originY + y) * width + originX) * 4);
      }
    });
    return { data, width, height: size * rows };
  });
  const last = levels.at(-1)!;
  if (last.width > 1) {
    const texel = new Uint8Array(4);
    for (let k = 0; k < 4; k++) {
      let sum = 0;
      for (let i = k; i < last.data.length; i += 4) sum += last.data[i]!;
      texel[k] = Math.round((sum * 4) / last.data.length);
    }
    levels.push({ data: texel, width: 1, height: 1 });
  }
  return levels;
}

export function buildFoliageAtlasLevels(): MaskLevel[] {
  const solid = new Uint8Array(CELL_SIZE * CELL_SIZE * 4).fill(255);
  return assembleLevels(
    [paintCell(leafSpray()), paintCell(needleBranch()), paintCell(pinnateFrond()), solid],
    ATLAS_COLUMNS,
  );
}

export function buildGrassMaskLevels(): MaskLevel[] {
  return assembleLevels([paintCell(grassBlades())], 1);
}

/** Maps cell-local coordinates (0..1) to atlas UVs. */
export function atlasUv(cell: FoliageCell, u: number, v: number): [number, number] {
  if (cell === FOLIAGE_CELL.solid) return [0.75, 0.75];
  return [((cell % ATLAS_COLUMNS) + u) / ATLAS_COLUMNS, (Math.floor(cell / ATLAS_COLUMNS) + v) / ATLAS_COLUMNS];
}

function createMaskTexture(levels: MaskLevel[]): THREE.DataTexture {
  const { data, width, height } = levels[0]!;
  const texture = new THREE.DataTexture(data as Uint8Array<ArrayBuffer>, width, height, THREE.RGBAFormat);
  texture.mipmaps = levels as THREE.DataTexture['mipmaps'];
  texture.generateMipmaps = false;
  // The mask is a brightness multiplier over vertex colors, not a color in its own right
  texture.colorSpace = THREE.NoColorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

export const createFoliageAtlas = (): THREE.DataTexture => createMaskTexture(buildFoliageAtlasLevels());
export const createGrassMask = (): THREE.DataTexture => createMaskTexture(buildGrassMaskLevels());

/** Alpha-tested and opaque: no sorting or blending. MSAA smooths the cut edges through coverage. */
export const MASKED_MATERIAL_SETTINGS = {
  alphaTest: FOLIAGE_ALPHA_TEST,
  alphaToCoverage: true,
  side: THREE.DoubleSide,
} as const;
