import * as THREE from 'three';
import type { LandscapeCategory, ViewportMode, WorldSpec } from '../../core';
import { createTerrainTextureSet, type TerrainTextureSet } from './terrainTextures';

export interface TerrainShaderUniforms {
  uCategory: { value: number };
  uViewMode: { value: number };
  uSeaLevel: { value: number };
  uMaxElev: { value: number };
  uSnowCoverage: { value: number };
  uSurfaceDetail: { value: number };
  uMaterialVariation: { value: number };
  uWaterEnabled: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uHorizonColor: { value: THREE.Color };
  uAerialStrength: { value: number };
  uWorldSize: { value: number };
  uQualityTier: { value: number };
  uTerrainAlbedoAO: { value: THREE.DataArrayTexture };
  uTerrainNormalRough: { value: THREE.DataArrayTexture };
}

const CATEGORY_TO_INT: Record<LandscapeCategory, number> = {
  alpine: 0,
  temperate: 1,
  desert: 2,
  tropical: 3,
  island: 4,
};

const VIEWMODE_TO_INT: Record<ViewportMode, number> = {
  shaded: 0,
  elevation: 1,
  moisture: 2,
  slope: 3,
};

export interface TerrainMaterialBundle {
  material: THREE.MeshStandardMaterial;
  uniforms: TerrainShaderUniforms;
  textures: TerrainTextureSet;
  syncSpec: (spec: WorldSpec, sunDir: THREE.Vector3, horizonColor: THREE.Color) => void;
  setViewMode: (mode: ViewportMode) => void;
  setQualityTier: (tier: number) => void;
  dispose: () => void;
}

export function createTerrainMaterial(
  wireframe: boolean,
  maxAnisotropy = 8,
): TerrainMaterialBundle {
  const textures = createTerrainTextureSet(512, maxAnisotropy);

  const uniforms: TerrainShaderUniforms = {
    uCategory: { value: 0 },
    uViewMode: { value: 0 },
    uSeaLevel: { value: 0.16 },
    uMaxElev: { value: 400 },
    uSnowCoverage: { value: 0.6 },
    uSurfaceDetail: { value: 0.7 },
    uMaterialVariation: { value: 0.65 },
    uWaterEnabled: { value: 1 },
    uSunDir: { value: new THREE.Vector3(0.5, 0.6, 0.5).normalize() },
    uHorizonColor: { value: new THREE.Color('#b6e0fa') },
    uAerialStrength: { value: 0.42 },
    uWorldSize: { value: 1280 },
    uQualityTier: { value: 1 },
    uTerrainAlbedoAO: { value: textures.albedoAOArray },
    uTerrainNormalRough: { value: textures.normalRoughArray },
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.88,
    metalness: 0.02,
    wireframe,
  });

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aTerrainData;
        attribute vec4 aTerrainMeta;
        varying vec3 vWorldPos;
        varying vec3 vWorldNorm;
        varying vec4 vTerrainData;
        varying vec4 vTerrainMeta;
        `,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vTerrainData = aTerrainData;
        vTerrainMeta = aTerrainMeta;
        vec4 wfWorld = modelMatrix * vec4(transformed, 1.0);
        vWorldPos = wfWorld.xyz;
        vWorldNorm = normalize(mat3(modelMatrix) * objectNormal);
        `,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uCategory;
        uniform float uViewMode;
        uniform float uSeaLevel;
        uniform float uMaxElev;
        uniform float uSnowCoverage;
        uniform float uSurfaceDetail;
        uniform float uMaterialVariation;
        uniform float uWaterEnabled;
        uniform vec3 uSunDir;
        uniform vec3 uHorizonColor;
        uniform float uAerialStrength;
        uniform float uWorldSize;
        uniform float uQualityTier;
        uniform highp sampler2DArray uTerrainAlbedoAO;
        uniform highp sampler2DArray uTerrainNormalRough;

        varying vec3 vWorldPos;
        varying vec3 vWorldNorm;
        varying vec4 vTerrainData;
        varying vec4 vTerrainMeta;

        const mat2 WF_ROT37 = mat2(0.7986355, 0.6018150, -0.6018150, 0.7986355);
        const mat2 WF_ROT37_INV = mat2(0.7986355, -0.6018150, 0.6018150, 0.7986355);

        struct WfMatSample {
          vec3 albedo;
          vec3 nDelta;
          float roughness;
          float height;
          float ao;
        };

        float wfHash(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float wfNoise2(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = wfHash(i);
          float b = wfHash(i + vec2(1.0, 0.0));
          float c = wfHash(i + vec2(0.0, 1.0));
          float d = wfHash(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        float wfFbm2(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
          v += wfNoise2(p) * a; p = rot * p * 2.03; a *= 0.5;
          v += wfNoise2(p) * a; p = rot * p * 2.03; a *= 0.5;
          v += wfNoise2(p) * a;
          return v * 1.142857;
        }

        vec3 srgbToLin(vec3 c) {
          return pow(max(c, vec3(0.0)), vec3(2.2));
        }

        // Dual-scale rotated anti-tiling planar sampler (zero grid repetition close to aerial)
        WfMatSample wfSamplePlanar(vec2 xz, float layer, float microScale, float distFade, float nStrength) {
          vec2 uvA = xz * microScale;
          vec4 albA = texture(uTerrainAlbedoAO, vec3(uvA, layer));
          vec4 nrhA = texture(uTerrainNormalRough, vec3(uvA, layer));

          vec2 uvB = (WF_ROT37 * xz) * (microScale * 0.28) + vec2(1.73, -2.41);
          vec4 albB = texture(uTerrainAlbedoAO, vec3(uvB, layer));
          vec4 nrhB = texture(uTerrainNormalRough, vec3(uvB, layer));

          // Close camera emphasizes crisp micro blades/grains; distant camera smoothly favors macro tile
          float microMix = mix(0.32, 0.72, distFade);
          vec3 srgbAlb = mix(albB.rgb, albA.rgb, microMix);
          float ao = mix(albB.a, albA.a, microMix);
          float rough = mix(nrhB.b, nrhA.b, microMix);
          float h = mix(nrhB.a, nrhA.a, 0.62);

          vec2 nA = (nrhA.rg * 2.0 - 1.0);
          vec2 nB = WF_ROT37_INV * (nrhB.rg * 2.0 - 1.0);
          vec2 nXY = mix(nB * 0.85, nA, microMix) * nStrength * mix(0.58, 1.0, distFade);

          WfMatSample s;
          s.albedo = srgbToLin(srgbAlb);
          s.nDelta = vec3(nXY.x, 0.0, nXY.y);
          s.roughness = rough;
          s.height = h;
          s.ao = ao;
          return s;
        }

        // Anti-tiling domain-warped 3-axis triplanar sampler with exact Whiteout world-space normals
        WfMatSample wfSampleTriplanar(vec3 wp, vec3 wn, float layer, float scale, float distFade, float nStrength, float warpAmt) {
          vec3 blend = pow(abs(wn), vec3(4.5));
          blend /= max(blend.x + blend.y + blend.z, 0.0001);

          // Low-frequency 3D geological warp destroys horizontal/vertical tile repetition on large cliffs!
          float wA = wfNoise2(wp.xz * 0.011 + vec2(wp.y * 0.009, 1.7)) - 0.5;
          float wB = wfNoise2(wp.xy * 0.013 + vec2(-2.3, wp.z * 0.011)) - 0.5;
          vec3 p = wp + vec3(wA, wB * 0.65, -wA * 0.8 + wB * 0.5) * warpAmt;

          // Primary medium geological scale (crags, fractures, bedding)
          vec2 uvX = p.zy * scale;
          vec2 uvY = p.xz * scale;
          vec2 uvZ = p.xy * scale;

          vec4 aX = texture(uTerrainAlbedoAO, vec3(uvX, layer));
          vec4 aY = texture(uTerrainAlbedoAO, vec3(uvY, layer));
          vec4 aZ = texture(uTerrainAlbedoAO, vec3(uvZ, layer));

          vec4 nX = texture(uTerrainNormalRough, vec3(uvX, layer));
          vec4 nY = texture(uTerrainNormalRough, vec3(uvY, layer));
          vec4 nZ = texture(uTerrainNormalRough, vec3(uvZ, layer));

          vec3 alb = aX.rgb * blend.x + aY.rgb * blend.y + aZ.rgb * blend.z;
          float ao = aX.a * blend.x + aY.a * blend.y + aZ.a * blend.z;
          float rough = nX.b * blend.x + nY.b * blend.y + nZ.b * blend.z;
          float h = nX.a * blend.x + nY.a * blend.y + nZ.a * blend.z;

          vec2 tX = nX.rg * 2.0 - 1.0;
          vec2 tY = nY.rg * 2.0 - 1.0;
          vec2 tZ = nZ.rg * 2.0 - 1.0;

          vec3 dN = (
            vec3(0.0, tX.y, tX.x) * blend.x +
            vec3(tY.x, 0.0, tY.y) * blend.y +
            vec3(tZ.x, tZ.y, 0.0) * blend.z
          ) * nStrength;

          // Macro rotated anti-tiling pass on dominant axis (kills distant cliff repetition cleanly!)
          float macroScale = scale * 0.31;
          vec2 domBase = (blend.x >= blend.y && blend.x >= blend.z)
            ? p.zy
            : (blend.z >= blend.y ? p.xy : p.xz);
          vec2 domMacroUv = (WF_ROT37 * domBase) * macroScale + vec2(3.17, -1.93);
          vec4 macA = texture(uTerrainAlbedoAO, vec3(domMacroUv, layer));
          vec4 macN = texture(uTerrainNormalRough, vec3(domMacroUv, layer));
          float macroBlend = mix(0.56, 0.34, distFade);
          alb = mix(alb, alb * (0.52 + 0.96 * macA.rgb), macroBlend);
          ao = mix(ao, ao * macA.a, macroBlend * 0.55);
          h = mix(h, macN.a, macroBlend * 0.42);
          vec2 macT = WF_ROT37_INV * (macN.rg * 2.0 - 1.0) * (nStrength * 0.58 * macroBlend);
          vec3 macDelta = (blend.x >= blend.y && blend.x >= blend.z)
            ? vec3(0.0, macT.y, macT.x)
            : (blend.z >= blend.y ? vec3(macT.x, macT.y, 0.0) : vec3(macT.x, 0.0, macT.y));
          dN = mix(dN, dN * 0.72 + macDelta, 0.65);

          // Close-to-medium micro rock detail pass on Balanced/Quality tiers
          if (uQualityTier > 0.5 && distFade > 0.04) {
            float mScale = scale * 2.75;
            vec2 domMicroUv = domBase * mScale + vec2(-1.4, 2.2);
            vec4 ma = texture(uTerrainAlbedoAO, vec3(domMicroUv, layer));
            vec4 mn = texture(uTerrainNormalRough, vec3(domMicroUv, layer));
            float mAmt = 0.36 * distFade;
            alb = mix(alb, alb * (0.64 + 0.72 * ma.rgb), mAmt);
            ao = mix(ao, ao * ma.a, mAmt * 0.65);
            vec2 mt = (mn.rg * 2.0 - 1.0) * (nStrength * 0.62 * distFade);
            vec3 mDelta = (blend.x >= blend.y && blend.x >= blend.z)
              ? vec3(0.0, mt.y, mt.x)
              : (blend.z >= blend.y ? vec3(mt.x, mt.y, 0.0) : vec3(mt.x, 0.0, mt.y));
            dN += mDelta;
          }

          WfMatSample s;
          s.albedo = srgbToLin(alb);
          s.nDelta = dN;
          s.roughness = rough;
          s.height = h;
          s.ao = ao;
          return s;
        }

        vec3 evalElevationMode(float hNorm) {
          vec3 c0 = srgbToLin(vec3(0.06, 0.18, 0.42));
          vec3 c1 = srgbToLin(vec3(0.14, 0.52, 0.64));
          vec3 c2 = srgbToLin(vec3(0.28, 0.66, 0.34));
          vec3 c3 = srgbToLin(vec3(0.82, 0.72, 0.36));
          vec3 c4 = srgbToLin(vec3(0.62, 0.34, 0.22));
          vec3 c5 = srgbToLin(vec3(0.96, 0.98, 1.0));
          vec3 col = mix(c0, c1, smoothstep(0.0, uSeaLevel, hNorm));
          col = mix(col, c2, smoothstep(uSeaLevel, uSeaLevel + 0.12, hNorm));
          col = mix(col, c3, smoothstep(uSeaLevel + 0.12, 0.54, hNorm));
          col = mix(col, c4, smoothstep(0.54, 0.78, hNorm));
          col = mix(col, c5, smoothstep(0.78, 0.96, hNorm));
          float contour = abs(fract(vWorldPos.y / 25.0) - 0.5);
          col *= mix(0.76, 1.0, smoothstep(0.42, 0.48, contour));
          return col;
        }
        `,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 N = normalize(vWorldNorm);
        float slope = 1.0 - clamp(N.y, 0.0, 1.0);
        float moisture = clamp(vTerrainData.x, 0.0, 1.0);
        float flow = clamp(vTerrainData.y, 0.0, 1.0);
        float wDepth = vTerrainData.z;
        float hNorm = vTerrainData.w;
        float desertBiomeMask = clamp(vTerrainMeta.x, 0.0, 1.0);
        float concavity = clamp(vTerrainMeta.y, -1.0, 1.0);
        float forestBiomeMask = clamp(vTerrainMeta.z, 0.0, 1.0);
        float tundraBiomeMask = clamp(vTerrainMeta.w, 0.0, 1.0);

        float aboveSea = uWaterEnabled > 0.5
          ? clamp((hNorm - uSeaLevel) / max(1.0 - uSeaLevel, 0.01), 0.0, 1.0)
          : hNorm;

        float camDist = length(cameraPosition - vWorldPos);
        float distFade = 1.0 - smoothstep(130.0, 680.0, camDist);
        float detailAmt = clamp(0.45 + uSurfaceDetail * 0.75, 0.2, 1.25);

        vec3 wfWorldNormal = N;
        float wfRoughness = 0.88;
        float wfAO = 1.0;
        vec3 finalLinearColor = vec3(0.4);

        if (uViewMode > 0.5 && uViewMode < 1.5) {
          finalLinearColor = evalElevationMode(hNorm);
        } else if (uViewMode >= 1.5 && uViewMode < 2.5) {
          vec3 dryC = srgbToLin(vec3(0.84, 0.64, 0.30));
          vec3 midC = srgbToLin(vec3(0.24, 0.64, 0.44));
          vec3 wetC = srgbToLin(vec3(0.10, 0.48, 0.86));
          finalLinearColor = moisture < 0.5
            ? mix(dryC, midC, moisture * 2.0)
            : mix(midC, wetC, (moisture - 0.5) * 2.0);
          finalLinearColor = mix(finalLinearColor, srgbToLin(vec3(0.20, 0.82, 0.98)), smoothstep(0.55, 0.85, flow));
        } else if (uViewMode >= 2.5) {
          float deg = degrees(acos(clamp(N.y, 0.0, 1.0)));
          vec3 flatC = srgbToLin(vec3(0.18, 0.68, 0.36));
          vec3 midC = srgbToLin(vec3(0.92, 0.70, 0.16));
          vec3 steepC = srgbToLin(vec3(0.86, 0.22, 0.20));
          finalLinearColor = deg < 22.0
            ? mix(flatC, midC, deg / 22.0)
            : mix(midC, steepC, clamp((deg - 22.0) / 26.0, 0.0, 1.0));
        } else {
          // Macro & medium geographical breakup noise (kills horizontal banding and uniform flat color!)
          float macroA = wfFbm2(vWorldPos.xz * 0.0052 + vec2(3.1, -1.7));
          float macroB = wfFbm2(vWorldPos.xz * 0.0175 + vec2(-5.4, 2.9));
          float medBreak = wfFbm2(vWorldPos.xz * 0.045 + vec2(macroA * 1.4, -macroB * 1.2));
          float varAmt = clamp(uMaterialVariation, 0.0, 1.0);

          // Surface orientation relative to sun & shaded north aspect
          vec2 horizN = N.xz;
          float hLen = length(horizN);
          vec2 aspectDir = hLen > 0.001 ? horizN / hLen : vec2(0.0, 1.0);
          vec2 sunHoriz = normalize(uSunDir.xz + vec2(1e-4));
          float sunFacing = dot(aspectDir, sunHoriz) * clamp(slope * 4.0, 0.0, 1.0);
          float coolAspect = clamp(-aspectDir.y * 0.5 + 0.5, 0.0, 1.0) * clamp(slope * 3.5, 0.0, 1.0);

          bool isDesert = (uCategory > 1.5 && uCategory < 2.5);
          bool isTropical = (uCategory > 2.5 && uCategory < 3.5);
          bool isTemperate = (uCategory > 0.5 && uCategory < 1.5);
          bool isAlpine = (uCategory < 0.5);

          // --- 1. Compute geographically grounded material weights ---
          // Irregular organic slope threshold breaks up contour bands
          float slopeNoise = (macroA - 0.5) * 0.11 + (macroB - 0.5) * 0.075 + (medBreak - 0.5) * 0.045;
          float effectiveSlope = slope + slopeNoise * (0.45 + 0.85 * varAmt);

          // Rock dominates steep mountain cliffs, canyon walls, and sharp rocky crests
          float cliffStart = isDesert ? 0.12 : (isTropical ? 0.24 : 0.17);
          float cliffEnd = isDesert ? 0.26 : (isTropical ? 0.44 : 0.34);
          float wRock = smoothstep(cliffStart, cliffEnd, effectiveSlope);
          // Exposed bedrock outcrops on convex mountain ridges
          float ridgeExposure = smoothstep(-0.02, -0.14, concavity) * smoothstep(0.28, 0.58, aboveSea + macroB * 0.14);
          wRock = clamp(max(wRock, ridgeExposure * (isTropical ? 0.55 : 0.88)), 0.0, 1.0);
          if (isTropical) {
            // Tropical karst keeps lush moss/jungle clinging to ledges even on steep spires
            wRock *= 0.82;
          }

          // Scree & exposed talus stone bridges cliff bases, gullies, and high rocky shoulders
          float talusBelt = smoothstep(0.09, 0.20, effectiveSlope) * (1.0 - smoothstep(0.24, 0.42, effectiveSlope));
          float cliffBaseScree = smoothstep(0.015, 0.14, concavity) * smoothstep(0.08, 0.24, slope);
          float highScree = smoothstep(0.46, 0.72, aboveSea + (macroA - 0.5) * 0.18) * (1.0 - wRock * 0.65);
          float desertWashScree = isDesert ? smoothstep(0.05, 0.16, effectiveSlope) * (0.55 + 0.45 * macroB) : 0.0;
          float wScree = clamp(
            talusBelt * (0.45 + 0.35 * macroB) +
            cliffBaseScree * 0.85 +
            highScree * (isTropical ? 0.22 : 0.68) +
            desertWashScree,
            0.0,
            1.0
          ) * (1.0 - wRock * 0.72);

          // Dirt appears around grass-to-rock transitions, moderate slopes, erosion gullies, and organic soil patches
          float slopeDirt = smoothstep(0.07, 0.16, effectiveSlope) * (1.0 - smoothstep(0.19, 0.32, effectiveSlope));
          float gullyDirt = smoothstep(0.28, 0.75, flow) * (1.0 - smoothstep(0.25, 0.42, slope)) * 0.65;
          float drySoilPatch = smoothstep(0.58, 0.78, macroB * 0.65 + (1.0 - moisture) * 0.35) * (0.35 + 0.45 * varAmt);
          float wDirt = clamp(
            slopeDirt * 0.78 + gullyDirt + drySoilPatch * (isDesert ? 0.55 : 0.42) + tundraBiomeMask * 0.32,
            0.0,
            1.0
          ) * (1.0 - wRock * 0.85);

          // Sand covers shorelines/riverbanks when water is enabled AND arid desert floors/dunes
          float wSand = 0.0;
          float wetEdge = 0.0;
          if (uWaterEnabled > 0.5) {
            float shoreBand = (1.0 - smoothstep(0.004, 0.048 + macroB * 0.015, aboveSea)) * (1.0 - smoothstep(0.16, 0.34, slope));
            float subWater = smoothstep(0.0, 0.025, wDepth);
            wSand = clamp(shoreBand + subWater * 0.85, 0.0, 0.96);
            wetEdge = clamp(
              smoothstep(-0.008, 0.012, wDepth) * (1.0 - smoothstep(0.018, 0.065, wDepth)) +
              (1.0 - smoothstep(0.0, 0.012, aboveSea)) * 0.75,
              0.0,
              1.0
            );
          }
          if (isDesert) {
            float canyonFloor = (1.0 - smoothstep(0.07, 0.21, effectiveSlope));
            wSand = max(wSand, canyonFloor * 0.95);
          } else if (desertBiomeMask > 0.05) {
            wSand = max(wSand, desertBiomeMask * (1.0 - wRock) * 0.85);
          }

          // Grass dominates habitable valleys, rolling meadows, and foothills
          float wGrass = isDesert
            ? clamp((moisture - 0.38) * 2.2 * (1.0 - wRock), 0.0, 0.45)
            : clamp(1.0 - max(wRock, wSand * 0.92), 0.0, 1.0);
          wGrass *= (1.0 - wScree * 0.55) * (1.0 - wDirt * 0.42);
          // Thin grass naturally at very high alpine altitudes
          if (!isTropical && !isDesert) {
            wGrass *= (1.0 - smoothstep(0.62, 0.84, aboveSea + (macroA - 0.5) * 0.14) * 0.82);
          }

          // Snow accumulates on high elevations, shaded faces, concave gullies, and sheds off steep cliffs
          float wSnow = 0.0;
          if (uSnowCoverage > 0.02 && (!isDesert && !isTropical)) {
            float snowLine = mix(0.94, 0.34, uSnowCoverage);
            // Shaded faces and concave bowls hold snow slightly lower; sun-baked faces push snowline up
            float aspectShift = (coolAspect - 0.5) * 0.07 - sunFacing * 0.045 + concavity * 0.12;
            float snowNoise = (macroA - 0.5) * 0.14 + (macroB - 0.5) * 0.08 + (medBreak - 0.5) * 0.04;
            float snowElev = smoothstep(snowLine - 0.09, snowLine + 0.10, aboveSea + aspectShift + snowNoise);
            float snowSlopeKeep = 1.0 - smoothstep(0.24, 0.50, slope - concavity * 0.14 - (medBreak - 0.5) * 0.08);
            wSnow = clamp(snowElev * snowSlopeKeep, 0.0, 1.0);
          }

          // Ensure base ground weights never vanish
          float baseSum = wGrass + wRock + wDirt + wSand + wScree + wSnow;
          if (baseSum < 0.001) wRock = 1.0;

          // --- 2. Sample only active PBR material layers (wavefront-coherent GPU optimization) ---
          WfMatSample sGrass; sGrass.albedo = vec3(0.0); sGrass.nDelta = vec3(0.0); sGrass.roughness = 0.88; sGrass.height = 0.3; sGrass.ao = 1.0;
          WfMatSample sRock;  sRock.albedo  = vec3(0.0); sRock.nDelta  = vec3(0.0); sRock.roughness  = 0.88; sRock.height  = 0.5; sRock.ao  = 1.0;
          WfMatSample sDirt;  sDirt.albedo  = vec3(0.0); sDirt.nDelta  = vec3(0.0); sDirt.roughness  = 0.92; sDirt.height  = 0.3; sDirt.ao  = 1.0;
          WfMatSample sSand;  sSand.albedo  = vec3(0.0); sSand.nDelta  = vec3(0.0); sSand.roughness  = 0.82; sSand.height  = 0.3; sSand.ao  = 1.0;
          WfMatSample sScree; sScree.albedo = vec3(0.0); sScree.nDelta = vec3(0.0); sScree.roughness = 0.88; sScree.height = 0.45; sScree.ao = 1.0;
          WfMatSample sSnow;  sSnow.albedo  = vec3(0.0); sSnow.nDelta  = vec3(0.0); sSnow.roughness  = 0.55; sSnow.height  = 0.4; sSnow.ao  = 1.0;

          if (wGrass > 0.01) {
            sGrass = wfSamplePlanar(vWorldPos.xz, 0.0, 0.165, distFade, 1.15 * detailAmt);
            // Rich multi-scale grass tinting: lush moist emerald, sunlit warm meadow, dry upland olive/straw
            vec3 tintLush, tintSun, tintDry;
            if (isAlpine) {
              tintLush = srgbToLin(vec3(0.54, 0.94, 0.54));
              tintSun  = srgbToLin(vec3(0.88, 1.04, 0.52));
              tintDry  = srgbToLin(vec3(0.96, 0.86, 0.52));
            } else if (isTemperate) {
              tintLush = srgbToLin(vec3(0.58, 0.98, 0.50));
              tintSun  = srgbToLin(vec3(0.98, 1.08, 0.46));
              tintDry  = srgbToLin(vec3(1.04, 0.90, 0.50));
            } else if (isTropical) {
              tintLush = srgbToLin(vec3(0.42, 0.94, 0.50));
              tintSun  = srgbToLin(vec3(0.78, 1.06, 0.46));
              tintDry  = srgbToLin(vec3(0.84, 0.92, 0.46));
            } else {
              tintLush = srgbToLin(vec3(0.56, 0.94, 0.52));
              tintSun  = srgbToLin(vec3(0.92, 1.04, 0.48));
              tintDry  = srgbToLin(vec3(0.98, 0.86, 0.50));
            }
            float dryPatch = clamp(
              (1.0 - moisture) * 0.48 + macroA * 0.42 + sunFacing * 0.24 + (aboveSea * 0.25) - forestBiomeMask * 0.30,
              0.0,
              1.0
            );
            float patchTone = clamp(macroB * 0.62 + medBreak * 0.38, 0.0, 1.0);
            vec3 grassTint = mix(tintLush, tintSun, patchTone);
            grassTint = mix(grassTint, tintDry, smoothstep(0.48, 0.85, dryPatch) * (0.48 + 0.52 * varAmt));
            // Subtle darker mossy undertone inside dense forests and cool shaded valleys
            grassTint *= mix(1.0, 0.80, clamp(forestBiomeMask * 0.6 + coolAspect * 0.3, 0.0, 0.85));
            sGrass.albedo *= grassTint * 1.52;
          }

          if (wRock > 0.01) {
            float rockScale = isDesert ? 0.026 : 0.030;
            float rockWarp = isDesert ? 8.5 : 14.0;
            sRock = wfSampleTriplanar(vWorldPos, N, 1.0, rockScale, distFade, 1.28 * detailAmt, rockWarp);

            // Multi-scale irregular geological strata (tilted/warped sedimentary beds + subtle metamorphic veins)
            float strataWarp = (macroA - 0.5) * 18.0 + (macroB - 0.5) * 8.0 + (sRock.height - 0.5) * 4.5;
            float strataY = vWorldPos.y * (isDesert ? 0.078 : 0.042) + strataWarp * 0.16;
            float strataNoiseA = wfNoise2(vec2(strataY, macroA * 2.2));
            float strataNoiseB = wfNoise2(vec2(strataY * 2.4 + 4.1, macroB * 2.8));
            float strata = clamp(strataNoiseA * 0.62 + strataNoiseB * 0.38, 0.0, 1.0);

            vec3 rockCool, rockWarm, rockStrata;
            if (isAlpine) {
              rockCool   = srgbToLin(vec3(0.58, 0.62, 0.67));
              rockWarm   = srgbToLin(vec3(0.78, 0.72, 0.64));
              rockStrata = srgbToLin(vec3(0.86, 0.84, 0.81));
            } else if (isTemperate) {
              rockCool   = srgbToLin(vec3(0.64, 0.66, 0.65));
              rockWarm   = srgbToLin(vec3(0.84, 0.78, 0.68));
              rockStrata = srgbToLin(vec3(0.90, 0.86, 0.79));
            } else if (isDesert) {
              rockCool   = srgbToLin(vec3(0.76, 0.44, 0.29));
              rockWarm   = srgbToLin(vec3(0.96, 0.60, 0.36));
              rockStrata = srgbToLin(vec3(0.90, 0.74, 0.50));
            } else if (isTropical) {
              rockCool   = srgbToLin(vec3(0.46, 0.51, 0.50));
              rockWarm   = srgbToLin(vec3(0.64, 0.60, 0.52));
              rockStrata = srgbToLin(vec3(0.56, 0.62, 0.54));
            } else {
              rockCool   = srgbToLin(vec3(0.60, 0.61, 0.60));
              rockWarm   = srgbToLin(vec3(0.80, 0.73, 0.63));
              rockStrata = srgbToLin(vec3(0.86, 0.83, 0.76));
            }

            // Variation between mountain faces: sun-exposed faces weather warmer, shaded faces cooler
            float faceWarmth = clamp(0.45 + sunFacing * 0.38 + (macroA - 0.5) * 0.55 * varAmt, 0.0, 1.0);
            vec3 rockTint = mix(rockCool, rockWarm, faceWarmth);
            float strataAmt = isDesert ? 0.64 : (0.30 + 0.18 * varAmt);
            rockTint = mix(rockTint, rockStrata, smoothstep(0.40, 0.82, strata) * strataAmt);

            // Subtle lichen/moss weathering clinging to damp, upward-tilted rock ledges (non-desert)
            if (!isDesert) {
              float mossCling = smoothstep(0.24, 0.58, N.y + (macroB - 0.5) * 0.22) *
                smoothstep(0.32, 0.78, moisture + coolAspect * 0.25) *
                (1.0 - smoothstep(0.58, 0.78, aboveSea));
              vec3 mossCol = srgbToLin(isTropical ? vec3(0.28, 0.56, 0.24) : vec3(0.38, 0.48, 0.30));
              rockTint = mix(rockTint, mossCol, mossCling * (isTropical ? 0.58 : 0.32));
            }

            float strataCrease = mix(1.0, 0.84 + 0.24 * strataNoiseB, isDesert ? 0.60 : 0.32);
            sRock.albedo *= rockTint * 1.44 * strataCrease;
          }

          if (wDirt > 0.01) {
            sDirt = wfSamplePlanar(vWorldPos.xz, 2.0, 0.095, distFade, 1.05 * detailAmt);
            vec3 dirtTint = isDesert
              ? srgbToLin(vec3(0.96, 0.68, 0.46))
              : (isTemperate
                ? srgbToLin(vec3(0.95, 0.86, 0.74))
                : srgbToLin(vec3(0.86, 0.80, 0.72)));
            // Damp soil darkens naturally in moist hollows and near streams
            float dampSoil = clamp(moisture * 0.55 + flow * 0.55 + concavity * 0.6, 0.0, 1.0);
            sDirt.albedo *= dirtTint * mix(1.22, 0.86, dampSoil);
            sDirt.roughness = mix(sDirt.roughness, 0.74, dampSoil * 0.45);
          }

          if (wSand > 0.01) {
            sSand = wfSamplePlanar(vWorldPos.xz, 3.0, 0.075, distFade, 0.92 * detailAmt);
            vec3 sandTint = isDesert
              ? srgbToLin(vec3(1.02, 0.88, 0.68))
              : srgbToLin(vec3(1.02, 0.96, 0.84));
            // Subtle warm-dune macro variation
            sandTint *= mix(0.90, 1.10, macroA * 0.6 + macroB * 0.4);
            sSand.albedo *= sandTint * 1.12;
            // Wet shoreline sand darkens and gains natural specular sheen
            if (wetEdge > 0.01) {
              sSand.albedo *= mix(1.0, 0.58, wetEdge);
              sSand.roughness = mix(sSand.roughness, 0.38, wetEdge);
            }
          }

          if (wScree > 0.01) {
            // Use anti-tiling triplanar on steeper scree chutes, planar on gentle aprons
            if (slope > 0.16) {
              sScree = wfSampleTriplanar(vWorldPos, N, 4.0, 0.095, distFade, 1.14 * detailAmt, 6.0);
            } else {
              sScree = wfSamplePlanar(vWorldPos.xz, 4.0, 0.135, distFade, 1.12 * detailAmt);
            }
            vec3 screeTint = isDesert
              ? srgbToLin(vec3(0.92, 0.64, 0.44))
              : (isAlpine
                ? srgbToLin(vec3(0.76, 0.77, 0.79))
                : srgbToLin(vec3(0.84, 0.81, 0.75)));
            screeTint *= mix(0.88, 1.12, macroB);
            sScree.albedo *= screeTint * 1.38;
          }

          if (wSnow > 0.01) {
            sSnow = wfSamplePlanar(vWorldPos.xz, 5.0, 0.055, distFade, 0.72 * detailAmt);
            // Subtle cool sky reflection in snow shadows & bright crisp sunlit crests
            vec3 snowShadow = srgbToLin(vec3(0.78, 0.87, 0.98));
            vec3 snowSun = srgbToLin(vec3(0.99, 0.995, 1.00));
            vec3 snowTint = mix(snowShadow, snowSun, clamp(N.y * 0.55 + sunFacing * 0.30 + 0.35, 0.0, 1.0));
            sSnow.albedo *= snowTint * 1.04;
          }

          // --- 3. Height-weighted splat blending (natural micro-interlocking boundaries) ---
          const float DEPTH = 0.26;
          const float SHARP = 0.16;

          float eGrass = wGrass > 0.005 ? wGrass + sGrass.height * DEPTH * smoothstep(0.0, 0.15, wGrass) : -1.0;
          float eRock  = wRock  > 0.005 ? wRock  + sRock.height  * DEPTH * smoothstep(0.0, 0.15, wRock)  : -1.0;
          float eDirt  = wDirt  > 0.005 ? wDirt  + sDirt.height  * DEPTH * smoothstep(0.0, 0.15, wDirt)  : -1.0;
          float eSand  = wSand  > 0.005 ? wSand  + sSand.height  * DEPTH * smoothstep(0.0, 0.15, wSand)  : -1.0;
          float eScree = wScree > 0.005 ? wScree + sScree.height * DEPTH * smoothstep(0.0, 0.15, wScree) : -1.0;
          // Snow settles into rock crevices first (inverted underlying rock height bias)
          float snowCreviceBoost = (1.0 - sRock.height) * 0.18 * step(0.01, wRock);
          float eSnow  = wSnow  > 0.005 ? wSnow  + (sSnow.height * 0.65 + snowCreviceBoost) * DEPTH * smoothstep(0.0, 0.15, wSnow) : -1.0;

          float maxE = max(max(max(eGrass, eRock), max(eDirt, eSand)), max(eScree, eSnow));
          float cut = maxE - SHARP;

          float bGrass = wGrass > 0.005 ? max(eGrass - cut, 0.0) : 0.0;
          float bRock  = wRock  > 0.005 ? max(eRock  - cut, 0.0) : 0.0;
          float bDirt  = wDirt  > 0.005 ? max(eDirt  - cut, 0.0) : 0.0;
          float bSand  = wSand  > 0.005 ? max(eSand  - cut, 0.0) : 0.0;
          float bScree = wScree > 0.005 ? max(eScree - cut, 0.0) : 0.0;
          float bSnow  = wSnow  > 0.005 ? max(eSnow  - cut, 0.0) : 0.0;

          float invSum = 1.0 / max(bGrass + bRock + bDirt + bSand + bScree + bSnow, 0.0001);
          bGrass *= invSum;
          bRock  *= invSum;
          bDirt  *= invSum;
          bSand  *= invSum;
          bScree *= invSum;
          bSnow  *= invSum;

          finalLinearColor =
            sGrass.albedo * bGrass +
            sRock.albedo  * bRock  +
            sDirt.albedo  * bDirt  +
            sSand.albedo  * bSand  +
            sScree.albedo * bScree +
            sSnow.albedo  * bSnow;

          vec3 combinedNormalDelta =
            sGrass.nDelta * bGrass +
            sRock.nDelta  * bRock  +
            sDirt.nDelta  * bDirt  +
            sSand.nDelta  * bSand  +
            sScree.nDelta * bScree +
            sSnow.nDelta  * bSnow;

          wfWorldNormal = normalize(N + combinedNormalDelta);

          wfRoughness =
            sGrass.roughness * bGrass +
            sRock.roughness  * bRock  +
            sDirt.roughness  * bDirt  +
            sSand.roughness  * bSand  +
            sScree.roughness * bScree +
            sSnow.roughness  * bSnow;

          wfAO =
            sGrass.ao * bGrass +
            sRock.ao  * bRock  +
            sDirt.ao  * bDirt  +
            sSand.ao  * bSand  +
            sScree.ao * bScree +
            sSnow.ao  * bSnow;

          // Subtle macro cavity occlusion in concave valleys & gullies
          float macroAO = clamp(1.0 - max(concavity, 0.0) * 0.42, 0.78, 1.0);
          wfAO = clamp(wfAO * macroAO, 0.40, 1.0);

          // Gentle macro shading variation prevents flat monotony at distant aerial scale
          finalLinearColor *= mix(0.92, 1.08, macroA * 0.65 + macroB * 0.35);
        }

        diffuseColor.rgb = finalLinearColor;
        `,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = clamp(wfRoughness, 0.36, 0.98);
        `,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        if (uViewMode < 0.5) {
          normal = normalize((viewMatrix * vec4(wfWorldNormal, 0.0)).xyz);
        }
        `,
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
        if (uViewMode < 0.5) {
          reflectedLight.indirectDiffuse *= wfAO;
          reflectedLight.indirectSpecular *= wfAO;
        }
        `,
      )
      .replace(
        '#include <fog_fragment>',
        `// Crisp atmospheric aerial perspective scaled smoothly with world dimensions
        float distCam = length(cameraPosition - vWorldPos);
        float sizeRatio = max(1.0, uWorldSize / 1280.0);
        float hazeStart = 240.0 * sizeRatio;
        float hazeRate = (0.00050 / sizeRatio) * uAerialStrength * 1.65;
        float heightAtten = exp(-max(vWorldPos.y - 40.0, 0.0) * 0.0024);
        float aerial = clamp((1.0 - exp(-max(distCam - hazeStart, 0.0) * hazeRate)) * (0.45 + 0.55 * heightAtten), 0.0, 0.42);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, uHorizonColor, aerial);
        `,
      );
  };

  material.customProgramCacheKey = () => 'worldforge-pbr-triplanar-terrain-v3';

  return {
    material,
    uniforms,
    textures,
    syncSpec: (spec, sunDir, horizonColor) => {
      uniforms.uCategory.value = CATEGORY_TO_INT[spec.geography.category];
      uniforms.uSeaLevel.value = spec.dimensions.seaLevelNormalized;
      uniforms.uMaxElev.value = spec.dimensions.maxElevationMeters;
      uniforms.uSnowCoverage.value = spec.geography.snowCoverage;
      uniforms.uSurfaceDetail.value = spec.geography.surfaceDetail;
      uniforms.uMaterialVariation.value = spec.geography.materialVariation;
      uniforms.uWaterEnabled.value = spec.geography.waterEnabled ? 1 : 0;
      uniforms.uSunDir.value.copy(sunDir).normalize();
      uniforms.uHorizonColor.value.copy(horizonColor);
      uniforms.uAerialStrength.value = Math.max(0.15, Math.min(1.0, spec.environment.fogDensity * 1400));
      uniforms.uWorldSize.value = spec.dimensions.sizeMeters;
    },
    setViewMode: (mode) => {
      uniforms.uViewMode.value = VIEWMODE_TO_INT[mode];
    },
    setQualityTier: (tier) => {
      uniforms.uQualityTier.value = tier;
    },
    dispose: () => {
      material.dispose();
      textures.dispose();
    },
  };
}
