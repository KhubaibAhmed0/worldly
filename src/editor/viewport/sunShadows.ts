import * as THREE from 'three';
import type { QualityProfile } from '../../core';

interface ShadowQuality {
  /** Resolution of the whole-world map, which is drawn once per world. */
  worldMapSize: number;
  /** Resolution and half-width of the sharp map around the camera; 0 turns it off. */
  detailMapSize: number;
  detailHalfMeters: number;
  /** Filter samples per lookup. Each one is a hardware-filtered 2×2 comparison. */
  taps: number;
}

export const SHADOW_QUALITY: Record<QualityProfile, ShadowQuality> = {
  performance: { worldMapSize: 1024, detailMapSize: 0, detailHalfMeters: 0, taps: 5 },
  balanced: { worldMapSize: 2048, detailMapSize: 2048, detailHalfMeters: 170, taps: 8 },
  quality: { worldMapSize: 2048, detailMapSize: 3072, detailHalfMeters: 250, taps: 14 },
};

/** The camera map is redrawn after moving this fraction of its half-width, and no more often than this. */
const REDRAW_FRACTION = 0.14;
const REDRAW_INTERVAL_MS = 90;

export interface ShadowUniforms {
  uShadowTaps: { value: number };
  /** Width of the world map, width of the camera map, and the depth range of both, in metres. */
  uShadowSpan: { value: THREE.Vector3 };
  /** How much of the camera map to use; fades out when the view is too high to benefit. */
  uDetailShadow: { value: number };
}

export const createShadowUniforms = (): ShadowUniforms => ({
  uShadowTaps: { value: 8 },
  uShadowSpan: { value: new THREE.Vector3(1500, 340, 3000) },
  uDetailShadow: { value: 0 },
});

/**
 * Soft sun shadow. Shadow edges sharpen near the caster and spread with distance from it: the
 * lookup is repeated from a point lifted toward the sun, and whatever still blocks that point
 * must be far away. Expects the sun and its camera map to be the first two directional shadows.
 */
export const SUN_SHADOW_GLSL = `
  uniform float uShadowTaps;
  uniform vec3 uShadowSpan;
  uniform float uDetailShadow;

  #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1
    float wfShadowDisk(sampler2DShadow map, vec3 coord, float radius, float taps, float phi) {
      float lit = 0.0;
      for (int i = 0; i < 16; i++) {
        if (float(i) >= taps) break;
        lit += texture(map, vec3(coord.xy + vogelDiskSample(i, int(taps), phi) * radius, coord.z));
      }
      return lit / taps;
    }

    float wfSoftShadow(sampler2DShadow map, vec3 coord, float span, vec2 radiusMeters, float taps, float phi) {
      vec3 lifted = coord - vec3(0.0, 0.0, 12.0 / uShadowSpan.z);
      float distant = 1.0 - wfShadowDisk(map, lifted, radiusMeters.y / span, 4.0, phi);
      return wfShadowDisk(map, coord, mix(radiusMeters.x, radiusMeters.y, distant) / span, taps, phi);
    }

    float wfSunShadow() {
      float phi = interleavedGradientNoise(gl_FragCoord.xy) * PI2;
      // Distant shadows cover few pixels, so they get by with fewer samples
      float taps = max(4.0, floor(uShadowTaps * (1.0 - 0.5 * smoothstep(300.0, 900.0, vViewPosition.z))));

      vec3 detail = vDirectionalShadowCoord[1].xyz;
      detail.z += directionalLightShadows[1].shadowBias;
      vec2 border = 0.5 - abs(detail.xy - 0.5);
      float useDetail = uDetailShadow * smoothstep(0.01, 0.09, min(border.x, border.y)) * step(detail.z, 1.0);

      float lit = 1.0;
      if (useDetail < 1.0) {
        vec3 world = vDirectionalShadowCoord[0].xyz;
        world.z += directionalLightShadows[0].shadowBias;
        vec2 inside = step(vec2(0.0), world.xy) * step(world.xy, vec2(1.0));
        if (inside.x * inside.y > 0.0 && world.z <= 1.0) {
          lit = wfSoftShadow(directionalShadowMap[0], world, uShadowSpan.x, vec2(1.0, 3.2), taps, phi);
        }
      }
      if (useDetail > 0.0) {
        lit = mix(lit, wfSoftShadow(directionalShadowMap[1], detail, uShadowSpan.y, vec2(0.2, 1.5), taps, phi), useDetail);
      }
      return mix(1.0, lit, directionalLightShadows[0].shadowIntensity);
    }
  #endif
`;

/** Point on the ground that the camera map should be centred on: a little ahead of the viewer. */
export function detailShadowCenter(
  camera: THREE.Camera,
  halfMeters: number,
  groundAt: (x: number, z: number) => number,
  target: THREE.Vector3,
): THREE.Vector3 {
  camera.getWorldDirection(target);
  target.y = 0;
  if (target.lengthSq() > 1e-6) target.normalize();
  target.multiplyScalar(halfMeters * 0.7).add(camera.position);
  target.y = groundAt(target.x, target.z);
  return target;
}

/**
 * Owns both shadow maps of the sun. The world never moves, so the large map is drawn only when
 * something changes, and the sharp one only once the camera has moved a noticeable distance.
 */
export class SunShadows {
  /** Unlit light that exists only to have three.js draw the camera map. */
  private readonly detailLight = new THREE.DirectionalLight('#000000', 0);
  private readonly sunDirection = new THREE.Vector3(0, 1, 0);
  private readonly center = new THREE.Vector3();
  private readonly drawnCenter = new THREE.Vector3(Infinity, 0, 0);
  private quality = SHADOW_QUALITY.balanced;
  private lightDistance = 1500;
  private lastDrawMs = 0;

  constructor(
    scene: THREE.Scene,
    private readonly sun: THREE.DirectionalLight,
    private readonly uniforms: ShadowUniforms,
  ) {
    sun.castShadow = true;
    sun.shadow.bias = -0.00035;
    sun.shadow.normalBias = 1.6;
    sun.shadow.intensity = 0.88;
    this.detailLight.castShadow = true;
    this.detailLight.shadow.normalBias = 0.3;
    for (const { shadow } of [sun, this.detailLight]) {
      shadow.autoUpdate = false;
      shadow.needsUpdate = true;
    }
    // Shader code relies on the sun coming first
    scene.add(sun, this.detailLight, this.detailLight.target);
    this.setQualityProfile('balanced');
  }

  /** World and camera maps with their matrices, for passes that trace through shadow. */
  public get maps() {
    return [this.sun.shadow, this.detailLight.shadow] as const;
  }

  public setQualityProfile(profile: QualityProfile): void {
    this.quality = SHADOW_QUALITY[profile];
    const { worldMapSize, detailMapSize, detailHalfMeters, taps } = this.quality;
    this.resize(this.sun.shadow, worldMapSize);
    this.resize(this.detailLight.shadow, detailMapSize || 64);
    this.uniforms.uShadowTaps.value = taps;
    this.uniforms.uDetailShadow.value = 0;
    this.setFrustum(this.detailLight.shadow.camera, detailHalfMeters || 1);
    this.uniforms.uShadowSpan.value.y = Math.max(1, detailHalfMeters * 2);
    this.markDirty();
  }

  public setSun(direction: THREE.Vector3, worldSizeMeters: number): void {
    this.sunDirection.copy(direction);
    this.lightDistance = worldSizeMeters * 1.2;
    const half = Math.min(worldSizeMeters * 0.58, 1700);
    this.setFrustum(this.sun.shadow.camera, half);
    this.setFrustum(this.detailLight.shadow.camera, this.quality.detailHalfMeters || 1);
    const range = this.lightDistance * 2.6 - 20;
    this.uniforms.uShadowSpan.value.set(half * 2, Math.max(1, this.quality.detailHalfMeters * 2), range);
    this.detailLight.shadow.bias = -0.35 / range;
    this.markDirty();
  }

  /** Call when anything that casts a shadow has changed. */
  public markDirty(): void {
    this.sun.shadow.needsUpdate = true;
    this.drawnCenter.x = Infinity;
  }

  public update(camera: THREE.Camera, groundAt: (x: number, z: number) => number): void {
    const half = this.quality.detailHalfMeters;
    if (half <= 0) return;
    const clearance = camera.position.y - groundAt(camera.position.x, camera.position.z);
    this.uniforms.uDetailShadow.value = 1 - THREE.MathUtils.smoothstep(clearance, half * 1.2, half * 2.2);
    if (this.uniforms.uDetailShadow.value <= 0) return;

    detailShadowCenter(camera, half, groundAt, this.center);
    const now = performance.now();
    if (this.center.distanceTo(this.drawnCenter) < half * REDRAW_FRACTION) return;
    if (Number.isFinite(this.drawnCenter.x) && now - this.lastDrawMs < REDRAW_INTERVAL_MS) return;
    this.lastDrawMs = now;
    this.drawnCenter.copy(this.center);
    this.detailLight.target.position.copy(this.center);
    this.detailLight.position.copy(this.center).addScaledVector(this.sunDirection, this.lightDistance);
    this.detailLight.shadow.needsUpdate = true;
  }

  public dispose(): void {
    this.sun.shadow.dispose();
    this.detailLight.shadow.dispose();
  }

  private resize(shadow: THREE.DirectionalLightShadow, size: number): void {
    if (shadow.mapSize.x === size) return;
    shadow.mapSize.set(size, size);
    shadow.map?.dispose();
    shadow.map = null;
    shadow.needsUpdate = true;
  }

  private setFrustum(camera: THREE.OrthographicCamera, half: number): void {
    camera.left = camera.bottom = -half;
    camera.right = camera.top = half;
    camera.near = 20;
    camera.far = this.lightDistance * 2.6;
    camera.updateProjectionMatrix();
  }
}
