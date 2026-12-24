import * as THREE from 'three';
import { LEAF, merge, MeshBuilder, rand } from './foliageMesh';

/** Boulder cut by random planes, giving broad chiseled faces instead of a pebble. */
export function createBoulder(far: boolean): THREE.BufferGeometry {
  const source = new THREE.IcosahedronGeometry(1, far ? 1 : 3);
  const pos = source.attributes.position!;
  const planes = Array.from({ length: 11 }, (_, i) => {
    const y = rand(i + 21) * 1.7 - 0.7;
    const a = i * 2.4 + rand(i + 40);
    const flat = Math.sqrt(Math.max(0, 1 - y * y));
    return { n: new THREE.Vector3(Math.cos(a) * flat, y, Math.sin(a) * flat).normalize(), d: 0.6 + rand(i + 60) * 0.24 };
  });
  const v = new THREE.Vector3();
  const points: THREE.Vector3[] = [];
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    let scale = 1;
    for (const p of planes) {
      const along = v.dot(p.n);
      if (along > 1e-4) scale = Math.min(scale, p.d / along);
    }
    points.push(new THREE.Vector3(v.x * 2.7 * scale, v.y * 1.9 * scale + 0.5, v.z * 2.3 * scale));
  }
  source.dispose();
  const out = new MeshBuilder();
  const low = new THREE.Color('#8a8a88');
  const high = new THREE.Color('#d8d5cc');
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  for (let i = 0; i < points.length; i += 3) {
    const a = points[i]!;
    ab.subVectors(points[i + 1]!, a);
    ac.subVectors(points[i + 2]!, a);
    const n = ab.cross(ac).normalize();
    for (let k = 0; k < 3; k++) {
      const p = points[i + k]!;
      const c = low.clone().lerp(high, THREE.MathUtils.clamp(0.25 + p.y * 0.18 + n.y * 0.35, 0, 1));
      out.vertex([p.x, p.y, p.z], [n.x, n.y, n.z], c, LEAF.none);
    }
  }
  return merge([out.build()]);
}
