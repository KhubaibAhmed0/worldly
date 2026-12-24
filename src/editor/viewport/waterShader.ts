import * as THREE from 'three';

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
    clarityDepthMeters: 5.5,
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

const SHARED_GLSL_NOISE = `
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
  };

  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: options.type === 'river' ? THREE.DoubleSide : THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: -0.5,
    polygonOffsetUnits: -1,
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
    vertexShader: `
      attribute float aDepth;
      attribute float aFlowRate;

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
      varying float vWaveCrest;
      varying vec4 vReflectCoord;

      void main() {
        vUv = uv;
        vDepth = aDepth;
        vFlowRate = aFlowRate;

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
      varying float vWaveCrest;
      varying vec4 vReflectCoord;

      ${SHARED_GLSL_NOISE}

      const mat2 ROT_A = mat2(0.848, 0.530, -0.530, 0.848);
      const mat2 ROT_B = mat2(0.574, -0.819, 0.819, 0.574);
      const mat2 ROT_C = mat2(-0.342, 0.940, -0.940, -0.342);

      // Analytical sky + stylized cloud + solar disc matching proceduralAssets.ts sky dome
      vec3 evalAnalyticalSky(vec3 dir, vec3 sunDir) {
        float h = max(dir.y, 0.0);
        vec3 sky = mix(uHorizonColor, uSkyColor, pow(clamp(h, 0.0, 1.0), 0.32));

        if (h > 0.02) {
          vec2 cloudUv = dir.xz / (h + 0.18) * 0.92 + vec2(uTime * 0.006, uTime * 0.003);
          float c1 = wfFbm2(cloudUv);
          float cloudShape = smoothstep(0.44, 0.66, c1);
          float horizonFade = smoothstep(0.02, 0.12, h) * (1.0 - smoothstep(0.68, 0.94, h));
          float sunAlign = max(dot(dir, sunDir), 0.0);
          vec3 cloudShadow = mix(uSkyColor * 0.55 + vec3(0.30), vec3(0.68, 0.82, 0.96), 0.52);
          vec3 cloudLit = vec3(0.95, 0.96, 0.97) + vec3(0.08, 0.06, 0.03) * pow(sunAlign, 4.0);
          sky = mix(sky, mix(cloudShadow, cloudLit, 0.52 + sunAlign * 0.25), cloudShape * horizonFade * 0.65);
        }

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

      // Distance-adaptive multi-scale wave normal: broad swells from above, fine ripples only up close
      vec3 evalWaveNormalAndHeight(
        vec2 wpXZ,
        vec2 uv,
        float closeDetail,
        float medDetail,
        float macroDetail,
        float aerialFactor,
        float flowMult,
        out float waveVal,
        out float windPatch
      ) {
        float t = uTime * uFlowSpeed;
        vec2 grad = vec2(0.0);
        float hSum = 0.5;
        windPatch = wfFbm2(wpXZ * 0.0085 + vec2(t * 0.032, -t * 0.024));

        if (uWaterType > 0.5 && uWaterType < 1.5) {
          // RIVER: Directional downstream flow with distance-attenuated ripples
          float flowT = uTime * uFlowSpeed * (0.85 + flowMult * 0.95);
          vec2 flowP = vec2(uv.x * 2.1, uv.y * 0.68 - flowT);
          vec3 w1 = wfNoiseD(flowP * vec2(1.25, 0.85));
          grad += vec2(w1.y * 0.85, w1.z * 0.45);
          hSum = w1.x;

          if (medDetail > 0.01) {
            vec3 w2 = wfNoiseD(vec2(uv.x * 4.2 + w1.x * 0.35, uv.y * 1.55 - flowT * 1.42));
            grad += vec2(w2.y * 0.48, w2.z * 0.30) * medDetail;
            hSum = mix(hSum, hSum * 0.62 + w2.x * 0.38, medDetail);
          }

          if (uQualityTier > 0.5 && closeDetail > 0.01) {
            vec3 w3 = wfNoiseD(vec2(uv.x * 8.5 - w1.x * 0.25, uv.y * 3.2 - flowT * 1.95));
            grad += vec2(w3.y * 0.26, w3.z * 0.18) * closeDetail;
            hSum = mix(hSum, hSum * 0.82 + w3.x * 0.18, closeDetail);
          }

          float bankMask = 1.0 + smoothstep(0.28, 0.48, abs(uv.x - 0.5)) * 0.30;
          float riverDistScale = mix(1.0, 0.30, aerialFactor);
          vec2 worldPerturb = (ROT_A * grad) * uNormalStrength * bankMask * riverDistScale;
          waveVal = clamp(hSum, 0.0, 1.0);
          return normalize(vec3(-worldPerturb.x, 1.0, -worldPerturb.y));
        }

        // LAKE & OCEAN: 3 distinct wave scales that smoothly adapt to camera distance
        float s = uWaveScale;

        // Large-scale: broad, coherent swells visible smoothly at all altitudes
        vec2 pLargeA = (ROT_C * wpXZ) * (s * 0.28) + vec2(t * 0.14, -t * 0.11);
        vec3 nLargeA = wfNoiseD(pLargeA);
        grad += (nLargeA.yz * ROT_C) * (0.44 * macroDetail);

        vec2 pLargeB = (ROT_A * wpXZ) * (s * 0.58) + vec2(-t * 0.19, t * 0.15) + nLargeA.yz * 0.15;
        vec3 nLargeB = wfNoiseD(pLargeB);
        grad += (nLargeB.yz * ROT_A) * (0.36 * macroDetail);
        hSum = nLargeA.x * 0.55 + nLargeB.x * 0.45;

        // Medium-scale: gentle wave variation that fades out before high-altitude top-down views
        if (medDetail > 0.01) {
          vec2 pMed = (ROT_B * wpXZ) * (s * 1.42) + vec2(t * 0.32, t * 0.22) + nLargeB.yz * 0.14;
          vec3 nMed = wfNoiseD(pMed);
          grad += (nMed.yz * ROT_B) * (0.32 * medDetail);
          hSum = mix(hSum, hSum * 0.78 + nMed.x * 0.22, medDetail);
        }

        // Small-scale: restrained capillary ripples visible primarily at close camera range
        if (uQualityTier > 0.5 && closeDetail > 0.01) {
          vec2 pSmall = (ROT_C * wpXZ) * (s * 3.15) + vec2(-t * 0.52, t * 0.38);
          vec3 nSmall = wfNoiseD(pSmall);
          grad += (nSmall.yz * ROT_C) * (0.24 * closeDetail);
          hSum = mix(hSum, hSum * 0.88 + nSmall.x * 0.12, closeDetail);
        }

        if (uQualityTier > 1.5 && closeDetail > 0.12) {
          float microFade = smoothstep(0.12, 0.85, closeDetail);
          vec2 pMicro = (ROT_A * wpXZ) * (s * 6.0) + vec2(t * 0.72, -t * 0.56);
          vec3 nMicro = wfNoiseD(pMicro);
          grad += (nMicro.yz * ROT_A) * (0.15 * microFade);
        }

        // Attenuate normal strength smoothly with altitude/distance to eliminate aerial foil noise
        float windMod = 0.85 + 0.30 * smoothstep(0.25, 0.78, windPatch);
        float distStrength = mix(1.0, 0.32, aerialFactor);
        float strength = uNormalStrength * distStrength * windMod;
        waveVal = clamp(hSum, 0.0, 1.0);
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
              depthM = max(0.04, max(exactDepth, bankT * 2.8));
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
          vUv,
          closeDetail,
          medDetail,
          macroDetail,
          aerialFactor,
          vFlowRate,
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
          float cScale = (uWaterType > 0.5 && uWaterType < 1.5) ? 0.28 : 0.15;
          vec2 cUv = (uWaterType > 0.5 && uWaterType < 1.5)
            ? vec2(vUv.x * 4.0, vUv.y * 1.4 - uTime * uFlowSpeed * 1.05)
            : vWorldPos.xz * cScale;
          float ca1 = abs(wfNoiseD(cUv + vec2(uTime * 0.32, uTime * 0.21)).x - 0.5);
          float ca2 = abs(wfNoiseD(ROT_B * cUv * 1.35 - vec2(uTime * 0.26, -uTime * 0.35)).x - 0.5);
          float causticWeb = pow(clamp(1.0 - min(ca1, ca2) * 3.6, 0.0, 1.0), 3.0);
          float shallowMask = smoothstep(0.12, 0.9, depthM) * exp(-depthM * 0.28) * min(causticRange, 1.0);
          waterBody += vec3(0.12, 0.34, 0.36) * causticWeb * shallowMask * max(L.y, 0.25);
        }

        // Restrained turquoise subsurface scatter on shallow edges and sunlit wave crests
        float sssView = pow(clamp(dot(V, normalize(-L + N * 0.5)), 0.0, 1.0), 3.5);
        float sssFactor = (sssView * 0.40 + (1.0 - shallowT) * 0.34) * max(L.y, 0.18);
        waterBody += uShallowColor * vec3(0.36, 0.86, 0.84) * sssFactor * (0.16 + 0.10 * vWaveCrest) * mix(1.0, 0.55, aerialFactor);

        // --- 4. Dynamic Planar Reflection + 3D Heightmap/Sky Fallback ---
        vec3 R = reflect(-V, N);
        vec3 fallbackRefl = evalFallbackReflection(vWorldPos, R, L);
        vec3 reflColor = fallbackRefl;

        if (uHasPlanarReflect > 0.5 && vReflectCoord.w > 0.001) {
          // Height match ensures the planar render target only maps onto water at the reflected elevation
          float planeDelta = abs(vWorldPos.y - uReflectPlaneY);
          float planeMatch = exp(-planeDelta * 0.18);

          vec2 projUv = vReflectCoord.xy / vReflectCoord.w;
          float shoreDamp = mix(0.22, 1.0, smoothstep(0.0, 2.2, depthM));
          float distDistort = mix(1.0, 0.35, aerialFactor);
          vec2 distort = vec2(N.x, N.z * 1.25) * uDistortion * shoreDamp * distDistort;
          vec2 reflUv = projUv + distort;

          // Smoothly fade to analytical reflection near screen borders to avoid UV clamp stretching
          float borderX = smoothstep(0.0, 0.045, reflUv.x) * smoothstep(1.0, 0.955, reflUv.x);
          float borderY = smoothstep(0.0, 0.045, reflUv.y) * smoothstep(1.0, 0.955, reflUv.y);
          float planarWeight = planeMatch * borderX * borderY;

          if (planarWeight > 0.01) {
            vec2 safeUv = clamp(reflUv, vec2(0.003), vec2(0.997));
            vec3 planarSample = texture2D(uReflectMap, safeUv).rgb;
            planarSample = max(planarSample, vec3(0.0));
            reflColor = mix(fallbackRefl, planarSample, planarWeight);
          }
        }

        // Softly compress bright reflection highlights so reflections never wash out water colour
        reflColor = reflColor / (vec3(1.0) + reflColor * 0.38);
        reflColor = mix(reflColor, mix(reflColor, waterBody * 1.35, 0.22), aerialFactor);

        // --- 5. Balanced Schlick Fresnel + Distance-Adaptive Sun Specular ---
        float NdotV = clamp(dot(N, V), 0.0, 1.0);
        float f0 = (uWaterType < 0.5) ? 0.028 : 0.022;
        float fresnel = f0 + (1.0 - f0) * pow(1.0 - NdotV, 4.5);
        float reflShallowAtten = mix(0.35, 1.0, smoothstep(0.0, 1.8, depthM));
        float reflDistScale = mix(1.0, 0.52, aerialFactor);
        float reflCap = mix(0.66, 0.30, aerialFactor);
        float reflMix = clamp(fresnel * uReflectStrength * reflDistScale * reflShallowAtten, 0.02, reflCap);

        vec3 color = mix(waterBody, reflColor, reflMix);

        // Controlled directional sun specular: crisp shimmer up close, calm velvety sheen from above
        vec3 H = normalize(L + V);
        float NdotH = max(dot(N, H), 0.0);
        float sunVis = smoothstep(0.02, 0.16, L.y);
        float specSharp = pow(NdotH, mix(180.0, 260.0, closeDetail)) * (0.48 * closeDetail + 0.12 * medDetail) * (1.0 - aerialFactor * 0.85);
        float specSoft = pow(NdotH, mix(26.0, 52.0, closeDetail)) * mix(0.13, 0.04, aerialFactor);
        float specEnergy = clamp((specSharp + specSoft) * sunVis, 0.0, 0.62);
        color += uSunColor * specEnergy;

        // --- 6. Subtle, Localized Shoreline, Rock-Contact & Rapids Foam ---
        float foam = 0.0;
        if (uFoamIntensity > 0.01) {
          float fNoiseA = wfFbm2(vWorldPos.xz * 0.14 + vec2(uTime * 0.12, -uTime * 0.09));
          float fNoiseB = wfNoiseD(vWorldPos.xz * 0.36 - vec2(uTime * 0.18, uTime * 0.14)).x;
          float shorePatch = smoothstep(0.46, 0.78, wfFbm2(vWorldPos.xz * 0.045 + vec2(uTime * 0.03, -uTime * 0.02)));
          float organicMask = smoothstep(0.42, 0.78, fNoiseA * 0.65 + fNoiseB * 0.35);
          float foamAerialAtten = mix(1.0, 0.45, aerialFactor);

          if (uWaterType > 0.5 && uWaterType < 1.5) {
            float bankEdge = smoothstep(0.36, 0.49, abs(vUv.x - 0.5));
            float rapids = smoothstep(0.45, 1.0, vFlowRate);
            float streak = wfFbm2(vec2(vUv.x * 6.0, vUv.y * 1.15 - uTime * uFlowSpeed * 1.55));
            float bankFoam = bankEdge * smoothstep(0.50, 0.82, streak) * 0.30;
            float rapidFoam = rapids * smoothstep(0.52, 0.84, streak + waveVal * 0.18) * 0.55;
            foam = clamp((bankFoam + rapidFoam) * uFoamIntensity * mix(1.0, 0.65, aerialFactor), 0.0, 0.62);
          } else {
            // Lake & Ocean: delicate, broken wisps localized to shallow pockets and steep rocky contact
            float shoreSpan = mix(1.15, 0.85, aerialFactor);
            float shoreZone = smoothstep(0.08, 0.32, depthM) * (1.0 - smoothstep(0.32, shoreSpan, depthM));
            float lapWave = sin(depthM * 3.2 - uTime * 1.7 + fNoiseA * 4.2) * 0.5 + 0.5;
            float shoreFoam = shoreZone * shorePatch * smoothstep(0.54, 0.86, lapWave * 0.52 + organicMask * 0.58) * 0.55;

            float rockContact = smoothstep(0.30, 0.64, terrainSlope) * smoothstep(0.06, 0.28, depthM) * (1.0 - smoothstep(0.28, 1.75, depthM));
            float rockFoam = rockContact * smoothstep(0.38, 0.74, fNoiseA * 0.58 + fNoiseB * 0.42) * 0.68;

            float whitecap = 0.0;
            if (uWaterType > 1.5 && uQualityTier > 0.5) {
              whitecap = smoothstep(0.80, 0.96, vWaveCrest * 0.45 + waveVal * 0.60) * organicMask * 0.18 * medDetail;
            }

            foam = clamp((shoreFoam + rockFoam + whitecap) * uFoamIntensity * foamAerialAtten, 0.0, 0.56);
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

export interface WaterfallMaterialUniforms {
  uTime: { value: number };
  uWaterColor: { value: THREE.Color };
  uFoamColor: { value: THREE.Color };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
}

export function createWaterfallMaterial(waterTintHex = '#15a6e0'): {
  material: THREE.ShaderMaterial;
  uniforms: WaterfallMaterialUniforms;
} {
  const palette = deriveWaterDepthPalette(waterTintHex, 'river');
  const uniforms: WaterfallMaterialUniforms = {
    uTime: { value: 0 },
    uWaterColor: { value: palette.shallow.clone().lerp(new THREE.Color('#5ecbe8'), 0.35) },
    uFoamColor: { value: new THREE.Color('#f0f9ff') },
    uSunDir: { value: new THREE.Vector3(0.5, 0.6, 0.5).normalize() },
    uSunColor: { value: new THREE.Color('#fff6dc') },
  };

  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
    vertexShader: `
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;

      void main() {
        vUv = uv;
        vec3 pos = position;
        // Subtle organic curtain billow & pulsing cascade surge
        float fallT = 1.0 - uv.y;
        float surge = sin(fallT * 10.0 - uTime * 6.5 + uv.x * 5.0) * 0.28 * sin(fallT * 3.14159);
        pos += normal * surge;

        vec4 wp = modelMatrix * vec4(pos, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uWaterColor;
      uniform vec3 uFoamColor;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;

      ${SHARED_GLSL_NOISE}

      void main() {
        // Organic ragged edge silhouette instead of straight rectangular ribbon
        float edgeNoise = wfNoiseD(vec2(vUv.x * 5.0, vUv.y * 3.5 + uTime * 2.1)).x * 0.14;
        float edgeFade = smoothstep(0.0, 0.19 + edgeNoise, vUv.x) * smoothstep(1.0, 0.81 - edgeNoise, vUv.x);
        if (edgeFade < 0.01) discard;

        // Gravity-accelerated downward cascade (slower at crest, faster rushing jets toward base)
        float fallAccel = mix(1.0, 1.65, 1.0 - vUv.y);
        vec2 jetA = vec2(vUv.x * 7.5, vUv.y * 2.2 + uTime * 2.6 * fallAccel);
        vec2 jetB = vec2(vUv.x * 15.0 + 2.3, vUv.y * 4.5 + uTime * 3.9 * fallAccel);
        vec2 mistStream = vec2(vUv.x * 4.2 - 1.1, vUv.y * 1.4 + uTime * 1.65);

        vec3 nA = wfNoiseD(jetA);
        vec3 nB = wfNoiseD(jetB);
        float nM = wfNoiseD(mistStream).x;

        float streaks = nA.x * 0.52 + nB.x * 0.34 + nM * 0.14;
        float crestFoam = smoothstep(0.80, 0.99, vUv.y) * (0.65 + 0.35 * nA.x);
        float plungeChurn = smoothstep(0.34, 0.0, vUv.y) * (0.72 + 0.28 * nB.x);
        float coreJets = smoothstep(0.42, 0.78, streaks);

        float foam = clamp(coreJets * 0.82 + crestFoam * 0.85 + plungeChurn * 0.95, 0.0, 1.0);

        // Directional sunlit shading & shimmering specular on plunging water surface
        vec3 N = normalize(vWorldNormal + vec3(nA.y * 0.25, nB.z * 0.15, nA.z * 0.25));
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);
        vec3 H = normalize(L + V);
        float lit = 0.58 + 0.52 * max(dot(N, L), 0.0);
        float spec = pow(max(dot(N, H), 0.0), 48.0) * 0.75;
        float fresnel = pow(1.0 - abs(dot(N, V)), 2.5);

        vec3 baseCol = mix(uWaterColor, uFoamColor, foam);
        vec3 col = baseCol * lit + uSunColor * spec + uFoamColor * fresnel * 0.22;

        float topFeather = smoothstep(1.0, 0.94, vUv.y);
        float botFeather = smoothstep(0.0, 0.08, vUv.y);
        float alpha = edgeFade * mix(0.55, 0.94, foam) * mix(0.65, 1.0, topFeather) * mix(0.75, 1.0, botFeather);

        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  return { material, uniforms };
}

/**
 * Animated turbulent impact-pool foam shader replacing flat static splash circles.
 */
export function createWaterfallSplashMaterial(): {
  material: THREE.ShaderMaterial;
  uniforms: { uTime: { value: number }; uSunColor: { value: THREE.Color } };
} {
  const uniforms = {
    uTime: { value: 0 },
    uSunColor: { value: new THREE.Color('#fff6dc') },
  };

  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    uniforms,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uSunColor;
      varying vec2 vUv;

      ${SHARED_GLSL_NOISE}

      void main() {
        vec2 centered = vUv * 2.0 - 1.0;
        float r = length(centered);
        if (r > 1.0) discard;

        float angle = atan(centered.y, centered.x);
        // Expanding radial turbulence ripples moving outward from waterfall impact core
        float radialFlow = r * 4.5 - uTime * 2.3;
        float n1 = wfFbm2(vec2(cos(angle) * 2.2 + r * 3.5, sin(angle) * 2.2 + r * 3.5) - centered * uTime * 0.9);
        float n2 = wfNoiseD(centered * 7.5 - normalize(centered + vec2(1e-4)) * uTime * 2.6).x;

        float ringWave = sin(radialFlow * 3.14159 + n1 * 4.0) * 0.5 + 0.5;
        float coreBoil = smoothstep(0.58, 0.06, r) * (0.72 + 0.28 * n2);
        float outerRings = smoothstep(0.98, 0.30, r) * smoothstep(0.36, 0.78, ringWave * 0.6 + n1 * 0.55);

        float foam = clamp(coreBoil + outerRings * 0.72, 0.0, 1.0);
        float softEdge = smoothstep(1.0, 0.45, r + (n1 - 0.5) * 0.28);
        float alpha = foam * softEdge * 0.86;
        if (alpha < 0.015) discard;

        vec3 col = mix(vec3(0.76, 0.91, 0.97), vec3(0.97, 0.995, 1.0) * (0.85 + 0.15 * uSunColor), foam);
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  return { material, uniforms };
}

/**
 * GPU-driven splash droplets & rising atmospheric mist particle shader for waterfall bases.
 * Zero per-frame CPU loop: ballistic motion and mist billow animate entirely on the GPU via uTime.
 */
export function createWaterfallMistMaterial(): {
  material: THREE.ShaderMaterial;
  uniforms: {
    uTime: { value: number };
    uPixelRatio: { value: number };
    uSunColor: { value: THREE.Color };
  };
} {
  const uniforms = {
    uTime: { value: 0 },
    uPixelRatio: { value: 1 },
    uSunColor: { value: new THREE.Color('#fff6dc') },
  };

  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms,
    vertexShader: `
      attribute vec3 aVelocity;
      attribute vec3 aParams; // x = phase [0..1], y = lifetime sec, z = kind (0 = droplet, 1 = mist)

      uniform float uTime;
      uniform float uPixelRatio;

      varying float vAlpha;
      varying float vKind;

      void main() {
        float life = max(aParams.y, 0.6);
        float age = fract(uTime / life + aParams.x);
        float t = age * life;
        float kind = aParams.z;
        vKind = kind;

        vec3 pos = position;
        if (kind < 0.5) {
          // Ballistic water splash droplet arc
          pos += aVelocity * t + vec3(0.0, -9.2 * t * t, 0.0);
          vAlpha = smoothstep(0.0, 0.12, age) * (1.0 - smoothstep(0.55, 1.0, age)) * 0.78;
        } else {
          // Buoyant rising mist puff with gentle sideways drift
          float drift = sin(uTime * 0.9 + aParams.x * 12.0) * 1.8 * age;
          pos += aVelocity * (t * 0.6) + vec3(drift, t * 2.6, -drift * 0.6);
          vAlpha = smoothstep(0.0, 0.22, age) * (1.0 - smoothstep(0.45, 1.0, age)) * 0.44;
        }

        vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
        gl_Position = projectionMatrix * mvPos;

        float baseSize = kind < 0.5 ? mix(30.0, 52.0, age) : mix(120.0, 270.0, age);
        gl_PointSize = clamp((baseSize * uPixelRatio) / max(-mvPos.z, 8.0), 1.5, 112.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uSunColor;
      varying float vAlpha;
      varying float vKind;

      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float r2 = dot(p, p);
        if (r2 > 1.0) discard;

        float falloff = vKind < 0.5
          ? smoothstep(1.0, 0.12, r2)
          : pow(1.0 - r2, 1.9);

        vec3 col = mix(vec3(0.84, 0.94, 1.0), vec3(0.98, 0.995, 1.0) * (0.88 + 0.12 * uSunColor), 0.7);
        gl_FragColor = vec4(col, falloff * vAlpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  return { material, uniforms };
}
