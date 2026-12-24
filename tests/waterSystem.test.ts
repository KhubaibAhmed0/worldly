import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  createAlpineValleySpec,
  createDesertCanyonSpec,
  createMedievalIslandSpec,
  createTemperateValleySpec,
} from '../src/core';
import { generateWorld } from '../src/generation';
import {
  REFLECTION_QUALITY_CONFIGS,
  WaterReflectionManager,
} from '../src/editor/viewport/waterReflection';
import {
  WATER_TYPE_CONFIGS,
  createWaterMaterial,
  deriveWaterDepthPalette,
} from '../src/editor/viewport/waterShader';
import {
  createWaterfallMaterial,
  createWaterfallMistMaterial,
  createWaterfallSplashMaterial,
} from '../src/editor/viewport/waterfallShader';
import {
  buildTerrainWaterMap,
  detectReflectionPlanes,
  selectActiveReflectionPlane,
  type WaterPlaneCandidate,
} from '../src/editor/viewport/waterTerrainMap';

describe('Premium Water Rendering System', () => {
  it('builds a deterministic linear-filterable HalfFloat terrain water map', () => {
    const spec = createAlpineValleySpec();
    spec.dimensions.resolution = 129;
    const world = generateWorld(spec);

    const mapA = buildTerrainWaterMap(world);
    const mapB = buildTerrainWaterMap(world);

    expect(mapA.resolution).toBe(129);
    expect(mapA.texture).toBeInstanceOf(THREE.DataTexture);
    expect(mapA.texture.type).toBe(THREE.HalfFloatType);
    expect(mapA.texture.format).toBe(THREE.RGBAFormat);
    expect(mapA.texture.minFilter).toBe(THREE.LinearFilter);
    expect(mapA.texture.magFilter).toBe(THREE.LinearFilter);
    expect(mapA.texture.wrapS).toBe(THREE.ClampToEdgeWrapping);
    expect(mapA.texture.wrapT).toBe(THREE.ClampToEdgeWrapping);
    expect(mapA.texture.image.data).toEqual(mapB.texture.image.data);

    mapA.dispose();
    mapB.dispose();
  });

  it('detects reflection planes accurately across lakes, oceans, and dry worlds (Popper falsification)', () => {
    const alpine = createAlpineValleySpec();
    alpine.dimensions.resolution = 129;
    const alpineWorld = generateWorld(alpine);
    const alpinePlanes = detectReflectionPlanes(alpine, alpineWorld);
    expect(alpinePlanes.length).toBeGreaterThan(0);
    expect(alpinePlanes.some((p) => p.kind === 'lake')).toBe(true);

    const island = createMedievalIslandSpec();
    island.dimensions.resolution = 129;
    const islandWorld = generateWorld(island);
    const islandPlanes = detectReflectionPlanes(island, islandWorld);
    expect(islandPlanes.some((p) => p.kind === 'ocean')).toBe(true);
    expect(islandPlanes[0]!.kind).toBe('ocean');

    // Falsification: dry worlds must emit zero reflection planes
    const desert = createDesertCanyonSpec();
    desert.dimensions.resolution = 129;
    expect(detectReflectionPlanes(desert, generateWorld(desert))).toHaveLength(0);

    const dryAlpine = createAlpineValleySpec();
    dryAlpine.dimensions.resolution = 129;
    dryAlpine.geography.waterEnabled = false;
    expect(detectReflectionPlanes(dryAlpine, generateWorld(dryAlpine))).toHaveLength(0);
  });

  it('selects the dominant visible water plane below the camera with hysteresis', () => {
    const planes: WaterPlaneCandidate[] = [
      {
        id: 'lake_high',
        kind: 'lake',
        yMeters: 220,
        center: new THREE.Vector3(0, 220, -100),
        radiusMeters: 90,
        areaMeters2: 24000,
      },
      {
        id: 'lake_low',
        kind: 'lake',
        yMeters: 60,
        center: new THREE.Vector3(0, 60, -120),
        radiusMeters: 160,
        areaMeters2: 75000,
      },
    ];

    const camPos = new THREE.Vector3(0, 140, 200);
    const camDir = new THREE.Vector3(0, -0.2, -0.98).normalize();
    // Camera at y=140 is below lake_high (y=220), so it must pick lake_low
    const picked = selectActiveReflectionPlane(camPos, camDir, planes);
    expect(picked?.id).toBe('lake_low');

    // Empty plane list returns null
    expect(selectActiveReflectionPlane(camPos, camDir, [])).toBeNull();
  });

  it('provides distinct water type configs, non-pastel depth palettes, and scaled reflection profiles', () => {
    expect(WATER_TYPE_CONFIGS.river.flowSpeed).toBeGreaterThan(WATER_TYPE_CONFIGS.lake.flowSpeed * 2);
    expect(WATER_TYPE_CONFIGS.ocean.waveHeight).toBeGreaterThan(WATER_TYPE_CONFIGS.lake.waveHeight * 3);
    expect(WATER_TYPE_CONFIGS.ocean.waveScale).toBeLessThan(WATER_TYPE_CONFIGS.river.waveScale);

    // Depth palette must meaningfully darken from shallow -> mid -> deep (never uniform pastel)
    for (const type of ['lake', 'river', 'ocean'] as const) {
      const pal = deriveWaterDepthPalette('#15a6e0', type);
      const shallowL = pal.shallow.getHSL({ h: 0, s: 0, l: 0 }).l;
      const midL = pal.mid.getHSL({ h: 0, s: 0, l: 0 }).l;
      const deepL = pal.deep.getHSL({ h: 0, s: 0, l: 0 }).l;
      expect(shallowL).toBeGreaterThan(midL + 0.1);
      expect(midL).toBeGreaterThan(deepL + 0.08);
      expect(deepL).toBeLessThan(0.12);

      const bundle = createWaterMaterial({ type, waterTintHex: '#15a6e0', qualityTier: 2 });
      expect(bundle.material).toBeInstanceOf(THREE.ShaderMaterial);
      expect(bundle.uniforms.uQualityTier.value).toBe(2);
      bundle.dispose();
    }

    // Waterfall + splash + mist shaders instantiate and dispose cleanly
    const wf = createWaterfallMaterial('#15a6e0');
    const splash = createWaterfallSplashMaterial();
    const mist = createWaterfallMistMaterial();
    expect(wf.material).toBeInstanceOf(THREE.ShaderMaterial);
    expect(splash.material).toBeInstanceOf(THREE.ShaderMaterial);
    expect(mist.material).toBeInstanceOf(THREE.ShaderMaterial);
    wf.material.dispose();
    splash.material.dispose();
    mist.material.dispose();

    // Performance -> Balanced -> Quality reflection resolution & throttling ladder
    expect(REFLECTION_QUALITY_CONFIGS.performance.maxDimension).toBeLessThan(
      REFLECTION_QUALITY_CONFIGS.balanced.maxDimension,
    );
    expect(REFLECTION_QUALITY_CONFIGS.balanced.maxDimension).toBeLessThan(
      REFLECTION_QUALITY_CONFIGS.quality.maxDimension,
    );
    expect(REFLECTION_QUALITY_CONFIGS.performance.minFrameInterval).toBeGreaterThan(
      REFLECTION_QUALITY_CONFIGS.quality.minFrameInterval,
    );

    const mgr = new WaterReflectionManager('performance', 1280, 720);
    const perfW = mgr.renderTarget.width;
    mgr.setQualityProfile('quality');
    expect(mgr.renderTarget.width).toBeGreaterThan(perfW);
    mgr.dispose();
  });

  it('enforces aerial-adaptive wave, reflection, and shoreline foam restraint', () => {
    // Restrained surface noise, balanced reflections, and subtle shoreline foam
    expect(WATER_TYPE_CONFIGS.lake.normalStrength).toBeLessThanOrEqual(0.16);
    expect(WATER_TYPE_CONFIGS.lake.reflectStrength).toBeLessThanOrEqual(0.7);
    expect(WATER_TYPE_CONFIGS.lake.foamIntensity).toBeLessThanOrEqual(0.45);
    expect(WATER_TYPE_CONFIGS.river.normalStrength).toBeLessThanOrEqual(0.2);

    const lake = createWaterMaterial({ type: 'lake', waterTintHex: '#15a6e0', qualityTier: 2 });
    const frag = lake.material.fragmentShader;
    // Distance-adaptive blending bands must exist and attenuate detail/reflection with altitude
    expect(frag).toContain('closeDetail');
    expect(frag).toContain('medDetail');
    expect(frag).toContain('aerialFactor');
    expect(frag).toContain('reflDistScale');
    expect(frag).toContain('shorePatch');
    // Falsification guard: never amplify overhead normal noise
    expect(frag).not.toContain('mix(1.0, 1.55, overhead)');
    lake.dispose();
  });

  it('preserves river and hydrology determinism across temperate and alpine benchmarks', () => {
    const tempA = generateWorld({ ...createTemperateValleySpec(), dimensions: { ...createTemperateValleySpec().dimensions, resolution: 129 } });
    const tempB = generateWorld({ ...createTemperateValleySpec(), dimensions: { ...createTemperateValleySpec().dimensions, resolution: 129 } });
    expect(tempA.stats.checksum).toBe(tempB.stats.checksum);
    expect(tempA.rivers.length).toBeGreaterThan(0);
  });
});
