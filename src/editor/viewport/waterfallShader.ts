import * as THREE from 'three';
import { deriveWaterDepthPalette, WATER_NOISE_GLSL } from './waterShader';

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
      attribute vec2 aFall;
      uniform float uTime;
      varying vec2 vUv;
      varying vec2 vFall;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;

      void main() {
        vUv = uv;
        vFall = aFall;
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
      varying vec2 vFall; // metres across, seconds fallen
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;

      ${WATER_NOISE_GLSL}

      void main() {
        // Organic ragged edge silhouette instead of straight rectangular ribbon
        float edgeNoise = wfNoiseD(vec2(vUv.x * 5.0, vUv.y * 3.5 + uTime * 2.1)).x * 0.14;
        float edgeFade = smoothstep(0.0, 0.19 + edgeNoise, vUv.x) * smoothstep(1.0, 0.81 - edgeNoise, vUv.x);
        if (edgeFade < 0.01) discard;

        // Placed by seconds of free fall, the pattern leaves the lip at river speed, then
        // accelerates and stretches into long jets exactly as the water does
        float falling = vFall.y - uTime;
        vec2 jetA = vec2(vFall.x * 0.62, falling * 3.4);
        vec2 jetB = vec2(vFall.x * 1.3 + 2.3, falling * 6.2);
        vec2 mistStream = vec2(vFall.x * 0.33 - 1.1, falling * 1.9);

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

      ${WATER_NOISE_GLSL}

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
