import * as THREE from 'three';
import { createHazeUniforms, injectHaze, type HazeUniforms } from './atmosphere';
import { createShadowUniforms, SUN_SHADOW_GLSL, type ShadowUniforms } from './sunShadows';

export interface OcclusionUniforms {
  /** Red: ambient light that gets through. Green: view depth it was measured at. */
  uOcclusionMap: { value: THREE.Texture | null };
  /** View-projection of the frame the map was made from. */
  uOcclusionMatrix: { value: THREE.Matrix4 };
  uOcclusionStrength: { value: number };
}

/** Haze, shadow and occlusion uniforms shared by every lit material in the world. */
export type SceneUniforms = HazeUniforms & ShadowUniforms & OcclusionUniforms;

export const createSceneUniforms = (): SceneUniforms => ({
  ...createHazeUniforms(),
  ...createShadowUniforms(),
  uOcclusionMap: { value: null },
  uOcclusionMatrix: { value: new THREE.Matrix4() },
  uOcclusionStrength: { value: 0 },
});

/**
 * Looks up the previous frame's occlusion where this point was on screen then. Points that were
 * hidden or off screen fail the depth check and stay unoccluded, reflections included.
 */
const OCCLUSION_GLSL = `
  uniform sampler2D uOcclusionMap;
  uniform mat4 uOcclusionMatrix;
  uniform float uOcclusionStrength;

  float wfScreenOcclusion() {
    if (uOcclusionStrength <= 0.0) return 1.0;
    vec4 clip = uOcclusionMatrix * vec4(vHazePos, 1.0);
    if (clip.w <= 0.0) return 1.0;
    vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
    if (uv != clamp(uv, 0.0, 1.0)) return 1.0;
    vec2 seen = texture2D(uOcclusionMap, uv).rg;
    float match = 1.0 - smoothstep(0.02, 0.06, abs(seen.g - clip.w) / clip.w);
    return mix(1.0, seen.r, match * uOcclusionStrength);
  }
`;

function replaceOnce(source: string, search: string | RegExp, replacement: string): string {
  const result = source.replace(search, () => replacement);
  if (result === source) throw new Error(`Lighting hook not found in three.js shader: ${search}`);
  return result;
}

/** Directional light loop with the sun's shadow swapped in and its unlit helper light skipped. */
export function buildSunLightChunk(): string {
  const chunk = THREE.ShaderChunk.lights_fragment_begin;
  const start = chunk.indexOf('#if ( NUM_DIR_LIGHTS > 0 )');
  let directional = chunk.slice(start);
  directional = replaceOnce(
    directional,
    /directLight\.color \*= [^;]*directionalShadowMap\[ i \][^;]*;/,
    `#if UNROLLED_LOOP_INDEX == 0 && NUM_DIR_LIGHT_SHADOWS > 1
      if ( receiveShadow ) directLight.color *= wfSunShadow();
    #endif`,
  );
  directional = replaceOnce(
    directional,
    /RE_Direct\( directLight,[^;]*;/,
    `#if UNROLLED_LOOP_INDEX != 1
      RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
    #endif`,
  );
  return chunk.slice(0, start) + directional;
}

type CompiledShader = Parameters<THREE.Material['onBeforeCompile']>[0];

/** Gives a standard material the world's shared haze, soft sun shadows and ambient occlusion. */
export function injectSceneLighting(shader: CompiledShader, uniforms: SceneUniforms): void {
  injectHaze(shader, uniforms);
  let source = shader.fragmentShader;
  source = replaceOnce(source, '#include <shadowmap_pars_fragment>', `#include <shadowmap_pars_fragment>\n${SUN_SHADOW_GLSL}\n${OCCLUSION_GLSL}`);
  source = replaceOnce(source, '#include <lights_fragment_begin>', buildSunLightChunk());
  source = replaceOnce(
    source,
    '#include <aomap_fragment>',
    `#include <aomap_fragment>
    float screenOcclusion = wfScreenOcclusion();
    reflectedLight.indirectDiffuse *= screenOcclusion;
    reflectedLight.indirectSpecular *= screenOcclusion;
    // Tight corners lose a little direct light as well, which grounds objects in full sun
    reflectedLight.directDiffuse *= mix(1.0, screenOcclusion, 0.55);`,
  );
  shader.fragmentShader = source;
}
