/** GLSL shared by the terrain vertex and fragment stages, so displaced rock lines up with its texture. */
export const TERRAIN_SHARED_GLSL = `
  uniform highp sampler2DArray uTerrainNormalRough;
  uniform float uQualityTier;
  uniform float uCategory;

  const float WF_ROCK_LAYER = 1.0;
  // The large-scale rock pass is rotated so its cracks never run parallel to the base pass
  const float WF_MACRO_RATIO = 0.31;
  const mat2 WF_ROT37 = mat2(0.7986355, 0.6018150, -0.6018150, 0.7986355);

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

  bool wfIsDesert() { return uCategory > 1.5 && uCategory < 2.5; }
  bool wfIsTropical() { return uCategory > 2.5 && uCategory < 3.5; }

  float wfRockScale() { return wfIsDesert() ? 0.026 : 0.030; }
  float wfRockWarpAmount() { return wfIsDesert() ? 8.5 : 14.0; }

  // Low-frequency geological warp
  vec3 wfWarp(vec3 wp, float amount) {
    float a = wfNoise2(wp.xz * 0.011 + vec2(wp.y * 0.009, 1.7)) - 0.5;
    float b = wfNoise2(wp.xy * 0.013 + vec2(-2.3, wp.z * 0.011)) - 0.5;
    return wp + vec3(a, b * 0.65, -a * 0.8 + b * 0.5) * amount;
  }

  vec3 wfTriplanarWeights(vec3 n) {
    vec3 w = pow(abs(n), vec3(5.0));
    w /= max(w.x + w.y + w.z, 0.0001);
    // Drop negligible axes so most pixels need only one or two projections
    w = max(w - 0.06, 0.0);
    return w / max(w.x + w.y + w.z, 0.0001);
  }

  // Splits the plane into drifting patches, each with its own texture offset, so tiles never line up.
  // xy and zw are the offsets of two neighboring patches; blend is the mix between them.
  vec4 wfPatchOffsets(vec2 uv, out float blend) {
    float k = wfNoise2(uv * 0.43 + 17.1) * 7.0;
    float i = floor(k);
    blend = smoothstep(0.3, 0.7, k - i);
    return fract(sin(vec4(i, i, i + 1.0, i + 1.0) * vec4(12.99, 78.23, 12.99, 78.23) + 3.7) * 437.58);
  }
`;

/** Moves near-camera rock along its normal using the height channel of the rock texture. */
export const TERRAIN_RELIEF_VERTEX_GLSL = `
  attribute float aDisplace;
  uniform vec3 uReliefCenter;
  uniform float uReliefRadius;
  uniform float uReliefLod;

  float wfReliefTap(vec2 uv, float lod) {
    float blend;
    vec4 offsets = wfPatchOffsets(uv, blend);
    return mix(
      textureLod(uTerrainNormalRough, vec3(uv + offsets.xy, WF_ROCK_LAYER), lod).a,
      textureLod(uTerrainNormalRough, vec3(uv + offsets.zw, WF_ROCK_LAYER), lod).a,
      blend);
  }

  float wfReliefHeight(vec3 p, vec3 weights, mat2 uvScale, float lod) {
    float h = 0.0;
    if (weights.x > 0.0) h += wfReliefTap(uvScale * p.zy, lod) * weights.x;
    if (weights.y > 0.0) h += wfReliefTap(uvScale * p.xz, lod) * weights.y;
    if (weights.z > 0.0) h += wfReliefTap(uvScale * p.xy, lod) * weights.z;
    return h - 0.5;
  }

  vec3 wfRelief(vec3 wp, vec3 n) {
    if (aDisplace <= 0.0 || uReliefRadius <= 1.0) return vec3(0.0);
    float slope = 1.0 - clamp(n.y, 0.0, 1.0);
    float amount = aDisplace
      * smoothstep(0.16, 0.36, slope)
      * (1.0 - smoothstep(uReliefRadius * 0.55, uReliefRadius * 0.96, distance(uReliefCenter, wp)));
    if (amount <= 0.001) return vec3(0.0);
    vec3 p = wfWarp(wp, wfRockWarpAmount());
    vec3 weights = wfTriplanarWeights(n);
    float scale = wfRockScale();
    float crags = wfReliefHeight(p, weights, mat2(scale), uReliefLod);
    float buttresses = wfReliefHeight(p, weights, WF_ROT37 * (scale * WF_MACRO_RATIO), max(uReliefLod - 1.7, 0.0));
    // Biased outward: the shadow caster is the undisplaced surface
    return n * (crags * 4.2 + buttresses * 6.0 + 0.5) * amount;
  }
`;

export const TERRAIN_SAMPLING_FRAGMENT_GLSL = `
  uniform highp sampler2DArray uTerrainAlbedoAO;

  const mat2 WF_ROT37_INV = mat2(0.7986355, -0.6018150, 0.6018150, 0.7986355);

  struct WfMatSample {
    vec3 albedo;
    vec3 nDelta;
    float roughness;
    float height;
    float ao;
  };

  WfMatSample wfEmptySample(float roughness, float height) {
    return WfMatSample(vec3(0.0), vec3(0.0), roughness, height, 1.0);
  }

  // World-position derivatives, taken once outside any branch
  vec3 wfDx;
  vec3 wfDy;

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

  void wfTap(vec2 uv, vec2 dx, vec2 dy, float layer, out vec4 alb, out vec4 nrh) {
    float blend;
    vec4 offsets = wfPatchOffsets(uv, blend);
    vec2 uvA = uv + offsets.xy;
    vec2 uvB = uv + offsets.zw;
    if (blend < 0.01 || blend > 0.99) {
      vec2 single = blend < 0.5 ? uvA : uvB;
      alb = textureGrad(uTerrainAlbedoAO, vec3(single, layer), dx, dy);
      nrh = textureGrad(uTerrainNormalRough, vec3(single, layer), dx, dy);
      return;
    }
    vec4 nA = textureGrad(uTerrainNormalRough, vec3(uvA, layer), dx, dy);
    vec4 nB = textureGrad(uTerrainNormalRough, vec3(uvB, layer), dx, dy);
    // The taller surface wins inside the seam, which hides the transition between patches
    float m = smoothstep(0.2, 0.8, blend + (nB.a - nA.a) * 0.6);
    alb = mix(
      textureGrad(uTerrainAlbedoAO, vec3(uvA, layer), dx, dy),
      textureGrad(uTerrainAlbedoAO, vec3(uvB, layer), dx, dy), m);
    nrh = mix(nA, nB, m);
  }

  // Two-scale ground sampler: crisp detail up close, a rotated larger pattern far away
  WfMatSample wfSamplePlanar(vec2 xz, float layer, float microScale, float distFade, float nStrength) {
    vec4 albA;
    vec4 nrhA;
    wfTap(xz * microScale, wfDx.xz * microScale, wfDy.xz * microScale, layer, albA, nrhA);

    float broad = microScale * 0.28;
    vec2 uvB = (WF_ROT37 * xz) * broad + vec2(1.73, -2.41);
    vec2 dxB = (WF_ROT37 * wfDx.xz) * broad;
    vec2 dyB = (WF_ROT37 * wfDy.xz) * broad;
    vec4 albB = textureGrad(uTerrainAlbedoAO, vec3(uvB, layer), dxB, dyB);
    vec4 nrhB = textureGrad(uTerrainNormalRough, vec3(uvB, layer), dxB, dyB);

    float microMix = mix(0.32, 0.72, distFade);
    vec2 nA = nrhA.rg * 2.0 - 1.0;
    vec2 nB = WF_ROT37_INV * (nrhB.rg * 2.0 - 1.0);
    vec2 nXY = mix(nB * 0.85, nA, microMix) * nStrength * mix(0.58, 1.0, distFade);

    WfMatSample s;
    s.albedo = srgbToLin(mix(albB.rgb, albA.rgb, microMix));
    s.nDelta = vec3(nXY.x, 0.0, nXY.y);
    s.roughness = mix(nrhB.b, nrhA.b, microMix);
    s.height = mix(nrhB.a, nrhA.a, 0.62);
    s.ao = mix(albB.a, albA.a, microMix);
    return s;
  }

  // Warped three-axis sampler for steep ground, with world-space normals
  WfMatSample wfSampleTriplanar(vec3 wp, vec3 wn, float layer, float scale, float distFade, float nStrength, float warpAmt) {
    vec3 w = wfTriplanarWeights(wn);
    vec3 p = wfWarp(wp, warpAmt);

    vec4 alb = vec4(0.0);
    vec2 roughHeight = vec2(0.0);
    vec3 dN = vec3(0.0);
    vec4 a;
    vec4 n;
    if (w.x > 0.0) {
      wfTap(p.zy * scale, wfDx.zy * scale, wfDy.zy * scale, layer, a, n);
      alb += a * w.x;
      roughHeight += n.ba * w.x;
      dN += vec3(0.0, n.g * 2.0 - 1.0, n.r * 2.0 - 1.0) * w.x;
    }
    if (w.y > 0.0) {
      wfTap(p.xz * scale, wfDx.xz * scale, wfDy.xz * scale, layer, a, n);
      alb += a * w.y;
      roughHeight += n.ba * w.y;
      dN += vec3(n.r * 2.0 - 1.0, 0.0, n.g * 2.0 - 1.0) * w.y;
    }
    if (w.z > 0.0) {
      wfTap(p.xy * scale, wfDx.xy * scale, wfDy.xy * scale, layer, a, n);
      alb += a * w.z;
      roughHeight += n.ba * w.z;
      dN += vec3(n.r * 2.0 - 1.0, n.g * 2.0 - 1.0, 0.0) * w.z;
    }
    dN *= nStrength;

    // Broader and finer passes follow the dominant axis only
    bool alongX = w.x >= w.y && w.x >= w.z;
    bool alongZ = !alongX && w.z >= w.y;
    vec2 base = alongX ? p.zy : (alongZ ? p.xy : p.xz);
    vec2 baseDx = alongX ? wfDx.zy : (alongZ ? wfDx.xy : wfDx.xz);
    vec2 baseDy = alongX ? wfDy.zy : (alongZ ? wfDy.xy : wfDy.xz);

    mat2 macro = WF_ROT37 * (scale * WF_MACRO_RATIO);
    wfTap(macro * base, macro * baseDx, macro * baseDy, layer, a, n);
    float macroBlend = mix(0.62, 0.36, distFade);
    alb.rgb = mix(alb.rgb, alb.rgb * (0.52 + 0.96 * a.rgb), macroBlend);
    alb.a = mix(alb.a, alb.a * a.a, macroBlend * 0.55);
    roughHeight.y = mix(roughHeight.y, n.a, macroBlend * 0.42);
    vec2 t = WF_ROT37_INV * (n.rg * 2.0 - 1.0) * nStrength * 0.7;
    dN = dN * mix(0.55, 0.85, distFade) + (alongX ? vec3(0.0, t.y, t.x) : (alongZ ? vec3(t, 0.0) : vec3(t.x, 0.0, t.y)));

    if (uQualityTier > 0.5 && distFade > 0.04) {
      float microScale = scale * 2.75;
      vec2 uv = base * microScale + vec2(-1.4, 2.2);
      a = textureGrad(uTerrainAlbedoAO, vec3(uv, layer), baseDx * microScale, baseDy * microScale);
      n = textureGrad(uTerrainNormalRough, vec3(uv, layer), baseDx * microScale, baseDy * microScale);
      float amount = 0.4 * distFade;
      alb.rgb = mix(alb.rgb, alb.rgb * (0.64 + 0.72 * a.rgb), amount);
      alb.a = mix(alb.a, alb.a * a.a, amount * 0.65);
      t = (n.rg * 2.0 - 1.0) * nStrength * 0.62 * distFade;
      dN += alongX ? vec3(0.0, t.y, t.x) : (alongZ ? vec3(t, 0.0) : vec3(t.x, 0.0, t.y));
    }

    WfMatSample s;
    s.albedo = srgbToLin(alb.rgb);
    s.nDelta = dN;
    s.roughness = roughHeight.x;
    s.height = roughHeight.y;
    s.ao = alb.a;
    return s;
  }
`;
