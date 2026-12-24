export type Vec3 = readonly [number, number, number];
export type Range = readonly [min: number, max: number];

export const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

export const add = (a: Vec3, b: Vec3, scale = 1): Vec3 => [
  a[0] + b[0] * scale,
  a[1] + b[1] * scale,
  a[2] + b[2] * scale,
];

export const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export function normalize(v: Vec3): Vec3 {
  const length = Math.hypot(v[0], v[1], v[2]);
  return length < 1e-9 ? [0, 1, 0] : [v[0] / length, v[1] / length, v[2] / length];
}

export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** Tilts a unit direction away from its axis by `angle`, toward the compass bearing `azimuth`. */
export function tilt(direction: Vec3, angle: number, azimuth: number): Vec3 {
  // One fixed reference axis keeps bearings comparable between neighboring joints of a branch
  const side = normalize(cross(direction, Math.abs(direction[0]) > 0.9 ? [0, 0, 1] : [1, 0, 0]));
  const other = cross(direction, side);
  const outward = add([side[0] * Math.cos(azimuth), side[1] * Math.cos(azimuth), side[2] * Math.cos(azimuth)], other, Math.sin(azimuth));
  const s = Math.sin(angle);
  const c = Math.cos(angle);
  return normalize([
    direction[0] * c + outward[0] * s,
    direction[1] * c + outward[1] * s,
    direction[2] * c + outward[2] * s,
  ]);
}

export const between = (rng: () => number, [min, max]: Range): number => min + rng() * (max - min);
export const countBetween = (rng: () => number, [min, max]: Range): number => min + Math.floor(rng() * (max - min + 1));
export const radians = (degrees: number): number => (degrees * Math.PI) / 180;
