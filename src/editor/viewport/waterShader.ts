import * as THREE from 'three';
import { SKY_GLSL } from './skyShader';
import { getRippleTexture, WATER_FLOW_GLSL } from './waterFlow';

export type WaterSurfaceType = 'lake' | 'river' | 'ocean';

const WATER_TYPE_TO_INT: Record<WaterSurfaceType, number> = {
  lake: 0,
  river: 1,
  ocean: 2,
};

export interface WaterTypeConfig {
  flowSpeed: number;
  waveScale: number;
  waveHeight: number;
  normalStrength: number;
  reflectStrength: number;
  distortion: number;
  foamIntensity: number;
  clarityDepthMeters: number;
  baseOpacity: number;
}

export const WATER_TYPE_CONFIGS: Record<WaterSurfaceType, WaterTypeConfig> = {
  lake: {
    flowSpeed: 0.42,
    waveScale: 0.072,
    waveHeight: 0.1,
    normalStrength: 0.155,
    reflectStrength: 0.64,
    distortion: 0.018,
    foamIntensity: 0.36,
    clarityDepthMeters: 8.5,
    baseOpacity: 0.9,
  },
  river: {
    flowSpeed: 1.55,
    waveScale: 0.15,
    waveHeight: 0.05,
    normalStrength: 0.17,
    reflectStrength: 0.56,
    distortion: 0.018,
    foamIntensity: 0.46,
    clarityDepthMeters: 4.6,
    baseOpacity: 0.8,
  },
  ocean: {
    flowSpeed: 0.78,
    waveScale: 0.048,
    waveHeight: 0.78,
    normalStrength: 0.2,
    reflectStrength: 0.66,
    distortion: 0.022,
    foamIntensity: 0.48,
    clarityDepthMeters: 16.0,
    baseOpacity: 0.9,
  },
};

export interface StylizedWaterUniforms {
  uTime: { value: number };
  uWaterType: { value: number };
  uQualityTier: { value: number };
  uShallowColor: { value: THREE.Color };
  uMidColor: { value: THREE.Color };
  uDeepColor: { value: THREE.Color };
  uSkyColor: { value: THREE.Color };
  uHorizonColor: { value: THREE.Color };
  uSunColor: { value: THREE.Color };
  uSunDir: { value: THREE.Vector3 };
  uFlowSpeed: { value: number };
  uWaveScale: { value: number };
  uWaveHeight: { value: number };
  uNormalStrength: { value: number };
  uReflectStrength: { value: number };
  uDistortion: { value: number };
  uFoamIntensity: { value: number };
  uClarityDepth: { value: number };
  uOpacity: { value: number };
  uWorldSize: { value: number };
  uMaxElev: { value: number };
  uAerialStrength: { value: number };
  uReflectMap: { value: THREE.Texture | null };
  uReflectMatrix: { value: THREE.Matrix4 };
  uReflectPlaneY: { value: number };
  uHasPlanarReflect: { value: number };
  uTerrainDataTex: { value: THREE.Texture | null };
  uHasTerrainTex: { value: number };
  uRippleTex: { value: THREE.Texture };
  uFlowTex: { value: THREE.Texture | null };
  uHasFlow: { value: number };
}

export interface WaterMaterialBundle {
  type: WaterSurfaceType;
  material: THREE.ShaderMaterial;
  uniforms: StylizedWaterUniforms;
  syncTint: (waterTintHex: string) => void;
  dispose: () => void;
}

const DUMMY_TEX_DATA = new Uint8Array([0, 0, 0, 255]);
let sharedFallbackTexture: THREE.DataTexture | null = null;

function getFallbackTexture(): THREE.DataTexture {
  if (!sharedFallbackTexture) {
    sharedFallbackTexture = new THREE.DataTexture(DUMMY_TEX_DATA, 1, 1, THREE.RGBAFormat);
    sharedFallbackTexture.needsUpdate = true;
  }
  return sharedFallbackTexture;
}

/**
 * Derives a natural, jewel-toned stylized depth palette from the user's waterTintHex
 * without producing washed-out pastel cyan.
 */
export function deriveWaterDepthPalette(waterTintHex: string, type: WaterSurfaceType): {
  shallow: THREE.Color;
  mid: THREE.Color;
  deep: THREE.Color;
} {
  const base = new THREE.Color(waterTintHex);
  const hsl = { h: 0, s: 0, l: 0 };
  base.getHSL(hsl);

  // High-chroma linear-space palette so colorspace_fragment gamma yields vibrant turquoise -> deep blue without milky washout
  const shallow = new THREE.Color().setHSL(
    (hsl.h - 0.05 + 1) % 1,
    Math.min(0.9, Math.max(0.68, hsl.s * 1.05)),
    type === 'ocean' ? 0.3 : 0.34,
  );
  const mid = new THREE.Color().setHSL(
    (hsl.h + 0.012) % 1,
    Math.min(0.92, Math.max(0.7, hsl.s * 1.08)),
    type === 'ocean' ? 0.14 : 0.16,
  );
  const deep = new THREE.Color().setHSL(
    (hsl.h + 0.048) % 1,
    Math.min(0.88, Math.max(0.66, hsl.s * 1.02)),
    type === 'ocean' ? 0.045 : 0.055,
  );

  return { shallow, mid, deep };
}

export const WATER_NOISE_GLSL = `
float wfHash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.53);
  return fract(p.x * p.y);
}

// Smooth value noise returning (value, d/dx, d/dy) for analytical surface normals
vec3 wfNoiseD(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);

  float a = wfHash21(i);
  float b = wfHash21(i + vec2(1.0, 0.0));
  float c = wfHash21(i + vec2(0.0, 1.0));
  float d = wfHash21(i + vec2(1.0, 1.0));

  float k0 = a;
  float k1 = b - a;
  float k2 = c - a;
  float k3 = a - b - c + d;

  float val = k0 + k1 * u.x + k2 * u.y + k3 * u.x * u.y;
  vec2 grad = du * vec2(k1 + k3 * u.y, k2 + k3 * u.x);
  return vec3(val, grad);
}

float wfFbm2(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  v += wfNoiseD(p).x * a; p = rot * p * 2.03; a *= 0.5;
  v += wfNoiseD(p).x * a; p = rot * p * 2.03; a *= 0.5;
  v += wfNoiseD(p).x * a;
  return v * 1.142857;
}
`;

export function createWaterMaterial(options: {
  type: WaterSurfaceType;
  waterTintHex: string;
  qualityTier?: number;
}): WaterMaterialBundle {
  const cfg = WATER_TYPE_CONFIGS[options.type];
  const palette = deriveWaterDepthPalette(options.waterTintHex, options.type);
  const fallbackTex = getFallbackTexture();

  const uniforms: StylizedWaterUniforms = {
    uTime: { value: 0 },
    uWaterType: { value: WATER_TYPE_TO_INT[options.type] },
    uQualityTier: { value: options.qualityTier ?? 1 },
    uShallowColor: { value: palette.shallow },
    uMidColor: { value: palette.mid },
    uDeepColor: { value: palette.deep },
    uSkyColor: { value: new THREE.Color('#005fd4') },
    uHorizonColor: { value: new THREE.Color('#a4ddff') },
    uSunColor: { value: new THREE.Color('#fff6dc') },
    uSunDir: { value: new THREE.Vector3(0.5, 0.6, 0.5).normalize() },
    uFlowSpeed: { value: cfg.flowSpeed },
    uWaveScale: { value: cfg.waveScale },
    uWaveHeight: { value: cfg.waveHeight },
    uNormalStrength: { value: cfg.normalStrength },
    uReflectStrength: { value: cfg.reflectStrength },
    uDistortion: { value: cfg.distortion },
    uFoamIntensity: { value: cfg.foamIntensity },
    uClarityDepth: { value: cfg.clarityDepthMeters },
    uOpacity: { value: cfg.baseOpacity },
    uWorldSize: { value: 1280 },
    uMaxElev: { value: 400 },
    uAerialStrength: { value: 0.42 },
    uReflectMap: { value: fallbackTex },
    uReflectMatrix: { value: new THREE.Matrix4() },
    uReflectPlaneY: { value: 0 },
    uHasPlanarReflect: { value: 0 },
    uTerrainDataTex: { value: fallbackTex },
    uHasTerrainTex: { value: 0 },
    uRippleTex: { value: getRippleTexture() },
    uFlowTex: { value: fallbackTex },
    uHasFlow: { value: 0 },
  };

  const material = new THREE.ShaderMaterial({
    transparent: true,
    // Air effects are traced from scene depth and must end at the surface, not at the lake bed
    depthWrite: true,
    side: options.type === 'river' ? THREE.DoubleSide : THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: -0.5,
    polygonOffsetUnits: -1,
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
    vertexShader: `
      attribute float aDepth;
      attribute float aFlowRate;
      attribute float aFade;

      uniform float uTime;
      uniform float uWaterType;
      uniform float uQualityTier;
      uniform float uWaveHeight;
      uniform float uWaveScale;
      uniform float uFlowSpeed;
      uniform mat4 uReflectMatrix;

      varying vec3 vWorldPos;
      varying vec2 vUv;
      varying float vDepth;
      varying float vFlowRate;
      varying float vFade;
      varying float vWaveCrest;
      varying vec4 vReflectCoord;

      void main() {
        vUv = uv;
        vDepth = aDepth;
        vFlowRate = aFlowRate;
        vFade = aFade;

        vec4 wp = modelMatrix * vec4(position, 1.0);
        float crest = 0.0;

        // Multi-directional Gerstner-style surface displacement for open oceans and gentle swells for lakes
        if (uWaveHeight > 0.001 && uWaterType != 1.0) {
          float camDist = length(cameraPosition - wp.xyz);
          float distAtten = 1.0 - smoothstep(180.0, 900.0, camDist);
          float depthAtten = smoothstep(0.02, 0.32, aDepth);
          float amp = uWaveHeight * distAtten * depthAtten;

          if (amp > 0.002) {
            float t = uTime * (0.95 + uFlowSpeed * 0.55);
            vec2 p = wp.xz;

            vec2 d1 = normalize(vec2(0.86, 0.51));
            vec2 d2 = normalize(vec2(-0.58, 0.81));
            float k1 = uWaveScale * 1.15;
            float k2 = uWaveScale * 1.72;

            float ph1 = dot(p, d1) * k1 + t * 1.35;
            float ph2 = dot(p, d2) * k2 - t * 1.08;

            float yDisp = sin(ph1) * 0.58 + sin(ph2) * 0.34;
            vec2 xzDisp = d1 * cos(ph1) * 0.32 + d2 * cos(ph2) * 0.22;

            if (uQualityTier > 0.5 && uWaterType > 1.5) {
              vec2 d3 = normalize(vec2(0.24, -0.97));
              float ph3 = dot(p, d3) * (uWaveScale * 2.55) + t * 1.85;
              yDisp += sin(ph3) * 0.18;
              xzDisp += d3 * cos(ph3) * 0.12;
            }

            wp.y += yDisp * amp;
            wp.xz += xzDisp * amp * 0.55;
            crest = clamp(yDisp * 0.5 + 0.5, 0.0, 1.0);
          }
        }

        vWaveCrest = crest;
        vWorldPos = wp.xyz;
        vReflectCoord = uReflectMatrix * vec4(wp.xyz, 1.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uWaterType;
      uniform float uQualityTier;
      uniform vec3 uShallowColor;
      uniform vec3 uMidColor;
      uniform vec3 uDeepColor;
      uniform vec3 uSkyColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uSunColor;
      uniform vec3 uSunDir;
      uniform float uFlowSpeed;
      uniform float uWaveScale;
      uniform float uNormalStrength;
      uniform float uReflectStrength;
      uniform float uDistortion;
      uniform float uFoamIntensity;
      uniform float uClarityDepth;
      uniform float uOpacity;
      uniform float uWorldSize;
      uniform float uMaxElev;
      uniform float uAerialStrength;
      uniform sampler2D uReflectMap;
      uniform float uReflectPlaneY;
      uniform float uHasPlanarReflect;
      uniform sampler2D uTerrainDataTex;
      uniform float uHasTerrainTex;

      varying vec3 vWorldPos;
      varying vec2 vUv;
      varying float vDepth;
      varying float vFlowRate;
      varying float vFade;
      varying float vWaveCrest;
      varying vec4 vReflectCoord;

      ${WATER_NOISE_GLSL}
      ${WATER_FLOW_GLSL}
      ${SKY_GLSL}

      const mat2 ROT_A = mat2(0.848, 0.530, -0.530, 0.848);
      const float MIN_SKY_REFLECTION = 0.24;
      const mat2 ROT_C = mat2(-0.342, 0.940, -0.940, -0.342);

      // The same sky as the dome, with a softer sun so it cannot burn white patches into the water
      vec3 evalAnalyticalSky(vec3 dir, vec3 sunDir) {
        vec3 sky = wfSkyColor(dir, sunDir, uSkyColor, uHorizonColor, uTime);
        float sunAmt = max(dot(dir, sunDir), 0.0);
        sky += uSunColor * (pow(sunAmt, 24.0) * 0.14 + pow(sunAmt, 180.0) * 0.35);
        return sky;
      }

      // Lightweight 3D heightmap silhouette raymarch for rivers & secondary lakes away from active planar target
      vec3 evalFallbackReflection(vec3 origin, vec3 reflDir, vec3 sunDir) {
        vec3 skyCol = evalAnalyticalSky(reflDir, sunDir);
        if (uHasTerrainTex < 0.5 || uQualityTier < 0.5) {
          return skyCol;
        }

        vec3 R = normalize(vec3(reflDir.x, max(reflDir.y, 0.025), reflDir.z));
        for (int i = 0; i < 6; i++) {
          float fi = float(i);
          float d = 24.0 + fi * 38.0 + fi * fi * 16.0;
          vec3 p = origin + R * d;
          vec2 tUv = p.xz / uWorldSize + 0.5;
          if (tUv.x < 0.01 || tUv.x > 0.99 || tUv.y < 0.01 || tUv.y > 0.99) {
            break;
          }
          vec4 td = texture2D(uTerrainDataTex, tUv);
          float terrY = td.r * uMaxElev;
          if (terrY > p.y + 1.5) {
            float cls = td.a;
            vec3 sandC = vec3(0.46, 0.36, 0.22);
            vec3 grassC = vec3(0.08, 0.22, 0.08);
            vec3 rockC = vec3(0.16, 0.17, 0.19);
            vec3 snowC = vec3(0.76, 0.84, 0.94);

            vec3 surf = cls < 0.20
              ? sandC
              : (cls < 0.52 ? grassC : (cls < 0.85 ? rockC : snowC));

            float sunLit = 0.42 + 0.68 * max(dot(normalize(vec3(-R.x, 0.75, -R.z)), sunDir), 0.0);
            vec3 hitCol = surf * sunLit;
            float haze = clamp(1.0 - exp(-d * 0.0011), 0.0, 0.62);
            return mix(hitCol, uHorizonColor, haze);
          }
        }
        return skyCol;
      }

      // River patterns in the river's own frame: across the channel, and in seconds of travel along it
      vec4 wfRiverStreaks() {
        return wfRipple(vec2((vUv.x - 0.5) * 1.3, (vUv.y - uTime) * 0.07));
      }

      // Distance-adaptive multi-scale wave normal: broad swells from above, fine ripples only up close
      vec3 evalWaveNormalAndHeight(
        vec2 world,
        vec3 flow,
        vec4 phases,
        float closeDetail,
        float medDetail,
        float macroDetail,
        float aerialFactor,
        out float waveVal,
        out float windPatch
      ) {
        windPatch = wfFbm2(world * 0.0085 + vec2(uTime * 0.013, -uTime * 0.010));
        vec2 grad = vec2(0.0);
        float height = 0.0;

        if (uWaterType > 0.5 && uWaterType < 1.5) {
          // RIVER: everything rides the current; long streaks show its direction from further away
          vec4 broad = wfFlowRipple(world, 17.0, flow.xy, phases);
          vec4 streaks = wfRiverStreaks();
          vec2 along = normalize(flow.xy + vec2(1e-4, 0.0));
          grad = broad.xy * 0.62 + vec2(-along.y, along.x) * streaks.x * 0.6 + along * streaks.y * 0.25;
          height = broad.z * 0.6 + streaks.z * 0.4;
          if (medDetail > 0.01) {
            vec4 medium = wfFlowRipple(world, 6.2, flow.xy, phases);
            grad += medium.xy * 0.62 * medDetail;
            height = mix(height, medium.z, 0.3 * medDetail);
          }
          if (uQualityTier > 0.5 && closeDetail > 0.01) {
            grad += wfFlowRipple(world, 2.3, flow.xy, phases).xy * 0.42 * closeDetail;
          }
          grad *= (1.0 + flow.z * 1.1) * mix(1.0, 0.45, aerialFactor);
        } else {
          // LAKE & OCEAN: two crossing wind swells, with smaller waves that also drift on the current
          vec2 wind = vec2(0.82, 0.57) * uTime * uFlowSpeed;
          float tile = 6.5 / uWaveScale;
          vec4 swellA = wfRipple((world - wind) / tile);
          vec4 swellB = wfRipple(ROT_A * (world + wind.yx * vec2(-0.7, 0.8)) / (tile * 0.62));
          grad = (swellA.xy * 0.85 + (swellB.xy * ROT_A) * 0.6) * macroDetail;
          height = swellA.z * 0.6 + swellB.z * 0.4;
          if (medDetail > 0.01) {
            vec4 medium = wfFlowRipple(world - wind * 0.8, tile * 0.27, flow.xy, phases);
            grad += medium.xy * 0.62 * medDetail;
            height = mix(height, medium.z, 0.22 * medDetail);
          }
          if (uQualityTier > 0.5 && closeDetail > 0.01) {
            grad += (wfFlowRipple(ROT_C * (world + wind * 0.5), tile * 0.095, ROT_C * flow.xy, phases).xy * ROT_C) * 0.5 * closeDetail;
          }
          grad *= 1.0 + flow.z * 1.4;
        }

        if (uQualityTier > 1.5 && closeDetail > 0.12) {
          grad += wfFlowRipple(world, 1.15, flow.xy, phases).yx * 0.2 * smoothstep(0.12, 0.85, closeDetail);
        }

        // Attenuate normal strength smoothly with altitude/distance to eliminate aerial foil noise
        float windMod = 0.85 + 0.30 * smoothstep(0.25, 0.78, windPatch);
        float strength = uNormalStrength * mix(1.0, 0.42, aerialFactor) * windMod;
        waveVal = clamp(0.5 + height * 0.3, 0.0, 1.0);
        return normalize(vec3(-grad.x * strength, 1.0, -grad.y * strength));
      }

      void main() {
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);
        float camDist = length(cameraPosition - vWorldPos);
        float overhead = smoothstep(0.32, 0.82, V.y);

        // Camera-distance adaptive bands: close ripples -> medium gentle waves -> broad aerial swells
        float closeDetail = 1.0 - smoothstep(90.0, 340.0, camDist);
        float medDetail = 1.0 - smoothstep(260.0, 920.0, camDist);
        float macroDetail = 1.0 - smoothstep(1400.0, 4200.0, camDist);
        float distAerial = smoothstep(320.0, 1150.0, camDist);
        float aerialFactor = clamp(max(distAerial, overhead * smoothstep(200.0, 620.0, camDist)), 0.0, 1.0);

        // --- 1. Exact per-pixel water depth & shoreline slope from terrain DataTexture (seam-free ocean edge) ---
        float openOceanDepth = max(vDepth * 64.0, 56.0);
        float depthM = (uWaterType > 1.5) ? openOceanDepth : max(vDepth * 14.0, 0.05);
        float terrainSlope = 0.12;
        bool insideTerrain = false;
        vec3 flow = wfFlowAt(vWorldPos.xz / uWorldSize + 0.5);
        flow.z = max(flow.z, vFlowRate);
        vec4 phases = wfFlowPhases(vWorldPos.xz);

        if (uHasTerrainTex > 0.5) {
          vec2 tUv = vWorldPos.xz / uWorldSize + 0.5;
          if (tUv.x >= 0.002 && tUv.x <= 0.998 && tUv.y >= 0.002 && tUv.y <= 0.998) {
            insideTerrain = true;
            vec4 td = texture2D(uTerrainDataTex, tUv);
            float bedY = td.r * uMaxElev;
            terrainSlope = td.b;
            float exactDepth = vWorldPos.y - bedY;
            if (uWaterType > 0.5 && uWaterType < 1.5) {
              float bankT = 1.0 - smoothstep(0.18, 0.50, abs(vUv.x - 0.5));
              depthM = max(0.04, max(exactDepth, bankT * bankT * 5.5));
            } else if (uWaterType > 1.5) {
              // Smoothly blend terrain-grid perimeter depth into open ocean so zero square seam appears from Map view
              float edgeDist = min(min(tUv.x, 1.0 - tUv.x), min(tUv.y, 1.0 - tUv.y));
              float edgeBlend = smoothstep(0.004, 0.055, edgeDist);
              depthM = mix(openOceanDepth, max(0.0, exactDepth), edgeBlend);
            } else {
              depthM = max(0.0, exactDepth);
            }
          }
        }

        // Discard imperceptible sub-terrain lake/ocean skirt pixels cleanly for crisp shorelines
        if (uWaterType != 1.0 && insideTerrain && depthM <= 0.005) {
          discard;
        }

        // --- 2. Multi-scale distance-adaptive wave normal ---
        float waveVal = 0.5;
        float windPatch = 0.5;
        vec3 N = evalWaveNormalAndHeight(
          vWorldPos.xz,
          flow,
          phases,
          closeDetail,
          medDetail,
          macroDetail,
          aerialFactor,
          waveVal,
          windPatch
        );

        // --- 3. Depth-aware Beer-Lambert absorption, gentle swell shading & close-range caustics ---
        float shallowT = 1.0 - exp(-depthM / max(uClarityDepth * 0.42, 0.7));
        float deepT = 1.0 - exp(-depthM / max(uClarityDepth * 1.45, 2.0));
        vec3 waterBody = mix(uShallowColor, uMidColor, clamp(shallowT, 0.0, 1.0));
        waterBody = mix(waterBody, uDeepColor, clamp(deepT, 0.0, 1.0));

        // Subtle broad current/swell tonal variation without harsh metallic facet contrast
        float waveSlopeLit = clamp((dot(N, L) - L.y) * 1.75, -0.24, 0.30) * mix(1.0, 0.50, aerialFactor);
        float gustContrast = mix(0.92, 1.09, smoothstep(0.22, 0.82, windPatch));
        float crestLift = mix(0.92, 1.09, waveVal);
        waterBody *= gustContrast * crestLift;
        waterBody += uShallowColor * max(waveSlopeLit, 0.0) * 0.18 * max(L.y, 0.25);
        waterBody *= 1.0 - max(-waveSlopeLit, 0.0) * 0.14;

        // Subtle sunlit underwater caustics in clear close/medium shallows (faded out from high altitude)
        float causticRange = closeDetail + 0.30 * medDetail;
        if (uQualityTier > 0.5 && causticRange > 0.02 && depthM < uClarityDepth * 1.15) {
          // Light focused on the bed: bright only where two drifting wave patterns crest together
          float causticA = wfFlowRipple(vWorldPos.xz, 13.0, flow.xy, phases).z;
          float causticB = wfRipple(ROT_A * (vWorldPos.xz + uTime * vec2(0.5, -0.35)) / 9.0).z;
          float causticWeb = smoothstep(0.05, 0.75, min(causticA, causticB) + 0.12);
          float shallowMask = smoothstep(0.12, 0.9, depthM) * exp(-depthM * 0.28) * min(causticRange, 1.0);
          waterBody += vec3(0.10, 0.26, 0.27) * causticWeb * shallowMask * max(L.y, 0.25);
        }

        // Restrained turquoise subsurface scatter on shallow edges and sunlit wave crests
        float sssView = pow(clamp(dot(V, normalize(-L + N * 0.5)), 0.0, 1.0), 3.5);
        float sssFactor = (sssView * 0.40 + (1.0 - shallowT) * 0.34) * max(L.y, 0.18);
        waterBody += uShallowColor * vec3(0.36, 0.86, 0.84) * sssFactor * (0.16 + 0.10 * vWaveCrest) * mix(1.0, 0.55, aerialFactor);

        // --- 4. Dynamic Planar Reflection + 3D Heightmap/Sky Fallback ---
        // From above, ripples would shatter mirrored clouds into white flecks, so only broad waves bend them
        float steepness = smoothstep(0.25, 0.75, V.y);
        vec3 R = reflect(-V, normalize(mix(N, vec3(0.0, 1.0, 0.0), 0.9 * steepness)));
        vec3 reflColor = vec3(0.0);
        float planarWeight = 0.0;

        if (uHasPlanarReflect > 0.5 && vReflectCoord.w > 0.001) {
          // The mirror image is exact only at its own water level; rivers above or below it fade out
          float planeMatch = 1.0 - smoothstep(0.6, 6.0, abs(vWorldPos.y - uReflectPlaneY));
          vec2 projUv = vReflectCoord.xy / vReflectCoord.w;
          float shoreDamp = mix(0.22, 1.0, smoothstep(0.0, 2.2, depthM));
          float distDistort = mix(1.0, 0.35, aerialFactor);
          vec2 reflUv = projUv + vec2(N.x, N.z * 1.25) * uDistortion * shoreDamp * distDistort * 1.6;

          // The image is drawn slightly wider than the screen, so only its very edge needs hiding
          vec2 border = smoothstep(vec2(0.0), vec2(0.015), min(reflUv, 1.0 - reflUv));
          planarWeight = planeMatch * border.x * border.y;
          if (planarWeight > 0.01) {
            // Rough and distant water blurs its reflection instead of breaking it into glitter
            float blur = (0.3 + 1.7 * flow.z + 1.3 * aerialFactor) * (0.5 + 0.25 * uQualityTier);
            reflColor = max(textureLod(uReflectMap, reflUv, blur).rgb, vec3(0.0));
          }
        }
        if (planarWeight < 0.99) {
          reflColor = mix(evalFallbackReflection(vWorldPos, R, L), reflColor, planarWeight);
        }

        // Softly compress bright reflection highlights so reflections never wash out water colour
        reflColor = reflColor / (vec3(1.0) + reflColor * 0.38);
        reflColor = mix(reflColor, mix(reflColor, waterBody * 1.35, 0.22), aerialFactor);

        // Looking down into the water, mirrored clouds take on its color instead of greying it
        reflColor *= mix(vec3(1.0), vec3(0.42, 0.90, 1.15), smoothstep(0.08, 0.45, V.y));

        // --- 5. Balanced Schlick Fresnel + Distance-Adaptive Sun Specular ---
        float NdotV = clamp(dot(N, V), 0.0, 1.0);
        float f0 = (uWaterType < 0.5) ? 0.028 : 0.022;
        float fresnel = f0 + (1.0 - f0) * pow(1.0 - NdotV, 4.5);
        float reflShallowAtten = mix(0.35, 1.0, smoothstep(0.0, 1.8, depthM));
        float reflDistScale = mix(1.0, 0.52, aerialFactor);
        float reflCap = mix(0.66, 0.30, aerialFactor);
        float reflMix = clamp(fresnel * uReflectStrength * reflDistScale * reflShallowAtten, 0.02, reflCap);
        // Real water mirrors only 2% straight down, which reads as a flat sheet; keep the sky faintly visible
        reflMix = max(reflMix, MIN_SKY_REFLECTION * reflShallowAtten * (1.0 - 0.7 * flow.z));

        vec3 color = mix(waterBody, reflColor, reflMix);

        // Controlled directional sun specular: crisp shimmer up close, calm velvety sheen from above
        vec3 H = normalize(L + V);
        float NdotH = max(dot(N, H), 0.0);
        float sunVis = smoothstep(0.02, 0.16, L.y);
        float specSharp = pow(NdotH, mix(180.0, 260.0, closeDetail)) * (0.48 * closeDetail + 0.12 * medDetail) * (1.0 - aerialFactor * 0.85);
        float specSoft = pow(NdotH, mix(26.0, 52.0, closeDetail)) * mix(0.13, 0.04, aerialFactor);
        // Seen from above, sun glints would cover the water in white specks
        float specEnergy = clamp((specSharp + specSoft) * sunVis * (1.0 - 0.85 * overhead) * (1.0 - 0.7 * flow.z), 0.0, 0.4);
        color += uSunColor * specEnergy;

        // --- 6. Subtle, Localized Shoreline, Rock-Contact & Rapids Foam ---
        float foam = 0.0;
        if (uFoamIntensity > 0.01) {
          float lace = mix(
            wfFlowRipple(vWorldPos.xz, 11.0, flow.xy, phases).w,
            wfFlowRipple(vWorldPos.xz, 4.3, flow.xy, phases).w,
            0.4 * medDetail
          );
          float shorePatch = smoothstep(0.46, 0.78, wfFbm2(vWorldPos.xz * 0.045 + vec2(uTime * 0.03, -uTime * 0.02)));
          float organicMask = smoothstep(0.25, 0.75, lace);
          // White water below falls and in rapids: closed foam at the core, breaking into drifting lace
          float churn = smoothstep(0.12, 0.95, flow.z);
          float foamAerialAtten = mix(1.0, 0.45, aerialFactor);

          if (uWaterType > 0.5 && uWaterType < 1.5) {
            float streakLace = wfRiverStreaks().w;
            float bankEdge = smoothstep(0.34, 0.47, abs(vUv.x - 0.5));
            float bankFoam = bankEdge * smoothstep(0.45, 0.9, streakLace) * 0.22;
            float cover = 1.0 - churn * 0.55;
            // Far away the pattern would shrink to specks, so it dissolves into an even brightness
            float patternDetail = 1.0 - 0.85 * smoothstep(90.0, 380.0, camDist);
            float pattern = mix(0.62, mix(lace, streakLace, 0.75), patternDetail);
            float rapidFoam = smoothstep(cover, cover + 0.6, pattern) * 0.85;
            foam = clamp((bankFoam + rapidFoam) * uFoamIntensity * 1.5 * mix(1.0, 0.45, aerialFactor), 0.0, 0.5);
          } else {
            // Lake & Ocean: delicate, broken wisps localized to shallow pockets and steep rocky contact
            float shoreSpan = mix(1.15, 0.85, aerialFactor);
            float shoreZone = smoothstep(0.08, 0.32, depthM) * (1.0 - smoothstep(0.32, shoreSpan, depthM));
            float lapWave = sin(depthM * 3.2 - uTime * 1.7 + lace * 4.2) * 0.5 + 0.5;
            float shoreFoam = shoreZone * shorePatch * smoothstep(0.54, 0.86, lapWave * 0.52 + organicMask * 0.58) * 0.55;

            float rockContact = smoothstep(0.30, 0.64, terrainSlope) * smoothstep(0.06, 0.28, depthM) * (1.0 - smoothstep(0.28, 1.75, depthM));
            float rockFoam = rockContact * smoothstep(0.3, 0.8, lace) * 0.68;

            float whitecap = 0.0;
            if (uWaterType > 1.5 && uQualityTier > 0.5) {
              whitecap = smoothstep(0.80, 0.96, vWaveCrest * 0.45 + waveVal * 0.60) * organicMask * 0.18 * medDetail;
            }

            float cover = 1.0 - churn * 0.65;
            float poolFoam = smoothstep(cover, cover + 0.45, lace) * 0.9;
            foam = clamp((shoreFoam + rockFoam + whitecap + poolFoam) * uFoamIntensity * foamAerialAtten, 0.0, 0.56);
          }

          vec3 foamTint = mix(uShallowColor * 0.45 + vec3(0.55), vec3(0.93, 0.97, 0.99), 0.68);
          vec3 foamCol = foamTint * (0.72 + 0.28 * max(L.y, 0.2));
          color = mix(color, foamCol, foam);
        }

        // --- 7. Angle-Aware World-Scale Aerial Perspective (vivid top-down Map, atmospheric grazing Vista) ---
        float sizeRatio = max(1.0, uWorldSize / 1280.0);
        float hazeStart = (uWaterType > 1.5 ? 560.0 : 320.0) * sizeRatio;
        float hazeRate = ((uWaterType > 1.5 ? 0.00026 : 0.00042) / sizeRatio) * uAerialStrength * 1.35;
        float grazingFactor = mix(0.14, 1.0, pow(1.0 - clamp(V.y, 0.0, 1.0), 1.35));
        float aerial = clamp((1.0 - exp(-max(camDist - hazeStart, 0.0) * hazeRate)) * grazingFactor, 0.0, 0.58);
        if (uWaterType > 1.5) {
          float farHorizon = smoothstep(uWorldSize * 2.4, uWorldSize * 6.5, camDist);
          aerial = max(aerial, farHorizon * 0.95);
        }
        color = mix(color, uHorizonColor, aerial);

        // --- 8. Optical Depth-Aware Translucency (soft blended shorelines, rich mid/deep water) ---
        float opticalDepth = depthM / mix(0.50, 1.0, clamp(V.y, 0.0, 1.0));
        float specAlpha = clamp(specEnergy * 0.45, 0.0, 0.45);
        float alpha;
        if (uWaterType > 0.5 && uWaterType < 1.5) {
          float bankFeather = 1.0 - smoothstep(0.32, 0.50, abs(vUv.x - 0.5));
          float bodyAlpha = mix(0.24, uOpacity, 1.0 - exp(-depthM * 0.48));
          alpha = clamp(max(bodyAlpha, reflMix * 0.65 + foam * 0.60 + specAlpha) * bankFeather, 0.0, 0.94);
        } else {
          float shoreFeather = smoothstep(0.0, 0.78, depthM);
          float bodyAlpha = mix(0.16, uOpacity, 1.0 - exp(-opticalDepth / max(uClarityDepth * 0.78, 1.2)));
          float opticalAlpha = max(bodyAlpha, clamp(reflMix * 0.72 + foam * 0.55 + specAlpha, 0.0, 0.94));
          alpha = clamp(opticalAlpha * shoreFeather, 0.0, 0.96);
          if (!insideTerrain) {
            alpha = max(alpha, 0.92);
          }
        }

        // Opacity was tuned for display-space blending; the HDR scene target blends in linear light,
        // where the same value would let far more of a bright lake bed through
        alpha = 1.0 - pow(1.0 - alpha, mix(1.4, 3.2, alpha));
        alpha *= 1.0 - vFade;
        if (alpha < 0.02) discard;

        gl_FragColor = vec4(color, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  return {
    type: options.type,
    material,
    uniforms,
    syncTint: (waterTintHex: string) => {
      const next = deriveWaterDepthPalette(waterTintHex, options.type);
      uniforms.uShallowColor.value.copy(next.shallow);
      uniforms.uMidColor.value.copy(next.mid);
      uniforms.uDeepColor.value.copy(next.deep);
    },
    dispose: () => material.dispose(),
  };
}
