/**
 * Sky gradient and clouds, shared by the sky dome and the water. Water that is not covered by the
 * planar reflection evaluates the same sky, so clouds keep their place when the pass is skipped.
 */
export const SKY_GLSL = `
  float wfSkyHash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float wfSkyNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(wfSkyHash(i), wfSkyHash(i + vec2(1.0, 0.0)), f.x),
      mix(wfSkyHash(i + vec2(0.0, 1.0)), wfSkyHash(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  float wfSkyFbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 m = mat2(0.8, 0.6, -0.6, 0.8);
    for (int i = 0; i < 4; i++) {
      v += wfSkyNoise(p) * a;
      p = m * p * 2.02;
      a *= 0.5;
    }
    return v;
  }

  // Where the drift begins: broken cloud overhead for the first ten minutes, not a gap over the whole view
  const vec2 CLOUD_START = vec2(10.0, 1.5);

  // Sky above the horizon, without the sun disc
  vec3 wfSkyColor(vec3 dir, vec3 sunDir, vec3 zenith, vec3 horizon, float time) {
    float h = clamp(dir.y, 0.0, 1.0);
    vec3 sky = mix(horizon, zenith, pow(h, 0.30));
    if (h > 0.015) {
      // The second term keeps clouds overhead small enough that a lake seen from above mirrors several
      vec2 cloudUv = dir.xz * (0.92 / (h + 0.18) + 1.2) + CLOUD_START + vec2(time * 0.006, time * 0.003);
      float c1 = wfSkyFbm(cloudUv);
      float c2 = wfSkyFbm(cloudUv * 2.2 + vec2(4.2, -2.7));
      float cover = c1 * 0.72 + c2 * 0.28 + 0.07 * h * h;
      float cloudMask = smoothstep(0.42, 0.62, cover) * smoothstep(0.015, 0.10, h);
      float sunAlign = max(dot(dir, sunDir), 0.0);
      vec3 cloudShadow = mix(horizon * 0.75, vec3(0.62, 0.74, 0.86), 0.5);
      vec3 cloudLit = vec3(1.0, 0.995, 0.97) + vec3(0.14, 0.10, 0.04) * pow(sunAlign, 4.0);
      vec3 cloudCol = mix(cloudShadow, cloudLit, smoothstep(0.38, 0.72, c2 + sunAlign * 0.28));
      sky = mix(sky, cloudCol, cloudMask * 0.94);
    }
    return sky;
  }
`;
