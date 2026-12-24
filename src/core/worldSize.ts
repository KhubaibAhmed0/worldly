export const WORLD_SIZE_MIN_METERS = 512;
export const WORLD_SIZE_MAX_METERS = 4096;
export const WORLD_SIZE_STEP_METERS = 128;
export const REFERENCE_WORLD_SIZE_METERS = 1280;
export const REGION_CELL_SIZE_METERS = 680;

export type WorldSizeTier = 'small' | 'medium' | 'large' | 'very_large';

export interface WorldSizePreset {
  id: WorldSizeTier;
  label: string;
  shortLabel: string;
  sizeMeters: number;
  description: string;
}

export const WORLD_SIZE_PRESETS: readonly WorldSizePreset[] = [
  {
    id: 'small',
    label: 'Small',
    shortLabel: 'S',
    sizeMeters: 768,
    description: 'Compact single-region landscape',
  },
  {
    id: 'medium',
    label: 'Medium',
    shortLabel: 'M',
    sizeMeters: 1536,
    description: 'Connected regions, extra ranges & valleys',
  },
  {
    id: 'large',
    label: 'Large',
    shortLabel: 'L',
    sizeMeters: 2560,
    description: 'Multiple mountain ranges, lakes & rivers',
  },
  {
    id: 'very_large',
    label: 'Very Large',
    shortLabel: 'XL',
    sizeMeters: 3840,
    description: 'Extensive interconnected regional geography',
  },
] as const;

export function getWorldSizeTier(sizeMeters: number): WorldSizeTier {
  if (sizeMeters <= 1024) return 'small';
  if (sizeMeters <= 1920) return 'medium';
  if (sizeMeters <= 3072) return 'large';
  return 'very_large';
}

export function getWorldSizeTierLabel(tier: WorldSizeTier): string {
  switch (tier) {
    case 'small':
      return 'Small';
    case 'medium':
      return 'Medium';
    case 'large':
      return 'Large';
    case 'very_large':
      return 'Very Large';
  }
}

export interface WorldScaleMetrics {
  sizeMeters: number;
  areaKm2: number;
  linearScale: number;
  areaScale: number;
  tier: WorldSizeTier;
  tierLabel: string;
  estimatedRegionCount: number;
  targetRiverCount: number;
}

export function computeWorldScaleMetrics(sizeMeters: number): WorldScaleMetrics {
  const linearScale = sizeMeters / REFERENCE_WORLD_SIZE_METERS;
  const areaScale = linearScale * linearScale;
  const areaKm2 = (sizeMeters * sizeMeters) / 1_000_000;
  const tier = getWorldSizeTier(sizeMeters);

  // Estimate visible Voronoi cells of spacing REGION_CELL_SIZE_METERS inside the world bounds
  const half = sizeMeters * 0.5;
  const maxRing = Math.floor((half + REGION_CELL_SIZE_METERS * 0.12) / REGION_CELL_SIZE_METERS);
  const gridSide = maxRing * 2 + 1;
  const estimatedRegionCount =
    sizeMeters <= 1024 ? 1 : Math.max(1, Math.round(gridSide * gridSide * 0.72));

  const targetRiverCount =
    tier === 'small'
      ? 1
      : tier === 'medium'
        ? Math.min(3, Math.max(2, Math.round(linearScale * 1.9)))
        : tier === 'large'
          ? Math.min(6, Math.max(4, Math.round(linearScale * 2.2)))
          : Math.min(10, Math.max(7, Math.round(linearScale * 2.5)));

  return {
    sizeMeters,
    areaKm2,
    linearScale,
    areaScale,
    tier,
    tierLabel: getWorldSizeTierLabel(tier),
    estimatedRegionCount,
    targetRiverCount,
  };
}
