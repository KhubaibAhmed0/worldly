import * as THREE from 'three';
import { createPrng } from '../../core';
import { MAX_FLOW_SPEED, type FlowField } from '../../generation';

const RIPPLE_SIZE = 256;
const FOAM_CELLS = 9;

/** Packs currents for the GPU. A square-root curve keeps slow lake currents precise in 8 bits. */
export function encodeFlowField(field: FlowField): Uint8Array {
  const count = field.resolution * field.resolution;
  const data = new Uint8Array(count * 4);
  const encode = (v: number) => {
    const scaled = Math.min(1, Math.abs(v) / MAX_FLOW_SPEED);
    return 128 + Math.round(Math.sign(v) * Math.sqrt(scaled) * 127);
  };
  for (let i = 0; i < count; i++) {
    data[i * 4] = encode(field.velocityX[i]!);
    data[i * 4 + 1] = encode(field.velocityZ[i]!);
    data[i * 4 + 2] = Math.round(Math.min(1, field.turbulence[i]!) * 255);
    data[i * 4 + 3] = 255;
  }
  return data;
}

export function createFlowTexture(field: FlowField): THREE.DataTexture {
  const texture = new THREE.DataTexture(encodeFlowField(field), field.resolution, field.resolution, THREE.RGBAFormat);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Seamless water surface pattern: slope in red and green, height in blue, foam lace in alpha.
 * It sums waves that fit the tile exactly, so it never shows a seam. Being a texture, it also
 * gets mipmaps, which calm the surface with distance where computed noise would sparkle.
 */
export function buildRippleData(size = RIPPLE_SIZE): Uint8Array {
  const random = createPrng('water-ripples');
  const height = new Float32Array(size * size);
  const slopeX = new Float32Array(size * size);
  const slopeZ = new Float32Array(size * size);
  const step = (Math.PI * 2) / size;

  for (let wave = 0; wave < 30; wave++) {
    const angle = random() * Math.PI * 2;
    const frequency = 2.5 + 11 * Math.pow(random(), 1.4);
    const kx = Math.round(Math.cos(angle) * frequency);
    const kz = Math.round(Math.sin(angle) * frequency);
    const k = Math.hypot(kx, kz);
    if (k < 1) continue;
    const amplitude = 1 / Math.pow(k, 1.25);
    const phase = random() * Math.PI * 2;
    for (let z = 0; z < size; z++) {
      for (let x = 0; x < size; x++) {
        const at = z * size + x;
        const a = (kx * x + kz * z) * step + phase;
        const c = Math.cos(a) * amplitude;
        height[at] = height[at]! + Math.sin(a) * amplitude;
        slopeX[at] = slopeX[at]! + c * kx;
        slopeZ[at] = slopeZ[at]! + c * kz;
      }
    }
  }

  let peak = 0;
  for (let i = 0; i < height.length; i++) {
    // Narrow crests over broad troughs, as on real water
    const sharpen = Math.exp(height[i]! * 0.55);
    height[i] = sharpen;
    slopeX[i] = slopeX[i]! * sharpen;
    slopeZ[i] = slopeZ[i]! * sharpen;
    peak = Math.max(peak, Math.abs(slopeX[i]!), Math.abs(slopeZ[i]!));
  }

  const foam = buildFoamLace(size, random);
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < height.length; i++) {
    data[i * 4] = Math.round((slopeX[i]! / peak) * 127) + 128;
    data[i * 4 + 1] = Math.round((slopeZ[i]! / peak) * 127) + 128;
    data[i * 4 + 2] = Math.round(Math.min(1, height[i]! / 3) * 255);
    data[i * 4 + 3] = Math.round(foam[i]! * 255);
  }
  return data;
}

/** Bubble rafts: bright along the borders between irregular cells, open water inside them. */
function buildFoamLace(size: number, random: () => number): Float32Array {
  const points = Array.from({ length: FOAM_CELLS * FOAM_CELLS }, () => [random(), random()] as const);
  const lace = new Float32Array(size * size);
  const wrap = (v: number) => ((v % FOAM_CELLS) + FOAM_CELLS) % FOAM_CELLS;
  const turn = (Math.PI * 2) / size;
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const px = (x / size) * FOAM_CELLS + 0.35 * Math.sin(turn * (z * 3 + x)) + 0.16 * Math.sin(turn * (z * 7 - x * 5));
      const pz = (z / size) * FOAM_CELLS + 0.35 * Math.cos(turn * (x * 3 - z)) + 0.16 * Math.cos(turn * (x * 7 + z * 5));
      const cx = Math.floor(px);
      const cz = Math.floor(pz);
      let first = 9;
      let second = 9;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const point = points[wrap(cz + dz) * FOAM_CELLS + wrap(cx + dx)]!;
          const ox = cx + dx + point[0] - px;
          const oz = cz + dz + point[1] - pz;
          const d = Math.sqrt(ox * ox + oz * oz);
          if (d < first) {
            second = first;
            first = d;
          } else if (d < second) second = d;
        }
      }
      lace[z * size + x] = Math.max(0, 1 - (second - first) * 1.7);
    }
  }
  return lace;
}

let rippleTexture: THREE.DataTexture | null = null;

/** The pattern is the same in every world, so all water shares one texture for the app's lifetime. */
export function getRippleTexture(): THREE.DataTexture {
  if (!rippleTexture) {
    rippleTexture = new THREE.DataTexture(buildRippleData(), RIPPLE_SIZE, RIPPLE_SIZE, THREE.RGBAFormat);
    rippleTexture.wrapS = rippleTexture.wrapT = THREE.RepeatWrapping;
    rippleTexture.magFilter = THREE.LinearFilter;
    rippleTexture.minFilter = THREE.LinearMipmapLinearFilter;
    rippleTexture.generateMipmaps = true;
    rippleTexture.anisotropy = 4;
    rippleTexture.needsUpdate = true;
  }
  return rippleTexture;
}

/**
 * Carries surface patterns along the current. A pattern can only be pushed so far before it
 * smears, so two copies travel half a cycle apart and each one restarts while it is invisible.
 */
export const WATER_FLOW_GLSL = `
  uniform sampler2D uRippleTex;
  uniform sampler2D uFlowTex;
  uniform float uHasFlow;

  const float FLOW_CYCLE = 2.6;

  /** Current in metres per second (xy) and turbulence (z). */
  vec3 wfFlowAt(vec2 terrainUv) {
    if (uHasFlow < 0.5 || terrainUv != clamp(terrainUv, 0.0, 1.0)) return vec3(0.0);
    vec3 raw = texture2D(uFlowTex, terrainUv).rgb;
    vec2 v = (raw.xy * 255.0 - 128.0) / 127.0;
    return vec3(v * abs(v) * ${MAX_FLOW_SPEED.toFixed(1)}, raw.z);
  }

  /** Seconds each copy has drifted (xy) and how visible it is (zw). */
  vec4 wfFlowPhases(vec2 world) {
    // Staggered in space, so the surface never pulses as one
    float stagger = texture2D(uRippleTex, world / 170.0).b * 2.0;
    float a = fract(uTime / FLOW_CYCLE + stagger);
    float b = fract(a + 0.5);
    float weight = 1.0 - abs(a * 2.0 - 1.0);
    return vec4((a - 0.5) * FLOW_CYCLE, (b - 0.5) * FLOW_CYCLE, weight, 1.0 - weight);
  }

  vec4 wfRipple(vec2 uv) {
    vec4 t = texture2D(uRippleTex, uv);
    return vec4((t.rg * 255.0 - 128.0) / 127.0, t.b * 3.0 - 1.15, t.a);
  }

  /** Ripple slope (xy), height (z) and foam lace (w), drifting with the current. */
  vec4 wfFlowRipple(vec2 world, float tile, vec2 flow, vec4 phases) {
    vec4 a = wfRipple((world - flow * phases.x) / tile);
    vec4 b = wfRipple((world - flow * phases.y) / tile + 0.37);
    vec4 mixed = a * phases.z + b * phases.w;
    // Averaging two copies flattens them; this restores the original steepness
    mixed.xyz /= sqrt(phases.z * phases.z + phases.w * phases.w);
    return mixed;
  }
`;
