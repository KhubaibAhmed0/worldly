import * as THREE from 'three';
import type { LandscapeCategory, ViewportMode, WorldSpec } from '../../core';
import { injectSceneLighting, type SceneUniforms } from './sceneLighting';
import {
  TERRAIN_RELIEF_VERTEX_GLSL,
  TERRAIN_SAMPLING_FRAGMENT_GLSL,
  TERRAIN_SHARED_GLSL,
} from './terrainSampling';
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
  uQualityTier: { value: number };
  uReliefCenter: { value: THREE.Vector3 };
  uReliefRadius: { value: number };
  uReliefLod: { value: number };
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
  syncSpec: (spec: WorldSpec, sunDir: THREE.Vector3) => void;
  setViewMode: (mode: ViewportMode) => void;
  setQualityTier: (tier: number) => void;
  dispose: () => void;
}

export function createTerrainMaterial(
  wireframe: boolean,
  scene: SceneUniforms,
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
    uQualityTier: { value: 1 },
    uReliefCenter: { value: new THREE.Vector3() },
    uReliefRadius: { value: 0 },
    uReliefLod: { value: 4 },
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
    injectSceneLighting(shader, scene);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        ${TERRAIN_SHARED_GLSL}
        ${TERRAIN_RELIEF_VERTEX_GLSL}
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
        // Materials keep sampling at the undisplaced position, which pins texture to relief
        transformed += wfRelief(vWorldPos, vWorldNorm);
        `,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uViewMode;
        uniform float uSeaLevel;
        uniform float uMaxElev;
        uniform float uSnowCoverage;
        uniform float uSurfaceDetail;
        uniform float uMaterialVariation;
        uniform float uWaterEnabled;
        uniform vec3 uSunDir;

        varying vec3 vWorldPos;
        varying vec3 vWorldNorm;
        varying vec4 vTerrainData;
        varying vec4 vTerrainMeta;

        ${TERRAIN_SHARED_GLSL}
        ${TERRAIN_SAMPLING_FRAGMENT_GLSL}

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

        wfDx = dFdx(vWorldPos);
        wfDy = dFdy(vWorldPos);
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

          bool isDesert = wfIsDesert();
          bool isTropical = wfIsTropical();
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

          // Leaf litter and bare soil break up the grass beneath trees
          float forestFloor = forestBiomeMask * smoothstep(0.42, 0.62, medBreak * 0.6 + macroB * 0.4) * (1.0 - wRock);
          if (!isDesert) wDirt = max(wDirt, forestFloor * 0.85);

          // Gravel gathers in irregular washes, favoring drainage lines
          float gravel = isDesert
            ? smoothstep(0.56, 0.68, medBreak * 0.55 + macroA * 0.45)
            : smoothstep(0.56, 0.72, medBreak * 0.62 + macroB * 0.3 + flow * 0.18);
          gravel *= 1.0 - smoothstep(0.08, 0.22, slope);
          wScree = max(wScree, gravel * 0.8);
          wRock *= 1.0 - gravel;
          wDirt *= 1.0 - gravel * 0.7;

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
            wSand = max(wSand, canyonFloor * 0.95) * (1.0 - gravel * 0.55);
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
            float snowSlopeKeep = 1.0 - smoothstep(0.32, 0.56, slope - concavity * 0.14 - (medBreak - 0.5) * 0.08);
            wSnow = clamp(snowElev * snowSlopeKeep, 0.0, 1.0);
          }

          // Ensure base ground weights never vanish
          float baseSum = wGrass + wRock + wDirt + wSand + wScree + wSnow;
          if (baseSum < 0.001) wRock = 1.0;

          // --- 2. Sample only active PBR material layers (wavefront-coherent GPU optimization) ---
          WfMatSample sGrass = wfEmptySample(0.88, 0.3);
          WfMatSample sRock = wfEmptySample(0.88, 0.5);
          WfMatSample sDirt = wfEmptySample(0.92, 0.3);
          WfMatSample sSand = wfEmptySample(0.82, 0.3);
          WfMatSample sScree = wfEmptySample(0.88, 0.45);
          WfMatSample sSnow = wfEmptySample(0.55, 0.4);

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
            // Pull lawn-green back toward natural olive, more so where the meadow is dry
            float grassLuma = dot(sGrass.albedo, vec3(0.2126, 0.7152, 0.0722));
            sGrass.albedo = mix(sGrass.albedo, grassLuma * vec3(1.12, 1.0, 0.52), 0.24 + 0.26 * smoothstep(0.35, 0.75, dryPatch));
          }

          if (wRock > 0.01) {
            sRock = wfSampleTriplanar(vWorldPos, N, WF_ROCK_LAYER, wfRockScale(), distFade, 1.28 * detailAmt, wfRockWarpAmount());

            // Multi-scale irregular geological strata (tilted/warped sedimentary beds + subtle metamorphic veins)
            float strataWarp = (macroA - 0.5) * 18.0 + (macroB - 0.5) * 8.0 + (sRock.height - 0.5) * 4.5;
            float strataY = vWorldPos.y * (isDesert ? 0.078 : 0.042) + strataWarp * (isDesert ? 0.16 : 0.30);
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
            float strataAmt = isDesert ? 0.70 : (0.18 + 0.14 * varAmt);
            rockTint = mix(rockTint, rockStrata, smoothstep(0.40, 0.82, strata) * strataAmt);

            // Subtle lichen/moss weathering clinging to damp, upward-tilted rock ledges (non-desert)
            if (!isDesert) {
              float mossCling = smoothstep(0.24, 0.58, N.y + (macroB - 0.5) * 0.22) *
                smoothstep(0.32, 0.78, moisture + coolAspect * 0.25) *
                (1.0 - smoothstep(0.58, 0.78, aboveSea));
              vec3 mossCol = srgbToLin(isTropical ? vec3(0.28, 0.56, 0.24) : vec3(0.38, 0.48, 0.30));
              rockTint = mix(rockTint, mossCol, mossCling * (isTropical ? 0.58 : 0.32));
            }

            float strataCrease = mix(1.0, 0.84 + 0.24 * strataNoiseB, isDesert ? 0.60 : 0.20);
            sRock.albedo *= rockTint * 1.44 * strataCrease;

            // Dark runoff streaks and pale bleached runs trail down steep faces
            if (uQualityTier > 0.5 && slope > 0.3) {
              float facing = abs(N.x) / max(abs(N.x) + abs(N.z), 0.001);
              float across = mix(vWorldPos.x, vWorldPos.z, smoothstep(0.35, 0.65, facing));
              // Wander sideways while descending, otherwise the runs weave a grid with the strata
              across += (wfNoise2(vWorldPos.xy * 0.03) + wfNoise2(vWorldPos.zy * 0.03 + 5.0) - 1.0) * 14.0;
              float fine = wfNoise2(vec2(across * 0.4 + 9.0, vWorldPos.y * 0.02));
              float run = wfNoise2(vec2(across * 0.11, vWorldPos.y * 0.008)) * 0.7 + mix(0.5, fine, distFade) * 0.3;
              float streak = smoothstep(0.3, 0.6, slope);
              sRock.albedo *= 1.0 - smoothstep(0.58, 0.8, run) * streak * 0.34;
              sRock.albedo *= 1.0 + smoothstep(0.42, 0.22, run) * streak * 0.16;
            }
          }

          if (wDirt > 0.01) {
            // Planar projection smears on slopes, so steep soil switches to three axes
            if (slope > 0.2) {
              sDirt = wfSampleTriplanar(vWorldPos, N, 2.0, 0.095, distFade, 1.05 * detailAmt, 4.0);
            } else {
              sDirt = wfSamplePlanar(vWorldPos.xz, 2.0, 0.095, distFade, 1.05 * detailAmt);
            }
            vec3 dirtTint = isDesert
              ? srgbToLin(vec3(0.96, 0.68, 0.46))
              : (isTemperate
                ? srgbToLin(vec3(0.84, 0.86, 0.76))
                : srgbToLin(vec3(0.86, 0.80, 0.72)));
            dirtTint = mix(dirtTint, srgbToLin(vec3(0.74, 0.60, 0.40)), forestFloor * step(uCategory, 1.5) * 0.7);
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
      );
  };

  material.customProgramCacheKey = () => 'worldforge-pbr-triplanar-terrain-v10';

  return {
    material,
    uniforms,
    textures,
    syncSpec: (spec, sunDir) => {
      uniforms.uCategory.value = CATEGORY_TO_INT[spec.geography.category];
      uniforms.uSeaLevel.value = spec.dimensions.seaLevelNormalized;
      uniforms.uMaxElev.value = spec.dimensions.maxElevationMeters;
      uniforms.uSnowCoverage.value = spec.geography.snowCoverage;
      uniforms.uSurfaceDetail.value = spec.geography.surfaceDetail;
      uniforms.uMaterialVariation.value = spec.geography.materialVariation;
      uniforms.uWaterEnabled.value = spec.geography.waterEnabled ? 1 : 0;
      uniforms.uSunDir.value.copy(sunDir).normalize();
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
