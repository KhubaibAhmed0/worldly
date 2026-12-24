import * as THREE from 'three';

export interface HazeUniforms {
  uHazeColor: { value: THREE.Color };
  uHazeSunColor: { value: THREE.Color };
  uHazeSunDir: { value: THREE.Vector3 };
  uHazeStrength: { value: number };
  uHazeWorldSize: { value: number };
}

export function createHazeUniforms(): HazeUniforms {
  return {
    uHazeColor: { value: new THREE.Color('#a4ddff') },
    uHazeSunColor: { value: new THREE.Color('#fff6dc') },
    uHazeSunDir: { value: new THREE.Vector3(0.5, 0.6, 0.5).normalize() },
    uHazeStrength: { value: 0.4 },
    uHazeWorldSize: { value: 1280 },
  };
}

const HAZE_GLSL = `
  uniform vec3 uHazeColor;
  uniform vec3 uHazeSunColor;
  uniform vec3 uHazeSunDir;
  uniform float uHazeStrength;
  uniform float uHazeWorldSize;
  varying vec3 vHazePos;

  // Applied in linear space before tone mapping, like the sky and water, so distance fades into the sky
  vec3 wfApplyHaze(vec3 color) {
    vec3 toPoint = vHazePos - cameraPosition;
    float dist = length(toPoint);
    float sizeRatio = max(1.0, uHazeWorldSize / 1280.0);
    float amount = 1.0 - exp(-max(dist - 160.0 * sizeRatio, 0.0) * 0.00095 * uHazeStrength / sizeRatio);
    amount *= 0.5 + 0.5 * exp(-max(vHazePos.y - 60.0, 0.0) * 0.0035);
    float glow = pow(max(dot(toPoint / max(dist, 0.001), uHazeSunDir), 0.0), 5.0);
    return mix(color, mix(uHazeColor, uHazeSunColor, glow * 0.4), min(amount, 0.8));
  }
`;

type CompiledShader = Parameters<THREE.Material['onBeforeCompile']>[0];

/** Replaces the built-in fog of a standard material with the shared height-aware haze. */
export function injectHaze(shader: CompiledShader, haze: HazeUniforms): void {
  Object.assign(shader.uniforms, haze);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vHazePos;')
    .replace(
      '#include <project_vertex>',
      `#include <project_vertex>
      vec4 hazeWorld = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        hazeWorld = instanceMatrix * hazeWorld;
      #endif
      vHazePos = (modelMatrix * hazeWorld).xyz;`,
    );
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${HAZE_GLSL}`)
    .replace(
      '#include <opaque_fragment>',
      'outgoingLight = wfApplyHaze(outgoingLight);\n#include <opaque_fragment>',
    )
    .replace('#include <fog_fragment>', '');
}
