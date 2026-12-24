import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { BuildingKind, LandscapeCategory } from '../../core';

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

export function createPineGeometry(): THREE.BufferGeometry {
  const trunk = new THREE.CylinderGeometry(0.42, 0.78, 5.2, 6);
  trunk.translate(0, 1.8, 0);

  const tier1 = new THREE.ConeGeometry(4.0, 6.4, 8);
  tier1.translate(0, 5.4, 0);

  const tier2 = new THREE.ConeGeometry(3.2, 5.8, 8);
  tier2.translate(0, 8.6, 0);

  const tier3 = new THREE.ConeGeometry(2.2, 4.9, 8);
  tier3.translate(0, 11.4, 0);

  const tier4 = new THREE.ConeGeometry(1.25, 3.4, 7);
  tier4.translate(0, 13.7, 0);

  return combineParts([
    paintGeometry(trunk, '#5c3c24'),
    paintGeometry(tier1, '#195432'),
    paintGeometry(tier2, '#216b3c'),
    paintGeometry(tier3, '#2d8246'),
    paintGeometry(tier4, '#3c9652'),
  ]);
}

export function createOakGeometry(): THREE.BufferGeometry {
  const trunk = new THREE.CylinderGeometry(0.55, 0.95, 5.2, 6);
  trunk.translate(0, 2.0, 0);

  const c1 = new THREE.IcosahedronGeometry(3.7, 1);
  c1.scale(1.18, 0.88, 1.16);
  c1.translate(0, 7.2, 0);

  const c2 = new THREE.IcosahedronGeometry(2.6, 1);
  c2.translate(2.1, 6.2, 1.2);

  const c3 = new THREE.IcosahedronGeometry(2.5, 1);
  c3.translate(-1.9, 6.4, -1.1);

  const c4 = new THREE.IcosahedronGeometry(2.1, 1);
  c4.translate(0.3, 8.8, -0.6);

  return combineParts([
    paintGeometry(trunk, '#684426'),
    paintGeometry(c1, '#398a30'),
    paintGeometry(c2, '#59a834'),
    paintGeometry(c3, '#2b7328'),
    paintGeometry(c4, '#76be3c'),
  ]);
}

export function createBushGeometry(): THREE.BufferGeometry {
  const b1 = new THREE.IcosahedronGeometry(1.65, 1);
  b1.scale(1.3, 0.72, 1.15);
  b1.translate(0, 0.9, 0);

  const b2 = new THREE.IcosahedronGeometry(1.2, 0);
  b2.translate(1.0, 0.7, 0.55);

  return combineParts([paintGeometry(b1, '#3e8c32'), paintGeometry(b2, '#62b03a')]);
}

/**
 * Lightweight 15-triangle grass tuft cluster (5 radiating arched blades) with
 * dark-root to sunlit-tip vertex colors for subtle close-to-medium meadow depth.
 */
export function createGrassTuftGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const rootCol = new THREE.Color('#23421d');
  const midCol = new THREE.Color('#44742a');
  const tipCol = new THREE.Color('#6fa03b');

  const bladeCount = 5;
  for (let b = 0; b < bladeCount; b++) {
    const angle = (b / bladeCount) * Math.PI * 2 + (b % 2) * 0.32;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const px = -sinA;
    const pz = cosA;
    const ox = cosA * (0.28 + (b % 3) * 0.14);
    const oz = sinA * (0.28 + (b % 3) * 0.14);

    const h = 1.45 + (b % 3) * 0.34;
    const wBase = 0.24;
    const wMid = 0.15;
    const leanMid = 0.28;
    const leanTip = 0.72 + (b % 2) * 0.18;

    const bL = [ox - px * wBase, 0, oz - pz * wBase] as const;
    const bR = [ox + px * wBase, 0, oz + pz * wBase] as const;
    const mL = [ox + cosA * leanMid - px * wMid, h * 0.56, oz + sinA * leanMid - pz * wMid] as const;
    const mR = [ox + cosA * leanMid + px * wMid, h * 0.56, oz + sinA * leanMid + pz * wMid] as const;
    const tip = [ox + cosA * leanTip, h, oz + sinA * leanTip] as const;

    const pushVert = (v: readonly [number, number, number], col: THREE.Color, ny: number) => {
      positions.push(v[0], v[1], v[2]);
      // Soft upward-biased normals prevent harsh flat-card lighting flips
      normals.push(cosA * 0.28, ny, sinA * 0.28);
      colors.push(col.r, col.g, col.b);
    };

    // Lower quad (2 triangles) + tapered tip triangle = 3 triangles per blade
    pushVert(bL, rootCol, 0.85);
    pushVert(bR, rootCol, 0.85);
    pushVert(mR, midCol, 0.94);

    pushVert(bL, rootCol, 0.85);
    pushVert(mR, midCol, 0.94);
    pushVert(mL, midCol, 0.94);

    pushVert(mL, midCol, 0.94);
    pushVert(mR, midCol, 0.94);
    pushVert(tip, tipCol, 1.0);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

export function createGrassTuftMaterial(): {
  material: THREE.MeshStandardMaterial;
  uTime: { value: number };
  uFadeStart: { value: number };
  uFadeEnd: { value: number };
} {
  const uTime = { value: 0 };
  const uFadeStart = { value: 190 };
  const uFadeEnd = { value: 320 };

  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.86,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });

  material.onBeforeCompile = (shader) => {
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
  };
  material.customProgramCacheKey = () => 'worldforge-grass-tuft-v1';

  return { material, uTime, uFadeStart, uFadeEnd };
}

export function createRockGeometry(hex = '#8a8985'): THREE.BufferGeometry {
  const geo = new THREE.DodecahedronGeometry(2.1, 1);
  const pos = geo.attributes.position!;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const jitter = 0.8 + 0.34 * Math.abs(Math.sin(x * 2.9 + z * 2.1 + y * 1.9));
    pos.setXYZ(i, x * jitter * 1.25, y * jitter * 0.68, z * jitter * 1.1);
  }
  geo.translate(0, 0.55, 0);
  return combineParts([paintGeometry(geo, hex)]);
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
      zenith: '#0a5ec2',
      horizon: '#e8cfa8',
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

      float hash(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        mat2 m = mat2(0.8, 0.6, -0.6, 0.8);
        for (int i = 0; i < 4; i++) {
          v += noise(p) * a;
          p = m * p * 2.02;
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec3 dir = normalize(vWorldDir);
        float h = dir.y;
        // Rich electric cerulean sky right down to low vista horizon (References A, B, C)
        vec3 sky = h >= 0.0
          ? mix(uHorizonColor, uZenithColor, pow(clamp(h, 0.0, 1.0), 0.30))
          : mix(uHorizonColor, uGroundColor, clamp(-h * 3.5, 0.0, 1.0));

        // High-contrast stylized fluffy cumulus clouds visible in low Vista angles
        if (h > 0.015) {
          vec2 cloudUv = dir.xz / (h + 0.18) * 0.92 + vec2(uTime * 0.006, uTime * 0.003);
          float c1 = fbm(cloudUv);
          float c2 = fbm(cloudUv * 2.2 + vec2(4.2, -2.7));
          float cloudShape = smoothstep(0.42, 0.62, c1 * 0.72 + c2 * 0.28);
          float horizonFade = smoothstep(0.015, 0.10, h) * (1.0 - smoothstep(0.68, 0.94, h));
          float cloudMask = cloudShape * horizonFade;

          float sunAlign = max(dot(dir, normalize(uSunDir)), 0.0);
          vec3 cloudShadow = mix(uZenithColor * 0.55 + vec3(0.32), vec3(0.70, 0.84, 0.98), 0.55);
          vec3 cloudLit = vec3(1.0, 0.995, 0.97) + vec3(0.14, 0.10, 0.04) * pow(sunAlign, 4.0);
          vec3 cloudCol = mix(cloudShadow, cloudLit, smoothstep(0.38, 0.72, c2 + sunAlign * 0.28));
          sky = mix(sky, cloudCol, cloudMask * 0.94);
        }

        // Luminous sunlit halo & crisp solar disc
        float sunAmt = max(dot(dir, normalize(uSunDir)), 0.0);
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
