import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Locale } from "../../content/site";
import type { InkTextInspection } from "./PhysicalInkTextRenderer";
import {
  PARCHMENT_DEFAULTS,
  type ParchmentInspection,
  type ParchmentSurfaceEffects,
} from "./PhysicalParchmentRenderer";

/**
 * The live pipeline behind the page, captured when the octagram opens the
 * verso. Every buffer is the one the page itself draws with, not a copy made
 * for display, and every number below is read from the running renderers.
 */
export type VersoPipeline = {
  /** The page canvas as the visitor saw it, used when the GPU surface is unavailable. */
  screen: HTMLCanvasElement;
  photo: HTMLImageElement | null;
  albedo: HTMLCanvasElement;
  height: HTMLCanvasElement;
  absorption: HTMLCanvasElement;
  capillary: readonly HTMLCanvasElement[];
  grooves: HTMLCanvasElement;
  glyph: HTMLCanvasElement | null;
  ink: HTMLCanvasElement;
  scorchSoft: HTMLCanvasElement;
  scorchHaze: HTMLCanvasElement;
  /** Draws the real page again with these effects; null without the GPU surface. */
  renderSurface: ((effects: ParchmentSurfaceEffects) => HTMLCanvasElement | null) | null;
  inspectSurface: (() => ParchmentInspection) | null;
  setSurfaceTiming: ((enabled: boolean) => void) | null;
  inspectText: (() => InkTextInspection) | null;
  /**
   * The front page taken apart into the visual elements it is stacked from,
   * each drawn on its own by the page's own drawing code. They arrive a few
   * frames after the octagram opens the verso.
   */
  visualLayers: Promise<VisualLayerSet>;
};

/** The front page's visual elements, bottom to top, at CSS resolution. */
export type VisualLayerSet = {
  width: number;
  height: number;
  desk: HTMLCanvasElement;
  vellum: HTMLCanvasElement;
  /** Light and shadow from the paper's height alone; null without the GPU surface. */
  relief: HTMLCanvasElement | null;
  fibres: HTMLCanvasElement;
  /** Null when the text is drawn without the GPU, inside the ornaments. */
  lettering: HTMLCanvasElement | null;
  ornaments: HTMLCanvasElement;
  sigil: HTMLCanvasElement;
  readerInk: HTMLCanvasElement;
  light: HTMLCanvasElement;
  composite: HTMLCanvasElement;
  /**
   * Adds the circle invitation to the light layer. Finding its place reads
   * the folio back from the GPU, so the verso calls this once it has
   * settled; true when the layer changed.
   */
  finishLight: () => boolean;
  /** The completed octagram, in page fractions; the turn into the verso starts from it. */
  octagram: { x: number; y: number; radius: number } | null;
  /** Copies the page into the composite again, as it looks at the moment of the turn. */
  retakeComposite: () => void;
  /**
   * The page as the reader sees it at the turn, with whatever the octagram
   * is doing on it (its glow and the toasted skin) taken in; filled by
   * retakeComposite. The verso lets it fade into the composite as it turns.
   */
  litComposite: HTMLCanvasElement;
};

type Props = {
  locale: Locale;
  pipeline: VersoPipeline;
  /** The stage the panel opens on; the 3D layer that was chosen decides it. */
  initial?: NodeId;
  /** Opens the paper height as a three-dimensional cross-section. */
  onSection?: () => void;
};

export type NodeId = "photo" | "atlas" | "albedo" | "height" | "absorption" | "grooves" | "glyph" | "ink" | "surface";
export type Channel = "rgb" | "r" | "g" | "b" | "a";
export type SourceFile = "page" | "surface" | "text";
type CodeRef =
  | { file: SourceFile; symbol: string }
  | { file: SourceFile; from: string; to: string }
  | { file: "surface"; shader: "fragment" };
export type Bilingual = { ja: string; en: string };

type NodeDefinition = {
  id: NodeId;
  column: 0 | 1 | 2 | 3;
  name: Bilingual;
  technical: string;
  note: Bilingual;
  code: CodeRef;
  inputs: readonly NodeId[];
};

/**
 * How a buffer is shown. Ink and glyphs are dark on transparent, so they sit
 * on a light ground. Masks keep their values in a faint alpha, so their alpha
 * is stretched for display, and the view says by how much.
 */
type NodeImage = {
  /** The tab it sits under; images sharing a group are stepped through with a slider. */
  group: Bilingual;
  label: Bilingual;
  source: CanvasImageSource;
  width: number;
  height: number;
  display?: "light" | "stretch";
};

type SurfaceControls = {
  scorch: number;
  inkDepth: number;
  reliefStrength: number;
  displacement: number;
  azimuth: number;
  elevation: number;
};

type ControlSpec = {
  key: keyof SurfaceControls;
  name: Bilingual;
  uniform: string;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
};

export type Excerpt = { path: string; startLine: number; endLine: number; lines: string[] };

export const SOURCE_PATHS: Record<SourceFile, string> = {
  page: "src/components/CanvasGrimoireExperience.tsx",
  surface: "src/components/grimoire/PhysicalParchmentRenderer.ts",
  text: "src/components/grimoire/PhysicalInkTextRenderer.ts",
};
export const REPOSITORY = "https://github.com/Ischca/blog/blob/master/";

const NODES: readonly NodeDefinition[] = [
  {
    id: "photo",
    column: 0,
    name: { ja: "羊皮紙の写真", en: "Vellum photograph" },
    technical: "vellum-aged-v1.webp",
    note: {
      ja: "紙の色、高さ、吸い込み、溝は、すべてこの1枚の写真から作っている。",
      en: "Colour, height, absorption and grooves are all derived from this one photograph.",
    },
    code: { file: "page", symbol: "drawVellumTexture" },
    inputs: [],
  },
  {
    id: "atlas",
    column: 0,
    name: { ja: "文字の距離場", en: "Glyph distance atlas" },
    technical: "Troika SDF atlas",
    note: {
      ja: "Troika が文字ごとの距離場を GPU で作り、RGBA の各チャンネルに1文字ずつ詰めたもの。チャンネルを切り替えると、別の文字の組が見える。",
      en: "Troika generates a signed distance field for each glyph on the GPU and packs one glyph into each RGBA channel. Each channel shows a different set of glyphs.",
    },
    code: { file: "text", symbol: "layoutFor" },
    inputs: [],
  },
  {
    id: "albedo",
    column: 1,
    name: { ja: "紙の色", en: "Paper colour" },
    technical: "uAlbedo",
    note: {
      ja: "光を当てる前の紙の色。陰影はシェーダーが付ける。",
      en: "The paper's colour before any light. The shader adds the shading.",
    },
    code: { file: "page", symbol: "drawParchmentAlbedo" },
    inputs: ["photo"],
  },
  {
    id: "height",
    column: 1,
    name: { ja: "紙の高さ", en: "Paper height" },
    technical: "uHeight",
    note: {
      ja: "R が紙の高さ、A が紙の範囲。法線は保存せず、この高さから1ピクセルごとに計算する。",
      en: "R is the paper's height and A its extent. Normals are never stored; they are derived from these heights for every pixel.",
    },
    code: { file: "page", symbol: "vellumReliefMap" },
    inputs: ["photo"],
  },
  {
    id: "absorption",
    column: 1,
    name: { ja: "吸い込み", en: "Absorption" },
    technical: "absorption + capillary",
    note: {
      ja: "繊維が高い所ほどインクをはじく。文字も線もこのマスクで削る。ページ送りでは、毛細管のマスクで古いインクを段階的に吸わせる。",
      en: "Higher fibres resist ink, so text and strokes are cut by this mask. A page turn drinks the old ink through the capillary masks, one stage after another.",
    },
    code: { file: "page", from: "// High fibres resist ink.", to: "reliefContext.putImageData(pixels, 0, 0);" },
    inputs: ["photo"],
  },
  {
    id: "grooves",
    column: 1,
    name: { ja: "溝", en: "Grooves" },
    technical: "grooves",
    note: {
      ja: "繊維の低い所にたまって濃くなるインク。インクの上にだけ重ねる。",
      en: "Ink that pools darker in the low fibres, laid over the ink alone.",
    },
    code: { file: "page", from: "// The absorption map is fixed to the skin", to: "inkContext.drawImage(inkSurface.grooves, 0, 0);" },
    inputs: ["photo"],
  },
  {
    id: "glyph",
    column: 1,
    name: { ja: "文字", en: "Glyphs" },
    technical: "Troika → canvas",
    note: {
      ja: "距離場から描いた文字。run ごとの筆圧と吸い込みを掛けてから、インクへ合成する。",
      en: "Glyphs drawn from the distance fields, with per-run pressure and absorption, before they join the ink.",
    },
    code: { file: "text", symbol: "renderFrame" },
    inputs: ["atlas"],
  },
  {
    id: "ink",
    column: 2,
    name: { ja: "インク", en: "Ink" },
    technical: "uInk",
    note: {
      ja: "文字、手書きの線、点を1枚にまとめたインク。吸い込みで削り、溝で濃くしてから GPU へ送る。",
      en: "Text, strokes and dots on one layer, cut by absorption and darkened by grooves before it goes to the GPU.",
    },
    code: { file: "page", symbol: "drawInkStroke" },
    inputs: ["glyph", "absorption", "grooves"],
  },
  {
    id: "surface",
    column: 3,
    name: { ja: "最終合成", en: "Composite" },
    technical: "fragment shader",
    note: {
      ja: "紙の高さ、色、インクを1つのシェーダーで合成する。下の値を動かすと、実際のページがその場で描き直される。",
      en: "One shader combines height, colour and ink. Move the values below and the real page is drawn again on the spot.",
    },
    code: { file: "surface", shader: "fragment" },
    inputs: ["albedo", "height", "ink"],
  },
];

const COLUMNS: readonly Bilingual[] = [
  { ja: "素材", en: "Sources" },
  { ja: "紙と文字", en: "Paper and type" },
  { ja: "インク", en: "Ink" },
  { ja: "合成", en: "Composite" },
];

const DEFAULT_LIGHT = PARCHMENT_DEFAULTS.light;
const DEFAULT_CONTROLS: SurfaceControls = {
  scorch: 1,
  inkDepth: PARCHMENT_DEFAULTS.inkDepth,
  reliefStrength: PARCHMENT_DEFAULTS.reliefStrength,
  displacement: PARCHMENT_DEFAULTS.displacement,
  azimuth: Math.atan2(DEFAULT_LIGHT.y, DEFAULT_LIGHT.x) * 180 / Math.PI,
  elevation: Math.asin(DEFAULT_LIGHT.z / Math.hypot(DEFAULT_LIGHT.x, DEFAULT_LIGHT.y, DEFAULT_LIGHT.z)) * 180 / Math.PI,
};

const CONTROLS: readonly ControlSpec[] = [
  { key: "scorch", name: { ja: "焦げの進み", en: "Scorch" }, uniform: "uScorch", min: 0, max: 1, step: 0.005, format: (value) => value.toFixed(3) },
  { key: "inkDepth", name: { ja: "インクの深さ", en: "Ink depth" }, uniform: "uInkDepth", min: 0, max: 0.2, step: 0.001, format: (value) => value.toFixed(3) },
  { key: "reliefStrength", name: { ja: "起伏の強さ", en: "Relief" }, uniform: "uReliefStrength", min: 0, max: 9, step: 0.05, format: (value) => value.toFixed(2) },
  { key: "displacement", name: { ja: "面の変位", en: "Displacement" }, uniform: "uDisplacement", min: 0, max: 0.25, step: 0.001, format: (value) => value.toFixed(3) },
  { key: "azimuth", name: { ja: "光の方位", en: "Light azimuth" }, uniform: "uLight", min: 0, max: 360, step: 1, format: (value) => `${Math.round(value)}°` },
  { key: "elevation", name: { ja: "光の高さ", en: "Light elevation" }, uniform: "uLight", min: 5, max: 90, step: 1, format: (value) => `${Math.round(value)}°` },
];

const CHANNELS: readonly Channel[] = ["rgb", "r", "g", "b", "a"];

const COPY = {
  ja: {
    eyebrow: "描画の実況",
    title: "描画パイプライン",
    live: "実行中のページから読み出した値",
    gpu: "GPU",
    gpuTime: "GPU 時間",
    cpuTime: "CPU 時間",
    calls: "描画命令",
    triangles: "三角形",
    textures: "テクスチャ",
    programs: "シェーダー",
    memory: "バッファ合計",
    glyphs: "文字",
    size: "大きさ",
    bytes: "メモリー",
    kind: "種類",
    madeBy: "作っている処理",
    code: "ソース",
    shaderCode: "実行中のマテリアルから取り出したシェーダー",
    onGithub: "GitHub で開く",
    probe: "カーソル位置の値",
    controls: "値を動かす（実際のページを描き直す）",
    reset: "元に戻す",
    noGpu: "この環境では GPU で描いていないため、値は動かせない。",
    unavailable: "この環境では取得できない",
    loading: "ソースを読み込み中",
    missing: "対応するソースが見つからない",
    help: "画像はドラッグで移動、ホイールで拡大、ダブルクリックで元の大きさ",
    columns: "工程",
    section: "断面を3Dで見る",
  },
  en: {
    eyebrow: "Live rendering",
    title: "Render pipeline",
    live: "Values read from the running page",
    gpu: "GPU",
    gpuTime: "GPU time",
    cpuTime: "CPU time",
    calls: "Draw calls",
    triangles: "Triangles",
    textures: "Textures",
    programs: "Shaders",
    memory: "Buffers",
    glyphs: "Glyphs",
    size: "Size",
    bytes: "Memory",
    kind: "Kind",
    madeBy: "Made by",
    code: "Source",
    shaderCode: "Shader read from the running material",
    onGithub: "Open on GitHub",
    probe: "Value under the cursor",
    controls: "Move the values (redraws the real page)",
    reset: "Reset",
    noGpu: "This browser is not drawing with the GPU, so the values cannot be moved.",
    unavailable: "Not exposed by this browser",
    loading: "Loading source",
    missing: "The matching source was not found",
    help: "Drag to pan, scroll to zoom, double-click to fit",
    columns: "Stages",
    section: "View as a 3D cross-section",
  },
} as const;

function controlsToEffects(controls: SurfaceControls): ParchmentSurfaceEffects {
  const azimuth = controls.azimuth * Math.PI / 180;
  const elevation = controls.elevation * Math.PI / 180;
  return {
    scorch: controls.scorch,
    inkDepth: controls.inkDepth,
    reliefStrength: controls.reliefStrength,
    displacement: controls.displacement,
    light: {
      x: Math.cos(elevation) * Math.cos(azimuth),
      y: Math.cos(elevation) * Math.sin(azimuth),
      z: Math.sin(elevation),
    },
  };
}

let sourcesLoading: Promise<Record<SourceFile, string>> | null = null;

/** The repository's own source, bundled verbatim and loaded once, on demand. */
export function loadSources() {
  sourcesLoading ??= Promise.all([
    import("../CanvasGrimoireExperience.tsx?raw"),
    import("./PhysicalParchmentRenderer.ts?raw"),
    import("./PhysicalInkTextRenderer.ts?raw"),
  ]).then(([page, surface, text]) => ({ page: page.default, surface: surface.default, text: text.default }));
  return sourcesLoading;
}

export function dimensionsOf(source: CanvasImageSource) {
  if (source instanceof HTMLImageElement) return { width: source.naturalWidth, height: source.naturalHeight };
  if (source instanceof HTMLCanvasElement) return { width: source.width, height: source.height };
  return { width: 0, height: 0 };
}

export function formatBytes(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatCount(value: number, locale: Locale) {
  return value.toLocaleString(locale === "ja" ? "ja-JP" : "en-US");
}

/**
 * Cuts a function or a marked passage out of a source file. The repository
 * is formatted so that a block closes at the indentation it opened at; the
 * doc comment right above a function belongs to it.
 */
export function excerpt(source: string, path: string, reference: { symbol: string } | { from: string; to: string }): Excerpt | null {
  const lines = source.split("\n");
  let start = -1;
  let end = -1;
  if ("symbol" in reference) {
    const pattern = new RegExp(`^(\\s*)(?:export\\s+)?(?:(?:private|static|async|public)\\s+)*(?:function\\s+)?${reference.symbol}\\s*\\(`);
    start = lines.findIndex((line) => pattern.test(line));
    if (start < 0) return null;
    const indent = pattern.exec(lines[start])?.[1] ?? "";
    for (let index = start + 1; index < lines.length; index += 1) {
      if (lines[index] === `${indent}}` || lines[index].startsWith(`${indent}}`) && lines[index].trim() === "}") {
        end = index;
        break;
      }
    }
    if (end < 0) return null;
    if (lines[start - 1]?.trim().endsWith("*/")) {
      let comment = start - 1;
      while (comment > 0 && !lines[comment].trim().startsWith("/**")) comment -= 1;
      if (lines[comment].trim().startsWith("/**")) start = comment;
    }
  } else {
    start = lines.findIndex((line) => line.includes(reference.from));
    if (start < 0) return null;
    end = lines.findIndex((line, index) => index >= start && line.includes(reference.to));
    if (end < 0) return null;
  }
  const slice = lines.slice(start, end + 1);
  const shared = Math.min(...slice.filter((line) => line.trim()).map((line) => line.match(/^\s*/)?.[0].length ?? 0));
  return { path, startLine: start + 1, endLine: end + 1, lines: slice.map((line) => line.slice(shared)) };
}

export function checkerboard(context: CanvasRenderingContext2D, width: number, height: number, dark: string, light: string, cell = 8) {
  context.fillStyle = dark;
  context.fillRect(0, 0, width, height);
  context.fillStyle = light;
  for (let y = 0; y < height; y += cell) {
    for (let x = (y / cell) % 2 === 0 ? 0 : cell; x < width; x += cell * 2) context.fillRect(x, y, cell, cell);
  }
}

/** One colour channel as greyscale, made once per image and channel. */
export function isolate(source: CanvasImageSource, channel: Channel, cache: WeakMap<object, Map<Channel, HTMLCanvasElement>>) {
  if (channel === "rgb") return source;
  const key = source as object;
  const cached = cache.get(key)?.get(channel);
  if (cached) return cached;
  const { width, height } = dimensionsOf(source);
  if (width === 0 || height === 0) return source;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return source;
  context.drawImage(source, 0, 0);
  const image = context.getImageData(0, 0, width, height);
  const pixels = image.data;
  const offset = channel === "r" ? 0 : channel === "g" ? 1 : channel === "b" ? 2 : 3;
  for (let index = 0; index < pixels.length; index += 4) {
    // Colour channels are stored premultiplied by alpha; show them as stored.
    const value = pixels[index + offset];
    pixels[index] = value;
    pixels[index + 1] = value;
    pixels[index + 2] = value;
    pixels[index + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  const forSource = cache.get(key) ?? new Map<Channel, HTMLCanvasElement>();
  forSource.set(channel, canvas);
  cache.set(key, forSource);
  return canvas;
}

/** A mask's alpha as greyscale, stretched so its strongest value is white. */
export function stretchAlpha(source: CanvasImageSource, cache: WeakMap<object, { canvas: HTMLCanvasElement; factor: number }>) {
  const key = source as object;
  const cached = cache.get(key);
  if (cached) return cached;
  const { width, height } = dimensionsOf(source);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return { canvas, factor: 1 };
  context.drawImage(source, 0, 0);
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const pixels = image.data;
  let strongest = 1;
  for (let index = 3; index < pixels.length; index += 4) strongest = Math.max(strongest, pixels[index]);
  const factor = Math.min(64, 255 / strongest);
  for (let index = 0; index < pixels.length; index += 4) {
    const value = Math.min(255, Math.round(pixels[index + 3] * factor));
    pixels[index] = value;
    pixels[index + 1] = value;
    pixels[index + 2] = value;
    pixels[index + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  const result = { canvas, factor };
  cache.set(key, result);
  return result;
}

/** A readable copy of an image, for reading single pixels under the cursor. */
export function probeCopy(source: CanvasImageSource, cache: WeakMap<object, CanvasRenderingContext2D>) {
  const key = source as object;
  const cached = cache.get(key);
  if (cached) return cached;
  const { width, height } = dimensionsOf(source);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(source, 0, 0);
  cache.set(key, context);
  return context;
}

export function VersoPipelineView({ locale, pipeline, initial = "surface", onSection }: Props) {
  const copy = COPY[locale];
  const [selected, setSelected] = useState<NodeId>(initial);
  const [view, setView] = useState(0);
  const [channel, setChannel] = useState<Channel>(initial === "atlas" ? "r" : "rgb");
  const [controls, setControls] = useState<SurfaceControls>(DEFAULT_CONTROLS);
  const [touched, setTouched] = useState<string | null>(null);
  const [sources, setSources] = useState<Record<SourceFile, string> | null>(null);
  const [surfaceStats, setSurfaceStats] = useState<ParchmentInspection | null>(null);
  const [cpuTime, setCpuTime] = useState<number | null>(null);
  const [probe, setProbe] = useState<{ x: number; y: number; rgba: number[] } | null>(null);
  const [compositeVersion, setCompositeVersion] = useState(0);
  const graphRef = useRef<HTMLDivElement>(null);
  const edgesRef = useRef<SVGSVGElement>(null);
  const viewRef = useRef<HTMLCanvasElement>(null);
  const nodeRefs = useRef(new Map<NodeId, HTMLButtonElement>());
  const thumbRefs = useRef(new Map<NodeId, HTMLCanvasElement>());
  const compositeRef = useRef<HTMLCanvasElement | null>(null);
  const isolatedRef = useRef(new WeakMap<object, Map<Channel, HTMLCanvasElement>>());
  const stretchedRef = useRef(new WeakMap<object, { canvas: HTMLCanvasElement; factor: number }>());
  const probeRef = useRef(new WeakMap<object, CanvasRenderingContext2D>());
  const panRef = useRef({ zoom: 1, x: 0, y: 0 });
  const controlsRef = useRef(controls);
  const renderFrameRef = useRef<number | null>(null);
  const textStats = useMemo(() => pipeline.inspectText?.() ?? null, [pipeline]);

  // The code shown is the repository's own source, bundled verbatim and only
  // loaded once someone opens the verso.
  useEffect(() => {
    let cancelled = false;
    void loadSources().then((loaded) => {
      if (!cancelled) setSources(loaded);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    pipeline.setSurfaceTiming?.(true);
    return () => pipeline.setSurfaceTiming?.(false);
  }, [pipeline]);

  const renderComposite = useCallback(() => {
    renderFrameRef.current = null;
    const started = performance.now();
    const rendered = pipeline.renderSurface?.(controlsToEffects(controlsRef.current));
    if (!rendered) return;
    // The renderer does not keep its drawing buffer, so the frame is copied
    // in the same task it was drawn.
    const target = compositeRef.current ?? document.createElement("canvas");
    compositeRef.current = target;
    if (target.width !== rendered.width || target.height !== rendered.height) {
      target.width = rendered.width;
      target.height = rendered.height;
    }
    const context = target.getContext("2d");
    if (!context) return;
    context.clearRect(0, 0, target.width, target.height);
    context.drawImage(rendered, 0, 0);
    setCpuTime(performance.now() - started);
    isolatedRef.current.delete(target);
    probeRef.current.delete(target);
    setCompositeVersion((version) => version + 1);
    // GPU timer results arrive a frame or two later.
    window.setTimeout(() => setSurfaceStats(pipeline.inspectSurface?.() ?? null), 90);
  }, [pipeline]);

  const scheduleComposite = useCallback(() => {
    if (renderFrameRef.current !== null) return;
    renderFrameRef.current = requestAnimationFrame(renderComposite);
  }, [renderComposite]);

  useEffect(() => {
    renderComposite();
    return () => {
      if (renderFrameRef.current !== null) cancelAnimationFrame(renderFrameRef.current);
    };
  }, [renderComposite]);

  const imagesFor = useCallback((id: NodeId): NodeImage[] => {
    const image = (
      source: CanvasImageSource | null | undefined,
      label: Bilingual,
      display?: NodeImage["display"],
      group: Bilingual = label,
    ): NodeImage[] => {
      if (!source) return [];
      const { width, height } = dimensionsOf(source);
      return width > 0 && height > 0 ? [{ group, label, source, width, height, display }] : [];
    };
    switch (id) {
      case "photo": return image(pipeline.photo, { ja: "写真", en: "Photograph" });
      // The smaller atlas holds the body text, so it has far more glyphs to show.
      case "atlas": return [...(textStats?.atlases ?? [])]
        .sort((left, right) => left.glyphSize - right.glyphSize)
        .flatMap((atlas) => image(atlas.canvas, { ja: `${atlas.glyphSize}px`, en: `${atlas.glyphSize}px` }));
      case "albedo": return image(pipeline.albedo, { ja: "紙の色", en: "Colour" });
      case "height": return image(pipeline.height, { ja: "高さ", en: "Height" });
      case "absorption": return [
        ...image(pipeline.absorption, { ja: "紙", en: "Paper" }, "stretch"),
        ...pipeline.capillary.flatMap((mask, index) => image(
          mask,
          { ja: `段階 ${index + 1} / ${pipeline.capillary.length}`, en: `Stage ${index + 1} of ${pipeline.capillary.length}` },
          "stretch",
          { ja: "毛細管", en: "Capillaries" },
        )),
      ];
      case "grooves": return image(pipeline.grooves, { ja: "溝", en: "Grooves" }, "stretch");
      case "glyph": return image(pipeline.glyph, { ja: "文字", en: "Glyphs" }, "light");
      case "ink": return image(pipeline.ink, { ja: "インク", en: "Ink" }, "light");
      case "surface": return [
        ...image(compositeRef.current ?? pipeline.screen, { ja: "合成", en: "Composite" }),
        ...image(pipeline.scorchSoft, { ja: "細かい写し", en: "Soft copy" }, "light", { ja: "焦げの写し", en: "Scorch copies" }),
        ...image(pipeline.scorchHaze, { ja: "粗い写し", en: "Haze copy" }, "light", { ja: "焦げの写し", en: "Scorch copies" }),
      ];
    }
    // compositeVersion re-derives the composite's image after each render.
  }, [compositeVersion, pipeline, textStats]); // eslint-disable-line react-hooks/exhaustive-deps

  const shownFor = useCallback((image: NodeImage, viewChannel: Channel) => {
    if (viewChannel === "rgb" && image.display === "stretch") {
      const stretched = stretchAlpha(image.source, stretchedRef.current);
      return { source: stretched.canvas as CanvasImageSource, light: false, factor: stretched.factor };
    }
    return {
      source: isolate(image.source, viewChannel, isolatedRef.current),
      light: viewChannel === "rgb" && image.display === "light",
      factor: 1,
    };
  }, []);

  const images = useMemo(() => imagesFor(selected), [imagesFor, selected]);
  const current = images[Math.min(view, Math.max(0, images.length - 1))] ?? null;
  const groups = useMemo(() => images.reduce<{ name: Bilingual; first: number; count: number }[]>((list, image, index) => {
    const last = list[list.length - 1];
    if (last && last.name.en === image.group.en) last.count += 1;
    else list.push({ name: image.group, first: index, count: 1 });
    return list;
  }, []), [images]);
  const activeGroup = groups.find((group) => current?.group.en === group.name.en) ?? null;
  const definition = NODES.find((node) => node.id === selected) ?? NODES[NODES.length - 1];
  const memoryOf = (id: NodeId) => imagesFor(id).reduce((sum, image) => sum + image.width * image.height * 4, 0);
  const totalMemory = NODES.reduce((sum, node) => sum + memoryOf(node.id), 0);

  // Thumbnails: the real buffers, scaled down once they exist.
  useEffect(() => {
    const styles = getComputedStyle(graphRef.current ?? document.body);
    const dark = styles.getPropertyValue("--vp-check-dark").trim() || "#1b1c1f";
    const light = styles.getPropertyValue("--vp-check-light").trim() || "#232428";
    const paperDark = styles.getPropertyValue("--vp-paper-dark").trim() || "#c8c3b9";
    const paperLight = styles.getPropertyValue("--vp-paper-light").trim() || "#d5d0c6";
    NODES.forEach((node) => {
      const canvas = thumbRefs.current.get(node.id);
      const primary = imagesFor(node.id)[0];
      const context = canvas?.getContext("2d");
      if (!canvas || !context) return;
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
      const shown = primary ? shownFor(primary, node.id === "atlas" ? "r" : "rgb") : null;
      checkerboard(context, canvas.width, canvas.height, shown?.light ? paperDark : dark, shown?.light ? paperLight : light, Math.round(6 * dpr));
      if (!primary || !shown) return;
      const fit = Math.min(canvas.width / primary.width, canvas.height / primary.height);
      const width = primary.width * fit;
      const height = primary.height * fit;
      context.imageSmoothingQuality = "high";
      context.drawImage(shown.source, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
    });
  }, [imagesFor, shownFor]);

  // Edges follow the cards wherever the layout puts them.
  useLayoutEffect(() => {
    const graph = graphRef.current;
    const svg = edgesRef.current;
    if (!graph || !svg) return;
    const draw = () => {
      const origin = graph.getBoundingClientRect();
      svg.setAttribute("viewBox", `0 0 ${origin.width} ${origin.height}`);
      const paths = NODES.flatMap((node) => node.inputs.map((input) => {
        const from = nodeRefs.current.get(input)?.getBoundingClientRect();
        const to = nodeRefs.current.get(node.id)?.getBoundingClientRect();
        if (!from || !to) return "";
        const startX = from.right - origin.left;
        const startY = from.top + from.height / 2 - origin.top;
        const endX = to.left - origin.left;
        const endY = to.top + to.height / 2 - origin.top;
        const bend = Math.max(18, (endX - startX) * 0.5);
        const active = node.id === selected || input === selected;
        return `<path data-active="${active}" d="M${startX.toFixed(1)} ${startY.toFixed(1)} C${(startX + bend).toFixed(1)} ${startY.toFixed(1)} ${(endX - bend).toFixed(1)} ${endY.toFixed(1)} ${endX.toFixed(1)} ${endY.toFixed(1)}" />`;
      }));
      svg.innerHTML = paths.join("");
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(graph);
    return () => observer.disconnect();
  }, [selected]);

  // The inspection view: pan, zoom and channel isolation over the real buffer.
  const drawView = useCallback(() => {
    const canvas = viewRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const styles = getComputedStyle(canvas);
    const shownImage = current ? shownFor(current, channel) : null;
    checkerboard(
      context,
      width,
      height,
      styles.getPropertyValue(shownImage?.light ? "--vp-paper-dark" : "--vp-check-dark").trim() || "#1b1c1f",
      styles.getPropertyValue(shownImage?.light ? "--vp-paper-light" : "--vp-check-light").trim() || "#232428",
      Math.round(10 * dpr),
    );
    if (!current || !shownImage) return;
    const shown = shownImage.source;
    const fit = Math.min(width / current.width, height / current.height) * 0.94;
    const scale = fit * panRef.current.zoom;
    const drawWidth = current.width * scale;
    const drawHeight = current.height * scale;
    context.imageSmoothingEnabled = scale < 2;
    context.imageSmoothingQuality = "high";
    context.drawImage(
      shown,
      (width - drawWidth) / 2 + panRef.current.x * dpr,
      (height - drawHeight) / 2 + panRef.current.y * dpr,
      drawWidth,
      drawHeight,
    );
  }, [channel, current, shownFor]);

  useEffect(() => {
    drawView();
    const canvas = viewRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(drawView);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [drawView]);

  useEffect(() => {
    panRef.current = { zoom: 1, x: 0, y: 0 };
    setProbe(null);
  }, [selected, view]);

  useEffect(() => {
    const canvas = viewRef.current;
    if (!canvas) return;
    let dragging: { x: number; y: number } | null = null;
    const sourcePoint = (event: PointerEvent) => {
      if (!current) return null;
      const rect = canvas.getBoundingClientRect();
      const fit = Math.min(rect.width / current.width, rect.height / current.height) * 0.94;
      const scale = fit * panRef.current.zoom;
      const left = (rect.width - current.width * scale) / 2 + panRef.current.x;
      const top = (rect.height - current.height * scale) / 2 + panRef.current.y;
      const x = Math.floor((event.clientX - rect.left - left) / scale);
      const y = Math.floor((event.clientY - rect.top - top) / scale);
      return x >= 0 && y >= 0 && x < current.width && y < current.height ? { x, y } : null;
    };
    const onDown = (event: PointerEvent) => {
      dragging = { x: event.clientX, y: event.clientY };
      canvas.setPointerCapture(event.pointerId);
    };
    const onMove = (event: PointerEvent) => {
      if (dragging) {
        panRef.current.x += event.clientX - dragging.x;
        panRef.current.y += event.clientY - dragging.y;
        dragging = { x: event.clientX, y: event.clientY };
        drawView();
        return;
      }
      const point = sourcePoint(event);
      if (!point || !current) {
        setProbe(null);
        return;
      }
      const readable = probeCopy(current.source, probeRef.current);
      const rgba = readable ? Array.from(readable.getImageData(point.x, point.y, 1, 1).data) : [];
      setProbe({ ...point, rgba });
    };
    const onUp = (event: PointerEvent) => {
      dragging = null;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const factor = Math.exp(-event.deltaY * 0.0015);
      const zoom = Math.min(24, Math.max(1, panRef.current.zoom * factor));
      const applied = zoom / panRef.current.zoom;
      // Zoom about the cursor, so the pixel under it stays put.
      const cursorX = event.clientX - rect.left - rect.width / 2;
      const cursorY = event.clientY - rect.top - rect.height / 2;
      panRef.current.x = cursorX - (cursorX - panRef.current.x) * applied;
      panRef.current.y = cursorY - (cursorY - panRef.current.y) * applied;
      panRef.current.zoom = zoom;
      if (zoom === 1) {
        panRef.current.x = 0;
        panRef.current.y = 0;
      }
      drawView();
    };
    const onDoubleClick = () => {
      panRef.current = { zoom: 1, x: 0, y: 0 };
      drawView();
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("dblclick", onDoubleClick);
    return () => {
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("dblclick", onDoubleClick);
    };
  }, [current, drawView]);

  const updateControl = (spec: ControlSpec, value: number) => {
    const next = { ...controlsRef.current, [spec.key]: value };
    controlsRef.current = next;
    setControls(next);
    setTouched(spec.uniform);
    scheduleComposite();
  };
  const resetControls = () => {
    controlsRef.current = DEFAULT_CONTROLS;
    setControls(DEFAULT_CONTROLS);
    setTouched(null);
    scheduleComposite();
  };

  const code: Excerpt | null = useMemo(() => {
    const reference = definition.code;
    if ("shader" in reference) {
      const shader = surfaceStats?.shader.fragment ?? pipeline.inspectSurface?.().shader.fragment;
      if (!shader) return null;
      const lines = shader.replace(/^\n/, "").split("\n");
      const shared = Math.min(...lines.filter((line) => line.trim()).map((line) => line.match(/^\s*/)?.[0].length ?? 0));
      return { path: SOURCE_PATHS.surface, startLine: 0, endLine: 0, lines: lines.map((line) => line.slice(shared)) };
    }
    if (!sources) return null;
    return excerpt(sources[reference.file], SOURCE_PATHS[reference.file], reference);
  }, [definition, pipeline, sources, surfaceStats]);

  const channelValues = probe?.rgba ?? [];
  const isShader = "shader" in definition.code;
  const lineLabel = code && !isShader ? `${code.path}:${code.startLine}–${code.endLine}` : code ? `${code.path} · FRAGMENT_SHADER` : "";

  return (
    <section className="verso-pipeline" aria-label={copy.title} lang={locale}>
      <header className="vp-header">
        <div>
          <p className="vp-eyebrow">{copy.eyebrow}</p>
          <h2 className="vp-title">{copy.title}</h2>
        </div>
        <dl className="vp-stats" aria-label={copy.live}>
          <div><dt>{copy.gpuTime}</dt><dd>{surfaceStats?.gpuTimeMs != null ? `${surfaceStats.gpuTimeMs.toFixed(2)} ms` : "—"}</dd></div>
          <div><dt>{copy.cpuTime}</dt><dd>{cpuTime != null ? `${cpuTime.toFixed(1)} ms` : "—"}</dd></div>
          <div><dt>{copy.calls}</dt><dd>{surfaceStats ? formatCount(surfaceStats.renderer.calls, locale) : "—"}</dd></div>
          <div><dt>{copy.triangles}</dt><dd>{surfaceStats ? formatCount(surfaceStats.renderer.triangles, locale) : "—"}</dd></div>
          <div><dt>{copy.glyphs}</dt><dd>{textStats ? formatCount(textStats.glyphs, locale) : "—"}</dd></div>
          <div><dt>{copy.memory}</dt><dd>{formatBytes(totalMemory)}</dd></div>
          <div className="vp-stat-gpu"><dt>{copy.gpu}</dt><dd title={surfaceStats?.gpu ?? undefined}>{surfaceStats?.gpu ?? copy.unavailable}</dd></div>
        </dl>
      </header>

      <div className="vp-graph" ref={graphRef} role="group" aria-label={copy.columns}>
        <svg className="vp-edges" ref={edgesRef} aria-hidden="true" />
        {COLUMNS.map((column, columnIndex) => (
          <div className="vp-column" key={column.en}>
            <p className="vp-column-name">{column[locale]}</p>
            {NODES.filter((node) => node.column === columnIndex).map((node) => {
              const primary = imagesFor(node.id)[0];
              return (
                <button
                  key={node.id}
                  type="button"
                  className="vp-node"
                  aria-pressed={node.id === selected}
                  ref={(element) => {
                    if (element) nodeRefs.current.set(node.id, element);
                    else nodeRefs.current.delete(node.id);
                  }}
                  onClick={() => {
                    setSelected(node.id);
                    setView(0);
                    setChannel(node.id === "atlas" ? "r" : "rgb");
                  }}
                >
                  <canvas
                    aria-hidden="true"
                    ref={(element) => {
                      if (element) thumbRefs.current.set(node.id, element);
                      else thumbRefs.current.delete(node.id);
                    }}
                  />
                  <span className="vp-node-name">{node.name[locale]}</span>
                  <span className="vp-node-meta">
                    {primary ? `${primary.width}×${primary.height}` : "—"} · {node.technical}
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </div>

      <article className="vp-inspector" aria-live="polite">
        <div className="vp-inspector-head">
          <h3>{definition.name[locale]} <code>{definition.technical}</code></h3>
          <p>{definition.note[locale]}</p>
        </div>

        <div className="vp-view">
          <canvas ref={viewRef} aria-label={`${definition.name[locale]}. ${copy.help}`} tabIndex={0} />
          <div className="vp-view-bar">
            {groups.length > 1 && (
              <div className="vp-tabs" role="tablist">
                {groups.map((group) => (
                  <button
                    key={group.name.en}
                    type="button"
                    role="tab"
                    aria-selected={current?.group.en === group.name.en}
                    onClick={() => setView(group.first)}
                  >
                    {group.name[locale]}
                  </button>
                ))}
              </div>
            )}
            {activeGroup && activeGroup.count > 1 && (
              <label className="vp-step">
                <input
                  type="range"
                  min={activeGroup.first}
                  max={activeGroup.first + activeGroup.count - 1}
                  step={1}
                  value={view}
                  onChange={(event) => setView(Number(event.currentTarget.value))}
                />
                <span>{current?.label[locale]}</span>
              </label>
            )}
            <div className="vp-channels" role="group" aria-label="Channel">
              {CHANNELS.map((option) => (
                <button key={option} type="button" aria-pressed={channel === option} onClick={() => setChannel(option)}>
                  {option.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
          {current?.display === "stretch" && channel === "rgb" && (
            <p className="vp-stretch">
              {locale === "ja"
                ? `表示用に透明度を ${stretchedRef.current.get(current.source as object)?.factor.toFixed(1) ?? "—"} 倍に強調（保存されている値ではない）`
                : `Alpha stretched ×${stretchedRef.current.get(current.source as object)?.factor.toFixed(1) ?? "—"} for display; the stored values are unchanged`}
            </p>
          )}
          <p className="vp-probe">
            {probe
              ? `${copy.probe}  x ${probe.x}  y ${probe.y}  ·  R ${channelValues[0] ?? "—"}  G ${channelValues[1] ?? "—"}  B ${channelValues[2] ?? "—"}  A ${channelValues[3] ?? "—"}`
              : copy.help}
          </p>
        </div>

        <dl className="vp-facts">
          <div><dt>{copy.size}</dt><dd>{current ? `${current.width} × ${current.height} px` : "—"}</dd></div>
          <div><dt>{copy.bytes}</dt><dd>{current ? `${formatBytes(current.width * current.height * 4)} (RGBA8)` : "—"}</dd></div>
          <div><dt>{copy.kind}</dt><dd>{current?.source instanceof HTMLImageElement ? "Image" : selected === "surface" && view === 0 ? "WebGL" : "Canvas 2D"}</dd></div>
          <div><dt>{copy.madeBy}</dt><dd>{"symbol" in definition.code ? `${definition.code.symbol}()` : isShader ? "FRAGMENT_SHADER" : definition.technical}</dd></div>
        </dl>

        {selected === "height" && onSection && (
          <button type="button" className="vp-section" onClick={onSection}>{copy.section}</button>
        )}

        {selected === "surface" && (
          <fieldset className="vp-controls" disabled={!pipeline.renderSurface}>
            <legend>{pipeline.renderSurface ? copy.controls : copy.noGpu}</legend>
            {CONTROLS.map((spec) => (
              <label key={spec.key}>
                <span>{spec.name[locale]} <code>{spec.uniform}</code></span>
                <input
                  type="range"
                  min={spec.min}
                  max={spec.max}
                  step={spec.step}
                  value={controls[spec.key]}
                  onChange={(event) => updateControl(spec, Number(event.currentTarget.value))}
                />
                <output>{spec.format(controls[spec.key])}</output>
              </label>
            ))}
            <button type="button" className="vp-reset" onClick={resetControls}>{copy.reset}</button>
          </fieldset>
        )}

        <div className="vp-code">
          <p className="vp-code-head">
            <span>{isShader ? copy.shaderCode : copy.code}</span>
            <span className="vp-code-path">{lineLabel}</span>
            {code && !isShader && (
              <a href={`${REPOSITORY}${code.path}#L${code.startLine}-L${code.endLine}`} target="_blank" rel="noopener noreferrer">
                {copy.onGithub}
              </a>
            )}
          </p>
          <pre>
            {code
              ? code.lines.map((line, index) => (
                  <span
                    key={`${index}-${line}`}
                    className="vp-code-line"
                    data-touched={touched !== null && line.includes(touched) ? "true" : undefined}
                  >
                    <b>{isShader ? index + 1 : code.startLine + index}</b>{line || " "}
                  </span>
                ))
              : sources || isShader ? copy.missing : copy.loading}
          </pre>
        </div>
      </article>

      <style>{STYLES}</style>
    </section>
  );
}

const STYLES = `
  /*
   * A panel inside the 3D verso, in the verso's own colours: the cyan of its
   * structure lines and the amber of its live data.
   */
  .verso-pipeline {
    --vp-bg: rgba(2, 9, 13, .9);
    --vp-panel: rgba(7, 24, 32, .78);
    --vp-raised: rgba(12, 36, 47, .9);
    --vp-line: rgba(118, 232, 255, .16);
    --vp-text: #d8f8ff;
    --vp-muted: rgba(190, 236, 248, .56);
    --vp-accent: #f0b468;
    --vp-edge: rgba(118, 232, 255, .34);
    --vp-touched: rgba(240, 180, 104, .16);
    --vp-check-dark: #061219;
    --vp-check-light: #0a1a22;
    --vp-paper-dark: #c9c5bd;
    --vp-paper-light: #d6d2ca;
    --vp-sans: -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Noto Sans JP", "Segoe UI", sans-serif;
    --vp-mono: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
    position: absolute;
    inset: 0;
    display: grid;
    grid-template-columns: minmax(0, 1.08fr) minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
    gap: 14px clamp(18px, 2.4vw, 36px);
    padding: clamp(14px, 1.8vw, 24px);
    overflow: hidden;
    border: 1px solid var(--vp-line);
    background: var(--vp-bg);
    color: var(--vp-text);
    font-family: var(--vp-sans);
    backdrop-filter: blur(6px);
  }
  .vp-header {
    grid-column: 1 / -1;
    display: flex;
    align-items: end;
    justify-content: space-between;
    gap: 24px;
    padding-bottom: 14px;
    border-bottom: 1px solid var(--vp-line);
  }
  .vp-eyebrow {
    margin: 0 0 4px;
    color: var(--vp-muted);
    font-size: .74rem;
    letter-spacing: .08em;
  }
  .vp-title {
    margin: 0;
    font-size: clamp(1.15rem, 1.7vw, 1.5rem);
    font-weight: 600;
    letter-spacing: .02em;
  }
  .vp-stats {
    display: flex;
    flex-wrap: wrap;
    justify-content: end;
    gap: 6px 22px;
    margin: 0;
    max-width: 62%;
  }
  .vp-stats div { display: grid; gap: 2px; min-width: 0; }
  .vp-stats dt { color: var(--vp-muted); font-size: .66rem; letter-spacing: .06em; }
  .vp-stats dd {
    margin: 0;
    font: 500 .82rem/1.2 var(--vp-mono);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .vp-stat-gpu dd {
    max-width: 22ch;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .vp-graph {
    position: relative;
    display: grid;
    grid-template-columns: .9fr 1fr .9fr 1fr;
    gap: 0 clamp(22px, 3vw, 48px);
    align-items: center;
    min-height: 0;
  }
  .vp-edges {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: visible;
    pointer-events: none;
  }
  .vp-edges path {
    fill: none;
    stroke: var(--vp-edge);
    stroke-width: 1.1;
    transition: stroke 200ms ease;
  }
  .vp-edges path[data-active="true"] {
    stroke: var(--vp-accent);
    stroke-width: 1.6;
  }
  .vp-column {
    position: relative;
    z-index: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: clamp(6px, 1vh, 10px);
    min-height: 0;
  }
  .vp-column-name {
    margin: 0 0 2px;
    color: var(--vp-muted);
    font-size: .66rem;
    letter-spacing: .1em;
  }
  .vp-node {
    display: grid;
    gap: 3px;
    padding: 6px;
    border: 1px solid var(--vp-line);
    border-radius: 6px;
    background: var(--vp-panel);
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: border-color 160ms ease, background 160ms ease;
  }
  .vp-node:hover { background: var(--vp-raised); }
  .vp-node:focus-visible { outline: 2px solid var(--vp-accent); outline-offset: 2px; }
  .vp-node[aria-pressed="true"] {
    border-color: var(--vp-accent);
    box-shadow: inset 0 0 0 1px var(--vp-accent);
  }
  .vp-node canvas {
    display: block;
    width: 100%;
    height: clamp(36px, 6vh, 64px);
    margin-bottom: 2px;
    border-radius: 3px;
  }
  .vp-node-name { font-size: .74rem; font-weight: 600; line-height: 1.25; }
  .vp-node-meta {
    overflow: hidden;
    color: var(--vp-muted);
    font: .62rem/1.3 var(--vp-mono);
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .vp-inspector {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-height: 0;
    overflow-y: auto;
    padding-right: 4px;
    scrollbar-width: thin;
  }
  .vp-inspector-head h3 {
    margin: 0 0 4px;
    font-size: 1.02rem;
    font-weight: 600;
  }
  .vp-inspector-head h3 code,
  .vp-controls code {
    margin-left: 6px;
    color: var(--vp-accent);
    font: .72rem var(--vp-mono);
  }
  .vp-inspector-head p {
    margin: 0;
    color: var(--vp-muted);
    font-size: .8rem;
    line-height: 1.6;
  }
  .vp-view {
    display: grid;
    gap: 6px;
  }
  .vp-view canvas {
    display: block;
    width: 100%;
    height: clamp(180px, 31vh, 340px);
    border: 1px solid var(--vp-line);
    border-radius: 6px;
    cursor: crosshair;
    touch-action: none;
  }
  .vp-view-bar {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 6px;
  }
  .vp-tabs, .vp-channels { display: flex; flex-wrap: wrap; gap: 4px; }
  .vp-step {
    display: flex;
    flex: 1 1 180px;
    align-items: center;
    gap: 8px;
    color: var(--vp-muted);
    font: .66rem var(--vp-mono);
  }
  .vp-step input { flex: 1; accent-color: var(--vp-accent); }
  .vp-tabs button, .vp-channels button, .vp-reset {
    padding: 4px 9px;
    border: 1px solid var(--vp-line);
    border-radius: 4px;
    background: var(--vp-panel);
    color: var(--vp-muted);
    font: .68rem var(--vp-mono);
    cursor: pointer;
  }
  .vp-tabs button[aria-selected="true"],
  .vp-channels button[aria-pressed="true"] {
    border-color: var(--vp-accent);
    color: var(--vp-text);
  }
  .vp-stretch {
    margin: 0;
    color: var(--vp-accent);
    font: .66rem var(--vp-mono);
  }
  .vp-probe {
    min-height: 1.2em;
    margin: 0;
    color: var(--vp-muted);
    font: .68rem var(--vp-mono);
    font-variant-numeric: tabular-nums;
    white-space: pre;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .vp-facts {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 8px;
    margin: 0;
  }
  .vp-facts div {
    padding: 7px 9px;
    border: 1px solid var(--vp-line);
    border-radius: 5px;
    background: var(--vp-panel);
    min-width: 0;
  }
  .vp-facts dt { color: var(--vp-muted); font-size: .62rem; letter-spacing: .06em; }
  .vp-facts dd {
    margin: 3px 0 0;
    overflow: hidden;
    font: .74rem var(--vp-mono);
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .vp-controls {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px 18px;
    margin: 0;
    padding: 10px 12px 12px;
    border: 1px solid var(--vp-line);
    border-radius: 6px;
  }
  .vp-controls legend {
    padding: 0 6px;
    color: var(--vp-muted);
    font-size: .68rem;
    letter-spacing: .04em;
  }
  .vp-controls label {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 2px 10px;
    font-size: .74rem;
  }
  .vp-controls label span { grid-column: 1 / -1; }
  .vp-controls input { width: 100%; accent-color: var(--vp-accent); }
  .vp-controls output {
    min-width: 4.5ch;
    font: .72rem var(--vp-mono);
    font-variant-numeric: tabular-nums;
    text-align: right;
  }
  .vp-reset { justify-self: start; }
  .vp-section {
    justify-self: start;
    padding: 6px 14px;
    border: 1px solid var(--vp-accent);
    border-radius: 999px;
    background: transparent;
    color: var(--vp-text);
    font: .74rem var(--vp-mono);
    letter-spacing: .04em;
    cursor: pointer;
  }
  .vp-section:focus-visible { outline: 2px solid var(--vp-accent); outline-offset: 2px; }
  .vp-code {
    display: grid;
    min-height: 0;
    border: 1px solid var(--vp-line);
    border-radius: 6px;
    background: var(--vp-panel);
  }
  .vp-code-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 12px;
    margin: 0;
    padding: 8px 12px;
    border-bottom: 1px solid var(--vp-line);
    color: var(--vp-muted);
    font-size: .68rem;
  }
  .vp-code-path { font-family: var(--vp-mono); }
  .vp-code-head a { margin-left: auto; color: var(--vp-accent); }
  .vp-code pre {
    max-height: 30vh;
    margin: 0;
    overflow: auto;
    padding: 8px 0;
    font: .68rem/1.55 var(--vp-mono);
    scrollbar-width: thin;
  }
  .vp-code-line { display: block; padding: 0 12px 0 0; white-space: pre; }
  .vp-code-line b {
    display: inline-block;
    width: 5.2ch;
    margin-right: 12px;
    color: var(--vp-muted);
    font-weight: 400;
    text-align: right;
    opacity: .6;
    user-select: none;
  }
  .vp-code-line[data-touched="true"] { background: var(--vp-touched); }
  @media (max-width: 899px) {
    .verso-pipeline {
      display: flex;
      flex-direction: column;
      gap: 12px;
      overflow-y: auto;
    }
    /* The column scrolls instead; nothing may shrink to fit the screen. */
    .verso-pipeline > * { flex: none; min-height: auto; }
    .vp-header { flex-direction: column; align-items: start; }
    .vp-stats { justify-content: start; max-width: none; }
    .vp-graph {
      display: flex;
      gap: 10px;
      overflow-x: auto;
      padding-bottom: 6px;
    }
    .vp-edges { display: none; }
    .vp-column { flex-direction: row; gap: 8px; }
    .vp-column-name { display: none; }
    .vp-node { width: 132px; flex: none; }
    .vp-node canvas { height: 70px; }
    .vp-inspector { overflow: visible; }
    .vp-facts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .vp-controls { grid-template-columns: 1fr; }
  }
`;
