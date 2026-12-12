import {
  geoDistance,
  geoEquirectangular,
  geoGraticule,
  geoInterpolate,
  geoMercator,
  geoOrthographic,
  geoPath,
} from 'd3-geo';
import { feature } from 'topojson-client';
import type { PhotoItem } from './live';

export interface MapCluster {
  key: string;
  label: string;
  lat: number;
  lng: number;
  photos: PhotoItem[];
}

export type MapMode = 'globe' | 'street' | 'sat' | 'flat' | 'china';

interface GeoCache {
  land: GeoJSON.GeoJsonObject;
  china: GeoJSON.GeoJsonObject | null;
}

const graticule = geoGraticule().step([15, 15])();
const graticuleLight = geoGraticule().step([20, 20])();
const routeCoords: Array<[number, number]> = [
  [105.285, 27.302],
  [104.089, 30.643],
  [108.947, 34.259],
  [112.976, 28.18],
  [55.238, 25.211],
  [-0.125, 51.501],
  [-4.252, 55.864],
];
const route: GeoJSON.LineString = {
  type: 'LineString',
  coordinates: routeCoords,
};

// 预先计算每段大圆弧长度与插值器，用于沿行程平滑飞驰的流金脉冲光点
const routeSegments = (() => {
  const segs: Array<{ interp: (t: number) => [number, number]; start: number; end: number }> = [];
  const rawLens: number[] = [];
  let total = 0;
  for (let i = 0; i < routeCoords.length - 1; i++) {
    const d = Math.max(0.03, geoDistance(routeCoords[i], routeCoords[i + 1]));
    rawLens.push(d);
    total += d;
  }
  let acc = 0;
  for (let i = 0; i < rawLens.length; i++) {
    const start = acc / total;
    acc += rawLens[i];
    const end = acc / total;
    segs.push({ interp: geoInterpolate(routeCoords[i], routeCoords[i + 1]), start, end });
  }
  return segs;
})();

function sampleRoutePoint(progress: number): [number, number] {
  const p = ((progress % 1) + 1) % 1;
  for (const seg of routeSegments) {
    if (p <= seg.end || seg === routeSegments[routeSegments.length - 1]) {
      const localT = Math.max(0, Math.min(1, (p - seg.start) / Math.max(1e-6, seg.end - seg.start)));
      return seg.interp(localT);
    }
  }
  return routeCoords[0];
}

// 黑金高奢地图色板
const GOLD_PALETTE = {
  bg: '#070709',
  oceanDeep: '#0d0d12',
  oceanMid: '#131219',
  grid: 'rgba(205, 165, 86, 0.14)',
  land: '#262119',
  landStroke: 'rgba(229, 193, 123, 0.48)',
  chinaFill: '#5d4620',
  chinaStroke: '#f5d996',
  rim: 'rgba(235, 197, 118, 0.65)',
  arc: 'rgba(244, 211, 138, 0.78)',
  arcGlow: 'rgba(224, 174, 78, 0.25)',
  pinFill: '#e2bc71',
  pinActive: '#fff0c4',
  pinText: '#120e07',
  pinRim: '#110f0c',
  pinHalo: 'rgba(235, 196, 116, 0.34)',
  text: '#f6eedc',
  pillBg: '#121116',
  pillBorder: 'rgba(229, 193, 123, 0.42)',
};

type GeoResolution = 110 | 50;
const geoRequests = new Map<GeoResolution, Promise<GeoCache>>();

function loadGeoData(resolution: GeoResolution): Promise<GeoCache> {
  let pending = geoRequests.get(resolution);
  if (!pending) {
    // 中国轮廓使用标准地图国界（DataV.GeoAtlas，源自天地图审图数据），含台湾、藏南、阿克赛钦、南海诸岛与十段线；
    // 世界底图里的台湾等独立要素一并剔除，避免出现地图缺失
    pending = Promise.all([
      fetch(`/assets/geo/countries-${resolution}m.json`),
      fetch('/assets/geo/china.json?v=1'),
    ])
      .then(async ([response, chinaResponse]) => {
        if (!response.ok) throw new Error(`地图加载失败 (${response.status})`);
        if (!chinaResponse.ok) throw new Error(`国界加载失败 (${chinaResponse.status})`);
        const topology = await response.json();
        const china = (await chinaResponse.json()) as GeoJSON.Feature;
        const world = feature(topology, topology.objects.countries) as unknown as GeoJSON.FeatureCollection;
        const land: GeoJSON.FeatureCollection = {
          type: 'FeatureCollection',
          features: [...world.features.filter((country) => !['156', '158'].includes(String(country.id))), china],
        };
        return { land, china };
      })
      .catch((error) => {
        geoRequests.delete(resolution);
        throw error;
      });
    geoRequests.set(resolution, pending);
  }
  return pending;
}

// 缓存一次性烘培好的等距圆柱世界贴图，供 WebGL GPU 3D 球体零 CPU 开销采样
const atlasTextureCache = new Map<GeoResolution, HTMLCanvasElement>();

function bakeWorldAtlas(geo: GeoCache, resolution: GeoResolution, maxTexSize: number): HTMLCanvasElement {
  const cached = atlasTextureCache.get(resolution);
  if (cached) return cached;

  const width = resolution === 50 && maxTexSize >= 4096 ? 4096 : 2048;
  const height = width / 2;
  const off = document.createElement('canvas');
  off.width = width;
  off.height = height;
  const ctx = off.getContext('2d', { alpha: false })!;

  // 黑曜石微暖渐变深海
  const sea = ctx.createLinearGradient(0, 0, 0, height);
  sea.addColorStop(0, '#0a0a0e');
  sea.addColorStop(0.5, '#111017');
  sea.addColorStop(1, '#09090d');
  ctx.fillStyle = sea;
  ctx.fillRect(0, 0, width, height);

  const proj = geoEquirectangular().fitExtent(
    [
      [0, 0],
      [width, height],
    ],
    { type: 'Sphere' },
  );
  const path = geoPath(proj, ctx);

  // 细微经纬网
  ctx.beginPath();
  path(graticuleLight);
  ctx.strokeStyle = 'rgba(205, 165, 86, 0.11)';
  ctx.lineWidth = width >= 4096 ? 1.2 : 0.75;
  ctx.stroke();

  // 陆地暗金拉丝质感
  ctx.beginPath();
  path(geo.land);
  ctx.fillStyle = '#28221a';
  ctx.fill();
  ctx.strokeStyle = 'rgba(226, 189, 114, 0.52)';
  ctx.lineWidth = width >= 4096 ? 1.5 : 0.9;
  ctx.stroke();

  // 中国大陆高亮流金
  if (geo.china) {
    ctx.beginPath();
    path(geo.china);
    ctx.fillStyle = '#6b4f22';
    ctx.fill();
    ctx.strokeStyle = '#f8dea0';
    ctx.lineWidth = width >= 4096 ? 2.4 : 1.4;
    ctx.stroke();
  }

  atlasTextureCache.set(resolution, off);
  return off;
}

// 检测是否具备硬件加速 WebGL（排除软件光栅化器 SwiftShader/llvmpipe）
let cachedHwWebGL: boolean | null = null;
export function hasHardwareWebGL(): boolean {
  if (cachedHwWebGL !== null) return cachedHwWebGL;
  try {
    const test = document.createElement('canvas');
    const gl =
      (test.getContext('webgl', { failIfMajorPerformanceCaveat: true }) as WebGLRenderingContext | null) ||
      (test.getContext('experimental-webgl', { failIfMajorPerformanceCaveat: true }) as WebGLRenderingContext | null);
    if (!gl) {
      cachedHwWebGL = false;
      return false;
    }
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) {
      const renderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
      if (/swiftshader|llvmpipe|software|basic render/i.test(renderer)) {
        cachedHwWebGL = false;
        return false;
      }
    }
    const lose = gl.getExtension('WEBGL_lose_context');
    lose?.loseContext();
    cachedHwWebGL = true;
    return true;
  } catch {
    cachedHwWebGL = false;
    return false;
  }
}

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

// GPU 实时 Ray-Sphere 黑金地球仪着色器：零 CPU 矢量投影开销，支持 60-120fps 丝滑旋转 + 菲涅尔流金大气边光
const FRAG_SRC = `
precision highp float;
varying vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_res;
uniform float u_radius;
uniform vec2 u_rot; // (rotLonRad, rotLatRad)
uniform float u_hasTex;

const float PI = 3.14159265359;

void main() {
  vec2 px = vec2(v_uv.x * u_res.x, (1.0 - v_uv.y) * u_res.y);
  vec2 center = u_res * 0.5;
  vec2 d = (px - center) / max(u_radius, 1.0);
  // y 轴向上为北
  vec2 p = vec2(d.x, -d.y);
  float r2 = dot(p, p);
  float r = sqrt(r2);

  // 黑曜石底色 + 背后星环暖金微光
  vec3 bg = vec3(0.027, 0.027, 0.035);
  float outerHalo = exp(-max(0.0, r - 0.995) * 7.8) * 0.42;
  float haloMask = smoothstep(1.36, 0.98, r);
  vec3 haloColor = vec3(0.86, 0.67, 0.34) * outerHalo * haloMask;
  // 背景极轻径向暗光
  float bgGlow = exp(-r2 * 0.65) * 0.055;
  vec3 finalBg = bg + vec3(0.75, 0.56, 0.25) * bgGlow + haloColor;

  float edgePx = 1.6 / max(u_radius, 1.0);
  float sphereMask = 1.0 - smoothstep(1.0 - edgePx, 1.0 + edgePx, r);
  if (sphereMask <= 0.001) {
    gl_FragColor = vec4(finalBg, 1.0);
    return;
  }

  float xs = sqrt(max(0.0, 1.0 - min(r2, 1.0)));
  float ys = p.x;
  float zs = p.y;

  // 逆向 d3.geoOrthographic().rotate([lon, lat, 0]) 精确反算球面经纬度
  float cLat = cos(u_rot.y);
  float sLat = sin(u_rot.y);
  float X =  cLat * xs + sLat * zs;
  float Y =  ys;
  float Z = -sLat * xs + cLat * zs;

  float phi = asin(clamp(Z, -1.0, 1.0));
  float lam = atan(Y, X) - u_rot.x;

  float u = fract(lam / (2.0 * PI) + 0.5);
  float v = clamp(0.5 - phi / PI, 0.0005, 0.9995);

  vec3 texCol = u_hasTex > 0.5
    ? texture2D(u_tex, vec2(u, v)).rgb
    : vec3(0.08, 0.075, 0.10);

  // 球面法线与黑金立体光影（主定向光 + 金属高光 + 菲涅尔流金大气边光）
  vec3 N = normalize(vec3(ys, zs, xs));
  vec3 L = normalize(vec3(-0.48, 0.44, 0.76));
  vec3 V = vec3(0.0, 0.0, 1.0);
  vec3 H = normalize(L + V);

  float diff = clamp(dot(N, L), 0.0, 1.0);
  float shade = 0.58 + 0.56 * diff;
  float spec = pow(max(dot(N, H), 0.0), 34.0) * 0.22;
  float fresnel = pow(1.0 - clamp(xs, 0.0, 1.0), 3.1);

  vec3 goldRim = vec3(0.95, 0.79, 0.44) * fresnel * 0.78;
  vec3 specCol = vec3(1.0, 0.90, 0.66) * spec;
  vec3 globeCol = texCol * shade + specCol + goldRim;

  // 球面内侧 1px 精致金边描边
  float rimLine = smoothstep(0.972, 0.996, r) * (1.0 - smoothstep(0.996, 1.01, r));
  globeCol += vec3(0.98, 0.85, 0.55) * rimLine * 0.45;

  vec3 col = mix(finalBg, globeCol, sphereMask);
  gl_FragColor = vec4(col, 1.0);
}
`;

class WebGLGlobeRenderer {
  public readonly canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext;
  private program: WebGLProgram;
  private texture: WebGLTexture;
  private uRes: WebGLUniformLocation | null;
  private uRadius: WebGLUniformLocation | null;
  private uRot: WebGLUniformLocation | null;
  private uHasTex: WebGLUniformLocation | null;
  private hasTexture = false;
  public readonly maxTexSize: number;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'gm-canvas gm-gl-canvas';
    const gl =
      (this.canvas.getContext('webgl', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: 'high-performance',
        failIfMajorPerformanceCaveat: true,
      }) as WebGLRenderingContext | null) ||
      (this.canvas.getContext('experimental-webgl') as WebGLRenderingContext | null);
    if (!gl) throw new Error('WebGL unavailable');
    this.gl = gl;
    this.maxTexSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 2048;

    const vs = this.compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = this.compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(prog) || 'WebGL link failed');
    }
    this.program = prog;
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    this.texture = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    gl.uniform1i(gl.getUniformLocation(prog, 'u_tex'), 0);
    this.uRes = gl.getUniformLocation(prog, 'u_res');
    this.uRadius = gl.getUniformLocation(prog, 'u_radius');
    this.uRot = gl.getUniformLocation(prog, 'u_rot');
    this.uHasTex = gl.getUniformLocation(prog, 'u_hasTex');
  }

  private compile(type: number, source: string): WebGLShader {
    const sh = this.gl.createShader(type)!;
    this.gl.shaderSource(sh, source);
    this.gl.compileShader(sh);
    if (!this.gl.getShaderParameter(sh, this.gl.COMPILE_STATUS)) {
      throw new Error(this.gl.getShaderInfoLog(sh) || 'Shader compile error');
    }
    return sh;
  }

  public uploadAtlas(canvas: HTMLCanvasElement) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.hasTexture = true;
  }

  public render(w: number, h: number, dpr: number, radiusCss: number, rotLonDeg: number, rotLatDeg: number) {
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    const gl = this.gl;
    gl.viewport(0, 0, pw, ph);
    gl.useProgram(this.program);
    gl.uniform2f(this.uRes, pw, ph);
    gl.uniform1f(this.uRadius, radiusCss * dpr);
    gl.uniform2f(this.uRot, (rotLonDeg * Math.PI) / 180, (rotLatDeg * Math.PI) / 180);
    gl.uniform1f(this.uHasTex, this.hasTexture ? 1.0 : 0.0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  public destroy() {
    const lose = this.gl.getExtension('WEBGL_lose_context');
    lose?.loseContext();
  }
}

// 高性能瓦片缓存（Esri World Street / World Imagery，免费免 Key、全球零偏移，支持父级瓦片兜底防闪烁）
const tileCache = new Map<string, HTMLImageElement | 'err'>();
const MAX_CACHED_TILES = 180;

function tileUrl(style: 'street' | 'sat', z: number, x: number, y: number): string {
  if (style === 'sat') {
    return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
  }
  return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/${z}/${y}/${x}`;
}

function getCachedTileReady(style: 'street' | 'sat', z: number, x: number, y: number): HTMLImageElement | null {
  const maxIdx = 1 << z;
  const wrappedX = ((x % maxIdx) + maxIdx) % maxIdx;
  if (y < 0 || y >= maxIdx) return null;
  const cached = tileCache.get(`${style}/${z}/${wrappedX}/${y}`);
  return cached && cached !== 'err' && cached.complete && cached.naturalWidth > 0 ? cached : null;
}

function getTile(z: number, x: number, y: number, style: 'street' | 'sat', onLoad: () => void): HTMLImageElement | null {
  const maxIdx = 1 << z;
  const wrappedX = ((x % maxIdx) + maxIdx) % maxIdx;
  if (y < 0 || y >= maxIdx) return null;
  const key = `${style}/${z}/${wrappedX}/${y}`;
  const cached = tileCache.get(key);
  if (cached) {
    tileCache.delete(key);
    tileCache.set(key, cached);
    if (cached !== 'err' && !cached.complete) cached.onload = onLoad;
    return cached !== 'err' && cached.complete && cached.naturalWidth > 0 ? cached : null;
  }

  const img = new Image();
  img.referrerPolicy = 'no-referrer';
  img.decoding = 'async';
  img.onload = onLoad;
  img.onerror = () => {
    if (tileCache.get(key) === img) tileCache.set(key, 'err');
  };
  tileCache.set(key, img);
  if (tileCache.size > MAX_CACHED_TILES) tileCache.delete(tileCache.keys().next().value!);
  img.src = tileUrl(style, z, wrappedX, y);
  return null;
}

export class FootprintMapController {
  private wrap: HTMLElement;
  private glGlobe: WebGLGlobeRenderer | null = null;
  private baseCanvas: HTMLCanvasElement;
  private baseCtx: CanvasRenderingContext2D;
  private baseDirty = true;
  private canvas: HTMLCanvasElement;
  private tooltip: HTMLElement;
  private hint: HTMLElement;
  private ctx: CanvasRenderingContext2D;
  private mode: MapMode = 'globe';
  private clusters: MapCluster[] = [];

  // 3D 球面状态（含惯性速度）
  private rotation: [number, number, number] = [-105, -28, 0];
  private targetRot: [number, number, number] | null = null;
  private velRot: [number, number] = [0, 0];
  private zoom = 1.16;

  // 2D / 街道地图平移缩放状态
  private centerLngLat: [number, number] = [68, 36];
  private targetCenter: [number, number] | null = null;
  private streetZoom = 4.2;
  private readonly reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  private readonly visibilityObserver: IntersectionObserver;
  private readonly sizeObserver: ResizeObserver;
  private autoSpin = !this.reducedMotion.matches;
  private pointerId: number | null = null;
  private dragMoved = false;
  private lastPt: [number, number] = [0, 0];
  private spinAfter = 0;
  private lastFrame = 0;
  private hoveredKey: string | null = null;
  private selectedKey: string | null = null;
  private raf = 0;
  private wakeTimer = 0;
  private visible = false;
  private overview: GeoCache | null = null;
  private detail: GeoCache | null = null;
  private overviewRequested = false;
  private detailRequested = false;
  private uploadedRes: GeoResolution | null = null;
  private screenPins: Array<{ x: number; y: number; r: number; cluster: MapCluster }> = [];
  private onSelectCluster: (c: MapCluster) => void;
  private destroyed = false;

  constructor(wrap: HTMLElement, onSelectCluster: (c: MapCluster) => void, initialMode?: MapMode) {
    this.wrap = wrap;
    this.onSelectCluster = onSelectCluster;
    this.wrap.innerHTML = '';

    // 优先启用硬件加速 WebGL 3D 地球仪；软件光栅化或无 WebGL 自动回退
    if (hasHardwareWebGL()) {
      try {
        this.glGlobe = new WebGLGlobeRenderer();
        this.wrap.appendChild(this.glGlobe.canvas);
      } catch {
        this.glGlobe = null;
      }
    }

    this.mode = initialMode ?? (this.glGlobe ? 'globe' : 'street');

    this.baseCanvas = document.createElement('canvas');
    this.baseCanvas.className = 'gm-canvas gm-base-canvas';
    this.baseCtx = this.baseCanvas.getContext('2d', { alpha: false })!;

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'gm-canvas gm-overlay-canvas';
    this.tooltip = document.createElement('div');
    this.tooltip.className = 'gm-tooltip';
    this.tooltip.hidden = true;

    this.hint = document.createElement('div');
    this.hint.className = 'gm-hint';
    this.updateHintText();

    this.wrap.appendChild(this.baseCanvas);
    this.wrap.appendChild(this.canvas);
    this.wrap.appendChild(this.tooltip);
    this.wrap.appendChild(this.hint);

    // 启用透明 Overlay 以便底层 WebGL 或 2D 缓存底图透出，仅顶层驱动流金航线动效
    this.ctx = this.canvas.getContext('2d', { alpha: true })!;
    this.syncLayerVisibility();
    this.bindEvents();

    this.visibilityObserver = new IntersectionObserver(([entry]) => {
      this.visible = entry.isIntersecting;
      this.refreshVisibility();
    });
    this.visibilityObserver.observe(wrap);
    this.sizeObserver = new ResizeObserver(() => {
      this.baseDirty = true;
      this.requestFrame();
    });
    this.sizeObserver.observe(wrap);
    document.addEventListener('visibilitychange', this.refreshVisibility);
  }

  public isHardwareAccelerated(): boolean {
    return this.glGlobe !== null;
  }

  public getMode(): MapMode {
    return this.mode;
  }

  public isSameContainer(el: HTMLElement): boolean {
    return this.wrap === el;
  }

  private syncLayerVisibility() {
    const useGL = this.mode === 'globe' && this.glGlobe !== null;
    if (this.glGlobe) {
      this.glGlobe.canvas.style.display = useGL ? 'block' : 'none';
    }
    this.baseCanvas.style.display = useGL ? 'none' : 'block';
    this.baseDirty = true;
  }

  private updateHintText() {
    if (this.mode === 'globe') {
      this.hint.textContent = this.glGlobe
        ? 'GPU 硬件加速 · 拖动旋转 · 滚轮缩放 · 点击地点筛选'
        : '拖动旋转 · 滚轮缩放 · 点击地点筛选';
    } else if (this.mode === 'street') {
      this.hint.textContent = '拖动平移 · 滚轮缩放 · 暗黑街道底图';
    } else if (this.mode === 'sat') {
      this.hint.textContent = '拖动平移 · 滚轮缩放 · 卫星航拍底图';
    } else {
      this.hint.textContent = '拖动平移 · 滚轮缩放 · 点击地点筛选';
    }
  }

  public setData(clusters: MapCluster[]) {
    const shouldCenter = this.clusters.length === 0;
    this.clusters = clusters;
    if (clusters.length > 0 && shouldCenter && !this.selectedKey) {
      const c = clusters[0];
      this.rotation = [-c.lng, -Math.max(-45, Math.min(45, c.lat * 0.72)), 0];
    }
    this.requestFrame();
  }

  public setMode(mode: MapMode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.targetRot = null;
    this.targetCenter = null;
    this.velRot = [0, 0];
    this.setHover(null);
    if (mode === 'globe') {
      this.zoom = 1.16;
    } else if (mode === 'street' || mode === 'sat') {
      if (!this.selectedKey) {
        this.centerLngLat = [60, 36];
        this.streetZoom = 3.2;
      } else {
        this.streetZoom = Math.max(this.streetZoom, 12.5);
      }
    } else if (mode === 'china') {
      // 按画布尺寸自适应，完整容纳中国全境（含台湾、南海诸岛，约 73°–135.1°E、3.4°–53.6°N）
      const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
      const fw = Math.max(240, this.wrap.clientWidth - 24);
      const fh = Math.max(200, this.wrap.clientHeight - 24);
      const zx = Math.log2((fw * 360) / (256 * (135.6 - 72.8)));
      const zy = Math.log2((fh * 2 * Math.PI) / (256 * (mercY(54.2) - mercY(2.8))));
      const midY = (mercY(54.2) + mercY(2.8)) / 2;
      this.centerLngLat = [104.2, (Math.atan(Math.sinh(midY)) * 180) / Math.PI];
      this.streetZoom = Math.max(2.4, Math.min(5.2, Math.min(zx, zy)));
    } else {
      this.centerLngLat = [45, 30];
      this.streetZoom = 2.0;
    }
    this.syncLayerVisibility();
    this.updateHintText();
    this.requestFrame();
  }

  public adjustZoom(factor: number) {
    if (this.mode === 'globe') {
      this.zoom = Math.max(0.82, Math.min(6.5, this.zoom * factor));
    } else {
      const delta = factor > 1 ? 1.05 : -1.05;
      this.streetZoom = Math.max(1.8, Math.min(16, this.streetZoom + delta));
    }
    this.baseDirty = true;
    this.pauseAfterInput();
    this.requestFrame();
  }

  public isSpinning(): boolean {
    return this.autoSpin;
  }

  public toggleSpin(): boolean {
    this.autoSpin = !this.autoSpin;
    this.spinAfter = 0;
    this.requestFrame();
    return this.autoSpin;
  }

  public flyTo(cluster: MapCluster) {
    this.selectedKey = cluster.key;
    this.velRot = [0, 0];
    if (this.mode === 'globe') {
      const rotation: [number, number, number] = [-cluster.lng, -Math.max(-78, Math.min(78, cluster.lat)), 0];
      if (this.reducedMotion.matches) this.rotation = rotation;
      else this.targetRot = rotation;
      this.pauseAfterInput();
    } else if (this.mode === 'street' || this.mode === 'sat') {
      this.targetCenter = null;
      this.centerLngLat = [cluster.lng, cluster.lat];
      this.streetZoom = 13;
    } else if (this.reducedMotion.matches) {
      this.centerLngLat = [cluster.lng, cluster.lat];
    } else {
      this.targetCenter = [cluster.lng, cluster.lat];
    }
    this.baseDirty = true;
    this.requestFrame();
  }

  public destroy() {
    this.destroyed = true;
    this.stopFrames();
    this.visibilityObserver.disconnect();
    this.sizeObserver.disconnect();
    document.removeEventListener('visibilitychange', this.refreshVisibility);
    this.glGlobe?.destroy();
  }

  private pauseAfterInput() {
    this.spinAfter = performance.now() + 2800;
  }

  private hitPin(ev: PointerEvent, tolerance: number) {
    const rect = this.canvas.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    const y = ev.clientY - rect.top;
    return this.screenPins.find((pin) => (x - pin.x) ** 2 + (y - pin.y) ** 2 <= (pin.r + tolerance) ** 2);
  }

  private setHover(hit: (typeof this.screenPins)[number] | null) {
    const key = hit?.cluster.key ?? null;
    if (key === this.hoveredKey) return;
    this.hoveredKey = key;
    this.tooltip.hidden = !hit;
    this.canvas.style.cursor = hit ? 'pointer' : '';
    if (hit) {
      const { cluster } = hit;
      const label = document.createElement('strong');
      label.textContent = cluster.label;
      const count = document.createElement('span');
      count.textContent = `${cluster.photos.length} 张作品`;
      const caption = document.createElement('div');
      caption.append(label, count);
      this.tooltip.replaceChildren(caption);
      if (cluster.photos[0]) {
        const thumb = new Image();
        thumb.src = cluster.photos[0].thumb_url;
        thumb.alt = '';
        this.tooltip.prepend(thumb);
      }
      this.tooltip.style.left = `${Math.max(8, Math.min(this.wrap.clientWidth - this.tooltip.offsetWidth - 8, hit.x + 12))}px`;
      this.tooltip.style.top = `${Math.max(6, hit.y - 26)}px`;
    }
    this.requestFrame();
  }

  private bindEvents() {
    this.canvas.addEventListener('pointerdown', (ev) => {
      if (this.pointerId !== null || ev.button !== 0) return;
      this.pointerId = ev.pointerId;
      this.dragMoved = false;
      this.targetRot = null;
      this.targetCenter = null;
      this.velRot = [0, 0];
      this.lastPt = [ev.clientX, ev.clientY];
      this.pauseAfterInput();
      this.setHover(null);
      this.canvas.setPointerCapture(ev.pointerId);
    });

    this.canvas.addEventListener('pointermove', (ev) => {
      if (this.pointerId === null) {
        if (ev.pointerType !== 'touch') this.setHover(this.hitPin(ev, 7) ?? null);
        return;
      }
      if (this.pointerId !== ev.pointerId) return;
      const dx = ev.clientX - this.lastPt[0];
      const dy = ev.clientY - this.lastPt[1];
      if (!this.dragMoved && Math.hypot(dx, dy) < 3) return;
      this.dragMoved = true;
      if (this.mode === 'globe') {
        const k = 0.28 / Math.max(0.8, this.zoom);
        const dLon = dx * k;
        const dLat = -dy * k;
        this.rotation[0] = ((this.rotation[0] + dLon + 540) % 360) - 180;
        this.rotation[1] = Math.max(-78, Math.min(78, this.rotation[1] + dLat));
        this.velRot = [dLon * 0.72, dLat * 0.65];
      } else {
        const degreesPerPixel = 360 / (256 * 2 ** this.streetZoom);
        const latitudeScale = Math.cos((this.centerLngLat[1] * Math.PI) / 180);
        this.centerLngLat[0] = Math.max(-180, Math.min(180, this.centerLngLat[0] - dx * degreesPerPixel));
        this.centerLngLat[1] = Math.max(-80, Math.min(82, this.centerLngLat[1] + dy * degreesPerPixel * latitudeScale));
      }
      this.lastPt = [ev.clientX, ev.clientY];
      this.baseDirty = true;
      this.requestFrame();
    });

    const release = (ev: PointerEvent) => {
      if (this.pointerId !== ev.pointerId) return;
      this.pointerId = null;
      this.pauseAfterInput();
      if (ev.type === 'pointerup' && !this.dragMoved) {
        this.velRot = [0, 0];
        const hit = this.hitPin(ev, 9);
        if (hit) {
          this.flyTo(hit.cluster);
          this.onSelectCluster(hit.cluster);
        }
      }
      this.requestFrame();
    };
    this.canvas.addEventListener('pointerup', release);
    this.canvas.addEventListener('pointercancel', release);
    this.canvas.addEventListener('lostpointercapture', release);
    this.canvas.addEventListener('pointerleave', () => this.setHover(null));
    this.canvas.addEventListener(
      'wheel',
      (ev) => {
        ev.preventDefault();
        this.setHover(null);
        this.adjustZoom(ev.deltaY < 0 ? 1.15 : 0.87);
      },
      { passive: false },
    );
  }

  private stopFrames() {
    cancelAnimationFrame(this.raf);
    clearTimeout(this.wakeTimer);
    this.raf = 0;
    this.wakeTimer = 0;
    this.lastFrame = 0;
  }

  private uploadTextureIfReady(geo: GeoCache, resolution: GeoResolution) {
    if (!this.glGlobe || this.destroyed) return;
    if (this.uploadedRes === 50) return;
    if (this.uploadedRes === resolution) return;
    const atlas = bakeWorldAtlas(geo, resolution, this.glGlobe.maxTexSize);
    this.glGlobe.uploadAtlas(atlas);
    this.uploadedRes = resolution;
    this.requestFrame();
  }

  private refreshVisibility = () => {
    if (!this.visible || document.hidden) {
      this.stopFrames();
      return;
    }
    if (!this.overviewRequested) {
      this.overviewRequested = true;
      void loadGeoData(110)
        .catch(() => loadGeoData(50))
        .then((data) => {
          this.overview = data;
          this.baseDirty = true;
          this.uploadTextureIfReady(data, 110);
          this.requestFrame();
          // 空闲时静默加载 50m 高精海岸线贴图无缝热替换，放大更清晰
          if (this.glGlobe && !this.detailRequested) {
            this.detailRequested = true;
            const loadDetail = () => {
              if (this.destroyed) return;
              void loadGeoData(50)
                .then((hi) => {
                  this.detail = hi;
                  this.uploadTextureIfReady(hi, 50);
                })
                .catch(() => {});
            };
            if ('requestIdleCallback' in window) {
              (window as unknown as { requestIdleCallback: (cb: () => void) => void }).requestIdleCallback(loadDetail);
            } else {
              window.setTimeout(loadDetail, 600);
            }
          }
        })
        .catch(() => {
          this.overviewRequested = false;
          if (!this.destroyed && this.mode !== 'street' && this.mode !== 'sat') {
            this.hint.textContent = '底图加载失败，可切至街道地图或用地点列表筛选。';
          }
        });
    }
    this.requestFrame();
  };

  private requestFrame = () => {
    if (this.raf || this.destroyed || !this.visible || document.hidden) return;
    this.raf = requestAnimationFrame(this.frame);
  };

  private frame = (now: number) => {
    this.raf = 0;
    if (this.destroyed || !this.visible || document.hidden) return;
    const isTiled = this.mode === 'street' || this.mode === 'sat';
    if (!isTiled && !this.overview) return;

    const elapsed = this.lastFrame ? Math.min(40, now - this.lastFrame) : 16.7;
    this.lastFrame = now;
    clearTimeout(this.wakeTimer);

    const hasInertia =
      this.mode === 'globe' &&
      this.pointerId === null &&
      !this.targetRot &&
      (Math.abs(this.velRot[0]) > 0.015 || Math.abs(this.velRot[1]) > 0.015);

    const canSpin = this.mode === 'globe' && this.autoSpin && this.pointerId === null && !this.hoveredKey;
    const spinning = canSpin && now >= this.spinAfter && !this.targetRot && !hasInertia;

    if (this.targetRot) {
      const [tx, ty] = this.targetRot;
      const dx = ((tx - this.rotation[0] + 540) % 360) - 180;
      const dy = ty - this.rotation[1];
      const speed = 1 - 0.86 ** (elapsed / 16.7);
      this.rotation[0] += dx * speed;
      this.rotation[1] += dy * speed;
      if (Math.abs(dx) < 0.16 && Math.abs(dy) < 0.16) {
        this.rotation = this.targetRot;
        this.targetRot = null;
      }
    } else if (hasInertia) {
      const decay = 0.91 ** (elapsed / 16.7);
      this.rotation[0] = ((this.rotation[0] + this.velRot[0] + 540) % 360) - 180;
      this.rotation[1] = Math.max(-78, Math.min(78, this.rotation[1] + this.velRot[1]));
      this.velRot[0] *= decay;
      this.velRot[1] *= decay;
      if (Math.abs(this.velRot[0]) <= 0.015 && Math.abs(this.velRot[1]) <= 0.015) {
        this.velRot = [0, 0];
      }
    } else if (spinning) {
      this.rotation[0] = ((this.rotation[0] + elapsed * 0.008 + 540) % 360) - 180;
    } else if (this.targetCenter) {
      const dx = this.targetCenter[0] - this.centerLngLat[0];
      const dy = this.targetCenter[1] - this.centerLngLat[1];
      const speed = 1 - 0.84 ** (elapsed / 16.7);
      this.centerLngLat[0] += dx * speed;
      this.centerLngLat[1] += dy * speed;
      if (Math.abs(dx) < 0.002 && Math.abs(dy) < 0.002) {
        this.centerLngLat = this.targetCenter;
        this.targetCenter = null;
      }
    }

    const moving = spinning || hasInertia || Boolean(this.targetRot || this.targetCenter) || this.pointerId !== null;
    const detailed =
      !moving &&
      (this.mode === 'china' || (this.mode === 'flat' && this.streetZoom >= 3.5) || (!this.glGlobe && this.mode === 'globe' && this.zoom >= 1.85));

    if (detailed && !this.detailRequested) {
      this.detailRequested = true;
      void loadGeoData(50)
        .then((data) => {
          this.detail = data;
          this.baseDirty = true;
          this.uploadTextureIfReady(data, 50);
          this.requestFrame();
        })
        .catch(() => {});
    }

    if (moving) this.baseDirty = true;
    this.draw(detailed && this.detail ? this.detail : this.overview, moving, now);

    const animateRoute = !this.reducedMotion.matches && this.clusters.length > 1;
    if (spinning || hasInertia || this.targetRot || this.targetCenter || animateRoute) {
      this.requestFrame();
    } else if (canSpin) {
      this.wakeTimer = window.setTimeout(this.requestFrame, Math.max(0, this.spinAfter - now));
    }
  };

  private draw(geoData: GeoCache | null, moving: boolean, now: number) {
    const w = this.wrap.clientWidth;
    const h = this.wrap.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
      this.baseDirty = true;
    }

    let projection: ReturnType<typeof geoOrthographic> | ReturnType<typeof geoMercator>;
    const tiled = this.mode === 'street' || this.mode === 'sat';
    const useWebGLGlobe = this.mode === 'globe' && this.glGlobe !== null;

    if (this.mode === 'globe') {
      const r = Math.min(w, h) * 0.43 * this.zoom;
      projection = geoOrthographic()
        .scale(r)
        .translate([w / 2, h / 2])
        .clipAngle(90)
        .precision(useWebGLGlobe ? 1.2 : moving ? 1.5 : 0.8)
        .rotate(this.rotation);
      if (useWebGLGlobe) {
        this.glGlobe!.render(w, h, dpr, r, this.rotation[0], this.rotation[1]);
      }
    } else {
      const baseScale = (256 * 2 ** this.streetZoom) / (2 * Math.PI);
      projection = geoMercator()
        .center(this.centerLngLat)
        .scale(baseScale)
        .precision(moving ? 1.5 : 0.8)
        .translate([w / 2, h / 2]);
    }

    // 底层 2D 底图仅在视野变化或新瓦片到达时重绘，避免为了航线动效每帧重复画底图
    if (!useWebGLGlobe && this.baseDirty) {
      this.baseDirty = false;
      if (this.baseCanvas.width !== pw || this.baseCanvas.height !== ph) {
        this.baseCanvas.width = pw;
        this.baseCanvas.height = ph;
      }
      const bctx = this.baseCtx;
      bctx.save();
      bctx.scale(dpr, dpr);
      bctx.fillStyle = GOLD_PALETTE.bg;
      bctx.fillRect(0, 0, w, h);

      if (this.mode === 'globe') {
        const r = Math.min(w, h) * 0.43 * this.zoom;
        const seaGrad = bctx.createRadialGradient(w / 2 - r * 0.25, h / 2 - r * 0.25, r * 0.1, w / 2, h / 2, r);
        seaGrad.addColorStop(0, GOLD_PALETTE.oceanMid);
        seaGrad.addColorStop(1, GOLD_PALETTE.oceanDeep);
        bctx.fillStyle = seaGrad;
        bctx.beginPath();
        bctx.arc(w / 2, h / 2, r, 0, Math.PI * 2);
        bctx.fill();
      }

      const basePath = geoPath(projection, bctx);
      if (tiled) {
        const tileStyle = this.mode === 'sat' ? 'sat' : 'street';
        const zInt = Math.max(2, Math.min(16, Math.round(this.streetZoom)));
        const scaleFactor = Math.pow(2, this.streetZoom - zInt);
        const tilePx = 256 * scaleFactor;

        const lonToWorldX = (lon: number) => ((lon + 180) / 360) * Math.pow(2, zInt);
        const latToWorldY = (lat: number) => {
          const rad = (lat * Math.PI) / 180;
          return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * Math.pow(2, zInt);
        };
        const cTx = lonToWorldX(this.centerLngLat[0]);
        const cTy = latToWorldY(this.centerLngLat[1]);

        const minTx = Math.floor(cTx - w / (2 * tilePx));
        const maxTx = Math.floor(cTx + w / (2 * tilePx));
        const minTy = Math.floor(cTy - h / (2 * tilePx));
        const maxTy = Math.floor(cTy + h / (2 * tilePx));

        const redrawTiles = () => {
          if (this.mode === tileStyle) {
            this.baseDirty = true;
            this.requestFrame();
          }
        };

        const maxIdx = 1 << zInt;
        bctx.save();
        // 将免费高清 Esri World_Street_Map 实时调色为黑金暗夜街道风格
        if (tileStyle === 'street' && 'filter' in bctx) {
          bctx.filter = 'invert(0.94) hue-rotate(180deg) brightness(0.88) contrast(1.06) sepia(0.24) saturate(0.72)';
        }
        for (let tx = minTx; tx <= maxTx; tx++) {
          for (let ty = minTy; ty <= maxTy; ty++) {
            if (ty < 0 || ty >= maxIdx) continue;
            const dx = w / 2 + (tx - cTx) * tilePx;
            const dy = h / 2 + (ty - cTy) * tilePx;
            const img = getTile(zInt, tx, ty, tileStyle, redrawTiles);
            if (img) {
              bctx.drawImage(img, dx, dy, tilePx + 0.65, tilePx + 0.65);
            } else {
              let drewParent = false;
              for (let dz = 1; dz <= 2 && zInt - dz >= 2; dz++) {
                const pz = zInt - dz;
                const factor = 1 << dz;
                const wrappedX = ((tx % maxIdx) + maxIdx) % maxIdx;
                const ptx = Math.floor(wrappedX / factor);
                const pty = Math.floor(ty / factor);
                const pImg = getCachedTileReady(tileStyle, pz, ptx, pty);
                if (pImg) {
                  const sw = pImg.naturalWidth / factor;
                  const sh = pImg.naturalHeight / factor;
                  const sx = (wrappedX % factor) * sw;
                  const sy = (ty % factor) * sh;
                  bctx.drawImage(pImg, sx, sy, sw, sh, dx, dy, tilePx + 0.65, tilePx + 0.65);
                  drewParent = true;
                  break;
                }
              }
              if (!drewParent) {
                bctx.fillStyle = tileStyle === 'street' ? '#e7e2d8' : '#0e0e13';
                bctx.fillRect(dx, dy, tilePx + 0.65, tilePx + 0.65);
              }
            }
          }
        }
        bctx.restore();
      } else if (geoData) {
        bctx.beginPath();
        basePath(graticule);
        bctx.strokeStyle = GOLD_PALETTE.grid;
        bctx.lineWidth = 0.7;
        bctx.stroke();

        bctx.beginPath();
        basePath(geoData.land);
        bctx.fillStyle = GOLD_PALETTE.land;
        bctx.fill();
        bctx.strokeStyle = GOLD_PALETTE.landStroke;
        bctx.lineWidth = 0.85;
        bctx.stroke();

        if (geoData.china) {
          bctx.beginPath();
          basePath(geoData.china);
          bctx.fillStyle = GOLD_PALETTE.chinaFill;
          bctx.fill();
          bctx.strokeStyle = GOLD_PALETTE.chinaStroke;
          bctx.lineWidth = 1.25;
          bctx.stroke();
        }

        if (this.mode === 'globe') {
          const r = Math.min(w, h) * 0.43 * this.zoom;
          bctx.beginPath();
          bctx.arc(w / 2, h / 2, r, 0, Math.PI * 2);
          bctx.strokeStyle = GOLD_PALETTE.rim;
          bctx.lineWidth = 1.5;
          bctx.stroke();
        }
      }
      bctx.restore();
    }

    // 顶层透明 Overlay：仅绘制流动航线、彗星脉冲光点与足迹点（每帧耗时 < 0.2ms）
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const pathGen = geoPath(projection, ctx);
    const centerGeo: [number, number] = [-this.rotation[0], -this.rotation[1]];

    // 绘制流金动态旅程大圆弧线 + 彗星飞驰流光粒子
    if (this.clusters.length > 1) {
      ctx.save();
      ctx.beginPath();
      pathGen(route);
      ctx.strokeStyle = GOLD_PALETTE.arcGlow;
      ctx.lineWidth = 4.6;
      ctx.stroke();

      ctx.beginPath();
      pathGen(route);
      ctx.strokeStyle = GOLD_PALETTE.arc;
      ctx.lineWidth = 1.65;
      ctx.setLineDash([7, 6]);
      if (!this.reducedMotion.matches) {
        ctx.lineDashOffset = -(now * 0.022);
      }
      ctx.stroke();
      ctx.restore();

      // 沿整条旅程大圆弧巡航的双流光彗星光点
      if (!this.reducedMotion.matches) {
        const baseT = (now * 0.00011) % 1;
        for (const offset of [0, 0.5]) {
          const headT = (baseT + offset) % 1;
          for (let step = 6; step >= 0; step--) {
            const sampleT = headT - step * 0.009;
            if (sampleT < 0) continue;
            const geoPt = sampleRoutePoint(sampleT);
            if (this.mode === 'globe' && geoDistance(geoPt, centerGeo) > Math.PI / 2 - 0.04) continue;
            const projPt = projection(geoPt);
            if (!projPt) continue;
            const [sx, sy] = projPt;
            if (sx < -16 || sx > w + 16 || sy < -16 || sy > h + 16) continue;

            if (step === 0) {
              const halo = ctx.createRadialGradient(sx, sy, 0.5, sx, sy, 11);
              halo.addColorStop(0, 'rgba(255, 248, 224, 0.98)');
              halo.addColorStop(0.35, 'rgba(245, 206, 120, 0.72)');
              halo.addColorStop(1, 'rgba(229, 193, 123, 0)');
              ctx.fillStyle = halo;
              ctx.beginPath();
              ctx.arc(sx, sy, 11, 0, Math.PI * 2);
              ctx.fill();

              ctx.fillStyle = '#fff9e6';
              ctx.beginPath();
              ctx.arc(sx, sy, 2.6, 0, Math.PI * 2);
              ctx.fill();
            } else {
              const fade = (1 - step / 7) * 0.55;
              const tr = Math.max(1.1, 2.5 - step * 0.25);
              ctx.fillStyle = `rgba(246, 214, 138, ${fade.toFixed(3)})`;
              ctx.beginPath();
              ctx.arc(sx, sy, tr, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
      }
    }

    // 绘制香槟金足迹圆点 + 防重叠标签
    this.screenPins = [];
    const placedLabels: Array<{ x: number; y: number; w: number; h: number }> = [];
    const visibleItems: Array<{ px: number; py: number; rad: number; cluster: MapCluster; isActive: boolean }> = [];

    for (const c of this.clusters) {
      if (this.mode === 'globe') {
        if (geoDistance([c.lng, c.lat], centerGeo) > Math.PI / 2 - 0.04) continue;
      }
      const pt = projection([c.lng, c.lat]);
      if (!pt) continue;
      const [px, py] = pt;
      if (px < -10 || px > w + 10 || py < -10 || py > h + 10) continue;

      const isActive = this.selectedKey === c.key || this.hoveredKey === c.key;
      const rad = Math.min(13, 6.8 + c.photos.length * 0.95);
      this.screenPins.push({ x: px, y: py, r: rad, cluster: c });
      visibleItems.push({ px, py, rad, cluster: c, isActive });
      placedLabels.push({ x: px - rad - 3, y: py - rad - 3, w: (rad + 3) * 2, h: (rad + 3) * 2 });
    }

    for (const item of visibleItems) {
      const { px, py, rad, cluster: c, isActive } = item;

      // 柔和金色光环
      ctx.beginPath();
      ctx.arc(px, py, rad + (isActive ? 6 : 3.5), 0, Math.PI * 2);
      ctx.fillStyle = isActive ? 'rgba(248, 224, 158, 0.36)' : GOLD_PALETTE.pinHalo;
      ctx.fill();

      // 鎏金圆点主体
      ctx.beginPath();
      ctx.arc(px, py, rad, 0, Math.PI * 2);
      ctx.fillStyle = isActive ? GOLD_PALETTE.pinActive : GOLD_PALETTE.pinFill;
      ctx.fill();
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = GOLD_PALETTE.pinRim;
      ctx.stroke();

      ctx.fillStyle = GOLD_PALETTE.pinText;
      ctx.font = '700 10.5px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(c.photos.length), px, py + 0.5);

      ctx.font = '600 11.5px Inter, "PingFang SC", sans-serif';
      const tw = ctx.measureText(c.label).width + 14;
      const th = 20;
      const candidates = [
        [px, py - rad - 16],
        [px, py + rad + 16],
        [px + rad + tw / 2 + 8, py],
        [px - rad - tw / 2 - 8, py],
        [px + rad + tw / 2 + 6, py - rad - 12],
        [px - rad - tw / 2 - 6, py + rad + 12],
      ];
      let chosen: [number, number] | null = null;
      for (const [cx, cy] of candidates) {
        const bx = cx - tw / 2;
        const by = cy - th / 2;
        if (bx < 4 || bx + tw > w - 4 || by < 4 || by + th > h - 4) continue;
        const overlaps = placedLabels.some(
          (l) => !(bx + tw < l.x || bx > l.x + l.w || by + th < l.y || by > l.y + l.h),
        );
        if (!overlaps) {
          chosen = [cx, cy];
          placedLabels.push({ x: bx, y: by, w: tw, h: th });
          break;
        }
      }
      if (chosen || isActive) {
        const [lx, ly] = chosen || [px, py - rad - 16];
        ctx.fillStyle = GOLD_PALETTE.pillBg;
        ctx.beginPath();
        ctx.roundRect(lx - tw / 2, ly - th / 2, tw, th, 10);
        ctx.fill();
        ctx.strokeStyle = isActive ? '#f6dfaa' : GOLD_PALETTE.pillBorder;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = GOLD_PALETTE.text;
        ctx.fillText(c.label, lx, ly + 0.5);
      }
    }

    ctx.restore();
  }
}
