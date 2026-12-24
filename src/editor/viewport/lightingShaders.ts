export const FULLSCREEN_VERTEX = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/** Repeating 4×4 sample offset; the blur that follows averages exactly one tile, which removes it. */
const TILE_GLSL = `
  float tileOffset() {
    ivec2 p = ivec2(gl_FragCoord.xy) & 3;
    int a = p.x ^ p.y;
    return (float(((a & 1) << 3) | ((p.y & 1) << 2) | (a & 2) | ((p.y & 2) >> 1)) + 0.5) / 16.0;
  }
`;

/**
 * Traces ambient occlusion and sunlit air from scene depth.
 * Output: R = ambient visibility, G = view depth, B = light scattered toward the viewer.
 */
export const LIGHTING_FRAGMENT = `
  precision highp sampler2DShadow;
  uniform highp sampler2D tDepth;
  uniform vec2 uTexel;
  uniform vec2 uNearFar;
  uniform vec2 uTanHalfFov;
  uniform mat4 uCameraWorld;
  uniform vec3 uEye;

  uniform float uOcclusionTaps;

  uniform float uScatterSteps;
  uniform float uScatterDensity;
  uniform float uScatterDistance;
  uniform float uMistBase;
  uniform float uMistHeight;
  uniform vec3 uSunDirection;
  uniform sampler2DShadow uWorldShadow;
  uniform sampler2DShadow uDetailShadowMap;
  uniform mat4 uWorldShadowMatrix;
  uniform mat4 uDetailShadowMatrix;
  uniform float uDetailShadow;
  varying vec2 vUv;
  ${TILE_GLSL}

  float depthAt(vec2 uv) {
    float d = texture2D(tDepth, uv).r;
    return uNearFar.x * uNearFar.y / (uNearFar.y - d * (uNearFar.y - uNearFar.x));
  }

  vec3 viewPosition(vec2 uv, float depth) {
    return vec3((uv * 2.0 - 1.0) * uTanHalfFov, -1.0) * depth;
  }

  // Uses the neighbor on the same surface, so silhouettes do not bend the normal
  vec3 surfaceStep(vec3 center, vec2 offset) {
    vec3 after = viewPosition(vUv + offset, depthAt(vUv + offset)) - center;
    vec3 before = center - viewPosition(vUv - offset, depthAt(vUv - offset));
    return abs(after.z) < abs(before.z) ? after : before;
  }

  float traceOcclusion(vec3 position, float depth, float jitter) {
    vec3 normal = normalize(cross(surfaceStep(position, vec2(uTexel.x, 0.0)), surfaceStep(position, vec2(0.0, uTexel.y))));
    // The search widens with distance, so far trees and cliffs still settle into the ground
    float radius = clamp(depth * 0.022, 2.6, 16.0);
    vec2 reach = radius / (depth * uTanHalfFov) * 0.5;
    float blocked = 0.0;
    for (int i = 0; i < 16; i++) {
      if (float(i) >= uOcclusionTaps) break;
      float along = (float(i) + jitter) / uOcclusionTaps;
      float angle = float(i) * 2.39996 + jitter * 6.28318;
      vec2 uv = vUv + vec2(cos(angle), sin(angle)) * reach * mix(0.08, 1.0, along);
      vec3 toward = viewPosition(uv, depthAt(uv)) - position;
      float distance2 = dot(toward, toward);
      // The threshold ignores shallow creases between terrain triangles
      float rise = dot(toward, normal) - radius * 0.07;
      blocked += max(rise, 0.0) * inversesqrt(distance2 + 1e-4) * max(0.0, 1.0 - distance2 / (radius * radius));
    }
    return clamp(1.0 - blocked * 5.0 / uOcclusionTaps, 0.12, 1.0);
  }

  float sunVisibility(vec3 world) {
    float lit = 1.0;
    vec3 detail = (uDetailShadowMatrix * vec4(world, 1.0)).xyz;
    if (uDetailShadow > 0.5 && detail.xy == clamp(detail.xy, 0.02, 0.98) && detail.z < 1.0) {
      lit = textureLod(uDetailShadowMap, detail, 0.0);
    } else {
      vec3 coord = (uWorldShadowMatrix * vec4(world, 1.0)).xyz;
      if (coord == clamp(coord, 0.0, 1.0)) lit = textureLod(uWorldShadow, coord, 0.0);
    }
    return lit;
  }

  float traceScatter(vec3 ray, float distance, float jitter) {
    float sunward = dot(ray, uSunDirection);
    // Haze glows most when looking toward the sun
    const float G = 0.7;
    float phase = (1.0 - G * G) / pow(1.0 + G * G - 2.0 * G * sunward, 1.5) * 0.3 + 0.012;
    float reach = min(distance, uScatterDistance);
    float light = 0.0;
    for (int i = 0; i < 40; i++) {
      if (float(i) >= uScatterSteps) break;
      // Steps are shorter close to the viewer, where shafts are easiest to see
      float s = (float(i) + jitter) / uScatterSteps;
      vec3 world = uEye + ray * reach * s * s;
      float mist = exp(-max(world.y - uMistBase, 0.0) / uMistHeight);
      light += sunVisibility(world) * mist * 2.0 * s;
    }
    return 1.0 - exp(-light * reach / uScatterSteps * uScatterDensity * phase);
  }

  void main() {
    float depth = depthAt(vUv);
    vec3 position = viewPosition(vUv, depth);
    float jitter = tileOffset();
    bool sky = depth > uNearFar.y * 0.98;
    float occlusion = sky || uOcclusionTaps < 1.0 ? 1.0 : traceOcclusion(position, depth, jitter);
    float scatter = 0.0;
    if (uScatterSteps > 0.5 && uScatterDensity > 0.0) {
      vec3 ray = normalize(mat3(uCameraWorld) * position);
      scatter = traceScatter(ray, length(position), jitter);
    }
    gl_FragColor = vec4(occlusion, depth, scatter, 1.0);
  }
`;

export const LIGHTING_BLUR_FRAGMENT = `
  uniform sampler2D tLighting;
  uniform vec2 uTexel;
  varying vec2 vUv;
  void main() {
    vec4 center = texture2D(tLighting, vUv);
    vec2 sum = vec2(0.0);
    float total = 0.0;
    for (int y = -2; y < 2; y++) {
      for (int x = -2; x < 2; x++) {
        vec4 s = texture2D(tLighting, vUv + (vec2(x, y) + 0.5) * uTexel);
        float weight = max(1e-4, 1.0 - abs(s.g - center.g) / (center.g * 0.03 + 0.5));
        sum += s.rb * weight;
        total += weight;
      }
    }
    sum /= total;
    gl_FragColor = vec4(sum.x, center.g, sum.y, 1.0);
  }
`;

export const COMPOSITE_FRAGMENT = `
  uniform sampler2D tScene;
  uniform highp sampler2D tDepth;
  uniform sampler2D tLighting;
  uniform vec2 uLightingTexel;
  uniform vec2 uNearFar;
  uniform vec3 uSunColor;
  varying vec2 vUv;

  // Picks scattering from low-resolution texels on the same surface to keep silhouettes crisp
  float scatterAt(float depth) {
    float sum = 0.0;
    float total = 0.0;
    for (int i = 0; i < 4; i++) {
      vec2 offset = (vec2(i & 1, i >> 1) - 0.5) * uLightingTexel;
      vec4 s = texture2D(tLighting, vUv + offset);
      float weight = 1.0 / (0.02 + abs(s.g - depth) / depth);
      sum += s.b * weight;
      total += weight;
    }
    return sum / total;
  }

  void main() {
    vec3 color = texture2D(tScene, vUv).rgb;
    float d = texture2D(tDepth, vUv).r;
    float scatter = scatterAt(uNearFar.x * uNearFar.y / (uNearFar.y - d * (uNearFar.y - uNearFar.x)));
    gl_FragColor = vec4(color * (1.0 - 0.6 * scatter) + uSunColor * vec3(1.06, 0.97, 0.84) * scatter, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;
