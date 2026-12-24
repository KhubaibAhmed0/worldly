import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { BuildingKind, LandscapeCategory } from '../../core';
import { injectSceneLighting, type SceneUniforms } from './sceneLighting';
import { SKY_GLSL } from './skyShader';
import { createGrassMask, MASKED_MATERIAL_SETTINGS } from './foliageTextures';

function paintGeometry(geometry: THREE.BufferGeometry, hex: string): THREE.BufferGeometry {
  const nonIndexed = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  geometry.dispose();
  const count = nonIndexed.attributes.position!.count;
  // THREE.Color(hex) already converts sRGB -> linear when ColorManagement is enabled (no double gamma!)
  const color = new THREE.Color(hex);
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
  }
  nonIndexed.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  nonIndexed.deleteAttribute('uv');
  return nonIndexed;
}

function combineParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!merged) {
    throw new Error('Failed to merge procedural asset geometry');
  }
  merged.computeVertexNormals();
  return merged;
}

/**
 * Grass tuft made of three crossed cards. Each card carries dozens of alpha-masked blades, so a
 * tuft looks far denser than modeled blades while using only six triangles.
 */
export function createGrassTuftGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const root = new THREE.Color('#2f5524');
  const tip = new THREE.Color('#7fb145');
  const cards = 3;
  for (let i = 0; i < cards; i++) {
    const angle = (i / cards) * Math.PI + 0.3;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const half = 1.15 + i * 0.12;
    const height = 1.75 + i * 0.2;
    const lean = (i - 1) * 0.3;
    for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]] as const) {
      const side = (u - 0.5) * 2 * half;
      positions.push(cos * side - sin * lean * v, height * v - 0.05, sin * side + cos * lean * v);
      // Upward normals light the tuft like the ground around it
      normals.push(-sin * 0.2, 0.95, cos * 0.2);
      const c = v ? tip : root;
      colors.push(c.r, c.g, c.b);
      uvs.push(u, v);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

export function createGrassTuftMaterial(scene: SceneUniforms): {
  material: THREE.MeshStandardMaterial;
  uTime: { value: number };
  uFadeStart: { value: number };
  uFadeEnd: { value: number };
  dispose: () => void;
} {
  const uTime = { value: 0 };
  const uFadeStart = { value: 190 };
  const uFadeEnd = { value: 320 };
  const mask = createGrassMask();

  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.86,
    metalness: 0.0,
    map: mask,
    ...MASKED_MATERIAL_SETTINGS,
  });

  material.onBeforeCompile = (shader) => {
    injectSceneLighting(shader, scene);
    shader.uniforms.uTime = uTime;
    shader.uniforms.uFadeStart = uFadeStart;
    shader.uniforms.uFadeEnd = uFadeEnd;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform float uFadeStart;
        uniform float uFadeEnd;
        `,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec3 instOrigin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        float camDist = length(cameraPosition - instOrigin);
        float distScale = 1.0 - smoothstep(uFadeStart, uFadeEnd, camDist);
        float tipWeight = clamp(position.y / 1.8, 0.0, 1.0);
        float sway = sin(uTime * 1.9 + instOrigin.x * 0.17 + instOrigin.z * 0.13) * 0.18 * tipWeight * tipWeight;
        transformed.x += sway;
        transformed.z += sway * 0.55;
        transformed *= distScale;
        `,
      );
    // Blades keep their upward normals on both faces instead of turning black from behind
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      '#include <normal_fragment_begin>\nnormal = normalize(vNormal);',
    );
  };
  material.customProgramCacheKey = () => 'worldforge-grass-tuft-v4';

  const dispose = () => {
    material.dispose();
    mask.dispose();
  };
  return { material, uTime, uFadeStart, uFadeEnd, dispose };
}

function createHouseUnitGeometry(roofHex: string, wallHex: string): THREE.BufferGeometry {
  const plinth = new THREE.BoxGeometry(1.04, 0.35, 1.04);
  plinth.translate(0, -0.05, 0);

  const body = new THREE.BoxGeometry(1.0, 0.65, 1.0);
  body.translate(0, 0.42, 0);

  const roof = new THREE.ConeGeometry(0.84, 0.55, 4);
  roof.rotateY(Math.PI * 0.25);
  roof.translate(0, 1.02, 0);

  return combineParts([
    paintGeometry(plinth, '#757069'),
    paintGeometry(body, wallHex),
    paintGeometry(roof, roofHex),
  ]);
}

export function createBuildingGeometryMap(): Record<BuildingKind, THREE.BufferGeometry> {
  const keepBase = new THREE.BoxGeometry(1.12, 0.3, 1.12);
  keepBase.translate(0, -0.06, 0);
  const keepBody = new THREE.BoxGeometry(0.96, 0.72, 0.96);
  keepBody.translate(0, 0.42, 0);
  const keepCrown = new THREE.BoxGeometry(1.08, 0.14, 1.08);
  keepCrown.translate(0, 0.82, 0);
  const keepRoof = new THREE.ConeGeometry(0.68, 0.42, 4);
  keepRoof.rotateY(Math.PI * 0.25);
  keepRoof.translate(0, 1.08, 0);
  const keep = combineParts([
    paintGeometry(keepBase, '#6a6863'),
    paintGeometry(keepBody, '#98948c'),
    paintGeometry(keepCrown, '#7c7870'),
    paintGeometry(keepRoof, '#335270'),
  ]);

  const towerBase = new THREE.CylinderGeometry(0.54, 0.62, 0.92, 8);
  towerBase.translate(0, 0.34, 0);
  const towerRim = new THREE.CylinderGeometry(0.62, 0.56, 0.16, 8);
  towerRim.translate(0, 0.84, 0);
  const towerCap = new THREE.ConeGeometry(0.66, 0.4, 8);
  towerCap.translate(0, 1.12, 0);
  const tower = combineParts([
    paintGeometry(towerBase, '#8f8b84'),
    paintGeometry(towerRim, '#74706a'),
    paintGeometry(towerCap, '#355472'),
  ]);

  const wallBody = new THREE.BoxGeometry(1.0, 1.15, 1.0);
  wallBody.translate(0, 0.35, 0);
  const wallTop = new THREE.BoxGeometry(1.18, 0.18, 1.0);
  wallTop.translate(0, 0.96, 0);
  const wall_segment = combineParts([
    paintGeometry(wallBody, '#8b8780'),
    paintGeometry(wallTop, '#73706a'),
  ]);

  const hall = createHouseUnitGeometry('#3d5a78', '#ebe2d0');
  const house = createHouseUnitGeometry('#b84d35', '#f0e7d5');
  const barn = createHouseUnitGeometry('#c99744', '#8b6340');

  return { keep, tower, wall_segment, hall, house, barn };
}

export interface SkyPalette {
  zenith: string;
  horizon: string;
  ground: string;
  sunLight: string;
  hemiSky: string;
  hemiGround: string;
}

export function getSkyPaletteForCategory(category: LandscapeCategory): SkyPalette {
  if (category === 'desert') {
    return {
      zenith: '#1583c9',
      horizon: '#e9dfc6',
      ground: '#b88558',
      sunLight: '#ffefd0',
      hemiSky: '#a8d8ff',
      hemiGround: '#a86b43',
    };
  }
  if (category === 'tropical') {
    return {
      zenith: '#0068d6',
      horizon: '#9fe2fa',
      ground: '#4a857e',
      sunLight: '#fff6d8',
      hemiSky: '#9fe6ff',
      hemiGround: '#4a7a56',
    };
  }
  if (category === 'temperate') {
    return {
      zenith: '#006ce0',
      horizon: '#b3e3ff',
      ground: '#6c9178',
      sunLight: '#fff5d4',
      hemiSky: '#b5e6ff',
      hemiGround: '#597a4f',
    };
  }
  // Alpine & Island: electric sunlit azure sky (Reference A)
  return {
    zenith: '#005fd4',
    horizon: '#a4ddff',
    ground: '#5d84a6',
    sunLight: '#fff6dc',
    hemiSky: '#9cd8ff',
    hemiGround: '#566f8a',
  };
}

export function createSkyDome(): {
  mesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  setSunDirection: (dir: THREE.Vector3) => void;
  setPalette: (palette: SkyPalette) => void;
  setTime: (t: number) => void;
} {
  const uniforms = {
    uSunDir: { value: new THREE.Vector3(0.5, 0.6, 0.5).normalize() },
    uZenithColor: { value: new THREE.Color('#0f7ce8') },
    uHorizonColor: { value: new THREE.Color('#c7ecff') },
    uGroundColor: { value: new THREE.Color('#5d84a6') },
    uTime: { value: 0 },
  };

  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms,
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vWorldDir = normalize(position);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform vec3 uZenithColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uGroundColor;
      uniform float uTime;
      varying vec3 vWorldDir;

      ${SKY_GLSL}

      void main() {
        vec3 dir = normalize(vWorldDir);
        vec3 sunDir = normalize(uSunDir);
        vec3 sky = dir.y >= 0.0
          ? wfSkyColor(dir, sunDir, uZenithColor, uHorizonColor, uTime)
          : mix(uHorizonColor, uGroundColor, clamp(-dir.y * 3.5, 0.0, 1.0));

        // Luminous sunlit halo & crisp solar disc
        float sunAmt = max(dot(dir, sunDir), 0.0);
        sky += vec3(1.0, 0.95, 0.82) * (pow(sunAmt, 14.0) * 0.26 + pow(sunAmt, 360.0) * 1.45);

        gl_FragColor = vec4(sky, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const geometry = new THREE.SphereGeometry(8500, 32, 16);
  const mesh = new THREE.Mesh(geometry, material);

  return {
    mesh,
    setSunDirection: (dir: THREE.Vector3) => {
      uniforms.uSunDir.value.copy(dir).normalize();
    },
    setPalette: (palette: SkyPalette) => {
      uniforms.uZenithColor.value.set(palette.zenith);
      uniforms.uHorizonColor.value.set(palette.horizon);
      uniforms.uGroundColor.value.set(palette.ground);
    },
    setTime: (t: number) => {
      uniforms.uTime.value = t;
    },
  };
}
