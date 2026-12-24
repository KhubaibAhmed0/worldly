import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import type { QualityProfile } from '../../core';
import { COMPOSITE_FRAGMENT, FULLSCREEN_VERTEX, LIGHTING_BLUR_FRAGMENT, LIGHTING_FRAGMENT } from './lightingShaders';
import type { SceneUniforms } from './sceneLighting';
import type { SunShadows } from './sunShadows';

interface LightingQuality {
  /** Resolution of the lighting pass relative to the screen. */
  scale: number;
  occlusionTaps: number;
  occlusionStrength: number;
  /** Samples along each view ray through sunlit air. */
  scatterSteps: number;
  scatterStrength: number;
}

export const LIGHTING_QUALITY: Record<QualityProfile, LightingQuality> = {
  performance: { scale: 0.34, occlusionTaps: 5, occlusionStrength: 0.8, scatterSteps: 8, scatterStrength: 0.85 },
  balanced: { scale: 0.5, occlusionTaps: 9, occlusionStrength: 1, scatterSteps: 18, scatterStrength: 1 },
  quality: { scale: 0.5, occlusionTaps: 14, occlusionStrength: 1, scatterSteps: 32, scatterStrength: 1 },
};

const SCATTER_DENSITY = 0.0034;
/** Distance haze covers the far view; keeping the traced air short leaves the samples for nearby shafts. */
const SCATTER_DISTANCE = 450;

const pass = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) =>
  new THREE.ShaderMaterial({ vertexShader: FULLSCREEN_VERTEX, fragmentShader, uniforms, depthTest: false, depthWrite: false });

/**
 * Draws the scene into an HDR target, derives ambient occlusion and volumetric sunlight from its
 * depth in one low-resolution pass, then tone maps the result to the screen. Materials read the
 * occlusion on the next frame, reprojected, so it darkens ambient light and never touches water.
 */
export class LightingPipeline {
  private readonly sceneTarget: THREE.WebGLRenderTarget;
  private readonly rawTarget: THREE.WebGLRenderTarget;
  private readonly smoothTarget: THREE.WebGLRenderTarget;
  private readonly lighting;
  private readonly blur;
  private readonly composite;
  private readonly quad = new FullScreenQuad();
  private readonly size = new THREE.Vector2();
  private quality = LIGHTING_QUALITY.balanced;
  private haze = 0.4;
  private enabled = true;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly shadows: SunShadows,
    private readonly scene: SceneUniforms,
  ) {
    this.sceneTarget = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    this.sceneTarget.depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
    this.rawTarget = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    this.smoothTarget = this.rawTarget.clone();

    const tDepth = { value: this.sceneTarget.depthTexture };
    const uNearFar = { value: new THREE.Vector2() };
    const uTexel = { value: new THREE.Vector2() };
    this.lighting = pass(LIGHTING_FRAGMENT, {
      tDepth,
      uNearFar,
      uTexel,
      uTanHalfFov: { value: new THREE.Vector2() },
      uCameraWorld: { value: new THREE.Matrix4() },
      uEye: { value: new THREE.Vector3() },
      uOcclusionTaps: { value: 0 },
      uScatterSteps: { value: 0 },
      uScatterDensity: { value: 0 },
      uScatterDistance: { value: 1000 },
      uMistBase: { value: 0 },
      uMistHeight: { value: 100 },
      uSunDirection: scene.uHazeSunDir,
      uWorldShadow: { value: null },
      uDetailShadowMap: { value: null },
      uWorldShadowMatrix: { value: null },
      uDetailShadowMatrix: { value: null },
      uDetailShadow: scene.uDetailShadow,
    });
    this.blur = pass(LIGHTING_BLUR_FRAGMENT, { tLighting: { value: this.rawTarget.texture }, uTexel });
    this.composite = pass(COMPOSITE_FRAGMENT, {
      tScene: { value: this.sceneTarget.texture },
      tDepth,
      tLighting: { value: this.smoothTarget.texture },
      uLightingTexel: uTexel,
      uNearFar,
      uSunColor: scene.uHazeSunColor,
    });
  }

  public setQualityProfile(profile: QualityProfile): void {
    this.quality = LIGHTING_QUALITY[profile];
    this.resize();
  }

  /** Follows the world's fog setting; mist gathers in ground below `mistHeight` above `mistBase`. */
  public setAtmosphere(haze: number, worldSizeMeters: number, mistBase: number, mistHeight: number): void {
    this.haze = haze;
    this.lighting.uniforms.uScatterDistance!.value = Math.min(worldSizeMeters, SCATTER_DISTANCE);
    this.lighting.uniforms.uMistBase!.value = mistBase;
    this.lighting.uniforms.uMistHeight!.value = mistHeight;
  }

  /** Data views such as elevation and slope show plain colors without lighting effects. */
  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  public resize(): void {
    this.renderer.getDrawingBufferSize(this.size);
    const { x, y } = this.size;
    const width = Math.max(1, Math.round(x * this.quality.scale));
    const height = Math.max(1, Math.round(y * this.quality.scale));
    this.sceneTarget.setSize(x, y);
    this.rawTarget.setSize(width, height);
    this.smoothTarget.setSize(width, height);
    this.lighting.uniforms.uTexel!.value.set(1 / width, 1 / height);
    // The old occlusion map is gone until the next frame has been drawn
    this.scene.uOcclusionStrength.value = 0;
  }

  public render(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    const { renderer, quality } = this;
    renderer.setRenderTarget(this.sceneTarget);
    renderer.render(scene, camera);

    const u = this.lighting.uniforms;
    const [world, detail] = this.shadows.maps;
    u.uNearFar!.value.set(camera.near, camera.far);
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    u.uTanHalfFov!.value.set(tan * camera.aspect, tan);
    u.uCameraWorld!.value.copy(camera.matrixWorld);
    // The full-screen quad has its own camera, so the built-in cameraPosition would be wrong
    u.uEye!.value.setFromMatrixPosition(camera.matrixWorld);
    u.uWorldShadow!.value = world.map?.depthTexture ?? null;
    u.uDetailShadowMap!.value = detail.map?.depthTexture ?? null;
    u.uWorldShadowMatrix!.value = world.matrix;
    u.uDetailShadowMatrix!.value = detail.matrix;
    u.uOcclusionTaps!.value = this.enabled ? quality.occlusionTaps : 0;
    u.uScatterSteps!.value = this.enabled ? quality.scatterSteps : 0;
    u.uScatterDensity!.value = SCATTER_DENSITY * quality.scatterStrength * this.haze;

    this.draw(this.lighting, this.rawTarget);
    this.draw(this.blur, this.smoothTarget);
    this.draw(this.composite, null);

    this.scene.uOcclusionMap.value = this.smoothTarget.texture;
    this.scene.uOcclusionMatrix.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.scene.uOcclusionStrength.value = this.enabled ? quality.occlusionStrength : 0;
  }

  public dispose(): void {
    this.sceneTarget.depthTexture?.dispose();
    for (const target of [this.sceneTarget, this.rawTarget, this.smoothTarget]) target.dispose();
    for (const material of [this.lighting, this.blur, this.composite]) material.dispose();
    this.quad.dispose();
  }

  private draw(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null): void {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.quad.render(this.renderer);
  }
}
