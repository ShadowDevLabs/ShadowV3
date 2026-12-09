// The uniform profile the fingerprint shield (fingerprint-shield.js) reports instead of the
// user's own browser, and the one source every surface reads it from.
//
// Why one profile and not noise: two strategies exist. Brave "farbles" (small per-site, per-session
// randomness, so a user looks different to every site); Tor and Firefox's resistFingerprinting make
// every user look the same. Shadow's users already share one exit IP and one TLS/HTTP fingerprint
// (the libcurl/epoxy transport, not the browser), so looking the same as every other Shadow user is
// the stronger position: a tracker sees one crowd instead of one person per visit.
//
// Why these values: each is the most common one on the desktop web for the engine that is really
// running (AmIUnique's 5.7M-fingerprint dataset puts Windows at ~45% and Chrome at ~48% of
// fingerprints; hardwareConcurrency 8, deviceMemory 8, 1920x1080 at 24-bit colour and en-US lead
// their columns on every large public dataset). The engine itself is never faked: a Chromium build
// claims to be Chrome on Windows with its real major version, Firefox claims Firefox on Windows,
// Safari claims Safari on macOS. Claiming another engine is the first thing inconsistency scanners
// (FP-Scanner, CreepJS) catch, because feature tests, error messages and CSS support can't lie.
//
// Consistency is the other rule (Vastel et al., "FP-Scanner", USENIX Security 2018): the UA, the
// client hints, navigator.platform, the screen, the GPU strings, the language list and the HTTP
// headers all come from here, so no two of them can disagree.

function engine(nav) {
  const UA = nav.userAgent || "";
  if (/Firefox\/(\d+)/.test(UA) && !/Seamonkey/i.test(UA)) return "gecko";
  if (/Chrome\/|Chromium\/|CriOS\//.test(UA) || typeof nav.userAgentData === "object") return "chromium";
  if (/Safari\//.test(UA)) return "webkit";
  return "chromium";
}

function chromeMajor(nav) {
  const brands = nav.userAgentData?.brands || [];
  const brand = brands.find((b) => /^(Google Chrome|Chromium)$/.test(b.brand)) || brands.find((b) => !/Not.?A.?Brand/i.test(b.brand));
  const v = parseInt(brand?.version, 10) || parseInt((nav.userAgent || "").match(/Chrome\/(\d+)/)?.[1], 10);
  return v || 140;
}

// WebGL limits: an Intel UHD 620 through ANGLE/Direct3D 11, the commonest desktop GPU. Reported as
// min(real, profile): telling a page it can use more than the GPU really has would break it, and
// nearly every desktop GPU of the last eight years meets these, so the minimum is the profile.
const GL_LIMITS = {
  0x0d33: 16384, // MAX_TEXTURE_SIZE
  0x851c: 16384, // MAX_CUBE_MAP_TEXTURE_SIZE
  0x84e8: 16384, // MAX_RENDERBUFFER_SIZE
  0x8869: 16, // MAX_VERTEX_ATTRIBS
  0x8dfb: 4096, // MAX_VERTEX_UNIFORM_VECTORS
  0x8dfd: 1024, // MAX_FRAGMENT_UNIFORM_VECTORS
  0x8dfc: 30, // MAX_VARYING_VECTORS
  0x8872: 16, // MAX_TEXTURE_IMAGE_UNITS
  0x8b4c: 16, // MAX_VERTEX_TEXTURE_IMAGE_UNITS
  0x8b4d: 32, // MAX_COMBINED_TEXTURE_IMAGE_UNITS
  0x84ff: 16, // MAX_TEXTURE_MAX_ANISOTROPY_EXT
  0x8073: 2048, // MAX_3D_TEXTURE_SIZE
  0x88ff: 2048, // MAX_ARRAY_TEXTURE_LAYERS
  0x8cdf: 8, // MAX_COLOR_ATTACHMENTS
  0x8824: 8, // MAX_DRAW_BUFFERS
  0x8d57: 16, // MAX_SAMPLES
  0x8a2f: 24, // MAX_UNIFORM_BUFFER_BINDINGS
  0x8a30: 65536, // MAX_UNIFORM_BLOCK_SIZE
  0x8a2b: 12, // MAX_VERTEX_UNIFORM_BLOCKS
  0x8a2d: 12, // MAX_FRAGMENT_UNIFORM_BLOCKS
  0x8a2e: 24, // MAX_COMBINED_UNIFORM_BLOCKS
  0x8b4a: 16384, // MAX_VERTEX_UNIFORM_COMPONENTS
  0x8b49: 4096, // MAX_FRAGMENT_UNIFORM_COMPONENTS
  0x9122: 64, // MAX_VERTEX_OUTPUT_COMPONENTS
  0x9125: 120, // MAX_FRAGMENT_INPUT_COMPONENTS
  0x8c8a: 4, // MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS
  0x8c80: 4, // MAX_TRANSFORM_FEEDBACK_SEPARATE_COMPONENTS
  0x8c8b: 64, // MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS
  0x8904: -8, // MIN_PROGRAM_TEXEL_OFFSET (max of real/profile: it's a negative bound)
  0x8905: 7, // MAX_PROGRAM_TEXEL_OFFSET
};
const GL_RANGES = {
  0x0d3a: [32767, 32767], // MAX_VIEWPORT_DIMS
  0x846e: [1, 1], // ALIASED_LINE_WIDTH_RANGE
  0x846d: [1, 1024], // ALIASED_POINT_SIZE_RANGE
};

// Extensions a Chrome/ANGLE/Intel desktop reports. The page sees real ∩ these, so it never gets an
// extension the GPU lacks. EXT_disjoint_timer_query(_webgl2) is left out on purpose: GPU timer
// queries are what DrawnApart (Laor et al., NDSS 2022) times execution units with.
const GL1_EXTENSIONS = [
  "ANGLE_instanced_arrays", "EXT_blend_minmax", "EXT_clip_control", "EXT_color_buffer_half_float", "EXT_depth_clamp",
  "EXT_float_blend", "EXT_frag_depth", "EXT_polygon_offset_clamp", "EXT_shader_texture_lod", "EXT_sRGB",
  "EXT_texture_compression_bptc", "EXT_texture_compression_rgtc", "EXT_texture_filter_anisotropic",
  "EXT_texture_mirror_clamp_to_edge", "KHR_parallel_shader_compile", "OES_element_index_uint", "OES_fbo_render_mipmap",
  "OES_standard_derivatives", "OES_texture_float", "OES_texture_float_linear", "OES_texture_half_float",
  "OES_texture_half_float_linear", "OES_vertex_array_object", "WEBGL_blend_func_extended", "WEBGL_color_buffer_float",
  "WEBGL_compressed_texture_s3tc", "WEBGL_compressed_texture_s3tc_srgb", "WEBGL_debug_renderer_info", "WEBGL_debug_shaders",
  "WEBGL_depth_texture", "WEBGL_draw_buffers", "WEBGL_lose_context", "WEBGL_multi_draw", "WEBGL_polygon_mode",
];
const GL2_EXTENSIONS = [
  "EXT_clip_control", "EXT_color_buffer_float", "EXT_color_buffer_half_float", "EXT_conservative_depth", "EXT_depth_clamp",
  "EXT_float_blend", "EXT_polygon_offset_clamp", "EXT_render_snorm", "EXT_texture_compression_bptc",
  "EXT_texture_compression_rgtc", "EXT_texture_filter_anisotropic", "EXT_texture_mirror_clamp_to_edge", "EXT_texture_norm16",
  "KHR_parallel_shader_compile", "NV_shader_noperspective_interpolation", "OES_draw_buffers_indexed", "OES_sample_variables",
  "OES_shader_multisample_interpolation", "OES_texture_float_linear", "OVR_multiview2", "WEBGL_blend_func_extended",
  "WEBGL_clip_cull_distance", "WEBGL_compressed_texture_s3tc", "WEBGL_compressed_texture_s3tc_srgb",
  "WEBGL_debug_renderer_info", "WEBGL_debug_shaders", "WEBGL_lose_context", "WEBGL_multi_draw", "WEBGL_polygon_mode",
  "WEBGL_provoking_vertex", "WEBGL_stencil_texturing",
];

// Permission states a fresh Chrome profile reports. Every proxied site shares Shadow's origin, so
// the real states would also tell one site what the user allowed on another.
const PERMISSION_DEFAULTS = {
  accelerometer: "granted",
  gyroscope: "granted",
  magnetometer: "granted",
  "background-sync": "granted",
  "clipboard-write": "granted",
  "payment-handler": "granted",
  "screen-wake-lock": "granted",
};

/**
 * The profile for the engine that is running. `egress`: the exit server's {timezone, language}.
 * `nav`: the browser's own navigator (the shell's, which is never shielded).
 */
export function buildProfile({ egress = {}, nav = globalThis.navigator || {} } = {}) {
  const UA = nav.userAgent || "";
  const kind = engine(nav);
  const isAndroid = /Android/.test(UA) && /Mobile/.test(UA);
  const language = egress.language || "en-US";
  const languages = language === "en-US" ? ["en-US", "en"] : [language, language.split("-")[0]];
  const base = {
    kind,
    language,
    languages,
    acceptLanguage: languages.map((l, i) => (i ? `${l};q=0.9` : l)).join(","),
    timezone: egress.timezone || "America/New_York",
    hardwareConcurrency: 8,
    deviceMemory: 8,
    maxTouchPoints: 0,
    doNotTrack: null,
    screen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040, availTop: 0, availLeft: 0, colorDepth: 24, pixelDepth: 24 },
    devicePixelRatio: 1,
    // A maximised window on that screen: what screenX/outerWidth and friends report.
    window: { outerWidth: 1920, outerHeight: 1040, screenX: 0, screenY: 0 },
    // Tor/Mozilla letterboxing steps, capped so the page can't be bigger than the screen above.
    letterbox: { stepX: 200, stepY: 100, maxWidth: 1800, maxHeight: 900 },
    connection: { effectiveType: "4g", rtt: 50, downlink: 10, saveData: false },
    battery: { charging: true, level: 1, chargingTime: 0, dischargingTime: Infinity },
    storageQuota: 296630877388,
    jsHeapSizeLimit: 4294705152,
    audio: { sampleRate: 48000, baseLatency: 0.01, outputLatency: 0, maxChannelCount: 2 },
    media: {
      "prefers-color-scheme": "light", "prefers-reduced-motion": "no-preference", "prefers-reduced-transparency": "no-preference",
      "prefers-contrast": "no-preference", "prefers-reduced-data": "no-preference", "forced-colors": "none", "inverted-colors": "none",
      "color-gamut": "srgb", "dynamic-range": "standard", "video-dynamic-range": "standard", pointer: "fine", hover: "hover",
      "any-pointer": "fine", "any-hover": "hover", color: 8, monochrome: 0, "color-index": 0,
    },
    gl: { vendor: "Google Inc. (Intel)", renderer: "ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)", limits: GL_LIMITS, ranges: GL_RANGES, ext1: GL1_EXTENSIONS, ext2: GL2_EXTENSIONS },
    gpuAdapter: { vendor: "intel", architecture: "gen-9", device: "", description: "" },
    permissions: PERMISSION_DEFAULTS,
  };

  if (kind === "gecko") {
    const v = parseInt(UA.match(/Firefox\/(\d+)/)?.[1], 10) || 140;
    return {
      ...base,
      userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:${v}.0) Gecko/20100101 Firefox/${v}.0`,
      appVersion: "5.0 (Windows)",
      platform: "Win32",
      oscpu: "Windows NT 10.0; Win64; x64",
      vendor: "",
      buildID: "20181001000000",
      uaData: null,
      gl: { ...base.gl, vendor: "Mozilla", renderer: "ANGLE (Intel, Intel(R) HD Graphics 400 Direct3D11 vs_5_0 ps_5_0), or similar" },
    };
  }
  if (kind === "webkit") {
    const v = UA.match(/Version\/([\d.]+)/)?.[1] || "18.0";
    return {
      ...base,
      userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${v} Safari/605.1.15`,
      appVersion: `5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${v} Safari/605.1.15`,
      platform: "MacIntel",
      vendor: "Apple Computer, Inc.",
      uaData: null,
      screen: { width: 1440, height: 900, availWidth: 1440, availHeight: 875, availTop: 25, availLeft: 0, colorDepth: 30, pixelDepth: 30 },
      devicePixelRatio: 2,
      window: { outerWidth: 1440, outerHeight: 875, screenX: 0, screenY: 25 },
      letterbox: { stepX: 200, stepY: 100, maxWidth: 1400, maxHeight: 700 },
      gl: { ...base.gl, vendor: "Apple Inc.", renderer: "Apple GPU" },
      audio: { ...base.audio, sampleRate: 44100 },
      media: { ...base.media, "color-gamut": "p3" },
    };
  }

  const major = chromeMajor(nav);
  if (isAndroid) {
    return {
      ...base,
      userAgent: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Mobile Safari/537.36`,
      appVersion: `5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Mobile Safari/537.36`,
      platform: "Linux armv81",
      vendor: "Google Inc.",
      maxTouchPoints: 5,
      uaData: { platform: "Android", mobile: true, platformVersion: "14.0.0", architecture: "", bitness: "", model: "K", wow64: false, formFactors: ["Mobile"], major },
      screen: { width: 412, height: 915, availWidth: 412, availHeight: 915, availTop: 0, availLeft: 0, colorDepth: 24, pixelDepth: 24 },
      devicePixelRatio: 2.625,
      window: { outerWidth: 412, outerHeight: 839, screenX: 0, screenY: 0 },
      letterbox: null,
      gl: { ...base.gl, vendor: "Qualcomm", renderer: "Adreno (TM) 730" },
      media: { ...base.media, pointer: "coarse", hover: "none", "any-pointer": "coarse", "any-hover": "none" },
    };
  }
  return {
    ...base,
    userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
    appVersion: `5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
    platform: "Win32",
    vendor: "Google Inc.",
    // Windows 11 24H2+ reports platformVersion 19.0.0 (the UniversalApiContract version).
    uaData: { platform: "Windows", mobile: false, platformVersion: "19.0.0", architecture: "x86", bitness: "64", model: "", wow64: false, formFactors: ["Desktop"], major },
  };
}

/** `Sec-CH-UA`-style brand list for the profile, keeping the browser's own GREASE brand and order. */
export function brandHeader(profile, list = globalThis.navigator?.userAgentData?.brands) {
  if (!profile.uaData) return null;
  const brands = (list || []).map((b) => `"${b.brand}";v="${b.version}"`);
  return brands.length ? brands.join(", ") : `"Chromium";v="${profile.uaData.major}", "Not)A;Brand";v="24"`;
}
