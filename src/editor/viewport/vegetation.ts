import * as THREE from 'three';
import { deriveSeed, hashString, SCATTER_KIND, type LandscapeCategory, type QualityProfile } from '../../core';
import {
  extractChains,
  growBush,
  growCactus,
  growConifer,
  growRosette,
  growTree,
  simplifyChain,
  TREE_SPECIES,
  type BranchChain,
  type BushParams,
  type CactusParams,
  type ConiferParams,
  type RosetteParams,
  type Shape,
  type TreeSpecies,
  type TreeSpeciesId,
  type Vec3,
} from '../../generation/vegetation';
import { createBoulder } from './boulder';
import type { FoliageMaterialKind } from './foliageMaterials';
import { addBranch, addLeafCards, addNeedleBough, boughTier, frond, LEAF, merge, MeshBuilder, rand } from './foliageMesh';

export interface ScatterModel {
  near: THREE.BufferGeometry;
  far: THREE.BufferGeometry;
}

export interface ScatterAsset {
  /** Individually grown versions of the plant; instances are spread across them. */
  variants: ScatterModel[];
  material: FoliageMaterialKind;
  /** Small ground cover: casts no shadow, skips reflections and hides at a distance. */
  undergrowth: boolean;
  sink: number;
}

/** Individually grown trees per species. Each one adds draw calls, so cheaper profiles use fewer. */
export const TREE_VARIANTS: Record<QualityProfile, number> = { performance: 2, balanced: 3, quality: 4 };

const CONIFERS: readonly ConiferParams[] = [
  // Broad fir
  { height: [13, 15], trunkRadius: 0.42, whorls: [12, 14], boughsPerWhorl: [6, 7], boughLength: [4.1, 4.7], taper: 0.8, angleDeg: [114, 138], bareFraction: 0.14 },
  // Narrow spruce
  { height: [14.5, 17], trunkRadius: 0.38, whorls: [14, 17], boughsPerWhorl: [5, 6], boughLength: [2.9, 3.4], taper: 0.7, angleDeg: [120, 144], bareFraction: 0.08 },
  // Open, wind-worn pine with a tall bare trunk
  { height: [12, 14.5], trunkRadius: 0.45, whorls: [6, 8], boughsPerWhorl: [5, 6], boughLength: [3.7, 4.4], taper: 0.55, angleDeg: [100, 120], bareFraction: 0.36 },
];

const BUSH: BushParams = { height: 1.9, stems: [5, 7], spreadDeg: [18, 62], forks: [2, 3], maxForks: 2 };
const FERN: RosetteParams = { rings: 2, count: [5, 7], angleDeg: [32, 62], length: 2.3 };
const DRY_TUFT: RosetteParams = { rings: 2, count: [6, 8], angleDeg: [16, 44], length: 2 };
const CACTUS: CactusParams = { height: [5.4, 7], radius: 0.52, armWeight: 1.8, joints: 5 };

const NEAR_LEAF_CARDS = 150;
const FAR_LEAF_CARDS = 22;

const seedNumber = (seed: string): number => (hashString(seed) % 10000) / 10;

/** Picks evenly spaced items, so a thinned crown keeps its overall shape. */
function sampleEvenly<T>(items: readonly T[], count: number): T[] {
  if (items.length <= count) return [...items];
  return Array.from({ length: count }, (_, i) => items[Math.floor(((i + 0.5) / count) * items.length)]!);
}

/** Picks points as far from each other as possible, so a few leaf cards still cover a whole crown. */
function sampleSpread(points: readonly Vec3[], count: number): Vec3[] {
  if (points.length <= count) return [...points];
  const gap = points.map(() => Infinity);
  const picked: Vec3[] = [];
  let next = 0;
  while (picked.length < count) {
    const from = points[next]!;
    picked.push(from);
    next = 0;
    points.forEach((p, i) => {
      gap[i] = Math.min(gap[i]!, Math.hypot(p[0] - from[0], p[1] - from[1], p[2] - from[2]));
      if (gap[i]! > gap[next]!) next = i;
    });
  }
  return picked;
}

function barkColor([base, top]: readonly [string, string], height: number): (p: Vec3) => THREE.Color {
  const cBase = new THREE.Color(base);
  const cTop = new THREE.Color(top);
  return (p) => cBase.clone().lerp(cTop, THREE.MathUtils.clamp(p[1] / height, 0, 1));
}

/** Ends a branch at the given height; distant crowns are too sparse to hide the rest. */
function cutAbove({ points, radii }: BranchChain, height: number): BranchChain {
  const end = Math.max(2, points.findIndex((p) => p[1] > height) + 1 || points.length);
  return { points: points.slice(0, end), radii: radii.slice(0, end) };
}

function buildTree(species: TreeSpecies, seed: string): ScatterModel {
  const skeleton = growTree(species, seed);
  const chains = extractChains(skeleton);
  const bark = barkColor(species.bark, 6);
  const { size } = species.leaf;
  // Hue drifts slightly from tree to tree
  const drift = (rand(seedNumber(seed)) - 0.5) * 0.03;
  const dark = new THREE.Color(species.leaf.dark).offsetHSL(drift, 0, 0);
  const light = new THREE.Color(species.leaf.light).offsetHSL(drift, 0, 0);

  const crownMiddle = skeleton.leaves.reduce((sum, p) => sum + p[1], 0) / skeleton.leaves.length;

  const build = (far: boolean): THREE.BufferGeometry => {
    const out = new MeshBuilder();
    const drawn = far ? chains.slice(0, 1) : chains.filter((chain) => chain.radii[0]! > 0.085).slice(0, 34);
    for (const chain of drawn) {
      const { points, radii } = simplifyChain(far ? cutAbove(chain, crownMiddle) : chain, far ? 0.7 : 0.14);
      // Root flare
      const flared = radii.map((r, i) => r * (1 + 0.4 * Math.max(0, 1 - (points[i]![1] + 1) / 1.9) ** 2));
      const thick = radii[0]!;
      addBranch(out, { points, radii: flared }, far ? 3 : thick > 0.3 ? 7 : thick > 0.14 ? 4 : 3, bark);
    }
    const count = far ? FAR_LEAF_CARDS : NEAR_LEAF_CARDS;
    const anchors = far ? sampleSpread(skeleton.leaves, count) : sampleEvenly(skeleton.leaves, count);
    // Fewer cards must each cover more of the crown
    const spread = Math.sqrt(Math.min(skeleton.leaves.length, NEAR_LEAF_CARDS) / anchors.length);
    addLeafCards(out, anchors, { size: size * 0.72 * Math.min(spread, 2.1), dark, light, seed: seedNumber(seed) });
    return merge([out.build()]);
  };
  return { near: build(false), far: build(true) };
}

function buildConifer(params: ConiferParams, seed: string): ScatterModel {
  const shapes = growConifer(params, seed);
  const boughs = shapes.filter((s) => s.symbol === 'bough');
  const trunk = shapes.filter((s) => s.symbol === 'wood');
  const top = trunk.at(-1)!;
  const bark = barkColor(['#4a3322', '#6a4a30'], 8);
  const drift = (rand(seedNumber(seed)) - 0.5) * 0.04;
  const color = (hex: string) => new THREE.Color(hex).offsetHSL(drift, 0, 0);
  const dark = color('#1b4c33');
  const light = color('#45924f');

  const crownBottom = Math.min(...boughs.map((b) => b.origin[1]));
  const crownTop = Math.max(...boughs.map((b) => b.origin[1] + b.direction[1] * b.length));
  /** Horizontal reach of the boughs around a given height. */
  const reachAt = (y: number, band: number): number => {
    const near = boughs.filter((b) => Math.abs(b.origin[1] - y) < band);
    return near.reduce((sum, b) => sum + Math.hypot(b.direction[0], b.direction[2]) * b.length, 0) / Math.max(1, near.length);
  };
  /** Stacked cones that fill the crown: the dark interior up close, the whole crown far away. */
  const tiers = (count: number, points: number, scale: number, fill: number, low: string, high: string): THREE.BufferGeometry[] =>
    Array.from({ length: count }, (_, i) => {
      const step = ((crownTop - crownBottom) * fill) / count;
      const base = crownBottom + step * i;
      return boughTier(
        base - step * 0.12,
        Math.min(crownTop, base + step * 1.55),
        Math.max(0.3, reachAt(base + step * 0.25, step * 0.6) * scale),
        points,
        i + 1 + rand(seedNumber(seed) + i),
        `#${color(low).getHexString()}`,
        `#${color(high).getHexString()}`,
      );
    });

  const near = new MeshBuilder();
  addBranch(
    near,
    { points: [...trunk.map((s) => s.origin), [top.origin[0], top.origin[1] + top.length, top.origin[2]]], radii: [...trunk.map((s) => s.radius), 0.03] },
    6,
    bark,
  );
  boughs.forEach((b, i) => {
    const roll = (rand(seedNumber(seed) + i * 1.7) - 0.5) * 0.5;
    addNeedleBough(near, b.origin, b.direction, b.length, Math.max(1.3, b.length * 0.78), dark, light, roll);
  });
  const far = new MeshBuilder();
  addBranch(far, { points: [[0, -1, 0], [0, crownBottom + 2, 0]], radii: [params.trunkRadius, params.trunkRadius * 0.7] }, 3, bark);
  return {
    near: merge([near.build(), ...tiers(5, 5, 0.6, 1, '#123826', '#25603a')]),
    far: merge([far.build(), ...tiers(4, 4, 0.98, 1, '#17452f', '#3a804a')]),
  };
}

function buildPalm(seed: string): ScatterModel {
  const n = seedNumber(seed);
  const height = 10 + rand(n) * 3.4;
  const lean = 0.6 + rand(n + 1) * 2.4;
  const bearing = rand(n + 2) * Math.PI * 2;
  // The trunk leans out first and then straightens toward the light
  const spine = (t: number): Vec3 => {
    const d = lean * t ** 1.6;
    return [Math.cos(bearing) * d, -1 + (height + 1) * t, Math.sin(bearing) * d];
  };
  const bark = barkColor(['#6e5941', '#a08763'], height);
  const build = (far: boolean): THREE.BufferGeometry => {
    const out = new MeshBuilder();
    const joints = far ? 2 : 6;
    const steps = Array.from({ length: joints }, (_, i) => i / (joints - 1));
    addBranch(out, { points: steps.map(spine), radii: steps.map((t) => 0.3 + 0.34 * (1 - t) ** 3) }, far ? 3 : 6, bark);
    const count = far ? 7 : 11 + Math.floor(rand(n + 3) * 4);
    const fronds = Array.from({ length: count }, (_, i) => {
      const upper = i % 3 === 0;
      return frond({
        origin: spine(1),
        angle: (i / count) * Math.PI * 2 + rand(n + i * 3.1) * 0.5,
        reach: 4.8 + rand(n + i * 5.7) * 1.5,
        width: 2.9,
        masked: true,
        rise: (upper ? 3.4 : 1.9) + rand(n + i * 2.3) * 0.7,
        droop: (upper ? 4.4 : 5.2) + rand(n + i * 7.9) * 1.5,
        segments: far ? 2 : 5,
        dark: '#2c6a2c',
        light: '#84b848',
      });
    });
    return merge([out.build(), ...fronds]);
  };
  return { near: build(false), far: build(true) };
}

function buildBush(params: BushParams, seed: string): ScatterModel {
  const shapes = growBush(params, seed);
  const leaves = shapes.filter((s) => s.symbol === 'leaves').map((s) => s.origin);
  const look = { dark: new THREE.Color('#2c5f28'), light: new THREE.Color('#7ab146'), seed: seedNumber(seed) };
  const bark = barkColor(['#4b3a28', '#6b5236'], 2);
  const near = new MeshBuilder();
  for (const s of shapes) {
    if (s.symbol !== 'wood' || s.level > 2) continue;
    addBranch(near, { points: [s.origin, end(s)], radii: [s.radius, s.endRadius] }, 3, bark);
  }
  const low = leaves.map((p): Vec3 => [p[0] * 0.75, p[1] * 0.45, p[2] * 0.75]);
  addLeafCards(near, [...sampleEvenly(leaves, 30), ...sampleEvenly(low, 14)], { ...look, size: 0.72 });
  const far = new MeshBuilder();
  addLeafCards(far, sampleSpread([...leaves, ...low], 8), { ...look, size: 1.15 });
  return { near: merge([near.build()]), far: merge([far.build()]) };
}

const end = (s: Shape): Vec3 => [
  s.origin[0] + s.direction[0] * s.length,
  s.origin[1] + s.direction[1] * s.length,
  s.origin[2] + s.direction[2] * s.length,
];

function buildRosette(
  params: RosetteParams,
  seed: string,
  look: { width: number; droop: number; dark: string; light: string; masked?: boolean; segments: number },
): ScatterModel {
  const shapes = growRosette(params, seed);
  const build = (picked: readonly Shape[], segments: number) =>
    merge(
      picked.map((s) => {
        const flat = Math.hypot(s.direction[0], s.direction[2]);
        return frond({
          ...look,
          origin: s.origin,
          angle: Math.atan2(s.direction[2], s.direction[0]),
          reach: s.length * flat,
          rise: s.length * s.direction[1] * 1.4,
          droop: look.droop * flat,
          segments,
        });
      }),
    );
  return { near: build(shapes, look.segments), far: build(sampleEvenly(shapes, Math.ceil(shapes.length / 2)), Math.max(1, look.segments - 2)) };
}

function buildCactus(params: CactusParams, seed: string): ScatterModel {
  const limbs = growCactus(params, seed);
  const skin = barkColor(['#3d6139', '#7a9a55'], 6);
  const build = (far: boolean): THREE.BufferGeometry => {
    const out = new MeshBuilder();
    limbs.forEach((s, i) => {
      const base: Vec3 = i === 0 ? [0, -0.6, 0] : s.origin;
      const tip = end(s);
      const along = (t: number): Vec3 => [tip[0] + s.direction[0] * t, tip[1] + s.direction[1] * t, tip[2] + s.direction[2] * t];
      const r = s.endRadius;
      // Rounded caps overlap the next limb and hide the joints
      const chain = far
        ? { points: [base, tip, along(r * 0.9)], radii: [s.radius, r, 0] }
        : { points: [base, tip, along(r * 0.6), along(r * 0.95)], radii: [s.radius, r, r * 0.72, 0] };
      addBranch(out, chain, far ? 4 : 8, skin, LEAF.dappled);
    });
    return merge([out.build()]);
  };
  return { near: build(false), far: build(true) };
}

/**
 * Grows the models for every scatter kind, indexed by `SCATTER_KIND`. The world seed decides
 * every shape, so the same world always shows the same plants.
 */
export function createScatterAssets(
  worldSeed: string,
  category: LandscapeCategory,
  profile: QualityProfile = 'balanced',
): ScatterAsset[] {
  const count = TREE_VARIANTS[profile];
  const assets: ScatterAsset[] = [];
  const add = (
    kind: keyof typeof SCATTER_KIND,
    variants: number,
    grow: (seed: string, index: number) => ScatterModel,
    options: Partial<Omit<ScatterAsset, 'variants'>> = {},
  ) => {
    assets[SCATTER_KIND[kind]] = {
      material: 'foliage',
      undergrowth: false,
      sink: 0.4,
      ...options,
      variants: Array.from({ length: variants }, (_, i) => grow(deriveSeed(worldSeed, `plant_${kind}_${i}`), i)),
    };
  };
  const trees = (...species: TreeSpeciesId[]) => (seed: string, i: number) =>
    buildTree(TREE_SPECIES[species[i % species.length]!], seed);

  add('PINE', count, (seed, i) => buildConifer(CONIFERS[i % CONIFERS.length]!, seed));
  add('OAK', count, category === 'tropical' ? trees('canopy', 'canopy', 'oak') : trees('oak', 'elm'), { sink: 0.5 });
  add('BIRCH', count, trees('birch'));
  add('PALM', count, buildPalm);
  add('CACTUS', count, (seed) => buildCactus(CACTUS, seed));
  add('ROCK', 1, () => ({ near: createBoulder(false), far: createBoulder(true) }), { material: 'rock', sink: 0.7 });
  add('BUSH', 2, (seed) => buildBush(BUSH, seed), { undergrowth: true, sink: 0.25 });
  add('FERN', 2, (seed) => buildRosette(FERN, seed, { width: 1.05, droop: 1.9, dark: '#2b6229', light: '#7db548', masked: true, segments: 4 }), {
    undergrowth: true,
    sink: 0.1,
  });
  add('DRY_SHRUB', 2, (seed) => buildRosette(DRY_TUFT, seed, { width: 0.26, droop: 0.9, dark: '#75603a', light: '#c0a869', segments: 3 }), {
    undergrowth: true,
    sink: 0.1,
  });
  return assets;
}

export function disposeScatterAssets(assets: readonly ScatterAsset[]): void {
  for (const { variants } of assets) {
    for (const { near, far } of variants) {
      near.dispose();
      far.dispose();
    }
  }
}
