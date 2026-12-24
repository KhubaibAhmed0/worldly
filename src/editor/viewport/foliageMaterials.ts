import * as THREE from 'three';
import { injectSceneLighting, type SceneUniforms } from './sceneLighting';
import { createFoliageAtlas, MASKED_MATERIAL_SETTINGS } from './foliageTextures';

export type FoliageMaterialKind = 'foliage' | 'rock';

export interface FoliageMaterials {
  materials: Record<FoliageMaterialKind, THREE.MeshStandardMaterial>;
  uTime: { value: number };
  dispose: () => void;
}

export function createFoliageMaterials(scene: SceneUniforms): FoliageMaterials {
  const uTime = { value: 0 };
  const atlas = createFoliageAtlas();

  const create = (kind: FoliageMaterialKind): THREE.MeshStandardMaterial => {
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: kind === 'rock' ? 0.94 : 0.82,
      metalness: 0,
      ...(kind === 'rock' ? {} : { map: atlas, ...MASKED_MATERIAL_SETTINGS }),
    });
    material.onBeforeCompile = (shader) => {
      injectSceneLighting(shader, scene);
      shader.uniforms.uTime = uTime;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          attribute float aLeaf;
          uniform float uTime;
          varying float vLeaf;
          varying vec3 vLocalPos;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vLeaf = aLeaf;
          vLocalPos = position;
          ${
            kind === 'rock'
              ? ''
              : `#ifdef USE_INSTANCING
            float phase = instanceMatrix[3][0] * 0.05 + instanceMatrix[3][2] * 0.04;
            float bend = max(position.y - 1.0, 0.0);
            float gust = sin(uTime * 1.1 + phase) + 0.5 * sin(uTime * 2.7 + phase * 2.3 + position.x);
            transformed.xz += vec2(0.011, 0.006) * bend * gust;
          #endif`
          }`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying float vLeaf;
          varying vec3 vLocalPos;
          float leafHash(vec3 p) {
            p = fract(p * 0.3183099 + vec3(0.1, 0.23, 0.37));
            p *= 17.0;
            return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
          }
          float leafNoise(vec3 p) {
            vec3 i = floor(p);
            vec3 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(mix(leafHash(i), leafHash(i + vec3(1, 0, 0)), f.x),
                  mix(leafHash(i + vec3(0, 1, 0)), leafHash(i + vec3(1, 1, 0)), f.x), f.y),
              mix(mix(leafHash(i + vec3(0, 0, 1)), leafHash(i + vec3(1, 0, 1)), f.x),
                  mix(leafHash(i + vec3(0, 1, 1)), leafHash(i + vec3(1, 1, 1)), f.x), f.y),
              f.z);
          }`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          float nearFade = 1.0 - smoothstep(160.0, 420.0, length(vViewPosition));
          ${
            kind === 'rock'
              ? 'if (nearFade > 0.0) diffuseColor.rgb *= mix(1.0, 0.8 + 0.4 * leafNoise(vLocalPos * vec3(2.2, 4.5, 2.2)), nearFade);'
              : 'if (vLeaf > 0.5 && nearFade > 0.0) diffuseColor.rgb *= mix(1.0, 0.62 + 0.76 * leafNoise(vLocalPos * 2.6), nearFade);'
          }`,
        );
      if (kind !== 'rock') {
        // Authored normals point up on both faces, so undo the back-face flip
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <normal_fragment_begin>',
          '#include <normal_fragment_begin>\nnormal = normalize(vNormal);',
        );
      }
    };
    material.customProgramCacheKey = () => `worldforge-${kind}-v3`;
    return material;
  };

  const materials = { foliage: create('foliage'), rock: create('rock') };
  return {
    materials,
    uTime,
    dispose: () => {
      Object.values(materials).forEach((m) => m.dispose());
      atlas.dispose();
    },
  };
}
