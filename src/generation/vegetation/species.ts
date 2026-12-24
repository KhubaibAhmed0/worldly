import { createPrng } from '../../core';
import { growFractalTree, type FractalTreeParams } from './fractalTree';
import type { TreeSkeleton } from './skeleton';
import { growSpaceColonizationTree, type SpaceColonizationParams } from './spaceColonization';

interface TreeLook {
  bark: readonly [base: string, top: string];
  leaf: { dark: string; light: string; size: number };
}

export type TreeSpecies = TreeLook &
  ({ growth: 'fractal'; params: FractalTreeParams } | { growth: 'colonize'; params: SpaceColonizationParams });

/** Every broadleaf species. Sizes are in metres before the per-instance scale is applied. */
export const TREE_SPECIES = {
  oak: {
    growth: 'colonize',
    bark: ['#4a3626', '#6f5239'],
    leaf: { dark: '#336b2c', light: '#8fc44e', size: 1.75 },
    params: {
      crown: { shape: 'dome', base: [3.4, 4.6], height: [6, 7.4], radius: [4.6, 5.6] },
      trunkRadius: [0.42, 0.56],
      tipRadius: 0.055,
      attractors: 420,
      influenceRadius: 3.4,
      killDistance: 0.95,
      stepLength: 0.62,
      tropism: 0.08,
      maxNodes: 700,
    },
  },
  canopy: {
    growth: 'colonize',
    bark: ['#5d5143', '#8a7a64'],
    leaf: { dark: '#2a6630', light: '#76b944', size: 1.85 },
    params: {
      crown: { shape: 'umbrella', base: [7, 8.6], height: [3, 4], radius: [5.4, 6.8] },
      trunkRadius: [0.4, 0.55],
      tipRadius: 0.05,
      attractors: 420,
      influenceRadius: 4,
      killDistance: 0.95,
      stepLength: 0.66,
      tropism: 0.04,
      maxNodes: 700,
    },
  },
  elm: {
    growth: 'fractal',
    bark: ['#54402e', '#7a5f45'],
    leaf: { dark: '#33662a', light: '#98c052', size: 1.7 },
    params: {
      generations: 4,
      trunkHeight: [4, 5.4],
      trunkRadius: [0.4, 0.54],
      branches: [3, 4],
      branchAngleDeg: [26, 48],
      lengthRatio: [0.62, 0.84],
      radiusRatio: [0.45, 0.62],
      leaderRatio: 0.7,
      bareFraction: 0.55,
      bend: 0.3,
      uprightness: 0.07,
    },
  },
  birch: {
    growth: 'fractal',
    bark: ['#b8b2a2', '#e8e4d8'],
    leaf: { dark: '#4a7a2c', light: '#bcd65e', size: 1.2 },
    params: {
      generations: 3,
      trunkHeight: [8.4, 10.4],
      trunkRadius: [0.2, 0.27],
      branches: [8, 11],
      branchAngleDeg: [34, 58],
      lengthRatio: [0.24, 0.36],
      radiusRatio: [0.26, 0.38],
      leaderRatio: 0.3,
      bareFraction: 0.32,
      bend: 0.2,
      uprightness: 0.1,
    },
  },
} as const satisfies Record<string, TreeSpecies>;

export type TreeSpeciesId = keyof typeof TREE_SPECIES;

export function growTree(species: TreeSpecies, seed: string): TreeSkeleton {
  const rng = createPrng(seed);
  return species.growth === 'fractal'
    ? growFractalTree(species.params, rng)
    : growSpaceColonizationTree(species.params, rng);
}
