import * as THREE from 'three';
import type { QualityProfile } from '../../core';
import { selectActiveReflectionPlane, type WaterPlaneCandidate } from './waterTerrainMap';

export interface ReflectionQualityConfig {
  maxDimension: number;
  minFrameInterval: number;
  cameraMoveEpsilonSq: number;
  cameraAngleEpsilon: number;
  /** Frames between refreshes while the camera rests; keeps clouds moving in the mirror image. */
  idleFrameInterval: number;
  /** Trees and rocks further from the camera than this are left out of the mirror image. */
  objectDistance: number;
}

export const REFLECTION_QUALITY_CONFIGS: Record<QualityProfile, ReflectionQualityConfig> = {
  performance: {
    maxDimension: 320,
    minFrameInterval: 3,
    cameraMoveEpsilonSq: 4.0,
    cameraAngleEpsilon: 0.0025,
    idleFrameInterval: 24,
    objectDistance: 320,
  },
  balanced: {
    maxDimension: 576,
    minFrameInterval: 1,
    cameraMoveEpsilonSq: 0.25,
    cameraAngleEpsilon: 0.0006,
    idleFrameInterval: 10,
    objectDistance: 700,
  },
  quality: {
    maxDimension: 896,
    minFrameInterval: 1,
    cameraMoveEpsilonSq: 0.04,
    cameraAngleEpsilon: 0.0002,
    idleFrameInterval: 5,
    objectDistance: 1400,
  },
};

/** The mirror image covers a little more than the screen, so waves can sample past its edges. */
const VIEW_MARGIN = 1.08;
/** Water seen more steeply than this reflects about 2% of the light, too little to be worth drawing. */
const STEEPEST_REFLECTING_VIEW = THREE.MathUtils.degToRad(52);

/** Angle below the horizon of the shallowest line of sight on screen; negative when the horizon is visible. */
export function shallowestViewAngle(camera: THREE.PerspectiveCamera, direction: THREE.Vector3): number {
  const halfV = THREE.MathUtils.degToRad(camera.fov / 2);
  return Math.asin(THREE.MathUtils.clamp(-direction.y, -1, 1)) - halfV;
}

/** Shadow settings that can be reduced while the mirror image is drawn. */
export interface ReflectionShadowUniforms {
  uShadowTaps: { value: number };
}

/**
 * Shared single-target planar reflection renderer with Lengyel oblique near-plane clipping.
 * Renders the reflected landscape (mountains, cliffs, trees, buildings, sky & clouds) into
 * one reusable HalfFloat render target for the active dominant water plane.
 */
export class WaterReflectionManager {
  public readonly renderTarget: THREE.WebGLRenderTarget;
  public readonly textureMatrix = new THREE.Matrix4();
  public activePlaneY = 0;
  public hasActivePlane = false;

  private readonly reflectionCamera = new THREE.PerspectiveCamera();
  private readonly reflectorPlane = new THREE.Plane();
  private readonly planeNormal = new THREE.Vector3(0, 1, 0);
  private readonly planePos = new THREE.Vector3();
  private readonly camPos = new THREE.Vector3();
  private readonly camDir = new THREE.Vector3();
  private readonly lookAtPos = new THREE.Vector3();
  private readonly targetPos = new THREE.Vector3();
  private readonly viewVec = new THREE.Vector3();
  private readonly rotMatrix = new THREE.Matrix4();
  private readonly clipPlane = new THREE.Vector4();
  private readonly frustum = new THREE.Frustum();
  private readonly viewProjection = new THREE.Matrix4();
  private readonly qVec = new THREE.Vector4();

  private readonly lastCamPos = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly lastCamQuat = new THREE.Quaternion();
  private lastPlaneId: string | null = null;
  private planes: WaterPlaneCandidate[] = [];
  private quality: QualityProfile = 'balanced';
  private viewportWidth = 1024;
  private viewportHeight = 640;
  private frameCounter = 0;
  private forceDirty = true;

  constructor(
    quality: QualityProfile = 'balanced',
    width = 1024,
    height = 640,
    private readonly shadowUniforms: ReflectionShadowUniforms | null = null,
  ) {
    this.quality = quality;
    this.viewportWidth = Math.max(1, width);
    this.viewportHeight = Math.max(1, height);

    const dims = this.computeTargetSize();
    this.renderTarget = new THREE.WebGLRenderTarget(dims.w, dims.h, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      samples: 0,
    });
    // Smaller levels serve as ready-made blur for rough and distant water
    this.renderTarget.texture.generateMipmaps = true;
  }

  private computeTargetSize(): { w: number; h: number } {
    const maxDim = REFLECTION_QUALITY_CONFIGS[this.quality].maxDimension;
    const aspect = Math.max(0.5, Math.min(2.6, this.viewportWidth / Math.max(1, this.viewportHeight)));
    if (aspect >= 1) {
      return { w: maxDim, h: Math.max(128, Math.round(maxDim / aspect)) };
    }
    return { w: Math.max(128, Math.round(maxDim * aspect)), h: maxDim };
  }

  public setPlanes(planes: WaterPlaneCandidate[]): void {
    this.planes = planes;
    this.lastPlaneId = null;
    this.hasActivePlane = planes.length > 0;
    this.forceDirty = true;
  }

  public setQualityProfile(profile: QualityProfile): void {
    if (this.quality === profile) return;
    this.quality = profile;
    const dims = this.computeTargetSize();
    this.renderTarget.setSize(dims.w, dims.h);
    this.forceDirty = true;
  }

  public resize(width: number, height: number): void {
    this.viewportWidth = Math.max(1, width);
    this.viewportHeight = Math.max(1, height);
    const dims = this.computeTargetSize();
    if (this.renderTarget.width !== dims.w || this.renderTarget.height !== dims.h) {
      this.renderTarget.setSize(dims.w, dims.h);
      this.forceDirty = true;
    }
  }

  public markDirty(): void {
    this.forceDirty = true;
  }

  /** Draw distance for objects in the mirror image under the current quality preset. */
  public get objectDistance(): number {
    return REFLECTION_QUALITY_CONFIGS[this.quality].objectDistance;
  }

  /**
   * Updates the planar reflection render target if needed and refreshes `textureMatrix`
   * and `activePlaneY`. Returns true if a reflection pass was rendered this frame.
   */
  public update(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    hiddenObjects: ReadonlyArray<THREE.Object3D | null>,
  ): boolean {
    if (this.planes.length === 0) {
      this.hasActivePlane = false;
      return false;
    }

    this.frameCounter++;
    camera.updateMatrixWorld();
    this.camPos.setFromMatrixPosition(camera.matrixWorld);
    camera.getWorldDirection(this.camDir);

    if (shallowestViewAngle(camera, this.camDir) > STEEPEST_REFLECTING_VIEW) {
      this.hasActivePlane = false;
      return false;
    }
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProjection);
    const chosen = selectActiveReflectionPlane(this.camPos, this.camDir, this.planes, this.lastPlaneId, this.frustum);
    if (!chosen || this.camPos.y <= chosen.yMeters + 0.4) {
      this.hasActivePlane = false;
      return false;
    }

    const planeChanged = chosen.id !== this.lastPlaneId || Math.abs(chosen.yMeters - this.activePlaneY) > 0.05;
    this.lastPlaneId = chosen.id;
    this.activePlaneY = chosen.yMeters;
    this.hasActivePlane = true;

    const cfg = REFLECTION_QUALITY_CONFIGS[this.quality];
    const camMoved =
      this.camPos.distanceToSquared(this.lastCamPos) > cfg.cameraMoveEpsilonSq ||
      1 - Math.abs(camera.quaternion.dot(this.lastCamQuat)) > cfg.cameraAngleEpsilon;

    // Periodic refresh even when camera is still keeps drifting clouds & lighting live in reflections
    const periodicRefresh = this.frameCounter % cfg.idleFrameInterval === 0;
    const throttleGate = this.frameCounter % cfg.minFrameInterval === 0;

    if (!this.forceDirty && !planeChanged && !(camMoved && throttleGate) && !periodicRefresh) {
      return false;
    }

    this.forceDirty = false;
    this.lastCamPos.copy(this.camPos);
    this.lastCamQuat.copy(camera.quaternion);

    // Mirror camera across horizontal water plane y = activePlaneY
    this.planePos.set(0, this.activePlaneY, 0);
    this.planeNormal.set(0, 1, 0);

    this.viewVec.subVectors(this.planePos, this.camPos);
    this.viewVec.reflect(this.planeNormal).negate().add(this.planePos);

    this.rotMatrix.extractRotation(camera.matrixWorld);
    this.lookAtPos.set(0, 0, -1).applyMatrix4(this.rotMatrix).add(this.camPos);
    this.targetPos.subVectors(this.planePos, this.lookAtPos);
    this.targetPos.reflect(this.planeNormal).negate().add(this.planePos);

    this.reflectionCamera.fov = camera.fov;
    this.reflectionCamera.aspect = camera.aspect;
    this.reflectionCamera.near = camera.near;
    this.reflectionCamera.far = camera.far;
    this.reflectionCamera.position.copy(this.viewVec);
    this.reflectionCamera.up.set(0, 1, 0).applyMatrix4(this.rotMatrix).reflect(this.planeNormal);
    this.reflectionCamera.lookAt(this.targetPos);
    this.reflectionCamera.updateMatrixWorld();
    this.reflectionCamera.projectionMatrix.copy(camera.projectionMatrix);
    this.reflectionCamera.projectionMatrix.elements[0] /= VIEW_MARGIN;
    this.reflectionCamera.projectionMatrix.elements[5] /= VIEW_MARGIN;

    // Projective texture matrix maps world-space positions to reflection target UVs [0..1]
    this.textureMatrix.set(
      0.5, 0.0, 0.0, 0.5,
      0.0, 0.5, 0.0, 0.5,
      0.0, 0.0, 0.5, 0.5,
      0.0, 0.0, 0.0, 1.0,
    );
    this.textureMatrix.multiply(this.reflectionCamera.projectionMatrix);
    this.textureMatrix.multiply(this.reflectionCamera.matrixWorldInverse);

    // Oblique near-plane clipping (Lengyel) slightly below water level (-0.4m) to eliminate shoreline seams
    this.planePos.set(0, this.activePlaneY - 0.4, 0);
    this.reflectorPlane.setFromNormalAndCoplanarPoint(this.planeNormal, this.planePos);
    this.reflectorPlane.applyMatrix4(this.reflectionCamera.matrixWorldInverse);

    this.clipPlane.set(
      this.reflectorPlane.normal.x,
      this.reflectorPlane.normal.y,
      this.reflectorPlane.normal.z,
      this.reflectorPlane.constant,
    );

    const proj = this.reflectionCamera.projectionMatrix;
    const e = proj.elements;
    this.qVec.x = (Math.sign(this.clipPlane.x) + e[8]!) / e[0]!;
    this.qVec.y = (Math.sign(this.clipPlane.y) + e[9]!) / e[5]!;
    this.qVec.z = -1.0;
    this.qVec.w = (1.0 + e[10]!) / e[14]!;

    const denom = this.clipPlane.dot(this.qVec);
    if (Math.abs(denom) > 1e-6) {
      this.clipPlane.multiplyScalar(2.0 / denom);
      e[2] = this.clipPlane.x;
      e[6] = this.clipPlane.y;
      e[10] = this.clipPlane.z + 1.0;
      e[14] = this.clipPlane.w;
    }

    // Hide water surfaces & non-essential layers during reflection pass
    const prevVisibility: Array<{ obj: THREE.Object3D; vis: boolean }> = [];
    for (let i = 0; i < hiddenObjects.length; i++) {
      const obj = hiddenObjects[i];
      if (!obj) continue;
      prevVisibility.push({ obj, vis: obj.visible });
      obj.visible = false;
    }

    const prevTarget = renderer.getRenderTarget();
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    const prevXr = renderer.xr.enabled;
    const prevTaps = this.shadowUniforms?.uShadowTaps.value ?? 0;
    // Ripples hide fine shadow edges, so the mirror image makes do with the cheapest filter
    if (this.shadowUniforms) this.shadowUniforms.uShadowTaps.value = 4;

    renderer.xr.enabled = false;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(this.renderTarget);
    renderer.state.buffers.depth.setMask(true);
    renderer.clear();
    renderer.render(scene, this.reflectionCamera);

    renderer.setRenderTarget(prevTarget);
    renderer.shadowMap.autoUpdate = prevShadowAuto;
    renderer.xr.enabled = prevXr;
    if (this.shadowUniforms) this.shadowUniforms.uShadowTaps.value = prevTaps;

    for (let i = 0; i < prevVisibility.length; i++) {
      const entry = prevVisibility[i]!;
      entry.obj.visible = entry.vis;
    }

    return true;
  }

  public dispose(): void {
    this.renderTarget.dispose();
  }
}
