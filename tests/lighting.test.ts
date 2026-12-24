import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { LIGHTING_QUALITY } from '../src/editor/viewport/lightingPipeline';
import { buildSunLightChunk, createSceneUniforms, injectSceneLighting } from '../src/editor/viewport/sceneLighting';
import { createShadowUniforms, SHADOW_QUALITY, SunShadows } from '../src/editor/viewport/sunShadows';

const flat = () => 0;

function createRig(profile: 'performance' | 'balanced' | 'quality') {
  const scene = new THREE.Scene();
  const sun = new THREE.DirectionalLight();
  const uniforms = createShadowUniforms();
  const rig = new SunShadows(scene, sun, uniforms);
  rig.setQualityProfile(profile);
  rig.setSun(new THREE.Vector3(0.5, 0.7, 0.5).normalize(), 1280);
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 20, 0);
  camera.lookAt(100, 0, 0);
  camera.updateMatrixWorld();
  return { scene, sun, rig, uniforms, camera, detail: rig.maps[1] };
}

describe('Lighting', () => {
  it('spends more on lighting with each quality preset', () => {
    const order = ['performance', 'balanced', 'quality'] as const;
    for (let i = 1; i < order.length; i++) {
      const [low, high] = [order[i - 1]!, order[i]!];
      expect(SHADOW_QUALITY[high].taps).toBeGreaterThan(SHADOW_QUALITY[low].taps);
      expect(LIGHTING_QUALITY[high].occlusionTaps).toBeGreaterThan(LIGHTING_QUALITY[low].occlusionTaps);
      expect(LIGHTING_QUALITY[high].scatterSteps).toBeGreaterThan(LIGHTING_QUALITY[low].scatterSteps);
    }
    expect(SHADOW_QUALITY.performance.detailMapSize).toBe(0);
    // Sample counts must stay within the fixed loop bounds in the shaders
    expect(SHADOW_QUALITY.quality.taps).toBeLessThanOrEqual(16);
    expect(LIGHTING_QUALITY.quality.occlusionTaps).toBeLessThanOrEqual(16);
    expect(LIGHTING_QUALITY.quality.scatterSteps).toBeLessThanOrEqual(40);
  });

  it('patches the shadow and occlusion hooks of the installed three.js version', () => {
    const chunk = buildSunLightChunk();
    expect(chunk).toContain('wfSunShadow()');
    expect(chunk).not.toMatch(/getShadow\( directionalShadowMap/);

    const shader = {
      uniforms: {},
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
    };
    injectSceneLighting(shader as never, createSceneUniforms());
    expect(shader.fragmentShader).toContain('wfScreenOcclusion()');
    expect(shader.uniforms).toHaveProperty('uShadowTaps');
    expect(shader.uniforms).toHaveProperty('uOcclusionMap');
  });

  it('puts the sun before its camera-map helper, as the shaders expect', () => {
    const { scene, sun } = createRig('balanced');
    const casters = scene.children.filter((o) => o instanceof THREE.DirectionalLight && o.castShadow);
    expect(casters).toHaveLength(2);
    expect(casters[0]).toBe(sun);
    expect((casters[1] as THREE.DirectionalLight).intensity).toBe(0);
  });

  it('redraws the camera shadow map only after the camera has moved far enough', () => {
    const { rig, camera, detail, uniforms } = createRig('balanced');
    rig.update(camera, flat);
    expect(uniforms.uDetailShadow.value).toBe(1);
    expect(detail.needsUpdate).toBe(true);

    detail.needsUpdate = false;
    camera.position.x += 5;
    rig.update(camera, flat);
    expect(detail.needsUpdate).toBe(false);

    rig.markDirty();
    rig.update(camera, flat);
    expect(detail.needsUpdate).toBe(true);
  });

  it('drops the camera shadow map from high above and in the performance preset', () => {
    const high = createRig('balanced');
    high.camera.position.y = 1200;
    high.camera.updateMatrixWorld();
    high.rig.update(high.camera, flat);
    expect(high.uniforms.uDetailShadow.value).toBe(0);

    const fast = createRig('performance');
    fast.rig.update(fast.camera, flat);
    expect(fast.uniforms.uDetailShadow.value).toBe(0);
  });
});
