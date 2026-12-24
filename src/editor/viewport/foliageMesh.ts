import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { BranchChain, Vec3 } from '../../generation/vegetation';
import { atlasUv, FOLIAGE_CELL, type FoliageCell } from './foliageTextures';

/** Whether the foliage shader adds procedural dappling to a surface. */
export const LEAF = { none: 0, dappled: 1 } as const;
const SOLID_UV = atlasUv(FOLIAGE_CELL.solid, 0, 0);
const QUAD = [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]] as const;

/** Collects colored triangles with explicit normals into one non-indexed geometry. */
export class MeshBuilder {
  private readonly position: number[] = [];
  private readonly normal: number[] = [];
  private readonly color: number[] = [];
  private readonly leaf: number[] = [];
  private readonly uv: number[] = [];

  vertex(p: Vec3, n: Vec3, c: THREE.Color, leaf: number, uv: readonly [number, number] = SOLID_UV): void {
    const len = Math.hypot(n[0], n[1], n[2]) || 1;
    this.position.push(p[0], p[1], p[2]);
    this.normal.push(n[0] / len, n[1] / len, n[2] / len);
    this.color.push(c.r, c.g, c.b);
    this.leaf.push(leaf);
    this.uv.push(uv[0], uv[1]);
  }

  build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.color, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geo.setAttribute('aLeaf', new THREE.Float32BufferAttribute(this.leaf, 1));
    return geo;
  }
}

export function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!merged) throw new Error('Failed to merge vegetation geometry');
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

export function rand(seed: number): number {
  const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Lumpy leaf mass with soft outward normals, dark underneath and sunlit on top. */
export function leafBlob(
  center: Vec3,
  radius: Vec3,
  dark: string,
  light: string,
  detail: number,
  seed: number,
): THREE.BufferGeometry {
  const source = new THREE.IcosahedronGeometry(1, detail);
  const pos = source.attributes.position!;
  const out = new MeshBuilder();
  const cDark = new THREE.Color(dark);
  const cLight = new THREE.Color(light);
  const col = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const lump =
      1 + 0.15 * Math.sin(x * 4.1 + seed) * Math.cos(z * 3.7 - seed * 1.3) + 0.09 * Math.sin(y * 5.3 + x * 2.9 + seed * 2.1);
    const sag = y < 0 ? 0.72 : 1;
    col.copy(cDark).lerp(cLight, THREE.MathUtils.smoothstep(y * 0.8 + lump - 1, -0.7, 0.95));
    out.vertex(
      [
        center[0] + x * radius[0] * lump,
        center[1] + y * radius[1] * lump * sag,
        center[2] + z * radius[2] * lump,
      ],
      [x / radius[0], y / radius[1] + 0.12 / radius[1], z / radius[2]],
      col,
      LEAF.dappled,
    );
  }
  source.dispose();
  return out.build();
}

/** Smooth tapered tube that follows a branch in any direction. */
export function addBranch(
  out: MeshBuilder,
  { points, radii }: BranchChain,
  sides: number,
  colorAt: (p: Vec3) => THREE.Color,
  leaf: number = LEAF.none,
): void {
  const tangent = new THREE.Vector3();
  const side = new THREE.Vector3(1, 0, 0);
  const other = new THREE.Vector3();
  const rings = points.map((p, i) => {
    const a = points[Math.max(0, i - 1)]!;
    const b = points[Math.min(points.length - 1, i + 1)]!;
    tangent.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
    // Carrying the frame along the branch keeps the tube from twisting
    side.addScaledVector(tangent, -side.dot(tangent));
    if (side.lengthSq() < 1e-4) side.set(tangent.y, -tangent.x, 0).addScalar(1e-3);
    side.normalize();
    other.crossVectors(tangent, side);
    const color = colorAt(p);
    return Array.from({ length: sides + 1 }, (_, s) => {
      const angle = (s / sides) * Math.PI * 2;
      const n = side.clone().multiplyScalar(Math.cos(angle)).addScaledVector(other, Math.sin(angle));
      const r = radii[i]!;
      return { p: [p[0] + n.x * r, p[1] + n.y * r, p[2] + n.z * r] as Vec3, n: [n.x, n.y, n.z] as Vec3, color };
    });
  });
  for (let i = 0; i < rings.length - 1; i++) {
    for (let s = 0; s < sides; s++) {
      const a = rings[i]![s]!;
      const b = rings[i]![s + 1]!;
      const c = rings[i + 1]![s]!;
      const d = rings[i + 1]![s + 1]!;
      for (const v of [a, b, c, b, d, c]) out.vertex(v.p, v.n, v.color, leaf);
    }
  }
}

export interface LeafCardOptions {
  size: number;
  dark: THREE.Color;
  light: THREE.Color;
  seed: number;
  cell?: FoliageCell;
}

/** Alpha-masked leaf sprays at the given points, lit together as one rounded crown. */
export function addLeafCards(out: MeshBuilder, anchors: readonly Vec3[], o: LeafCardOptions): void {
  if (anchors.length === 0) return;
  const bounds = new THREE.Box3();
  const point = new THREE.Vector3();
  anchors.forEach((a) => bounds.expandByPoint(point.set(a[0], a[1], a[2])));
  const center = bounds.getCenter(new THREE.Vector3());
  const extent = bounds.getSize(new THREE.Vector3()).multiplyScalar(0.5).addScalar(o.size * 0.5);
  const outward = new THREE.Vector3();
  const facing = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const cell = o.cell ?? FOLIAGE_CELL.leaves;
  anchors.forEach((anchor, i) => {
    const seed = o.seed + i * 1.37;
    outward.set(anchor[0], anchor[1], anchor[2]).sub(center).divide(extent);
    const depth = Math.min(1, outward.length());
    // Random tilt keeps some sprays face-on from every direction
    facing
      .set(rand(seed) - 0.5, rand(seed + 0.31) - 0.2, rand(seed + 0.67) - 0.5)
      .multiplyScalar(1.7)
      .add(outward)
      .normalize();
    right.set(facing.z, 0, -facing.x);
    if (right.lengthSq() < 1e-4) right.set(1, 0, 0);
    right.normalize();
    up.crossVectors(facing, right);
    const spin = rand(seed + 0.13) * Math.PI * 2;
    const half = o.size * (0.8 + rand(seed + 0.47) * 0.45);
    // Inner and lower leaves sit in the crown's own shade
    const lit = THREE.MathUtils.clamp(0.55 + outward.y * 0.4 + (depth - 0.6) * 0.6 + (rand(seed + 0.83) - 0.5) * 0.3, 0, 1);
    const color = o.dark.clone().lerp(o.light, lit);
    for (const [u, v] of QUAD) {
      const a = (Math.cos(spin) * (u - 0.5) - Math.sin(spin) * (v - 0.5)) * 2 * half;
      const b = (Math.sin(spin) * (u - 0.5) + Math.cos(spin) * (v - 0.5)) * 2 * half;
      const p: Vec3 = [
        anchor[0] + right.x * a + up.x * b,
        anchor[1] + right.y * a + up.y * b,
        anchor[2] + right.z * a + up.z * b,
      ];
      const n: Vec3 = [
        (p[0] - center.x) / extent.x,
        (p[1] - center.y) / extent.y + 0.35,
        (p[2] - center.z) / extent.z,
      ];
      out.vertex(p, n, color, LEAF.none, atlasUv(cell, u, v));
    }
  });
}

/** Drooping needle branch: a masked card bent once along its length. */
export function addNeedleBough(
  out: MeshBuilder,
  origin: Vec3,
  direction: Vec3,
  length: number,
  width: number,
  dark: THREE.Color,
  light: THREE.Color,
  roll: number,
): void {
  const flat = Math.hypot(direction[0], direction[2]) || 1e-3;
  const side: Vec3 = [-direction[2] / flat, roll, direction[0] / flat];
  const at = (t: number): Vec3 => [
    origin[0] + direction[0] * length * t,
    origin[1] + direction[1] * length * t - length * 0.14 * t * t,
    origin[2] + direction[2] * length * t,
  ];
  for (const [t0, t1] of [[0, 0.5], [0.5, 1]] as const) {
    for (const [u, v] of QUAD) {
      const t = v ? t1 : t0;
      const p = at(t);
      const w = (u - 0.5) * width;
      out.vertex(
        // The edges hang below the spine
        [p[0] + side[0] * w, p[1] + side[1] * w - Math.abs(w) * 0.5, p[2] + side[2] * w],
        [direction[0] + side[0] * (u - 0.5) * 0.7, 0.75, direction[2] + side[2] * (u - 0.5) * 0.7],
        dark.clone().lerp(light, 0.15 + t * 0.85),
        LEAF.none,
        atlasUv(FOLIAGE_CELL.needles, u, t),
      );
    }
  }
}

/** One skirt of conifer boughs: a cone whose rim alternates between drooping tips and notches. */
export function boughTier(
  baseY: number,
  topY: number,
  radius: number,
  points: number,
  seed: number,
  dark: string,
  light: string,
): THREE.BufferGeometry {
  const out = new MeshBuilder();
  const cDark = new THREE.Color(dark);
  const cLight = new THREE.Color(light);
  const cUnder = cDark.clone().multiplyScalar(0.55);
  const count = points * 2;
  const rim: Array<{ p: Vec3; n: Vec3; c: THREE.Color }> = [];
  for (let i = 0; i < count; i++) {
    const tip = i % 2 === 0;
    const a = ((i + seed * 0.7) / count) * Math.PI * 2;
    const r = radius * (tip ? 0.9 + rand(seed * 13 + i) * 0.24 : 0.66);
    const y = baseY + (tip ? -radius * 0.14 : radius * 0.1);
    rim.push({
      p: [Math.cos(a) * r, y, Math.sin(a) * r],
      n: [Math.cos(a) * 0.8, 0.62, Math.sin(a) * 0.8],
      c: tip ? cLight : cDark.clone().lerp(cLight, 0.3),
    });
  }
  for (let i = 0; i < count; i++) {
    const a = rim[i]!;
    const b = rim[(i + 1) % count]!;
    const nMid: Vec3 = [a.n[0] + b.n[0], 1.1, a.n[2] + b.n[2]];
    out.vertex([0, topY, 0], nMid, cDark, LEAF.dappled);
    out.vertex(b.p, b.n, b.c, LEAF.dappled);
    out.vertex(a.p, a.n, a.c, LEAF.dappled);
    out.vertex([0, baseY + radius * 0.22, 0], [0, -1, 0], cUnder, LEAF.none);
    out.vertex(a.p, [a.n[0], -0.5, a.n[2]], cUnder, LEAF.none);
    out.vertex(b.p, [b.n[0], -0.5, b.n[2]], cUnder, LEAF.none);
  }
  return out.build();
}

export interface FrondOptions {
  origin: Vec3;
  angle: number;
  /** Horizontal distance from stem to tip. */
  reach: number;
  width: number;
  rise: number;
  droop: number;
  segments: number;
  dark: string;
  light: string;
  /** Cut leaflets out with the alpha mask; otherwise the blade is solid. */
  masked?: boolean;
}

/** Arching two-sided leaf with a raised midrib (palm fronds, ferns, dry grass). */
export function frond(o: FrondOptions): THREE.BufferGeometry {
  const out = new MeshBuilder();
  const cDark = new THREE.Color(o.dark);
  const cLight = new THREE.Color(o.light);
  const cos = Math.cos(o.angle);
  const sin = Math.sin(o.angle);
  const spine = (t: number): Vec3 => {
    const d = o.reach * t * (1 - 0.18 * t * t);
    return [o.origin[0] + cos * d, o.origin[1] + o.rise * t - o.droop * t * t, o.origin[2] + sin * d];
  };
  const halfWidth = (t: number) => o.width * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.88)) * 0.5;
  for (let i = 0; i < o.segments; i++) {
    const t0 = i / o.segments;
    const t1 = (i + 1) / o.segments;
    const a = spine(t0);
    const b = spine(t1);
    const c0 = cDark.clone().lerp(cLight, t0);
    const c1 = cDark.clone().lerp(cLight, t1);
    if (o.masked) {
      const w = o.width * 0.5;
      for (const side of [-1, 1]) {
        const n: Vec3 = [-sin * side * 0.45, 1, cos * side * 0.45];
        const edge = (p: Vec3): Vec3 => [p[0] - sin * w * side, p[1] - w * 0.45, p[2] + cos * w * side];
        const u = 0.5 + side * 0.5;
        const quad: ReadonlyArray<readonly [Vec3, THREE.Color, number, number]> = [
          [a, c0, 0.5, t0], [b, c1, 0.5, t1], [edge(b), c1, u, t1],
          [a, c0, 0.5, t0], [edge(b), c1, u, t1], [edge(a), c0, u, t0],
        ];
        for (const [p, c, qu, qv] of quad) out.vertex(p, n, c, LEAF.none, atlasUv(FOLIAGE_CELL.frond, qu, qv));
      }
      continue;
    }
    for (const side of [-1, 1]) {
      // The last segment closes to a point
      const w = (i === o.segments - 1 ? 0.35 : 1) * halfWidth((t0 + t1) / 2) * side;
      const n: Vec3 = [-sin * side * 0.45, 1, cos * side * 0.45];
      // The outer edge sweeps toward the tip, leaving a notch between neighboring segments
      const edge: Vec3 = [
        b[0] - sin * w + cos * o.reach * 0.05,
        b[1] - Math.abs(w) * 0.5,
        b[2] + cos * w + sin * o.reach * 0.05,
      ];
      const inner: Vec3 = [a[0] - sin * w * 0.75, a[1] - Math.abs(w) * 0.36, a[2] + cos * w * 0.75];
      out.vertex(a, n, c0, LEAF.none);
      out.vertex(b, n, c1, LEAF.none);
      out.vertex(edge, n, c1, LEAF.none);
      out.vertex(a, n, c0, LEAF.none);
      out.vertex(edge, n, c1, LEAF.none);
      out.vertex(inner, n, c0, LEAF.none);
    }
  }
  return out.build();
}
