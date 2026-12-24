import { describe, expect, it } from 'vitest';
import { createPrng, SCATTER_KIND } from '../src/core';
import {
  axiom,
  deriveShapes,
  emit,
  extend,
  extractChains,
  growBush,
  growCactus,
  growFractalTree,
  growTree,
  TREE_SPECIES,
  type TreeSpeciesId,
} from '../src/generation/vegetation';
import { createScatterAssets, TREE_VARIANTS } from '../src/editor/viewport/vegetation';

const speciesIds = Object.keys(TREE_SPECIES) as TreeSpeciesId[];
const seeds = Array.from({ length: 12 }, (_, i) => `seed-${i}`);

describe('Procedural vegetation', () => {
  it('grows the same tree from the same seed and a different one from another', () => {
    for (const id of speciesIds) {
      const tree = growTree(TREE_SPECIES[id], 'a');
      expect(growTree(TREE_SPECIES[id], 'a')).toEqual(tree);
      expect(growTree(TREE_SPECIES[id], 'b')).not.toEqual(tree);
    }
  });

  it('builds connected skeletons that thin out from trunk to twig', () => {
    for (const id of speciesIds) {
      for (const seed of seeds) {
        const skeleton = growTree(TREE_SPECIES[id], seed);
        expect(skeleton.leaves.length).toBeGreaterThan(30);
        skeleton.nodes.forEach((node, i) => {
          expect(node.parent).toBeLessThan(i);
          expect(node.position.every(Number.isFinite)).toBe(true);
          if (node.parent >= 0) expect(node.radius).toBeLessThanOrEqual(skeleton.nodes[node.parent]!.radius + 1e-9);
        });
        // Every node except the root is drawn by exactly one chain
        const drawn = extractChains(skeleton).reduce((sum, chain, i) => sum + chain.points.length - (i === 0 ? 0 : 1), 0);
        expect(drawn).toBe(skeleton.nodes.length);
      }
    }
  });

  it('colonizes the crown without runaway growth or duplicate branches', () => {
    for (const id of ['oak', 'canopy'] as const) {
      const { params } = TREE_SPECIES[id];
      for (const seed of seeds) {
        const { nodes, leaves } = growTree(TREE_SPECIES[id], seed);
        expect(nodes.length).toBeLessThan(params.maxNodes);
        const xs = leaves.map((p) => p[0]);
        const zs = leaves.map((p) => p[2]);
        for (const axis of [xs, zs]) {
          expect(Math.max(...axis)).toBeGreaterThan(params.crown.radius[0] * 0.4);
          expect(Math.min(...axis)).toBeLessThan(-params.crown.radius[0] * 0.4);
        }
      }
    }
  });

  it('adds a branching generation when the fractal parameters ask for one', () => {
    const { params } = TREE_SPECIES.elm;
    const count = (generations: number) =>
      growFractalTree({ ...params, generations }, createPrng('elm')).leaves.length;
    expect(count(3)).toBeGreaterThan(count(2) * 2);
    expect(count(4)).toBeGreaterThan(count(3) * 2);
  });

  it('derives grammars deterministically and rejects ones that never end', () => {
    const cactus = { height: [5, 6], radius: 0.5, armWeight: 2, joints: 5 } as const;
    expect(growCactus(cactus, 'a')).toEqual(growCactus(cactus, 'a'));
    expect(growCactus({ ...cactus, armWeight: 0 }, 'a')).toHaveLength(5);

    const bush = growBush({ height: 2, stems: [4, 4], spreadDeg: [20, 60], forks: [2, 3], maxForks: 2 }, 'a');
    expect(new Set(bush.map((s) => s.symbol))).toEqual(new Set(['wood', 'leaves']));

    const endless = { stem: [{ produce: extend('stem', { length: [1, 1], bend: 0 }) }] };
    expect(() => deriveShapes(axiom('stem', 1, 1), endless, createPrng('a'))).toThrow(/does not terminate/);
    expect(deriveShapes(axiom('stem', 1, 1), { stem: [{ produce: emit('wood') }] }, createPrng('a'))).toHaveLength(1);
  });

  it('gives each world its own plants, with light distant models', () => {
    const trees = ['PINE', 'OAK', 'BIRCH', 'PALM', 'CACTUS'] as const;
    const positions = (seed: string, kind: number, variant: number) =>
      createScatterAssets(seed, 'temperate')[kind]!.variants[variant]!.near.attributes.position!.array;
    expect(positions('a', SCATTER_KIND.OAK, 0)).toEqual(positions('a', SCATTER_KIND.OAK, 0));
    expect(positions('a', SCATTER_KIND.OAK, 0)).not.toEqual(positions('b', SCATTER_KIND.OAK, 0));

    for (const profile of ['performance', 'balanced', 'quality'] as const) {
      const assets = createScatterAssets('a', 'tropical', profile);
      for (const kind of trees) expect(assets[SCATTER_KIND[kind]]!.variants).toHaveLength(TREE_VARIANTS[profile]);
      for (const { variants } of assets) {
        for (const { near, far } of variants) {
          const triangles = near.attributes.position!.count / 3;
          expect(triangles).toBeLessThan(1200);
          expect(far.attributes.position!.count / 3).toBeLessThan(triangles / 2);
          expect(Array.from(near.attributes.position!.array).every(Number.isFinite)).toBe(true);
        }
      }
    }
  });
});
