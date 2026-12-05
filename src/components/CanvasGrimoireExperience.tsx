import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { SOCIAL_LINKS, type Locale, type ProductEmblem, type SiteContent } from "../content/site";
import {
  PhysicalInkTextRenderer,
  type PhysicalInkTextRun,
} from "./grimoire/PhysicalInkTextRenderer";
import { PhysicalParchmentRenderer } from "./grimoire/PhysicalParchmentRenderer";
import {
  clearScorchHintMark,
  drawCircleMark,
  renderScorchHintMark,
  scrollArrowMark,
  type ScorchHintBox,
  type ScorchHintFrame,
  type ScorchHintMark,
} from "./grimoire/scorchHints";
import { VersoExplodedView, prepareVersoRenderer, VERSO_TIMINGS, type VersoPhase } from "./grimoire/VersoExplodedView";
import type { VersoPipeline, VisualLayerSet } from "./grimoire/VersoPipelineView";

type ViewId = "home" | "work" | "career" | "products" | "contact";
/**
 * Ink that pooled where the nib touched down. A click is a nib that lifts
 * without moving, so it leaves its whole drop; a stroke grows out of whatever
 * pooled before the nib began to move.
 */
type InkPool = {
  /** Radius in CSS pixels at this moment. */
  radius: number;
  seed: number;
  /** When the nib touched the vellum. */
  born: number;
  /** When the nib moved off or lifted; the pool stops filling then. */
  settledAt: number | null;
  /** True when the nib lifted without moving. */
  dropped: boolean;
};
type InkPoint = { x: number; y: number; width: number; time: number; pool?: InkPool };
type CanvasSize = { width: number; height: number; dpr: number };
type Cast = { x: number; y: number; name: string; serial: number };
type PalimpsestState = { from: number; to: number; progress: number };
type Octagram = { x: number; y: number; radius: number; rotation: number; serial: number };
type RitualState = {
  stage: "idle" | "summoned" | "unsealed";
  sigil: Octagram | null;
  mechanismPhase: number;
  guideOpacity: number;
};
type VisualState = {
  /** The opening scorch: 0 is the blank page, 1 the settled ink. */
  scorch: number;
  active: number;
  chapterPhase: number;
  palimpsest: PalimpsestState;
  magicPhase: number;
  awakened: boolean;
  points: InkPoint[];
  ritualStrokes: InkPoint[][];
  /** The reader's earlier strokes and drops on this folio. */
  marks: InkPoint[][];
  /** Marks the vellum is drinking, and how far it has drunk them (0 to 1). */
  draining: { marks: InkPoint[][]; strength: number };
  cast: Cast;
  ritual: RitualState;
};
type ActionSpot = {
  label: string;
  href: string;
  x: number;
  y: number;
  width: number;
  height: number;
};
/** A row of visible text links written under one product entry. */
type ProductLinkRow = {
  product: string;
  links: { label: string; href: string }[];
  x: number;
  y: number;
  angle: number;
};

// Products come straight after the title page: the folio should show what was
// made before it describes how the work is done.
const VIEW_IDS: ViewId[] = ["home", "products", "work", "career", "contact"];
const ROMAN = ["I", "II", "III", "IV", "V"];

function chapterNumber(view: ViewId) {
  return String(VIEW_IDS.indexOf(view) + 1).padStart(2, "0");
}
const INK = "#2d1c13";
const INK_SOFT = "rgba(53, 31, 20, .72)";
const AWAKENED_INK = "#5b2d24";
const PUBLIC_BASE = import.meta.env.BASE_URL.endsWith("/")
  ? import.meta.env.BASE_URL
  : `${import.meta.env.BASE_URL}/`;
const assetUrl = (path: string) => `${PUBLIC_BASE}${path.replace(/^\/+/, "")}`;

// Interface copy for the grimoire itself. Portfolio facts and section copy live
// in `content/site.ts`, which the full profile page reads as well.
const COPY = {
  ja: {
    volume: "ISCHCA · SOFTWARE ENGINEER · TOKYO",
    home: "扉",
    craft: "主な技術",
    fit: "向いている案件",
    scope: "対応範囲",
    outcome: "成果物",
    tools: "主な技術",
    signature: "— Ischca",
    circleReady: "円が完成した。指やマウスを離し、錆色の星の線をすべてなぞると、次の演出が始まる。",
    mechanismOpen: "八芒星が完成し、技術レイヤーが開き始めた。",
    traceStar: "一筆書きでなくてもよい。錆色の線をすべてなぞる",
    harmlessMechanism: "ポートフォリオの情報はこの操作をしなくてもすべて読める。",
    draw: "余白をドラッグすると、インクが応える",
    awake: "インクが応えた",
    keyboard: "各セクションはローマ数字か左右キーで選べる。",
    folio: "SECTION",
    hidden: "プロフィールの情報は操作の成否にかかわらずすべて表示される。",
  },
  en: {
    volume: "ISCHCA · SOFTWARE ENGINEER · TOKYO",
    home: "Title page",
    craft: "Craft",
    fit: "best suited for",
    scope: "scope",
    outcome: "deliverables",
    tools: "technologies",
    signature: "— Ischca",
    circleReady: "The circle is complete. Release the pointer, then trace every rust-colored line of the star to continue.",
    mechanismOpen: "The octagram is complete. The technical layer is opening.",
    traceStar: "Release the pointer if needed, and trace every rust-colored line",
    harmlessMechanism: "All portfolio information is available without completing this interaction.",
    draw: "Drag across the margin to activate the ink",
    awake: "The ink responds",
    keyboard: "Use the Roman numerals or arrow keys to move between sections.",
    folio: "SECTION",
    hidden: "All profile information remains visible regardless of this interaction.",
  },
} as const;

const FONT_JA = '"Ischca Yuji Syuku", "YuMincho", "Hiragino Mincho ProN", serif';
const FONT_EN = '"Ischca IM Fell English", "Iowan Old Style", "Baskerville", Georgia, serif';
const FONT_HAND_JA = '"Ischca Yuji Syuku", "YuMincho", "Hiragino Mincho ProN", serif';
const FONT_HAND_EN = '"Ischca Fondamento", "Apple Chancery", cursive';
const FONT_REFERENCE = '"Ischca IM Fell English SC", "Iowan Old Style", "Baskerville", Georgia, serif';
// Latin display face for the author's name and product names in both locales.
const FONT_DISPLAY = '"Ischca IM Fell English", "Iowan Old Style", "Baskerville", Georgia, serif';

type InkTextCollection = {
  runs: PhysicalInkTextRun[];
  locale: Locale;
  dpr: number;
};

const INK_TEXT_COLLECTIONS = new WeakMap<CanvasRenderingContext2D, InkTextCollection>();

type MaterialLayer = {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  dpr: number;
  textureVersion: number;
};
type InkSurfaceLayer = MaterialLayer & {
  albedo: HTMLCanvasElement;
  absorption: HTMLCanvasElement;
  capillary: HTMLCanvasElement[];
  relief: HTMLCanvasElement;
  grooves: HTMLCanvasElement;
  surface: HTMLCanvasElement;
  glyph: HTMLCanvasElement;
  scorchSoft: HTMLCanvasElement;
  scorchHaze: HTMLCanvasElement;
  scorchHazeStep: HTMLCanvasElement;
  /** Created on first use: the marks the vellum is drinking, apart from the rest. */
  drain?: HTMLCanvasElement;
};

/** CSS pixels per texel of the scorch's soft copy of the ink. */
const SCORCH_SOFT_TEXEL = 5;
/** The blank page holds this long, so it is seen as blank before the scorch. */
const SCORCH_HOLD_MS = 340;
/** Slow fonts or textures may delay the scorch this long and no longer. */
const SCORCH_WAIT_LIMIT_MS = 2000;
const SCORCH_DURATION_MS = 2400;
/** How much faster the scorch runs out once the reader scrolls or writes. */
const SCORCH_RUSH = 6;

/** A nib that moves at once leaves no pool wider than its line. */
const INK_POOL_MIN = 0.8;
/** How much further the pool under a held nib can spread, in CSS pixels. */
const INK_POOL_GROWTH = 2.6;
/** Time constant of a held nib filling its pool. */
const INK_POOL_FILL_MS = 900;
/** A nib that lifts without moving leaves a dot of at least this radius. */
const INK_DROP_RADIUS = 1.5;
/** The wet pool keeps wicking into the skin after the nib leaves. */
const INK_POOL_WICK = 1.18;
/** How quickly a pool's edge follows the ink beneath it. */
const INK_POOL_EASE_MS = 120;
/** The reader's marks stay this long after they stop writing. */
const MARK_DRAIN_DELAY_MS = 5200;
/** The vellum then drinks them in this long, as a turning page drinks the last one. */
const MARK_DRAIN_MS = 1500;
/** Marks older than this give way at once, to keep each repaint cheap. */
const MARK_LIMIT = 24;

/** Idle time before the title page suggests scrolling, once its scorch settles. */
const HINT_ARROW_FIRST_MS = 3200;
/**
 * Once the reader has turned a page they know how to scroll, so the circle
 * comes first and the arrow only after a longer silence.
 */
const HINT_ARROW_LATER_MS = 12000;
/** Idle time before the vellum suggests drawing a circle. */
const HINT_CIRCLE_MS = 10500;
const HINT_CIRCLE_AFTER_TURN_MS = 6000;
// The hints move slowly and evenly, with no quick start or snap at the end:
// they should feel like a rite, not like an interface nudging the reader.
const HINT_ARROW_RISE_MS = 3200;
const HINT_ARROW_HOLD_MS = 5000;
const HINT_ARROW_SINK_MS = 2600;
const HINT_CIRCLE_SWEEP_MS = 4600;
const HINT_CIRCLE_HOLD_MS = 2400;
const HINT_CIRCLE_SINK_MS = 3000;
/** Even when the reader acts, a hint withdraws without hurry. */
const HINT_DISMISS_MS = 700;
/** Silence between two hints. */
const HINT_REST_MS = 4000;
/**
 * The scorch level hints settle at: past the brown, so the line has charred
 * dark and its toasted fringe has begun to fade, yet still short of ink.
 */
const HINT_HOLD = 0.72;

// The skin is a material, not an animation. Baking it once keeps inscription
// latency independent from the hundreds of fibres and pores in the surface.
const MATERIAL_LAYERS = new WeakMap<HTMLCanvasElement, MaterialLayer>();
const DESK_LAYERS = new WeakMap<HTMLCanvasElement, MaterialLayer>();
const INK_SURFACE_LAYERS = new WeakMap<HTMLCanvasElement, InkSurfaceLayer>();
let vellumTexture: HTMLImageElement | null = null;
let vellumTextureVersion = 0;
let vellumTextureRetries = 0;

function loadVellumTexture(onReady: () => void) {
  if (vellumTexture?.complete && vellumTexture.naturalWidth > 0) return onReady();
  if (vellumTexture?.complete) vellumTexture = null;
  if (vellumTexture) {
    vellumTexture.addEventListener("load", onReady, { once: true });
    return;
  }
  const image = new Image();
  vellumTexture = image;
  image.decoding = "async";
  image.addEventListener("load", () => {
    vellumTextureRetries = 0;
    vellumTextureVersion += 1;
    onReady();
  }, { once: true });
  image.addEventListener("error", () => {
    if (vellumTexture !== image) return;
    vellumTexture = null;
    if (vellumTextureRetries >= 2) return;
    vellumTextureRetries += 1;
    window.setTimeout(() => loadVellumTexture(onReady), vellumTextureRetries * 900);
  }, { once: true });
  image.src = assetUrl("textures/vellum-aged-v1.webp");
}

function hash(seed: number) {
  const value = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return value - Math.floor(value);
}

function valueNoise(x: number, y: number, seed: number) {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const tx = x - x0;
  const ty = y - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const at = (px: number, py: number) => hash(seed + px * 127.1 + py * 311.7);
  const top = at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx;
  const bottom = at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx;
  return top * (1 - sy) + bottom * sy;
}

function clamp(minimum: number, value: number, maximum: number) {
  return Math.max(minimum, Math.min(maximum, value));
}

function smoothstep(edge0: number, edge1: number, value: number) {
  const progress = clamp(0, (value - edge0) / Math.max(0.0001, edge1 - edge0), 1);
  return progress * progress * (3 - 2 * progress);
}

function font(locale: Locale, size: number, weight = 400, italic = false) {
  return `${italic ? "italic " : ""}${weight} ${size}px ${locale === "ja" ? FONT_JA : FONT_EN}`;
}

function handFont(locale: Locale, size: number) {
  return `italic 400 ${size}px ${locale === "ja" ? FONT_HAND_JA : FONT_HAND_EN}`;
}

function displayFont(size: number) {
  return `400 ${size}px ${FONT_DISPLAY}`;
}

function referenceFont(size: number, weight = 400, italic = false) {
  return `${italic ? "italic " : ""}${weight} ${size}px ${FONT_REFERENCE}`;
}

// Japanese line-breaking rules (kinsoku). Closing punctuation, small kana, and
// the prolonged sound mark never begin a line, and opening brackets never end
// one. Commas and full stops hang into the margin of the line they close.
const NO_LINE_START = new Set(Array.from(
  "、。，．,.:;：；!?！？)]}）］｝〕〉》」』】〙〗〟’”｠»ー…‥・ゝゞヽヾ々〻ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶ%％",
));
const NO_LINE_END = new Set(Array.from("([{（［｛〔〈《「『【〘〖〝‘“｟«"));
const HANGING_PUNCTUATION = new Set(Array.from("、。，．,."));

const CJK_TEXT = /[　-ヿ㐀-鿿＀-￯]/u;
// Script runs: a Latin word (product names, versions, "N+1"), spaces,
// hiragana, katakana, kanji, or any other single character such as "、".
const LINE_UNIT = /[A-Za-z0-9][A-Za-z0-9.+#@'’/_-]*|\s+|[ぁ-ゖゝゞー]+|[ァ-ヺー-ヾㇰ-ㇿ]+|[々〆〇㐀-䶿一-鿿豈-﫿]+|./gsu;
// The previous per-character units, for a phrase wider than the whole line.
const CHARACTER_UNIT = /[A-Za-z0-9][A-Za-z0-9.+#@'’/_-]*|\s+|./gsu;
const WORD_START = /^[A-Za-z0-9ぁ-ゖゝゞァ-ヺー-ヾㇰ-ㇿ々〆〇㐀-䶿一-鿿豈-﫿]/u;
// A word still open: it ends in kanji, katakana, or a Latin letter or digit.
const OPEN_WORD_END = /[A-Za-z0-9ァ-ヺー-ヾㇰ-ㇿ々〆〇㐀-䶿一-鿿豈-﫿]$/u;
// A phrase already closed by its hiragana or by a closing bracket.
const CLOSED_PHRASE_END = /[ぁ-ゖゝゞ)\]}）］｝〕〉》」』】〙〗〟’”｠»]$/u;
const HIRAGANA_START = /^[ぁ-ゖゝゞ]/u;
const LINE_TOKENS = new Map<string, string[]>();

function lineTokens(text: string) {
  if (!CJK_TEXT.test(text)) return text.split(/(\s+)/).filter(Boolean);
  const cached = LINE_TOKENS.get(text);
  if (cached) return cached;
  // Japanese display type breaks between phrases (文節), never inside a word
  // such as "ソフトウェア" or "指摘". A phrase is approximated by script: a
  // run of kanji, katakana, or Latin letters and numbers, with the hiragana
  // that follows it (okurigana and particles).
  const tokens: string[] = [];
  for (const unit of text.match(LINE_UNIT) ?? []) {
    const previous = tokens.at(-1) ?? "";
    if (previous && (NO_LINE_END.has(previous.slice(-1)) || (NO_LINE_START.has(unit) && !HANGING_PUNCTUATION.has(unit)))) {
      // Brackets, the middle dot, and small kana stay with the text they touch.
      tokens[tokens.length - 1] = `${previous}${unit}`;
    } else if (!WORD_START.test(unit)) {
      tokens.push(unit);
    } else if (OPEN_WORD_END.test(previous) || (HIRAGANA_START.test(unit) && CLOSED_PHRASE_END.test(previous))) {
      tokens[tokens.length - 1] = `${previous}${unit}`;
    } else if (HIRAGANA_START.test(unit) && /^\s+$/u.test(previous) && OPEN_WORD_END.test(tokens.at(-2) ?? "")) {
      // Keep "AI が" together so a particle never begins a line.
      tokens.splice(-2, 2, `${tokens.at(-2)}${previous}${unit}`);
    } else {
      tokens.push(unit);
    }
  }
  LINE_TOKENS.set(text, tokens);
  return tokens;
}

function wrapLines(
  context: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = Number.POSITIVE_INFINITY,
) {
  // A Japanese phrase wider than the whole measure still breaks between
  // characters, so it never runs past the margin.
  const tokens = lineTokens(text).flatMap((token) =>
    token.length > 3 && CJK_TEXT.test(token) && context.measureText(token).width > maxWidth
      ? token.match(CHARACTER_UNIT) ?? [token]
      : [token],
  );
  const lines: string[] = [];
  let line = "";
  let truncated = false;

  for (const token of tokens) {
    const candidate = `${line}${token}`;
    if (!line || NO_LINE_START.has(token) || context.measureText(candidate).width <= maxWidth) {
      line = candidate;
      continue;
    }
    let carry = "";
    while (line.length > 1 && NO_LINE_END.has(line.slice(-1))) {
      carry = `${line.slice(-1)}${carry}`;
      line = line.slice(0, -1);
    }
    lines.push(line.trimEnd());
    line = `${carry}${token}`.trimStart();
    if (lines.length >= maxLines) {
      truncated = true;
      line = "";
      break;
    }
  }
  if (line) {
    if (lines.length < maxLines) lines.push(line.trimEnd());
    else truncated = true;
  }
  if (truncated && lines.length > 0) {
    lines[lines.length - 1] = `${lines[lines.length - 1].replace(/[\s。、,.]*$/u, "")}…`;
  }
  return lines;
}

function drawInkLine(
  context: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  options: {
    color?: string;
    align?: CanvasTextAlign;
    alpha?: number;
    maxWidth?: number;
    letterSpacing?: number;
    pressure?: number;
    absorption?: number;
    seed?: number;
    family?: "manuscript" | "reference" | "display";
  } = {},
) {
  context.save();
  context.textAlign = options.align ?? "left";
  context.textBaseline = "alphabetic";
  context.globalAlpha *= options.alpha ?? 1;
  context.fillStyle = options.color ?? INK;
  const collection = INK_TEXT_COLLECTIONS.get(context);
  if (collection) {
    const transform = context.getTransform();
    const dpr = Math.max(1, collection.dpr);
    const transformedX = (transform.a * x + transform.c * y + transform.e) / dpr;
    const transformedY = (transform.b * x + transform.d * y + transform.f) / dpr;
    const scaleX = Math.hypot(transform.a, transform.b) / dpr;
    const scaleY = Math.hypot(transform.c, transform.d) / dpr;
    const fontDescription = parseCanvasFont(context.font);
    const pigment = parseCanvasColor(String(context.fillStyle));
    collection.runs.push({
      text,
      x: transformedX,
      y: transformedY,
      size: fontDescription.size * Math.sqrt(Math.max(0.0001, scaleX * scaleY)),
      color: pigment.color,
      alpha: clamp(0, context.globalAlpha * pigment.alpha, 1),
      align: canvasTextAlign(context.textAlign, collection.locale),
      maxWidth: options.maxWidth ? options.maxWidth * scaleX : undefined,
      letterSpacing: options.letterSpacing,
      weight: fontDescription.weight,
      italic: fontDescription.italic,
      rotation: Math.atan2(transform.b, transform.a),
      pressure: options.pressure,
      absorption: options.absorption,
      seed: options.seed,
      locale: collection.locale,
      family: options.family ?? "manuscript",
      whiteSpace: "nowrap",
      overflowWrap: "normal",
      font: context.font,
    });
  } else if (options.maxWidth) context.fillText(text, x, y, options.maxWidth);
  else context.fillText(text, x, y);
  context.restore();
}

/**
 * Writes runs whose SDF glyphs are still being generated with Canvas2D, in the
 * same position, size, and pigment. The GPU ink replaces each run as soon as
 * its glyphs are ready, so a first visit never shows an empty folio.
 */
function drawPendingInk(context: CanvasRenderingContext2D, runs: readonly PhysicalInkTextRun[]) {
  runs.forEach((run) => {
    if (!run.font) return;
    context.save();
    context.translate(run.x, run.y);
    if (run.rotation) context.rotate(run.rotation);
    context.font = run.font.replace(/[\d.]+px/u, `${run.size}px`);
    context.textAlign = run.align ?? "left";
    context.textBaseline = "alphabetic";
    context.globalAlpha = run.alpha ?? 1;
    context.fillStyle = typeof run.color === "string" ? run.color : INK;
    if (run.letterSpacing) {
      (context as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = `${run.letterSpacing * run.size}px`;
    }
    if (run.maxWidth && Number.isFinite(run.maxWidth)) context.fillText(run.text, 0, 0, run.maxWidth);
    else context.fillText(run.text, 0, 0);
    context.restore();
  });
}

function parseCanvasFont(value: string) {
  const size = Number(/([\d.]+)px/u.exec(value)?.[1] ?? 16);
  const numericWeight = /\b([1-9]00)\b/u.exec(value)?.[1];
  const weight = numericWeight
    ? Number(numericWeight)
    : /\bbold\b/u.test(value) ? 700 : 400;
  return {
    size,
    weight,
    italic: /\b(?:italic|oblique)\b/u.test(value),
  };
}

function parseCanvasColor(value: string) {
  const rgba = /^rgba?\(\s*([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/iu.exec(value);
  if (!rgba) return { color: value, alpha: 1 };
  return {
    color: `rgb(${rgba[1]}, ${rgba[2]}, ${rgba[3]})`,
    alpha: rgba[4] === undefined ? 1 : Number(rgba[4]),
  };
}

function canvasTextAlign(align: CanvasTextAlign, locale: Locale): "left" | "center" | "right" {
  if (align === "center") return "center";
  if (align === "right" || align === "end") return "right";
  if (align === "left" || align === "start") return "left";
  return locale === "ja" ? "left" : "left";
}

function drawWrapped(
  context: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  options: {
    maxLines?: number;
    color?: string;
    alpha?: number;
    align?: CanvasTextAlign;
    family?: "manuscript" | "reference" | "display";
    /** Seed for a small per-line shift, so a hand-set paragraph has no ruled edge. */
    drift?: number;
  } = {},
) {
  const lines = wrapLines(context, text, maxWidth, options.maxLines);
  // Hanging punctuation may reach one glyph past the measure; allow for it so
  // the line is not condensed to fit.
  const hang = context.measureText("。").width;
  lines.forEach((line, index) => {
    const driftX = options.drift === undefined ? 0 : (hash(options.drift + index * 7) - 0.5) * 9;
    const driftY = options.drift === undefined ? 0 : (hash(options.drift + index * 7 + 57) - 0.5) * 1.6;
    drawInkLine(context, line, x + driftX, y + index * lineHeight + driftY, {
      color: options.color,
      alpha: options.alpha,
      align: options.align,
      maxWidth: maxWidth + hang,
      family: options.family,
    });
  });
  return y + lines.length * lineHeight;
}

function drawRoughHeading(
  context: CanvasRenderingContext2D,
  lines: string[],
  x: number,
  y: number,
  size: number,
  locale: Locale,
  lineHeight = size * 1.28,
  maxWidth?: number,
) {
  context.save();
  context.font = font(locale, size, 400);
  lines.forEach((line, lineIndex) => {
    drawInkLine(context, line, x, y + lineIndex * lineHeight, {
      alpha: 0.96,
      letterSpacing: locale === "ja" ? 0.045 : 0.012,
      pressure: 0.68,
      absorption: 0.72,
      seed: 47 + lineIndex * 31,
      maxWidth,
    });
  });
  context.restore();
}

function paperBounds(width: number, height: number) {
  const narrow = width < 700;
  const x = narrow ? 8 : clamp(18, width * 0.026, 36);
  const y = narrow ? 10 : clamp(16, height * 0.028, 28);
  return { x, y, width: width - x * 2, height: height - y * 2 };
}

function paperPath(width: number, height: number) {
  const bounds = paperBounds(width, height);
  const { x, y } = bounds;
  const right = x + bounds.width;
  const bottom = y + bounds.height;
  const path = new Path2D();
  const stepsX = Math.max(16, Math.floor(bounds.width / 54));
  const stepsY = Math.max(12, Math.floor(bounds.height / 48));
  const corner = Math.min(22, bounds.width * 0.04);

  path.moveTo(x + corner, y + (hash(1) - 0.5) * 5);
  for (let index = 1; index <= stepsX; index += 1) {
    const progress = index / stepsX;
    const px = x + corner + (bounds.width - corner * 2) * progress;
    const py = y + (hash(index + 2) - 0.5) * 7 + Math.sin(progress * 11) * 1.5;
    path.lineTo(px, py);
  }
  path.quadraticCurveTo(right + 2, y + 2, right + (hash(91) - 0.5) * 7, y + corner);
  for (let index = 1; index <= stepsY; index += 1) {
    const progress = index / stepsY;
    const px = right + (hash(index + 103) - 0.5) * 7 + Math.sin(progress * 13) * 1.2;
    const py = y + corner + (bounds.height - corner * 2) * progress;
    path.lineTo(px, py);
  }
  path.quadraticCurveTo(right - 1, bottom + 3, right - corner, bottom + (hash(191) - 0.5) * 6);
  for (let index = stepsX; index >= 0; index -= 1) {
    const progress = index / stepsX;
    const px = x + corner + (bounds.width - corner * 2) * progress;
    const py = bottom + (hash(index + 211) - 0.5) * 8 + Math.sin(progress * 17) * 1.3;
    path.lineTo(px, py);
  }
  path.quadraticCurveTo(x - 3, bottom - 1, x + (hash(301) - 0.5) * 7, bottom - corner);
  for (let index = stepsY; index >= 0; index -= 1) {
    const progress = index / stepsY;
    const px = x + (hash(index + 319) - 0.5) * 8 + Math.sin(progress * 9) * 1.4;
    const py = y + corner + (bounds.height - corner * 2) * progress;
    path.lineTo(px, py);
  }
  path.quadraticCurveTo(x - 1, y - 2, x + corner, y + (hash(401) - 0.5) * 5);
  path.closePath();
  return path;
}

function vellumTextureSource(bounds: ReturnType<typeof paperBounds>) {
  if (!vellumTexture || vellumTexture.naturalWidth <= 0) return null;
  const sourceRatio = vellumTexture.naturalWidth / vellumTexture.naturalHeight;
  const targetRatio = bounds.width / bounds.height;
  let x = 0;
  let y = 0;
  let width = vellumTexture.naturalWidth;
  let height = vellumTexture.naturalHeight;
  if (sourceRatio > targetRatio) {
    width = height * targetRatio;
    x = (vellumTexture.naturalWidth - width) * 0.5;
  } else {
    height = width / targetRatio;
    y = (vellumTexture.naturalHeight - height) * 0.5;
  }
  return { x, y, width, height };
}

function drawVellumTexture(context: CanvasRenderingContext2D, bounds: ReturnType<typeof paperBounds>) {
  const source = vellumTextureSource(bounds);
  if (!source || !vellumTexture) return false;
  context.drawImage(
    vellumTexture,
    source.x,
    source.y,
    source.width,
    source.height,
    bounds.x,
    bounds.y,
    bounds.width,
    bounds.height,
  );
  return true;
}

function vellumReliefMap(bounds: ReturnType<typeof paperBounds>) {
  const sourceCrop = vellumTextureSource(bounds);
  if (!sourceCrop || !vellumTexture) return null;
  const scale = Math.min(1, 1100 / Math.max(bounds.width, bounds.height));
  const width = Math.max(1, Math.round(bounds.width * scale));
  const height = Math.max(1, Math.round(bounds.height * scale));
  const source = document.createElement("canvas");
  const softened = document.createElement("canvas");
  const relief = document.createElement("canvas");
  source.width = softened.width = relief.width = width;
  source.height = softened.height = relief.height = height;
  const sourceContext = source.getContext("2d", { willReadFrequently: true });
  const softenedContext = softened.getContext("2d", { willReadFrequently: true });
  const reliefContext = relief.getContext("2d");
  if (!sourceContext || !softenedContext || !reliefContext) return null;

  sourceContext.filter = "grayscale(1)";
  sourceContext.drawImage(
    vellumTexture,
    sourceCrop.x,
    sourceCrop.y,
    sourceCrop.width,
    sourceCrop.height,
    0,
    0,
    width,
    height,
  );
  softenedContext.filter = `blur(${Math.max(3, 7 * scale)}px)`;
  softenedContext.drawImage(source, 0, 0);
  const sourcePixels = sourceContext.getImageData(0, 0, width, height);
  const softenedPixels = softenedContext.getImageData(0, 0, width, height);
  const output = reliefContext.createImageData(width, height);
  for (let index = 0; index < output.data.length; index += 4) {
    const luma = (
      sourcePixels.data[index] * 0.2126
      + sourcePixels.data[index + 1] * 0.7152
      + sourcePixels.data[index + 2] * 0.0722
    ) / 255;
    const low = softenedPixels.data[index] / 255;
    const localRelief = luma - low;
    const thickness = low - 0.565;
    const shade = clamp(-0.22, localRelief * 2.05 + thickness * 0.3, 0.18);
    const neutral = Math.round(clamp(50, 128 + shade * 380, 198));
    output.data[index] = neutral;
    output.data[index + 1] = neutral;
    output.data[index + 2] = neutral;
    output.data[index + 3] = 255;
  }
  reliefContext.putImageData(output, 0, 0);
  return relief;
}

function drawDesk(context: CanvasRenderingContext2D, width: number, height: number) {
  const gradient = context.createRadialGradient(width * 0.45, height * 0.36, 20, width * 0.48, height * 0.5, Math.max(width, height));
  gradient.addColorStop(0, "#2b211b");
  gradient.addColorStop(0.55, "#18120f");
  gradient.addColorStop(1, "#090706");
  context.fillStyle = gradient;
  context.fillRect(0, 0, width, height);

  context.save();
  context.globalAlpha = 0.12;
  context.strokeStyle = "#8d6b4b";
  for (let index = 0; index < 34; index += 1) {
    const y = hash(index + 701) * height;
    const drift = (hash(index + 733) - 0.5) * 24;
    context.lineWidth = 0.35 + hash(index + 751) * 0.7;
    context.beginPath();
    context.moveTo(-20, y);
    context.bezierCurveTo(width * 0.28, y + drift, width * 0.7, y - drift * 0.6, width + 20, y + drift * 0.3);
    context.stroke();
  }
  context.restore();
}

function drawParchment(context: CanvasRenderingContext2D, width: number, height: number) {
  const path = paperPath(width, height);
  const bounds = paperBounds(width, height);

  context.save();
  context.shadowColor = "rgba(0, 0, 0, .62)";
  context.shadowBlur = width < 700 ? 18 : 36;
  context.shadowOffsetX = width < 700 ? 2 : 8;
  context.shadowOffsetY = width < 700 ? 8 : 18;
  context.fillStyle = "#b3935f";
  context.fill(path);
  context.restore();

  context.save();
  context.clip(path);
  const base = context.createLinearGradient(bounds.x, bounds.y, bounds.x + bounds.width, bounds.y + bounds.height);
  base.addColorStop(0, "#f3efe5");
  base.addColorStop(0.24, "#eee8dc");
  base.addColorStop(0.57, "#f6f2e9");
  base.addColorStop(0.82, "#ece5d9");
  base.addColorStop(1, "#e5dccb");
  context.fillStyle = base;
  context.fillRect(bounds.x - 4, bounds.y - 4, bounds.width + 8, bounds.height + 8);

  if (vellumTexture?.complete && vellumTexture.naturalWidth > 0) {
    // The photograph supplies only height and fibre information.  The pale
    // vellum colour comes from the base above, so the result reads as one
    // material rather than a photo used as a page background.
    const relief = vellumReliefMap(bounds);
    if (relief) {
      context.save();
      context.globalCompositeOperation = "soft-light";
      context.globalAlpha = 0.64;
      context.drawImage(relief, bounds.x, bounds.y, bounds.width, bounds.height);
      context.restore();
    }

    context.save();
    context.globalCompositeOperation = "multiply";
    context.globalAlpha = 0.045;
    context.filter = "grayscale(1) brightness(1.55) contrast(1.55)";
    drawVellumTexture(context, bounds);
    context.restore();

  }

  const glow = context.createRadialGradient(
    bounds.x + bounds.width * 0.42,
    bounds.y + bounds.height * 0.38,
    0,
    bounds.x + bounds.width * 0.42,
    bounds.y + bounds.height * 0.38,
    Math.max(bounds.width, bounds.height) * 0.73,
  );
  glow.addColorStop(0, "rgba(255, 253, 247, .16)");
  glow.addColorStop(0.62, "rgba(116, 87, 53, .018)");
  glow.addColorStop(1, "rgba(57, 38, 23, .13)");
  context.fillStyle = glow;
  context.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);

  // Long animal-skin fibres, deliberately non-uniform and slightly directional.
  context.globalCompositeOperation = "multiply";
  for (let index = 0; index < 82; index += 1) {
    const px = bounds.x + hash(index + 811) * bounds.width;
    const py = bounds.y + hash(index + 829) * bounds.height;
    const length = 12 + hash(index + 853) * 105;
    const bend = (hash(index + 877) - 0.5) * 15;
    context.strokeStyle = `rgba(79, 48, 25, ${0.012 + hash(index + 887) * 0.022})`;
    context.lineWidth = 0.25 + hash(index + 907) * 0.55;
    context.beginPath();
    context.moveTo(px, py);
    context.quadraticCurveTo(px + length * 0.52, py + bend, px + length, py + bend * 0.26);
    context.stroke();
  }
  for (let index = 0; index < 190; index += 1) {
    const px = bounds.x + hash(index + 941) * bounds.width;
    const py = bounds.y + hash(index + 977) * bounds.height;
    const radius = 0.18 + hash(index + 991) * 0.75;
    context.fillStyle = `rgba(67, 38, 20, ${0.018 + hash(index + 1013) * 0.045})`;
    context.beginPath();
    context.ellipse(px, py, radius * 1.8, radius, hash(index + 1031) * Math.PI, 0, Math.PI * 2);
    context.fill();
  }

  const stainSpecs = [
    [0.11, 0.17, 0.17, 0.06],
    [0.87, 0.78, 0.21, 0.045],
    [0.57, 0.08, 0.12, 0.025],
  ] as const;
  stainSpecs.forEach(([sx, sy, radius, opacity], index) => {
    const stain = context.createRadialGradient(
      bounds.x + bounds.width * sx,
      bounds.y + bounds.height * sy,
      0,
      bounds.x + bounds.width * sx,
      bounds.y + bounds.height * sy,
      Math.max(bounds.width, bounds.height) * radius,
    );
    stain.addColorStop(0, `rgba(84, 45, 18, ${opacity})`);
    stain.addColorStop(0.45, `rgba(91, 48, 19, ${opacity * 0.42})`);
    stain.addColorStop(1, "rgba(91, 48, 19, 0)");
    context.fillStyle = stain;
    context.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);
    if (index === 1) context.globalAlpha = 0.96;
  });

  context.globalCompositeOperation = "screen";
  context.strokeStyle = "rgba(255, 237, 174, .15)";
  context.lineWidth = 1.1;
  context.beginPath();
  context.moveTo(bounds.x + bounds.width * 0.08, bounds.y + bounds.height * 0.72);
  context.bezierCurveTo(
    bounds.x + bounds.width * 0.24,
    bounds.y + bounds.height * 0.69,
    bounds.x + bounds.width * 0.31,
    bounds.y + bounds.height * 0.75,
    bounds.x + bounds.width * 0.46,
    bounds.y + bounds.height * 0.71,
  );
  context.stroke();
  context.beginPath();
  context.moveTo(bounds.x + bounds.width * 0.73, bounds.y + bounds.height * 0.1);
  context.bezierCurveTo(
    bounds.x + bounds.width * 0.75,
    bounds.y + bounds.height * 0.32,
    bounds.x + bounds.width * 0.71,
    bounds.y + bounds.height * 0.48,
    bounds.x + bounds.width * 0.76,
    bounds.y + bounds.height * 0.66,
  );
  context.stroke();
  context.restore();

  context.save();
  context.strokeStyle = "rgba(65, 35, 17, .31)";
  context.lineWidth = 0.72;
  context.stroke(path);
  context.restore();
}

function drawParchmentAlbedo(context: CanvasRenderingContext2D, width: number, height: number) {
  const path = paperPath(width, height);
  const bounds = paperBounds(width, height);
  context.save();
  context.clip(path);

  // Keep directional light out of the albedo. The Three.js surface shader is
  // the only place where a lamp is applied, so paper and ink cannot disagree.
  const base = context.createLinearGradient(bounds.x, bounds.y, bounds.x + bounds.width, bounds.y + bounds.height);
  base.addColorStop(0, "#f4f0e7");
  base.addColorStop(0.28, "#eee8dc");
  base.addColorStop(0.58, "#f6f2e9");
  base.addColorStop(0.84, "#ebe3d6");
  base.addColorStop(1, "#e3d9c8");
  context.fillStyle = base;
  context.fillRect(bounds.x - 8, bounds.y - 8, bounds.width + 16, bounds.height + 16);

  // Uneven skin thickness changes colour slowly, independently of the fixed
  // light that will later reveal its height.
  for (let index = 0; index < 14; index += 1) {
    const x = bounds.x + hash(index + 5101) * bounds.width;
    const y = bounds.y + hash(index + 5129) * bounds.height;
    const radius = (0.08 + hash(index + 5153) * 0.2) * Math.max(bounds.width, bounds.height);
    const warm = hash(index + 5171) > 0.48;
    const cloud = context.createRadialGradient(x, y, 0, x, y, radius);
    cloud.addColorStop(0, warm ? "rgba(151,112,69,.035)" : "rgba(105,112,102,.024)");
    cloud.addColorStop(1, "rgba(255,255,255,0)");
    context.fillStyle = cloud;
    context.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);
  }

  context.globalCompositeOperation = "multiply";
  for (let index = 0; index < 110; index += 1) {
    const x = bounds.x + hash(index + 5219) * bounds.width;
    const y = bounds.y + hash(index + 5237) * bounds.height;
    const length = 10 + hash(index + 5261) * 92;
    context.strokeStyle = `rgba(84,57,35,${0.008 + hash(index + 5279) * 0.018})`;
    context.lineWidth = 0.22 + hash(index + 5303) * 0.5;
    context.beginPath();
    context.moveTo(x, y);
    context.quadraticCurveTo(
      x + length * 0.48,
      y + (hash(index + 5323) - 0.5) * 9,
      x + length,
      y + (hash(index + 5347) - 0.5) * 5,
    );
    context.stroke();
  }

  // Oxidation is material colour, not a fake all-around burn shadow.
  context.strokeStyle = "rgba(84,56,34,.075)";
  context.lineWidth = width < 700 ? 10 : 16;
  context.stroke(path);
  context.restore();
}

function materialLayer(canvas: HTMLCanvasElement, size: CanvasSize) {
  const cached = MATERIAL_LAYERS.get(canvas);
  if (
    cached
    && cached.width === size.width
    && cached.height === size.height
    && cached.dpr === size.dpr
    && cached.textureVersion === vellumTextureVersion
  ) return cached.canvas;

  const layer = document.createElement("canvas");
  layer.width = Math.max(1, Math.round(size.width * size.dpr));
  layer.height = Math.max(1, Math.round(size.height * size.dpr));
  const context = layer.getContext("2d");
  if (!context) return layer;
  context.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
  drawDesk(context, size.width, size.height);
  drawParchment(context, size.width, size.height);
  MATERIAL_LAYERS.set(canvas, { canvas: layer, ...size, textureVersion: vellumTextureVersion });
  return layer;
}

function deskLayer(canvas: HTMLCanvasElement, size: CanvasSize) {
  const cached = DESK_LAYERS.get(canvas);
  if (
    cached
    && cached.width === size.width
    && cached.height === size.height
    && cached.dpr === size.dpr
  ) return cached.canvas;

  const layer = document.createElement("canvas");
  layer.width = Math.max(1, Math.round(size.width * size.dpr));
  layer.height = Math.max(1, Math.round(size.height * size.dpr));
  const context = layer.getContext("2d");
  if (!context) return layer;
  context.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
  drawDesk(context, size.width, size.height);
  DESK_LAYERS.set(canvas, { canvas: layer, ...size, textureVersion: 0 });
  return layer;
}

function buildCapillaryMasks(width: number, height: number, paperAbsorption: HTMLCanvasElement) {
  const levels = 24;
  const scale = Math.min(0.36, 420 / Math.max(1, width), 300 / Math.max(1, height));
  const fieldWidth = Math.max(96, Math.round(width * scale));
  const fieldHeight = Math.max(96, Math.round(height * scale));
  const sample = document.createElement("canvas");
  sample.width = fieldWidth;
  sample.height = fieldHeight;
  const sampleContext = sample.getContext("2d", { willReadFrequently: true });
  const absorptionAlpha = new Uint8ClampedArray(fieldWidth * fieldHeight);
  if (sampleContext) {
    sampleContext.drawImage(paperAbsorption, 0, 0, fieldWidth, fieldHeight);
    const pixels = sampleContext.getImageData(0, 0, fieldWidth, fieldHeight).data;
    for (let index = 0; index < absorptionAlpha.length; index += 1) {
      absorptionAlpha[index] = pixels[index * 4 + 3];
    }
  }

  const field = new Float32Array(fieldWidth * fieldHeight);
  for (let y = 0; y < fieldHeight; y += 1) {
    for (let x = 0; x < fieldWidth; x += 1) {
      const index = y * fieldWidth + x;
      const macro = valueNoise(x / 24, y / 24, 1801);
      const meso = valueNoise(x / 8.5, y / 11.5, 1877);
      const fibre = 0.5 + Math.sin(x * 0.19 + y * 0.045 + valueNoise(x / 38, y / 29, 1931) * 4.2) * 0.5;
      const paperPore = absorptionAlpha[index] / 255;
      field[index] = clamp(0.035, 0.07 + macro * 0.57 + meso * 0.22 + fibre * 0.18 - paperPore * 0.31, 0.965);
    }
  }

  return Array.from({ length: levels }, (_, level) => {
    const mask = document.createElement("canvas");
    mask.width = fieldWidth;
    mask.height = fieldHeight;
    const context = mask.getContext("2d");
    if (!context) return mask;
    const image = context.createImageData(fieldWidth, fieldHeight);
    const strength = level / (levels - 1);
    for (let index = 0; index < field.length; index += 1) {
      const coverage = smoothstep(field[index] - 0.075, field[index] + 0.075, strength);
      image.data[index * 4 + 3] = Math.round(coverage * 255);
    }
    context.putImageData(image, 0, 0);
    return mask;
  });
}

/**
 * Shrinks the finished ink into the soft copy and the haze that the opening
 * scorch tightens through.
 */
function updateScorchSources(layer: InkSurfaceLayer) {
  const soft = layer.scorchSoft.getContext("2d");
  const step = layer.scorchHazeStep.getContext("2d");
  const haze = layer.scorchHaze.getContext("2d");
  if (!soft || !step || !haze) return;
  // Shrinking the soft copy further and stretching it back blurs it without
  // a canvas filter, which not every browser supports.
  const draws: [CanvasRenderingContext2D, CanvasImageSource][] = [
    [soft, layer.canvas],
    [step, layer.scorchSoft],
    [haze, layer.scorchHazeStep],
  ];
  draws.forEach(([context, source]) => {
    context.clearRect(0, 0, context.canvas.width, context.canvas.height);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(source, 0, 0, context.canvas.width, context.canvas.height);
  });
}

function inkSurfaceLayer(canvas: HTMLCanvasElement, size: CanvasSize) {
  const cached = INK_SURFACE_LAYERS.get(canvas);
  if (
    cached
    && cached.width === size.width
    && cached.height === size.height
    && cached.dpr === size.dpr
    && cached.textureVersion === vellumTextureVersion
  ) return cached;

  const layer = document.createElement("canvas");
  const albedo = document.createElement("canvas");
  const absorption = document.createElement("canvas");
  const relief = document.createElement("canvas");
  const grooves = document.createElement("canvas");
  const surface = document.createElement("canvas");
  const glyph = document.createElement("canvas");
  layer.width = albedo.width = absorption.width = relief.width = grooves.width = surface.width = glyph.width = Math.max(1, Math.round(size.width * size.dpr));
  layer.height = albedo.height = absorption.height = relief.height = grooves.height = surface.height = glyph.height = Math.max(1, Math.round(size.height * size.dpr));
  const scorchSoft = document.createElement("canvas");
  const scorchHaze = document.createElement("canvas");
  const scorchHazeStep = document.createElement("canvas");
  scorchSoft.width = scorchHaze.width = Math.max(1, Math.round(size.width / SCORCH_SOFT_TEXEL));
  scorchSoft.height = scorchHaze.height = Math.max(1, Math.round(size.height / SCORCH_SOFT_TEXEL));
  scorchHazeStep.width = Math.max(1, Math.round(scorchSoft.width / 6));
  scorchHazeStep.height = Math.max(1, Math.round(scorchSoft.height / 6));

  const albedoContext = albedo.getContext("2d");
  const surfaceContext = surface.getContext("2d");
  const bounds = paperBounds(size.width, size.height);
  const surfaceRelief = vellumReliefMap(bounds);
  if (albedoContext) {
    albedoContext.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
    drawParchmentAlbedo(albedoContext, size.width, size.height);
  }
  if (surfaceContext) {
    surfaceContext.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
    surfaceContext.save();
    surfaceContext.clip(paperPath(size.width, size.height));
    surfaceContext.fillStyle = "rgb(128,128,128)";
    surfaceContext.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);
    if (surfaceRelief) {
      surfaceContext.globalAlpha = size.width < 700 ? 0.16 : 0.24;
      surfaceContext.filter = `blur(${size.width < 700 ? 0.7 : 1}px)`;
      surfaceContext.drawImage(surfaceRelief, bounds.x, bounds.y, bounds.width, bounds.height);
      surfaceContext.filter = "none";
      surfaceContext.globalAlpha = 1;
    }

    // Broad stretched-skin undulations and a few raised folds live in the
    // actual height field. They displace the mesh; fine photographic fibres
    // above remain fragment-level normals.
    for (let index = 0; index < 8; index += 1) {
      const x = bounds.x + hash(index + 6101) * bounds.width;
      const y = bounds.y + hash(index + 6131) * bounds.height;
      const radius = (0.12 + hash(index + 6151) * 0.22) * Math.max(bounds.width, bounds.height);
      const heightValue = 112 + Math.round(hash(index + 6173) * 34);
      const hill = surfaceContext.createRadialGradient(x, y, 0, x, y, radius);
      hill.addColorStop(0, `rgba(${heightValue},${heightValue},${heightValue},.2)`);
      hill.addColorStop(1, "rgba(128,128,128,0)");
      surfaceContext.fillStyle = hill;
      surfaceContext.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);
    }
    const folds = [
      [0.06, 0.71, 0.47, 0.7, 0.78, 0.76],
      [0.7, 0.08, 0.76, 0.4, 0.72, 0.69],
      [0.19, 0.18, 0.46, 0.25, 0.63, 0.2],
    ] as const;
    surfaceContext.save();
    surfaceContext.globalCompositeOperation = "screen";
    surfaceContext.filter = `blur(${size.width < 700 ? 5 : 8}px)`;
    surfaceContext.strokeStyle = "rgba(211,211,211,.26)";
    surfaceContext.lineCap = "round";
    surfaceContext.lineWidth = size.width < 700 ? 12 : 18;
    folds.forEach(([sx, sy, cx, cy, ex, ey]) => {
      surfaceContext.beginPath();
      surfaceContext.moveTo(bounds.x + bounds.width * sx, bounds.y + bounds.height * sy);
      surfaceContext.quadraticCurveTo(
        bounds.x + bounds.width * cx,
        bounds.y + bounds.height * cy,
        bounds.x + bounds.width * ex,
        bounds.y + bounds.height * ey,
      );
      surfaceContext.stroke();
    });
    surfaceContext.restore();
    surfaceContext.restore();
  }
  const mask = absorption.getContext("2d");
  if (mask) {
    mask.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
    mask.save();
    mask.clip(paperPath(size.width, size.height));

    if (vellumTexture?.complete && vellumTexture.naturalWidth > 0) {
      const reliefContext = relief.getContext("2d");
      if (reliefContext) {
        reliefContext.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
        reliefContext.save();
        reliefContext.clip(paperPath(size.width, size.height));
        reliefContext.filter = "grayscale(1) brightness(.88) contrast(1.6)";
        drawVellumTexture(reliefContext, bounds);
        reliefContext.restore();

        // High fibres resist ink.  Derive that resistance from the same
        // photographic relief used to light the parchment, once per resize.
        reliefContext.setTransform(1, 0, 0, 1, 0, 0);
        const pixels = reliefContext.getImageData(0, 0, relief.width, relief.height);
        const grooveContext = grooves.getContext("2d");
        const groovePixels = grooveContext?.createImageData(grooves.width, grooves.height);
        for (let index = 0; index < pixels.data.length; index += 4) {
          const alpha = pixels.data[index + 3];
          if (alpha === 0) continue;
          const luma = (
            pixels.data[index] * 0.2126
            + pixels.data[index + 1] * 0.7152
            + pixels.data[index + 2] * 0.0722
          ) / 255;
          const resistance = clamp(0, (luma - 0.54) / 0.36, 1);
          const deposit = clamp(0, (0.47 - luma) / 0.3, 1);
          pixels.data[index] = 0;
          pixels.data[index + 1] = 0;
          pixels.data[index + 2] = 0;
          pixels.data[index + 3] = Math.round(resistance * 38);
          if (groovePixels) {
            groovePixels.data[index] = 39;
            groovePixels.data[index + 1] = 22;
            groovePixels.data[index + 2] = 15;
            groovePixels.data[index + 3] = Math.round(deposit * 34);
          }
        }
        reliefContext.putImageData(pixels, 0, 0);
        if (grooveContext && groovePixels) grooveContext.putImageData(groovePixels, 0, 0);
        mask.setTransform(1, 0, 0, 1, 0, 0);
        mask.drawImage(relief, 0, 0);
        mask.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
      }
    }

    const poreCount = Math.round(clamp(720, size.width * size.height / 520, 2100));
    for (let index = 0; index < poreCount; index += 1) {
      const x = hash(index + 1901) * size.width;
      const y = hash(index + 1933) * size.height;
      const radius = .14 + hash(index + 1973) * .68;
      mask.fillStyle = `rgba(0,0,0,${.025 + hash(index + 1997) * .11})`;
      mask.beginPath();
      mask.ellipse(x, y, radius * (1.1 + hash(index + 2017)), radius, hash(index + 2029) * Math.PI, 0, Math.PI * 2);
      mask.fill();
    }
    for (let index = 0; index < 95; index += 1) {
      const x = hash(index + 2053) * size.width;
      const y = hash(index + 2081) * size.height;
      const length = 12 + hash(index + 2099) * 82;
      mask.strokeStyle = `rgba(0,0,0,${.025 + hash(index + 2111) * .055})`;
      mask.lineWidth = .24 + hash(index + 2141) * .42;
      mask.beginPath();
      mask.moveTo(x, y);
      mask.quadraticCurveTo(x + length * .48, y + (hash(index + 2153) - .5) * 5, x + length, y + (hash(index + 2179) - .5) * 3);
      mask.stroke();
    }
    mask.restore();
  }
  const capillary = buildCapillaryMasks(size.width, size.height, absorption);
  const next = { canvas: layer, albedo, absorption, capillary, relief, grooves, surface, glyph, scorchSoft, scorchHaze, scorchHazeStep, ...size, textureVersion: vellumTextureVersion };
  INK_SURFACE_LAYERS.set(canvas, next);
  return next;
}

function drawFolio(context: CanvasRenderingContext2D, width: number, height: number, locale: Locale, active: number) {
  context.save();
  context.font = referenceFont(width < 700 ? 8.5 : 9.5, 400, true);
  context.rotate(-0.015);
  drawInkLine(context, `ISCHCA · ${COPY[locale].folio} ${String(active + 1).padStart(2, "0")} · PORTFOLIO`, width * 0.5, height * 0.065, {
    align: "center",
    alpha: 0.45,
    family: "reference",
  });
  context.restore();
}

function drawLooseRule(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  seed: number,
  alpha = 0.22,
) {
  context.save();
  context.strokeStyle = `rgba(51, 29, 18, ${alpha})`;
  context.lineWidth = 0.65;
  context.beginPath();
  context.moveTo(x, y);
  context.bezierCurveTo(
    x + width * 0.24,
    y + (hash(seed) - 0.5) * 8,
    x + width * 0.67,
    y + (hash(seed + 1) - 0.5) * 7,
    x + width,
    y + (hash(seed + 2) - 0.5) * 3,
  );
  context.stroke();
  context.restore();
}

function drawQuillBracket(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  height: number,
  side: 1 | -1,
  seed: number,
  alpha = 0.25,
) {
  const reach = side * (9 + hash(seed) * 6);
  context.save();
  context.strokeStyle = `rgba(55, 31, 18, ${alpha})`;
  context.lineWidth = 0.72;
  context.beginPath();
  context.moveTo(x + reach * 0.35, y);
  context.bezierCurveTo(x, y + height * 0.08, x + reach, y + height * 0.18, x + reach * 0.25, y + height * 0.42);
  context.bezierCurveTo(x - reach * 0.16, y + height * 0.5, x + reach, y + height * 0.71, x + reach * 0.28, y + height);
  context.stroke();
  context.restore();
}

function drawLedgerField(
  context: CanvasRenderingContext2D,
  locale: Locale,
  label: string,
  value: string,
  x: number,
  y: number,
  width: number,
  options: { narrow?: boolean; maxLines?: number; alpha?: number } = {},
) {
  const narrow = options.narrow ?? false;
  context.font = referenceFont(narrow ? 7.2 : 7.9, 400, true);
  drawInkLine(context, label.toLocaleUpperCase(), x, y, { alpha: 0.4, family: "reference", letterSpacing: 0.04 });
  context.font = font(locale, narrow ? 8.8 : 9.6);
  return drawWrapped(context, value, x, y + (narrow ? 13 : 15), width, narrow ? 13.5 : 15, {
    maxLines: options.maxLines ?? 2,
    color: INK_SOFT,
    alpha: options.alpha ?? 0.9,
  });
}

function drawArchivistSeal(
  context: CanvasRenderingContext2D,
  locale: Locale,
  x: number,
  y: number,
  radius: number,
  mark: string,
  emphasis = false,
) {
  context.save();
  context.translate(x, y);
  context.rotate(-0.08);
  context.strokeStyle = emphasis ? "rgba(102, 42, 31, .52)" : "rgba(55, 31, 18, .3)";
  context.lineWidth = emphasis ? 1.1 : 0.72;
  context.beginPath();
  context.ellipse(0, 0, radius, radius * 0.91, 0.06, 0, Math.PI * 2);
  context.stroke();
  context.beginPath();
  context.ellipse(0.8, -0.5, radius * 0.73, radius * 0.66, -0.04, 0, Math.PI * 2);
  context.stroke();
  context.font = font(locale, radius * 0.72);
  drawInkLine(context, mark, 0, radius * 0.23, {
    align: "center",
    color: emphasis ? AWAKENED_INK : INK,
    alpha: emphasis ? 0.66 : 0.44,
  });
  context.restore();
}

function drawFleuron(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  seed: number,
  alpha = 0.3,
) {
  const half = width * 0.5;
  const rise = 5 + hash(seed) * 4;
  context.save();
  context.translate(x, y);
  context.strokeStyle = `rgba(50, 28, 18, ${alpha})`;
  context.fillStyle = `rgba(50, 28, 18, ${alpha * 0.58})`;
  context.lineWidth = 0.72;
  [-1, 1].forEach((side) => {
    context.beginPath();
    context.moveTo(0, 0);
    context.bezierCurveTo(side * half * 0.18, -rise, side * half * 0.54, rise * 0.85, side * half, 0);
    context.stroke();
    for (let leaf = 1; leaf <= 3; leaf += 1) {
      const lx = side * half * (0.2 + leaf * 0.17);
      const ly = (leaf % 2 === 0 ? 1 : -1) * rise * 0.27;
      context.beginPath();
      context.ellipse(lx, ly, 4 + hash(seed + leaf) * 2.5, 1.5 + hash(seed + leaf + 8), side * 0.38, 0, Math.PI * 2);
      context.fill();
    }
  });
  context.beginPath();
  context.arc(0, 0, 2.1, 0, Math.PI * 2);
  context.fill();
  context.restore();
}

function drawPrinterMark(
  context: CanvasRenderingContext2D,
  locale: Locale,
  x: number,
  y: number,
  radius: number,
) {
  context.save();
  context.translate(x, y);
  context.rotate(-0.018);
  context.strokeStyle = "rgba(48, 27, 17, .38)";
  context.fillStyle = "rgba(48, 27, 17, .2)";
  context.lineWidth = 0.78;
  context.beginPath();
  context.arc(0, 0, radius, 0, Math.PI * 2);
  context.stroke();
  context.beginPath();
  context.moveTo(0, -radius * 0.78);
  context.lineTo(radius * 0.72, radius * 0.48);
  context.lineTo(-radius * 0.72, radius * 0.48);
  context.closePath();
  context.stroke();
  context.beginPath();
  context.arc(0, radius * 0.03, radius * 0.32, 0, Math.PI * 2);
  context.stroke();
  context.font = font(locale, radius * 0.54);
  drawInkLine(context, "I", 0, radius * 0.18, { align: "center", alpha: 0.52, pressure: 0.8 });
  context.restore();
}

function drawDecoratedInitial(
  context: CanvasRenderingContext2D,
  locale: Locale,
  letter: string,
  x: number,
  y: number,
  size: number,
) {
  context.save();
  context.translate(x, y);
  context.rotate(-0.012);
  context.strokeStyle = "rgba(93, 39, 29, .45)";
  context.lineWidth = 0.8;
  context.beginPath();
  context.rect(-size * 0.08, -size * 0.76, size * 0.78, size * 0.9);
  context.stroke();
  context.font = font(locale, size);
  drawInkLine(context, letter, size * 0.3, 0, {
    align: "center",
    color: AWAKENED_INK,
    alpha: 0.8,
    pressure: 0.9,
    absorption: 0.82,
  });
  context.restore();
}

/** Runs `draw` with the origin at (x, y), leaning by `angle` radians. */
function withTilt(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  draw: () => void,
) {
  context.save();
  context.translate(x, y);
  context.rotate(angle);
  draw();
  context.restore();
}

// The title page is set by hand, like the later folios: no two elements share
// a margin, and each leans its own way. Positions are fractions of the page.
const HOME_LAYOUT = {
  wide: {
    volume: { x: 0.15, y: 0.118, angle: -0.012 },
    topFleuron: { x: 0.7, y: 0.13, width: 0.19 },
    title: { x: 0.175, y: 0.365, angle: -0.03 },
    lead: { x: 0.345, y: 0.445, angle: 0.01, width: 0.46 },
    midFleuron: { x: 0.25, y: 0.545, width: 0.17 },
    mark: { x: 0.735, y: 0.63 },
    craftLabel: { x: 0.2, y: 0.665, angle: -0.016 },
    craft: { x: 0.25, y: 0.705, angle: -0.007, width: 0.42 },
    imprint: { x: 0.16, y: 0.888, angle: 0.006, width: 0.62 },
  },
  narrow: {
    volume: { x: 0.115, y: 0.118, angle: -0.016 },
    topFleuron: { x: 0.7, y: 0.168, width: 0.3 },
    title: { x: 0.125, y: 0.325, angle: -0.034 },
    lead: { x: 0.215, y: 0.385, angle: 0.012, width: 0.69 },
    midFleuron: { x: 0.33, y: 0.485, width: 0.26 },
    mark: { x: 0.69, y: 0.585 },
    craftLabel: { x: 0.2, y: 0.695, angle: -0.02 },
    craft: { x: 0.14, y: 0.73, angle: -0.011, width: 0.75 },
    imprint: { x: 0.2, y: 0.882, angle: 0.008, width: 0.7 },
  },
};

function drawHome(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  content: SiteContent,
  locale: Locale,
) {
  const copy = COPY[locale];
  const narrow = width < 700;
  const place = narrow ? HOME_LAYOUT.narrow : HOME_LAYOUT.wide;
  const at = (spot: { x: number; y: number; angle: number }, draw: () => void) =>
    withTilt(context, width * spot.x, height * spot.y, spot.angle, draw);

  context.save();
  at(place.volume, () => {
    context.font = referenceFont(narrow ? 8.6 : 10, 400, true);
    drawInkLine(context, copy.volume, 0, 0, { alpha: 0.56, family: "reference", letterSpacing: 0.045 });
  });
  drawFleuron(context, width * place.topFleuron.x, height * place.topFleuron.y, width * place.topFleuron.width, 19, 0.31);

  // The title page names the author and little else, as a printed one does;
  // the products follow on the next folio.
  at(place.title, () => {
    context.font = displayFont(narrow ? 60 : clamp(72, width * 0.078, 116));
    drawInkLine(context, "Ischca", 0, 0, {
      alpha: 0.95,
      pressure: 0.76,
      absorption: 0.78,
      letterSpacing: 0.012,
      family: "display",
    });
  });
  at(place.lead, () => {
    context.font = font(locale, narrow ? 11 : 13.2);
    drawWrapped(context, content.hero.lead, 0, 0, width * place.lead.width, narrow ? 17 : 21, {
      maxLines: 2,
      color: "rgba(53,31,20,.78)",
      drift: 211,
    });
  });

  drawFleuron(context, width * place.midFleuron.x, height * place.midFleuron.y, width * place.midFleuron.width, 73, 0.26);
  at(place.craftLabel, () => {
    context.font = referenceFont(narrow ? 8.4 : 9.6, 400, true);
    drawInkLine(context, copy.craft.toLocaleUpperCase(), 0, 0, {
      alpha: 0.72,
      color: AWAKENED_INK,
      family: "reference",
      letterSpacing: 0.08,
    });
  });
  at(place.craft, () => {
    context.font = referenceFont(narrow ? 9.6 : 11.4);
    drawWrapped(context, content.hero.craft, 0, 0, width * place.craft.width, narrow ? 15 : 18, {
      maxLines: 2,
      color: "rgba(53,31,20,.8)",
      family: "reference",
      drift: 487,
    });
  });

  drawPrinterMark(context, locale, width * place.mark.x, height * place.mark.y, narrow ? 38 : clamp(46, height * 0.078, 78));
  at(place.imprint, () => {
    context.font = referenceFont(narrow ? 7.8 : 8.6, 400, true);
    const imprint = locale === "ja"
      ? `${content.hero.experienceLabel} ${content.hero.experienceValue}  ·  ${content.hero.focusValue}  ·  ${content.hero.communicationValue}`
      : `${content.hero.experienceValue} EXPERIENCE  ·  ${content.hero.focusValue}  ·  ${content.hero.communicationValue}`;
    drawWrapped(context, imprint, 0, 0, width * place.imprint.width, narrow ? 13 : 14, {
      maxLines: 2,
      color: "rgba(53,31,20,.58)",
      family: "reference",
      drift: 631,
    });
  });
  context.restore();
}

function drawChapterHeader(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  locale: Locale,
  view: ViewId,
  label: string,
  title: string,
  options: { titleX?: number; titleY?: number; kickerX?: number; titleSize?: number; maxWidth?: number } = {},
) {
  const narrow = width < 700;
  context.font = referenceFont(narrow ? 9 : 10, 400, true);
  drawInkLine(context, `${chapterNumber(view)} · ${label.toLocaleUpperCase()}`, width * (options.kickerX ?? (narrow ? 0.16 : 0.13)), height * 0.14, {
    alpha: 0.54,
    family: "reference",
  });
  drawRoughHeading(
    context,
    [title],
    width * (options.titleX ?? (narrow ? 0.16 : 0.145)),
    height * (options.titleY ?? (narrow ? 0.205 : 0.2)),
    options.titleSize ?? (narrow ? 23 : 34),
    locale,
    undefined,
    options.maxWidth,
  );
}

function drawWork(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  content: SiteContent,
  locale: Locale,
) {
  const narrow = width < 700;
  const copy = COPY[locale];
  const positions = narrow
    ? [
        { x: 0.17, y: 0.285, width: 0.68, angle: -0.012 },
        { x: 0.22, y: 0.51, width: 0.65, angle: 0.014 },
        { x: 0.15, y: 0.745, width: 0.7, angle: -0.009 },
      ]
    : [
        { x: 0.15, y: 0.35, width: 0.32, angle: -0.018 },
        { x: 0.56, y: 0.35, width: 0.31, angle: 0.012 },
        { x: 0.27, y: 0.68, width: 0.43, angle: -0.013 },
      ];

  context.save();
  drawChapterHeader(context, width, height, locale, "work", content.navigation.work, content.sections.workTitle, {
    titleY: narrow ? 0.205 : 0.19,
    titleSize: narrow ? 23 : 33,
  });

  // On a phone the areas stack in one column, so a long area pushes the next
  // one down instead of writing over its heading.
  let nextTop = 0;
  content.work.slice(0, 3).forEach((item, index) => {
    const position = positions[index];
    const top = narrow ? Math.max(height * position.y, nextTop) : height * position.y;
    context.save();
    context.translate(width * position.x, top);
    context.rotate(position.angle);
    const inset = narrow ? 17 : 24;
    const entryWidth = width * position.width - inset;
    drawQuillBracket(context, -15, -10, narrow ? 164 : index === 0 ? 225 : 184, 1, 283 + index * 29, index === 0 ? 0.3 : 0.22);
    context.font = referenceFont(narrow ? 8 : 8.7, 400, true);
    drawInkLine(context, `AREA ${ROMAN[index]}`, inset, -9, { alpha: 0.5, family: "reference" });
    context.font = font(locale, narrow ? 13.2 : index === 0 ? 18.5 : 16.5, 400);
    drawInkLine(context, item.title, inset, narrow ? 12 : 14, { maxWidth: entryWidth, alpha: 0.92, pressure: 0.72 });
    drawLooseRule(context, inset, narrow ? 21 : 25, entryWidth * (index === 0 ? 0.93 : 0.84), 293 + index * 17, 0.16);
    context.font = font(locale, narrow ? 8.9 : 10.2);
    const summaryY = drawWrapped(context, item.summary, inset, narrow ? 39 : 45, entryWidth, narrow ? 13.8 : 16, {
      maxLines: narrow ? 2 : index === 0 ? 4 : 3,
      color: INK_SOFT,
    });
    let cursor = drawLedgerField(context, locale, copy.fit, item.fit, inset, summaryY + 3, entryWidth, {
      narrow,
      maxLines: 2,
    });
    cursor = drawLedgerField(context, locale, copy.scope, item.scope, inset, cursor + 1, entryWidth, {
      narrow,
      maxLines: 1,
    });
    cursor = drawLedgerField(context, locale, copy.outcome, item.outcome, inset, cursor + 1, entryWidth, {
      narrow,
      maxLines: narrow ? 1 : 2,
    });
    context.font = referenceFont(narrow ? 7.6 : 8.3, 400, true);
    const stackY = cursor + (narrow ? 2 : 4);
    drawInkLine(context, `${copy.tools.toLocaleUpperCase()} · ${item.stack}`, inset, stackY, {
      alpha: 0.54,
      maxWidth: entryWidth,
      family: "reference",
    });
    nextTop = top + stackY + 30;
    context.restore();
  });
  context.restore();
}

function drawCareer(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  content: SiteContent,
  locale: Locale,
) {
  const narrow = width < 700;
  const positions = narrow
    ? [
        { x: 0.15, y: 0.29, width: 0.58, angle: -0.013, side: -1 },
        { x: 0.3, y: 0.42, width: 0.57, angle: 0.012, side: 1 },
        { x: 0.14, y: 0.55, width: 0.59, angle: -0.01, side: -1 },
        { x: 0.29, y: 0.68, width: 0.58, angle: 0.012, side: 1 },
        { x: 0.16, y: 0.8, width: 0.6, angle: -0.012, side: -1 },
      ]
    : [
        { x: 0.12, y: 0.3, width: 0.31, angle: -0.012, side: -1 },
        { x: 0.55, y: 0.425, width: 0.32, angle: 0.012, side: 1 },
        { x: 0.14, y: 0.55, width: 0.3, angle: -0.01, side: -1 },
        { x: 0.54, y: 0.675, width: 0.32, angle: 0.011, side: 1 },
        { x: 0.16, y: 0.785, width: 0.33, angle: -0.013, side: -1 },
      ];

  context.save();
  drawChapterHeader(context, width, height, locale, "career", content.navigation.career, content.sections.careerTitle, {
    titleY: narrow ? 0.205 : 0.215,
    titleSize: narrow ? 23 : 35,
  });

  context.save();
  context.strokeStyle = "rgba(61,34,20,.28)";
  context.lineWidth = 0.9;
  context.beginPath();
  positions.forEach((position, index) => {
    const stemX = width * (narrow ? 0.5 + (index % 2 === 0 ? -0.035 : 0.035) : 0.49 + (index % 2 === 0 ? -0.02 : 0.025));
    const stemY = height * position.y - (narrow ? 14 : 11);
    if (index === 0) context.moveTo(stemX, stemY - (narrow ? 14 : 9));
    else context.bezierCurveTo(stemX + (index % 2 === 0 ? -18 : 18), stemY - 38, stemX + (index % 2 === 0 ? 12 : -12), stemY - 20, stemX, stemY);
  });
  context.stroke();
  context.restore();

  content.career.slice(0, 5).forEach((item, index) => {
    const position = positions[index];
    const stemX = width * (narrow ? 0.5 + (index % 2 === 0 ? -0.035 : 0.035) : 0.49 + (index % 2 === 0 ? -0.02 : 0.025));
    const stemY = height * position.y - (narrow ? 14 : 11);
    const entryX = width * position.x;
    const branchEnd = position.side < 0 ? entryX + width * position.width + 5 : entryX - 7;
    context.save();
    context.strokeStyle = "rgba(61,34,20,.24)";
    context.lineWidth = 0.65;
    context.beginPath();
    context.moveTo(stemX, stemY);
    context.quadraticCurveTo((stemX + branchEnd) / 2, stemY + (index % 2 ? 8 : -7), branchEnd, stemY + 4);
    context.stroke();
    context.fillStyle = index === 0 ? "rgba(102,42,31,.68)" : "rgba(50,29,18,.52)";
    context.beginPath();
    context.arc(stemX, stemY, index === 0 ? 3 : 2, 0, Math.PI * 2);
    context.fill();
    context.restore();

    context.save();
    context.translate(entryX, height * position.y);
    context.rotate(position.angle);
    const entryWidth = width * position.width;
    context.font = referenceFont(narrow ? 8 : 8.6, 400, true);
    drawInkLine(context, item.period, 0, 0, { alpha: 0.62, family: "reference" });
    context.font = font(locale, narrow ? 12.2 : 14.2);
    drawInkLine(context, item.company, 0, narrow ? 17 : 19, { maxWidth: entryWidth, alpha: 0.92, pressure: 0.7 });
    if (item.project) {
      // A project lead is labelled as such instead of reading as an employer.
      const companyWidth = context.measureText(item.company).width;
      context.font = referenceFont(narrow ? 7.4 : 8, 400, true);
      drawInkLine(context, `· ${content.labels.project.toLocaleUpperCase()}`, companyWidth + 7, narrow ? 17 : 19, {
        alpha: 0.7,
        color: AWAKENED_INK,
        family: "reference",
      });
    }
    context.font = referenceFont(narrow ? 8 : 8.6, 400, true);
    drawInkLine(context, item.role, entryWidth, narrow ? 30 : 32, {
      align: "right",
      maxWidth: entryWidth,
      alpha: 0.62,
      family: "reference",
    });
    context.font = font(locale, narrow ? 8.8 : 9.5);
    const summaryEnd = drawWrapped(context, item.summary, 0, narrow ? 45 : 48, entryWidth, narrow ? 13.6 : 14.6, {
      maxLines: 2,
      color: INK_SOFT,
    });
    if (!narrow) {
      context.font = font(locale, 8.6);
      drawWrapped(context, item.details[0], 8, summaryEnd + 1, entryWidth - 8, 13, {
        maxLines: 1,
        color: "rgba(53,31,20,.64)",
      });
    }
    context.font = referenceFont(narrow ? 7.4 : 7.8, 400, true);
    drawInkLine(context, item.stack, 0, summaryEnd + (narrow ? 3 : 18), {
      maxWidth: entryWidth,
      alpha: 0.5,
      family: "reference",
    });
    // The current role carries the archivist's seal beside its date instead
    // of a seal floating over another entry.
    if (index === 0 && !narrow) {
      drawArchivistSeal(context, locale, entryWidth - 16, -6, 15, locale === "ja" ? "現" : "NOW", true);
    }
    context.restore();
  });
  context.restore();
}

/** Positions of each product entry on the products folio, as stage fractions. */
// Each entry is placed by hand: offset from its neighbours, leaning its own
// way, with its rule, status, body, and stack line starting at different points.
function productSlots(width: number) {
  return width < 700
    ? [
        { x: 0.165, y: 0.298, width: 0.69, angle: -0.013, rule: 0.92, statusInset: 0, bodyIndent: 0, stackIndent: 8 },
        { x: 0.225, y: 0.452, width: 0.645, angle: 0.011, rule: 0.78, statusInset: 6, bodyIndent: 4, stackIndent: 0 },
        { x: 0.145, y: 0.612, width: 0.7, angle: 0.009, rule: 0.88, statusInset: 4, bodyIndent: 3, stackIndent: 10 },
        { x: 0.21, y: 0.772, width: 0.65, angle: -0.012, rule: 0.72, statusInset: 0, bodyIndent: 0, stackIndent: 6 },
      ]
    : [
        { x: 0.15, y: 0.3, width: 0.31, angle: -0.018, rule: 0.94, statusInset: 6, bodyIndent: 0, stackIndent: 10 },
        { x: 0.575, y: 0.348, width: 0.295, angle: 0.013, rule: 0.8, statusInset: 18, bodyIndent: 8, stackIndent: 2 },
        { x: 0.205, y: 0.625, width: 0.31, angle: 0.012, rule: 0.88, statusInset: 0, bodyIndent: 5, stackIndent: 14 },
        { x: 0.6, y: 0.67, width: 0.285, angle: -0.015, rule: 0.74, statusInset: 12, bodyIndent: 0, stackIndent: 8 },
      ];
}

/** Baseline offsets inside a product entry, shared by the canvas and its links. */
function productMetrics(narrow: boolean) {
  return narrow
    ? { name: 20, rule: 27, tagline: 41, taglineLines: 2, leading: 14, highlight: 0, stack: 71, links: 79 }
    : { name: 26, rule: 34, tagline: 53, taglineLines: 3, leading: 16.5, highlight: 106, stack: 144, links: 153 };
}

function productLinkRows(content: SiteContent, width: number, height: number): ProductLinkRow[] {
  const narrow = width < 700;
  const metrics = productMetrics(narrow);
  return productSlots(width).slice(0, content.products.length).map((slot, index) => ({
    product: content.products[index].name,
    links: content.products[index].links,
    x: slot.x + (slot.stackIndent - Math.sin(slot.angle) * metrics.links) / Math.max(1, width),
    y: slot.y + (Math.cos(slot.angle) * metrics.links) / Math.max(1, height),
    angle: slot.angle,
  }));
}

function contactSpots(width: number): ActionSpot[] {
  const narrow = width < 700;
  const positions = narrow
    ? [
        [0.18, 0.62],
        [0.53, 0.68],
        [0.2, 0.76],
        [0.57, 0.82],
      ]
    : [
        [0.17, 0.68],
        [0.36, 0.76],
        [0.62, 0.72],
        [0.79, 0.64],
      ];
  return SOCIAL_LINKS.slice(0, positions.length).map((link, index) => ({
    ...link,
    x: positions[index][0],
    y: positions[index][1],
    width: narrow ? 0.26 : 0.12,
    height: 0.065,
  }));
}

function drawProductEmblem(
  context: CanvasRenderingContext2D,
  emblem: ProductEmblem,
  x: number,
  y: number,
  radius: number,
) {
  const r = radius;
  context.save();
  context.translate(x, y);
  context.rotate(-0.04);
  context.strokeStyle = "rgba(102, 42, 31, .6)";
  context.fillStyle = "rgba(102, 42, 31, .55)";
  context.lineWidth = 0.95;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.beginPath();
  if (emblem === "lens") {
    // A capture reticle: the spot a tester marks on a real device.
    context.arc(0, 0, r * 0.62, 0, Math.PI * 2);
    context.moveTo(0, -r);
    context.lineTo(0, -r * 0.4);
    context.moveTo(0, r * 0.4);
    context.lineTo(0, r);
    context.moveTo(-r, 0);
    context.lineTo(-r * 0.4, 0);
    context.moveTo(r * 0.4, 0);
    context.lineTo(r, 0);
    context.stroke();
    context.beginPath();
    context.arc(0, 0, r * 0.13, 0, Math.PI * 2);
    context.fill();
  } else if (emblem === "quill") {
    // A quill above the line it has written.
    context.moveTo(r * 0.78, -r * 0.95);
    context.bezierCurveTo(-r * 0.08, -r * 0.72, -r * 0.55, -r * 0.08, -r * 0.62, r * 0.66);
    context.moveTo(r * 0.78, -r * 0.95);
    context.bezierCurveTo(r * 0.6, -r * 0.18, r * 0.05, r * 0.28, -r * 0.48, r * 0.4);
    context.moveTo(-r, r * 0.92);
    context.bezierCurveTo(-r * 0.3, r * 0.84, r * 0.3, r * 0.98, r, r * 0.9);
    context.stroke();
  } else if (emblem === "prism") {
    // One beam entering a prism and leaving as separated changes.
    context.moveTo(0, -r * 0.74);
    context.lineTo(r * 0.68, r * 0.55);
    context.lineTo(-r * 0.68, r * 0.55);
    context.closePath();
    context.moveTo(-r * 1.05, r * 0.14);
    context.lineTo(-r * 0.31, -r * 0.02);
    context.moveTo(r * 0.33, 0);
    context.lineTo(r * 1.05, -r * 0.36);
    context.moveTo(r * 0.36, r * 0.08);
    context.lineTo(r * 1.06, r * 0.06);
    context.moveTo(r * 0.38, r * 0.16);
    context.lineTo(r * 1.02, r * 0.46);
    context.stroke();
  } else {
    // A value flowing forward into the operations that consume it.
    context.moveTo(-r, r * 0.3);
    context.bezierCurveTo(-r * 0.55, r * 0.28, -r * 0.35, -r * 0.05, 0, -r * 0.05);
    context.bezierCurveTo(r * 0.35, -r * 0.05, r * 0.5, -r * 0.6, r, -r * 0.6);
    context.moveTo(0, -r * 0.05);
    context.bezierCurveTo(r * 0.35, -r * 0.02, r * 0.55, r * 0.55, r, r * 0.55);
    context.stroke();
    [[-r, r * 0.3], [r, -r * 0.6], [r, r * 0.55]].forEach(([px, py]) => {
      context.beginPath();
      context.arc(px, py, 1.6, 0, Math.PI * 2);
      context.fill();
    });
  }
  context.restore();
}

function drawProducts(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  content: SiteContent,
  locale: Locale,
) {
  const narrow = width < 700;
  const copy = COPY[locale];
  const metrics = productMetrics(narrow);

  context.save();
  drawChapterHeader(context, width, height, locale, "products", content.navigation.products, content.sections.productsTitle, {
    titleY: narrow ? 0.205 : 0.2,
    titleSize: narrow ? 23 : 34,
  });

  productSlots(width).slice(0, content.products.length).forEach((slot, index) => {
    const product = content.products[index];
    const entryWidth = width * slot.width;
    context.save();
    context.translate(width * slot.x, height * slot.y);
    context.rotate(slot.angle);
    drawProductEmblem(context, product.emblem, narrow ? -24 : -34, narrow ? 12 : 16, narrow ? 10 : 14);

    context.font = referenceFont(narrow ? 8 : 8.8, 400, true);
    drawInkLine(context, `${ROMAN[index]} · ${product.kind}`, 0, 0, {
      alpha: 0.62,
      maxWidth: entryWidth,
      family: "reference",
    });
    context.font = displayFont(narrow ? 18 : 23);
    drawInkLine(context, product.name, 0, metrics.name, {
      alpha: 0.94,
      maxWidth: entryWidth * 0.62,
      pressure: 0.74,
      family: "display",
    });
    context.font = referenceFont(narrow ? 7.8 : 8.6, 400, true);
    drawInkLine(context, product.status, entryWidth - slot.statusInset, metrics.name, {
      align: "right",
      alpha: 0.78,
      color: AWAKENED_INK,
      maxWidth: entryWidth * 0.38,
      family: "reference",
    });
    drawLooseRule(context, 0, metrics.rule, entryWidth * slot.rule, 311 + index * 23, 0.2);

    context.font = font(locale, narrow ? 9.4 : 10.4);
    drawWrapped(context, product.tagline, slot.bodyIndent, metrics.tagline, entryWidth - slot.bodyIndent, metrics.leading, {
      maxLines: metrics.taglineLines,
      color: INK_SOFT,
      drift: 401 + index * 13,
    });
    if (!narrow && product.highlights[0]) {
      context.save();
      context.fillStyle = "rgba(102, 42, 31, .55)";
      context.translate(3 + slot.bodyIndent, metrics.highlight - 3.6);
      context.rotate(Math.PI / 4);
      context.fillRect(-1.8, -1.8, 3.6, 3.6);
      context.restore();
      context.font = font(locale, 9.4);
      drawWrapped(context, product.highlights[0], 12 + slot.bodyIndent, metrics.highlight, entryWidth - 12 - slot.bodyIndent, 14.5, {
        maxLines: 2,
        color: "rgba(53,31,20,.66)",
        drift: 523 + index * 17,
      });
    }
    context.font = referenceFont(narrow ? 7.8 : 8.4, 400, true);
    drawInkLine(context, `${copy.tools.toLocaleUpperCase()} · ${product.stack.join(" / ")}`, slot.stackIndent, metrics.stack, {
      alpha: 0.58,
      maxWidth: entryWidth - slot.stackIndent,
      family: "reference",
    });
    context.restore();
  });
  context.restore();
}

function drawContact(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  content: SiteContent,
  locale: Locale,
) {
  const narrow = width < 700;
  const copy = COPY[locale];
  const spots = contactSpots(width);
  const letter = content.sections.contactLetter;
  context.save();
  drawChapterHeader(context, width, height, locale, "contact", content.navigation.contact, content.sections.contactTitle, {
    titleY: narrow ? 0.205 : 0.215,
    titleSize: narrow ? 23 : 35,
  });

  context.save();
  context.translate(width * (narrow ? 0.21 : 0.23), height * (narrow ? 0.34 : 0.36));
  context.rotate(-0.012);
  drawDecoratedInitial(context, locale, letter.slice(0, 1), narrow ? -28 : -38, narrow ? 17 : 21, narrow ? 30 : 42);
  context.font = font(locale, narrow ? 11.5 : 14);
  const openingEnd = drawWrapped(context, letter.slice(1), 0, 0, width * (narrow ? 0.63 : 0.45), narrow ? 20 : 23, {
    maxLines: narrow ? 5 : 3,
    color: INK_SOFT,
  });
  context.font = font(locale, narrow ? 9.4 : 10.6);
  drawWrapped(
    context,
    `${content.hero.focusValue} · ${content.hero.communicationValue}`,
    width * (narrow ? 0.07 : 0.08),
    openingEnd + (narrow ? 16 : 21),
    width * (narrow ? 0.55 : 0.37),
    narrow ? 16 : 18,
    { maxLines: 3, color: "rgba(53,31,20,.64)" },
  );
  context.font = handFont(locale, narrow ? 15 : 19);
  drawInkLine(context, copy.signature, width * (narrow ? 0.38 : 0.39), openingEnd + (narrow ? 72 : 80), {
    alpha: 0.78,
    align: "center",
  });
  context.restore();

  drawArchivistSeal(context, locale, width * (narrow ? 0.76 : 0.76), height * (narrow ? 0.5 : 0.43), narrow ? 34 : 55, "I", true);
  context.font = referenceFont(narrow ? 7.6 : 8.4, 400, true);
  drawInkLine(context, "PROFILES & CONTACT", width * (narrow ? 0.17 : 0.14), height * (narrow ? 0.575 : 0.61), {
    alpha: 0.5,
    family: "reference",
  });

  spots.forEach((spot, index) => {
    const angle = narrow ? (index % 2 === 0 ? -0.035 : 0.03) : (index - 1.5) * 0.025;
    const centerX = width * (spot.x + spot.width / 2);
    const centerY = height * (spot.y + spot.height * 0.5);
    drawArchivistSeal(context, locale, centerX, centerY, narrow ? 23 : 27, ["GH", "in", "U", "X"][index] ?? "·");
    context.save();
    context.translate(centerX, centerY + (narrow ? 35 : 41));
    context.rotate(angle);
    context.font = font(locale, narrow ? 11.5 : 14);
    drawInkLine(context, spot.label, 0, 0, { align: "center", alpha: 0.9 });
    context.font = referenceFont(narrow ? 7.4 : 8, 400, true);
    drawInkLine(context, locale === "ja" ? "リンクを開く" : "open link", 0, narrow ? 14 : 16, { align: "center", alpha: 0.5, family: "reference" });
    context.restore();
  });
  context.restore();
}

function drawChapter(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  active: number,
  content: SiteContent,
  locale: Locale,
  phase: number,
) {
  context.save();
  context.globalAlpha = clamp(0, phase, 1);
  const drift = (1 - phase) * 3.5;
  context.translate(drift, -drift * 0.28);
  context.filter = phase < 0.98 ? `blur(${(1 - phase) * 0.8}px)` : "none";
  const view = VIEW_IDS[active] ?? "home";
  if (view === "products") drawProducts(context, width, height, content, locale);
  else if (view === "work") drawWork(context, width, height, content, locale);
  else if (view === "career") drawCareer(context, width, height, content, locale);
  else if (view === "contact") drawContact(context, width, height, content, locale);
  else drawHome(context, width, height, content, locale);
  context.restore();
}

/** What a scroll-driven page turn puts on the vellum at its current progress. */
type PageTurnFrame = {
  /** The chapter on the page. */
  chapter: number;
  /** Ink presence handed to drawChapter. */
  phase: number;
  /** Scorch level for the parchment shader; 1 is settled ink. */
  scorch: number;
  /** How far the fibres have drunk the old ink; 0 leaves it alone. */
  absorption: number;
  /** Height-field ripple of the parchment. */
  ripple: number;
};

function pageTurnFrame(state: VisualState): PageTurnFrame {
  const transition = state.palimpsest;
  if (transition.from === transition.to || transition.progress <= 0.001) {
    return { chapter: state.active, phase: state.chapterPhase, scorch: 1, absorption: 0, ripple: 0 };
  }
  const progress = clamp(0, transition.progress, 1);
  // The page does not slide or crossfade. The old pigment is first taken back
  // into the fibres; after a quiet interval the next chapter rises with the
  // title page's scorch, so every page arrives the way the first one did.
  if (progress < 0.5) {
    return {
      chapter: transition.from,
      phase: 1 - smoothstep(0.04, 0.45, progress),
      scorch: 1,
      absorption: smoothstep(0.02, 0.48, progress),
      ripple: Math.sin(progress * 2 * Math.PI) * 0.16,
    };
  }
  return { chapter: transition.to, phase: 1, scorch: smoothstep(0.55, 0.98, progress), absorption: 0, ripple: 0 };
}

function absorbPalimpsestInk(
  context: CanvasRenderingContext2D,
  strength: number,
  paperAbsorption: CanvasImageSource,
  capillaryMasks: readonly CanvasImageSource[],
) {
  if (strength <= 0.01) return;

  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalCompositeOperation = "destination-out";

  // Reuse the paper-fixed resistance map so the same pores repeatedly drink
  // the ink instead of showing an unrelated screen-space dissolve pattern.
  context.globalAlpha = strength * 0.62;
  context.drawImage(paperAbsorption, 0, 0, context.canvas.width, context.canvas.height);
  const maskPosition = strength * Math.max(0, capillaryMasks.length - 1);
  const lowerIndex = Math.floor(maskPosition);
  const upperIndex = Math.min(capillaryMasks.length - 1, lowerIndex + 1);
  const interpolation = maskPosition - lowerIndex;
  const lowerMask = capillaryMasks[lowerIndex];
  const upperMask = capillaryMasks[upperIndex];
  if (lowerMask) {
    context.globalAlpha = 0.96 * (1 - interpolation);
    context.drawImage(lowerMask, 0, 0, context.canvas.width, context.canvas.height);
  }
  if (upperMask && upperIndex !== lowerIndex && interpolation > 0.001) {
    context.globalAlpha = 0.96 * interpolation;
    context.drawImage(upperMask, 0, 0, context.canvas.width, context.canvas.height);
  }
  context.restore();
}

/**
 * The radius a pool is heading for. A held nib keeps filling it; once the nib
 * moves off or lifts, the wet ink wicks a little further and stops.
 */
function inkPoolTarget(pool: InkPool, now: number) {
  const filling = Math.max(0, (pool.settledAt ?? now) - pool.born);
  const filled = INK_POOL_MIN + INK_POOL_GROWTH * (1 - Math.exp(-filling / INK_POOL_FILL_MS));
  if (pool.settledAt === null) return filled;
  return (pool.dropped ? Math.max(filled, INK_DROP_RADIUS) : filled) * INK_POOL_WICK;
}

/**
 * A dot of the same iron-gall ink as the strokes. It goes through the same
 * absorption and groove passes afterwards, so a click and a line read as
 * marks from one nib. It stays a small, closed dot: threads of ink running
 * out from it made it look like an insect.
 */
function drawInkPool(context: CanvasRenderingContext2D, x: number, y: number, pool: InkPool) {
  const radius = pool.radius;
  if (radius < 0.55) return;
  const seed = pool.seed;
  // The skin's grain pulls the edge slightly out of round.
  const lobes = 24;
  const outline = (scale: number) => {
    const edge = (index: number) => {
      const angle = index / lobes * Math.PI * 2;
      const wobble = 1
        + Math.sin(angle * 3 + seed * 1.7) * 0.04
        + Math.sin(angle * 5 + seed * 0.61) * 0.025
        + (hash(seed * 31 + (index % lobes)) - 0.5) * 0.05;
      return { x: x + Math.cos(angle) * radius * scale * wobble, y: y + Math.sin(angle) * radius * scale * wobble * 0.94 };
    };
    const path = new Path2D();
    let current = edge(0);
    const last = edge(lobes - 1);
    path.moveTo((last.x + current.x) / 2, (last.y + current.y) / 2);
    for (let index = 0; index < lobes; index += 1) {
      const next = edge(index + 1);
      path.quadraticCurveTo(current.x, current.y, (current.x + next.x) / 2, (current.y + next.y) / 2);
      current = next;
    }
    path.closePath();
    return path;
  };

  context.save();
  context.globalCompositeOperation = "source-over";
  // A faint margin where the ink has soaked into the skin around the dot.
  context.fillStyle = "rgba(45, 28, 19, .16)";
  context.fill(outline(1.32));
  context.fillStyle = "rgba(45, 28, 19, .72)";
  context.fill(outline(1));
  context.restore();
}

function drawInkStroke(context: CanvasRenderingContext2D, points: InkPoint[]) {
  const pool = points[0]?.pool;
  if (pool) drawInkPool(context, points[0].x, points[0].y, pool);
  if (points.length < 2) return;
  const midpoint = (left: InkPoint, right: InkPoint) => ({ x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 });
  context.save();
  context.globalCompositeOperation = "source-over";
  context.lineCap = "butt";
  context.lineJoin = "round";

  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    const before = points[Math.max(0, index - 2)];
    const from = midpoint(before, previous);
    const to = midpoint(previous, current);
    const density = 0.65 + hash(index + 1411) * 0.15;
    const grain = (hash(Math.floor(current.x * 0.13) + Math.floor(current.y * 0.17) * 31) - 0.5);

    // The core and feather stay dry here.  A single paper-fixed absorption
    // pass is applied to every letter, illustration and inscription later.
    context.strokeStyle = `rgba(45, 28, 19, ${density})`;
    context.lineWidth = Math.max(.82, current.width * .58 + grain * .16);
    context.beginPath();
    context.moveTo(from.x, from.y);
    context.quadraticCurveTo(previous.x, previous.y, to.x, to.y);
    context.stroke();

    if (index % 2 === 0) {
      context.save();
      context.globalAlpha = .18 + hash(index + 33) * .07;
      context.strokeStyle = "#2d1c13";
      context.lineWidth = Math.max(.28, current.width * .14);
      const ox = (hash(index + 53) - .5) * 1.15;
      const oy = (hash(index + 71) - .5) * .75;
      context.beginPath();
      context.moveTo(from.x + ox, from.y + oy);
      context.quadraticCurveTo(previous.x + ox, previous.y + oy, to.x + ox, to.y + oy);
      context.stroke();
      context.restore();
    }

    if (index % 7 === 0) {
      context.fillStyle = "rgba(45,28,19,.13)";
      const radius = Math.max(.22, current.width * .1);
      context.beginPath();
      context.ellipse(
        current.x + (hash(index) - .5) * 1.8,
        current.y + (hash(index + 9) - .5) * 1.2,
        radius * 1.7,
        radius,
        hash(index + 21) * Math.PI,
        0,
        Math.PI * 2,
      );
      context.fill();
    }
  }
  context.restore();
}

/**
 * Everything the reader has written on this folio. It is drawn before a page
 * turn drinks the old ink, so the reader's marks drain with the page they
 * were written on.
 */
function drawUserInk(context: CanvasRenderingContext2D, state: VisualState, layer: InkSurfaceLayer) {
  const { draining } = state;
  if (draining.marks.length > 0 && draining.strength < 1) {
    if (!layer.drain) {
      layer.drain = document.createElement("canvas");
      layer.drain.width = layer.canvas.width;
      layer.drain.height = layer.canvas.height;
    }
    const drainContext = layer.drain.getContext("2d");
    if (drainContext) {
      drainContext.setTransform(1, 0, 0, 1, 0, 0);
      drainContext.clearRect(0, 0, layer.drain.width, layer.drain.height);
      drainContext.setTransform(layer.dpr, 0, 0, layer.dpr, 0, 0);
      draining.marks.forEach((stroke) => drawInkStroke(drainContext, stroke));
      // The same pores and capillaries that take back a turned page.
      absorbPalimpsestInk(drainContext, draining.strength, layer.absorption, layer.capillary);
      context.save();
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.globalAlpha = 1 - smoothstep(0.08, 1, draining.strength);
      context.drawImage(layer.drain, 0, 0);
      context.restore();
    }
  }
  state.marks.forEach((stroke) => drawInkStroke(context, stroke));
  state.ritualStrokes.forEach((stroke) => drawInkStroke(context, stroke));
  drawInkStroke(context, state.points);
}

/** Where the scroll arrow sits: the foot of the vellum, below every folio's text. */
function scrollArrowPlacement(size: CanvasSize) {
  const bounds = paperBounds(size.width, size.height);
  const narrow = size.width < 700;
  const length = narrow ? 28 : 40;
  return {
    centerX: size.width / 2,
    tipY: bounds.y + bounds.height - (narrow ? 16 : 24),
    length,
  };
}

/**
 * The emptiest stretch of vellum on the settled folio, for the circle hint.
 * Ink, text links and the arrow's place all count as occupied. Returns null
 * when no circle large enough for the ritual fits.
 */
function findOpenVellum(inkCanvas: HTMLCanvasElement, size: CanvasSize, blocked: ScorchHintBox[]) {
  const narrow = size.width < 700;
  // Fine enough that a hairline seal still marks its cells as written.
  const cell = 3;
  const columns = Math.max(1, Math.floor(size.width / cell));
  const rows = Math.max(1, Math.floor(size.height / cell));
  const probe = document.createElement("canvas");
  probe.width = columns;
  probe.height = rows;
  const context = probe.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  // A scaled draw samples only a few source pixels per cell and can step over
  // a hairline. Nine draws, shifted by a third of a cell each way, see every
  // part of every cell.
  context.imageSmoothingEnabled = true;
  for (let shiftY = -1; shiftY <= 1; shiftY += 1) {
    for (let shiftX = -1; shiftX <= 1; shiftX += 1) {
      context.drawImage(inkCanvas, shiftX / 3, shiftY / 3, columns, rows);
    }
  }
  const pixels = context.getImageData(0, 0, columns, rows).data;
  const bounds = paperBounds(size.width, size.height);
  const inset = 16;
  const distance = new Float32Array(columns * rows);
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const x = (column + 0.5) * cell;
      const y = (row + 0.5) * cell;
      const index = row * columns + column;
      const outside = x < bounds.x + inset
        || x > bounds.x + bounds.width - inset
        || y < bounds.y + inset
        || y > bounds.y + bounds.height - inset;
      const covered = blocked.some((box) => x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height);
      distance[index] = outside || covered || pixels[index * 4 + 3] > 3 ? 0 : Number.POSITIVE_INFINITY;
    }
  }
  // Two-pass chamfer distance in cells: 1 across, √2 diagonally.
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const index = row * columns + column;
      let value = distance[index];
      if (value === 0) continue;
      if (column > 0) value = Math.min(value, distance[index - 1] + 1);
      if (row > 0) {
        value = Math.min(value, distance[index - columns] + 1);
        if (column > 0) value = Math.min(value, distance[index - columns - 1] + Math.SQRT2);
        if (column < columns - 1) value = Math.min(value, distance[index - columns + 1] + Math.SQRT2);
      }
      distance[index] = value;
    }
  }
  for (let row = rows - 1; row >= 0; row -= 1) {
    for (let column = columns - 1; column >= 0; column -= 1) {
      const index = row * columns + column;
      let value = distance[index];
      if (value === 0) continue;
      if (column < columns - 1) value = Math.min(value, distance[index + 1] + 1);
      if (row < rows - 1) {
        value = Math.min(value, distance[index + columns] + 1);
        if (column < columns - 1) value = Math.min(value, distance[index + columns + 1] + Math.SQRT2);
        if (column > 0) value = Math.min(value, distance[index + columns - 1] + Math.SQRT2);
      }
      distance[index] = value;
    }
  }
  const preferredX = size.width * (narrow ? 0.5 : 0.64);
  const preferredY = size.height * (narrow ? 0.62 : 0.56);
  const pick = (minimumRadius: number, maximumRadius: number, padding: number) => {
    // Beyond a little more than the largest circle needs, more room adds
    // nothing; among such spots, the one nearest where a hand would naturally
    // draw wins.
    const enough = maximumRadius + padding + 24;
    let bestScore = Number.NEGATIVE_INFINITY;
    let best: { x: number; y: number; clearance: number } | null = null;
    for (let index = 0; index < distance.length; index += 1) {
      const clearance = distance[index] * cell;
      if (!(clearance > minimumRadius + padding)) continue;
      const x = (index % columns + 0.5) * cell;
      const y = (Math.floor(index / columns) + 0.5) * cell;
      const score = Math.min(clearance, enough) - Math.hypot(x - preferredX, y - preferredY) * 0.015;
      if (score > bestScore) {
        bestScore = score;
        best = { x, y, clearance };
      }
    }
    return best && { x: best.x, y: best.y, radius: Math.min(maximumRadius, best.clearance - padding) };
  };
  // First with room for the stain, the end barb and enough air that the
  // circle reads as an invitation. A crowded folio still gets one, with less
  // air; its smallest circle is still large enough for the ritual to read.
  return pick(narrow ? 34 : 48, narrow ? 50 : 72, narrow ? 30 : 44)
    ?? pick(narrow ? 29 : 40, narrow ? 44 : 60, narrow ? 12 : 20);
}

function sigilPoints(points: InkPoint[]) {
  if (points.length <= 9) return points;
  return Array.from({ length: 9 }, (_, index) => {
    const pointIndex = Math.round(index * (points.length - 1) / 8);
    return points[pointIndex];
  });
}

function normalizedAngleDelta(from: number, to: number) {
  let delta = to - from;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

function circleFromGesture(points: InkPoint[], width: number, height: number, serial: number): Octagram | null {
  if (points.length < 18) return null;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let pathLength = 0;
  points.forEach((point, index) => {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
    if (index > 0) pathLength += Math.hypot(point.x - points[index - 1].x, point.y - points[index - 1].y);
  });
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const minimumSpan = Math.min(spanX, spanY);
  const maximumSpan = Math.max(spanX, spanY);
  if (minimumSpan < 54 || maximumSpan > Math.min(width, height) * 0.62) return null;
  if (minimumSpan / Math.max(1, maximumSpan) < 0.62) return null;

  const centerX = (minX + maxX) * 0.5;
  const centerY = (minY + maxY) * 0.5;
  const radii = points.map((point) => Math.hypot(point.x - centerX, point.y - centerY));
  const radius = radii.reduce((sum, value) => sum + value, 0) / radii.length;
  const radialVariance = Math.sqrt(radii.reduce((sum, value) => sum + (value - radius) ** 2, 0) / radii.length) / Math.max(1, radius);
  const closure = Math.hypot(points[0].x - points.at(-1)!.x, points[0].y - points.at(-1)!.y) / Math.max(1, radius * 2);
  if (radialVariance > 0.34 || closure > 0.34 || pathLength < radius * 4.15) return null;

  let signedSweep = 0;
  let reversedSweep = 0;
  let lastAngle = Math.atan2(points[0].y - centerY, points[0].x - centerX);
  for (let index = 1; index < points.length; index += 1) {
    const angle = Math.atan2(points[index].y - centerY, points[index].x - centerX);
    const delta = normalizedAngleDelta(lastAngle, angle);
    signedSweep += delta;
    reversedSweep += Math.abs(delta);
    lastAngle = angle;
  }
  if (Math.abs(signedSweep) < Math.PI * 1.45 || Math.abs(signedSweep) / Math.max(0.001, reversedSweep) < 0.55) return null;

  return {
    x: centerX / Math.max(1, width),
    y: centerY / Math.max(1, height),
    radius: clamp(0.055, radius / Math.max(1, Math.min(width, height)), 0.23),
    rotation: Math.atan2(points[0].y - centerY, points[0].x - centerX) - Math.PI * 0.5,
    serial,
  };
}

function octagramVertices(sigil: Octagram, width: number, height: number) {
  const centerX = sigil.x * width;
  const centerY = sigil.y * height;
  const radius = sigil.radius * Math.min(width, height);
  return Array.from({ length: 8 }, (_, index) => {
    const irregularity = 0.975 + hash(sigil.serial * 41 + index * 17) * 0.05;
    const pointRadius = radius * irregularity;
    const angle = sigil.rotation - Math.PI * 0.5 + index * Math.PI / 4;
    return {
      x: centerX + Math.cos(angle) * pointRadius,
      y: centerY + Math.sin(angle) * pointRadius,
    };
  });
}

function crossedOctagramOrder(vertexCount: number) {
  return Array.from({ length: vertexCount }, (_, index) => (index * 3) % vertexCount);
}

function pointSegmentProjection(point: InkPoint, start: { x: number; y: number }, end: { x: number; y: number }) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const position = lengthSquared <= 0.0001
    ? 0
    : clamp(0, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared, 1);
  return {
    position,
    distance: Math.hypot(point.x - (start.x + dx * position), point.y - (start.y + dy * position)),
  };
}

function gesturesTraceOctagram(strokes: InkPoint[][], sigil: Octagram, width: number, height: number) {
  if (strokes.reduce((sum, stroke) => sum + stroke.length, 0) < 12) return false;
  const vertices = octagramVertices(sigil, width, height);
  const order = crossedOctagramOrder(vertices.length);
  const radius = sigil.radius * Math.min(width, height);
  const tolerance = clamp(6, radius * 0.09, 11);
  const binsPerSegment = 6;
  const coverage = order.map(() => new Set<number>());
  let nearLength = 0;
  let totalLength = 0;
  const expectedLength = order.reduce((sum, vertexIndex, index) => {
    const start = vertices[vertexIndex];
    const end = vertices[order[(index + 1) % order.length]];
    return sum + Math.hypot(end.x - start.x, end.y - start.y);
  }, 0);
  strokes.forEach((stroke) => {
    for (let pointIndex = 1; pointIndex < stroke.length; pointIndex += 1) {
      const point = stroke[pointIndex];
      const previous = stroke[pointIndex - 1];
      const stepLength = Math.hypot(point.x - previous.x, point.y - previous.y);
      totalLength += stepLength;
      let nearest = Number.POSITIVE_INFINITY;
      let nearestSegment = -1;
      let nearestPosition = 0;
      order.forEach((vertexIndex, index) => {
        const start = vertices[vertexIndex];
        const end = vertices[order[(index + 1) % order.length]];
        const projection = pointSegmentProjection(point, start, end);
        if (projection.distance < nearest) {
          nearest = projection.distance;
          nearestSegment = index;
          nearestPosition = projection.position;
        }
      });
      if (nearest <= tolerance) {
        nearLength += stepLength;
        coverage[nearestSegment]?.add(Math.min(binsPerSegment - 1, Math.floor(nearestPosition * binsPerSegment)));
      }
    }
  });
  const substantiallyTraced = coverage.filter((bins) => bins.size >= 4).length;
  const totalCoverage = coverage.reduce((sum, bins) => sum + bins.size, 0) / (coverage.length * binsPerSegment);
  return (
    totalLength > expectedLength * 0.76
    && nearLength / Math.max(1, totalLength) > 0.84
    && substantiallyTraced === coverage.length
    && totalCoverage > 0.72
  );
}

type HintLightSampler = {
  size: number;
  output: HTMLCanvasElement;
  outputContext: CanvasRenderingContext2D;
  outputPixels: ImageData;
  heightPixels: Uint8ClampedArray;
  inkPixels: Uint8ClampedArray;
};

const HINT_LIGHT_SAMPLERS = new WeakMap<HTMLCanvasElement, HintLightSampler>();

function hintLightSampler(target: HTMLCanvasElement) {
  const cached = HINT_LIGHT_SAMPLERS.get(target);
  if (cached) return cached;
  const sampleSize = 58;
  const output = document.createElement("canvas");
  output.width = output.height = sampleSize;
  const outputContext = output.getContext("2d");
  if (!outputContext) return null;
  const sampler = {
    size: sampleSize,
    output,
    outputContext,
    outputPixels: outputContext.createImageData(sampleSize, sampleSize),
    heightPixels: new Uint8ClampedArray(sampleSize * sampleSize * 4),
    inkPixels: new Uint8ClampedArray(sampleSize * sampleSize * 4),
  };
  HINT_LIGHT_SAMPLERS.set(target, sampler);
  return sampler;
}

/**
 * CPU copies of the paper height and the ink, for the ritual's light.
 * Sampling the GPU canvases directly read them back on every frame, which
 * stalled the GPU for 50–90 ms each time; they are read once per ritual, and
 * the ink again only when a stroke is added.
 */
type HintLightSource = {
  heights: Uint8ClampedArray;
  inks: Uint8ClampedArray;
  columns: number;
  rows: number;
  inkStale: boolean;
};
const HINT_LIGHT_SOURCES = new WeakMap<InkSurfaceLayer, HintLightSource>();

function readHalf(source: HTMLCanvasElement, columns: number, rows: number) {
  const canvas = document.createElement("canvas");
  canvas.width = columns;
  canvas.height = rows;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return new Uint8ClampedArray(columns * rows * 4);
  context.drawImage(source, 0, 0, columns, rows);
  return context.getImageData(0, 0, columns, rows).data;
}

/**
 * The CPU copies the light reads from. Ink marked stale is read back again
 * first, unless the caller is content with the ink as it was a stroke ago, as
 * the bursts and the verso's still of the light are: a read back while a
 * burst plays waits for every frame the GPU has queued.
 */
function hintLightSource(material: InkSurfaceLayer, refreshInk = true) {
  let source = HINT_LIGHT_SOURCES.get(material);
  if (!source) {
    // Half the device resolution is still finer than the light's patch.
    const columns = Math.max(1, Math.round(material.surface.width / 2));
    const rows = Math.max(1, Math.round(material.surface.height / 2));
    source = {
      heights: readHalf(material.surface, columns, rows),
      inks: readHalf(material.canvas, columns, rows),
      columns,
      rows,
      inkStale: false,
    };
    HINT_LIGHT_SOURCES.set(material, source);
  } else if (source.inkStale && refreshInk) {
    source.inks = readHalf(material.canvas, source.columns, source.rows);
    source.inkStale = false;
  }
  return source;
}

/** The ink changed (a stroke was traced); the light reads it again next frame. */
function markHintLightInkStale(material: InkSurfaceLayer) {
  const source = HINT_LIGHT_SOURCES.get(material);
  if (source) source.inkStale = true;
}

function drawPhysicalHintLight(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  head: { x: number; y: number },
  radius: number,
  material: InkSurfaceLayer | null,
  intensity = 1,
  refreshInk = true,
) {
  if (!material) return;
  const sampler = hintLightSampler(context.canvas);
  if (!sampler) return;
  const patchRadius = clamp(24, radius * 0.34, 44);
  const source = hintLightSource(material, refreshInk);
  const sourceScaleX = source.columns / Math.max(1, width);
  const sourceScaleY = source.rows / Math.max(1, height);
  const sourceX = (head.x - patchRadius) * sourceScaleX;
  const sourceY = (head.y - patchRadius) * sourceScaleY;
  const sourceStep = patchRadius * 2 / sampler.size;
  // The patch is sampled straight from the CPU copies, nearest texel.
  const heightPixels = sampler.heightPixels;
  const inkPixels = sampler.inkPixels;
  for (let y = 0; y < sampler.size; y += 1) {
    const row = Math.floor(sourceY + (y + 0.5) * sourceStep * sourceScaleY);
    for (let x = 0; x < sampler.size; x += 1) {
      const column = Math.floor(sourceX + (x + 0.5) * sourceStep * sourceScaleX);
      const target = (y * sampler.size + x) * 4;
      if (row < 0 || column < 0 || row >= source.rows || column >= source.columns) {
        heightPixels[target + 3] = 0;
        inkPixels[target + 3] = 0;
        continue;
      }
      const from = (row * source.columns + column) * 4;
      heightPixels[target] = source.heights[from];
      heightPixels[target + 3] = source.heights[from + 3];
      inkPixels[target + 3] = source.inks[from + 3];
    }
  }
  const output = sampler.outputPixels.data;
  const midpoint = (sampler.size - 1) * 0.5;
  const readHeight = (x: number, y: number, fallback: number) => {
    const clampedX = Math.max(0, Math.min(sampler.size - 1, x));
    const clampedY = Math.max(0, Math.min(sampler.size - 1, y));
    const index = (clampedY * sampler.size + clampedX) * 4;
    return heightPixels[index + 3] < 8 ? fallback : heightPixels[index] / 255;
  };

  for (let y = 0; y < sampler.size; y += 1) {
    for (let x = 0; x < sampler.size; x += 1) {
      const index = (y * sampler.size + x) * 4;
      const paperAlpha = heightPixels[index + 3] / 255;
      const normalizedX = (x - midpoint) / midpoint;
      const normalizedY = (y - midpoint) / midpoint;
      const radialDistance = Math.hypot(normalizedX, normalizedY);
      if (paperAlpha < 0.025 || radialDistance >= 1) {
        output[index + 3] = 0;
        continue;
      }

      const centerHeight = heightPixels[index] / 255;
      const gradientX = (readHeight(x - 1, y, centerHeight) - readHeight(x + 1, y, centerHeight)) * 7.4;
      const gradientY = (readHeight(x, y - 1, centerHeight) - readHeight(x, y + 1, centerHeight)) * 7.4;
      const normalLength = Math.hypot(gradientX, gradientY, 1);
      const normalX = gradientX / normalLength;
      const normalY = gradientY / normalLength;
      const normalZ = 1 / normalLength;
      const lightX = -normalizedX * 0.78;
      const lightY = -normalizedY * 0.78;
      const lightLength = Math.hypot(lightX, lightY, 1.16);
      const diffuse = Math.max(0, (
        normalX * lightX
        + normalY * lightY
        + normalZ * 1.16
      ) / lightLength);
      const attenuation = (1 - radialDistance * radialDistance) ** 2;
      const localSlope = Math.hypot(gradientX, gradientY);
      const microOcclusion = clamp(0.68, 1 - localSlope * 0.085, 1);
      const pigment = inkPixels[index + 3] / 255;
      const pigmentAbsorption = 1 - pigment * 0.78;
      const thinSkin = clamp(0, (0.52 - centerHeight) * 2.6, 1);
      const illuminated = (
        0.105
        + Math.max(0, diffuse - 0.48) * 0.56
        + thinSkin * 0.075
      ) * attenuation * microOcclusion * pigmentAbsorption * paperAlpha * intensity;
      const occluded = Math.max(0, 0.67 - diffuse) * attenuation * paperAlpha * intensity;

      if (occluded > illuminated * 0.78) {
        output[index] = 62;
        output[index + 1] = 31;
        output[index + 2] = 27;
        output[index + 3] = Math.round(clamp(0, occluded * 0.16, 0.09) * 255);
      } else {
        output[index] = Math.round(248 - thinSkin * 16);
        output[index + 1] = Math.round(209 - thinSkin * 9);
        output[index + 2] = Math.round(132 + thinSkin * 25);
        output[index + 3] = Math.round(clamp(0, illuminated * 0.46, 0.24) * 255);
      }
    }
  }

  sampler.outputContext.putImageData(sampler.outputPixels, 0, 0);
  context.save();
  context.globalCompositeOperation = "source-over";
  context.imageSmoothingEnabled = true;
  context.filter = "blur(.32px)";
  context.drawImage(
    sampler.output,
    head.x - patchRadius,
    head.y - patchRadius,
    patchRadius * 2,
    patchRadius * 2,
  );
  context.restore();
}

function drawRitualCompletionBurst(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  sigil: Octagram,
  phase: number,
  material: InkSurfaceLayer | null,
) {
  const progress = clamp(0, phase, 1);
  const x = sigil.x * width;
  const y = sigil.y * height;
  const sealRadius = sigil.radius * Math.min(width, height);
  const attack = smoothstep(0, 0.08, progress);
  const decay = 1 - smoothstep(0.18, 1, progress);
  const envelope = attack * decay;
  const expansion = 1 - Math.pow(1 - progress, 3);
  // The burst lights the ink as it was a stroke ago: reading back the stroke
  // that completed the figure would stall the burst's first frame.
  drawPhysicalHintLight(
    context,
    width,
    height,
    { x, y },
    sealRadius * 0.72,
    material,
    envelope * 1.42,
    false,
  );
  if (envelope <= 0.001) return;

  const vertices = octagramVertices(sigil, width, height);
  const order = crossedOctagramOrder(vertices.length);
  context.save();
  context.globalCompositeOperation = "lighter";
  context.lineCap = "round";
  context.lineJoin = "round";

  const glowRadius = sealRadius * (0.18 + expansion * 0.7);
  const glow = context.createRadialGradient(x, y, 0, x, y, glowRadius);
  glow.addColorStop(0, `rgba(255,249,218,${envelope * 0.48})`);
  glow.addColorStop(0.22, `rgba(235,181,99,${envelope * 0.34})`);
  glow.addColorStop(0.58, `rgba(139,78,118,${envelope * 0.11})`);
  glow.addColorStop(1, "rgba(92,58,86,0)");
  context.fillStyle = glow;
  context.beginPath();
  context.arc(x, y, glowRadius, 0, Math.PI * 2);
  context.fill();

  context.strokeStyle = `rgba(255,222,151,${envelope * 0.38})`;
  context.shadowColor = "rgba(158,83,60,.48)";
  context.shadowBlur = 7;
  context.lineWidth = 0.86;
  context.beginPath();
  order.forEach((vertexIndex, index) => {
    const vertex = vertices[vertexIndex];
    if (index === 0) context.moveTo(vertex.x, vertex.y);
    else context.lineTo(vertex.x, vertex.y);
  });
  context.closePath();
  context.stroke();

  const waveEnvelope = Math.sin(progress * Math.PI) ** 1.35;
  if (waveEnvelope > 0.002) {
    const waveRadius = sealRadius * (0.42 + progress * 0.88);
    context.save();
    context.translate(x, y);
    context.rotate(sigil.rotation * 0.22 + progress * 0.34);
    context.scale(1, 0.78);
    context.strokeStyle = `rgba(230,184,116,${waveEnvelope * envelope * 0.24})`;
    context.shadowColor = "rgba(130,78,127,.44)";
    context.shadowBlur = 7;
    context.lineWidth = 0.58;
    context.beginPath();
    context.arc(0, 0, waveRadius, -0.46, Math.PI * 1.66);
    context.stroke();
    context.restore();
  }

  const particleCount = 26;
  // Every shadowed stroke is its own blur pass on the GPU. The particles are
  // gathered into a few paths by colour and strength, so the burst costs a
  // handful of passes a frame instead of one per particle.
  const particleBuckets = new Map<string, { path: Path2D; violet: boolean; alpha: number; width: number }>();
  for (let index = 0; index < particleCount; index += 1) {
    const birth = hash(index * 37 + sigil.serial * 101 + 211) * 0.2;
    const life = clamp(0, (progress - birth) / Math.max(0.001, 1 - birth), 1);
    if (life <= 0 || life >= 1) continue;
    const angle = hash(index * 61 + sigil.serial * 17) * Math.PI * 2 + sigil.rotation * 0.17;
    const speed = sealRadius * (0.42 + hash(index * 43 + 17) * 0.82);
    const distance = speed * (1 - Math.pow(1 - life, 2));
    const previousDistance = Math.max(0, distance - (1.6 + hash(index * 29 + 71) * 4.8));
    const curl = Math.sin(life * Math.PI * (1.4 + hash(index + 89))) * (hash(index + 131) - 0.5) * sealRadius * 0.24;
    const tangentX = -Math.sin(angle);
    const tangentY = Math.cos(angle);
    const gravity = life * life * sealRadius * (0.03 + hash(index + 191) * 0.12);
    const endX = x + Math.cos(angle) * distance + tangentX * curl;
    const endY = y + Math.sin(angle) * distance + tangentY * curl + gravity;
    const startX = x + Math.cos(angle) * previousDistance + tangentX * curl * 0.82;
    const startY = y + Math.sin(angle) * previousDistance + tangentY * curl * 0.82 + gravity * 0.84;
    const particleAlpha = Math.sin(life * Math.PI) ** 1.7 * 0.42;
    const violet = index % 5 === 1 || index % 7 === 3;
    const width = 0.34 + hash(index * 13 + 5) * 0.5;
    const alphaLevel = Math.max(1, Math.round(particleAlpha * 10));
    const widthLevel = width < 0.7 ? 0 : 1;
    const key = `${violet ? 1 : 0}:${alphaLevel}:${widthLevel}`;
    let bucket = particleBuckets.get(key);
    if (!bucket) {
      bucket = { path: new Path2D(), violet, alpha: alphaLevel / 10, width: widthLevel === 0 ? 0.52 : 0.92 };
      particleBuckets.set(key, bucket);
    }
    bucket.path.moveTo(startX, startY);
    bucket.path.lineTo(endX, endY);
  }
  context.shadowBlur = 3;
  particleBuckets.forEach((bucket) => {
    context.strokeStyle = bucket.violet
      ? `rgba(190,163,211,${bucket.alpha * 0.66})`
      : `rgba(246,191,99,${bucket.alpha})`;
    context.shadowColor = bucket.violet ? "rgba(119,84,148,.48)" : "rgba(184,90,47,.58)";
    context.lineWidth = bucket.width;
    context.stroke(bucket.path);
  });
  context.restore();
}

function drawTracingHint(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  sigil: Octagram,
  phase: number,
  material: InkSurfaceLayer | null,
  refreshInk = true,
) {
  const vertices = octagramVertices(sigil, width, height);
  const order = crossedOctagramOrder(vertices.length);
  const segments = order.map((vertexIndex, index) => {
    const start = vertices[vertexIndex];
    const end = vertices[order[(index + 1) % order.length]];
    return { start, end, length: Math.hypot(end.x - start.x, end.y - start.y) };
  });
  const pointAt = (segment: typeof segments[number], progress: number) => {
    const position = clamp(0, progress, 1);
    return {
      x: segment.start.x + (segment.end.x - segment.start.x) * position,
      y: segment.start.y + (segment.end.y - segment.start.y) * position,
    };
  };

  // Each chord is kindled independently. This teaches the shape without
  // implying that the player must complete it as a single continuous stroke.
  const segmentPosition = clamp(0, phase, 0.999999) * segments.length;
  const segmentIndex = Math.floor(segmentPosition);
  const segment = segments[segmentIndex] ?? segments[0];
  if (!segment) return;
  const headProgress = segmentPosition - Math.floor(segmentPosition);
  const radius = sigil.radius * Math.min(width, height);
  const dx = segment.end.x - segment.start.x;
  const dy = segment.end.y - segment.start.y;
  const segmentLength = Math.max(0.001, Math.hypot(dx, dy));
  const normalX = -dy / segmentLength;
  const normalY = dx / segmentLength;
  const head = pointAt(segment, headProgress);
  const spellTime = phase * 12;
  const seedPhase = sigil.serial * 0.731;
  const flux = clamp(0, (
    0.53
    + Math.sin(spellTime * 1.17 + seedPhase) * 0.22
    + Math.sin(spellTime * 3.71 + seedPhase * 1.9) * 0.13
    + Math.sin(spellTime * 8.23 + seedPhase * 0.47) * 0.065
  ), 1);
  const driftX = (
    Math.sin(spellTime * 0.91 + seedPhase) * 0.54
    + Math.sin(spellTime * 3.19 + 1.7) * 0.18
  );
  const driftY = (
    Math.cos(spellTime * 1.07 + seedPhase * 0.73) * 0.48
    + Math.sin(spellTime * 4.03 + 0.4) * 0.16
  );
  const luminousHead = { x: head.x + driftX, y: head.y + driftY };
  drawPhysicalHintLight(context, width, height, luminousHead, radius, material, 0.88 + flux * 0.24, refreshInk);

  // The incision survives only a short distance behind the light. As it ages,
  // its crisp core vanishes first while a broader, weaker rust bloom remains,
  // as though the displaced pigment were being pulled into the skin.
  const trailSpan = 1.55;
  const grooveBuckets = Array.from({ length: 4 }, () => new Path2D());
  const grooveLife = [1, 0.68, 0.37, 0.13] as const;
  const trailStart = Math.max(0, segmentPosition - trailSpan);
  segments.forEach((engraved, index) => {
    const visibleStart = Math.max(0, trailStart - index);
    const visibleEnd = Math.min(1, segmentPosition - index);
    if (visibleEnd <= visibleStart) return;
    const pieces = Math.max(1, Math.ceil((visibleEnd - visibleStart) * 10));
    for (let piece = 0; piece < pieces; piece += 1) {
      const fromProgress = visibleStart + (visibleEnd - visibleStart) * piece / pieces;
      const toProgress = visibleStart + (visibleEnd - visibleStart) * (piece + 1) / pieces;
      const pathPosition = index + (fromProgress + toProgress) * 0.5;
      const age = clamp(0, (segmentPosition - pathPosition) / trailSpan, 0.9999);
      const bucket = Math.min(grooveBuckets.length - 1, Math.floor(age * grooveBuckets.length));
      const from = pointAt(engraved, fromProgress);
      const to = pointAt(engraved, toProgress);
      grooveBuckets[bucket].moveTo(from.x, from.y);
      grooveBuckets[bucket].lineTo(to.x, to.y);
    }
  });
  const strokeGroove = (
    color: string,
    widthAtHead: number,
    offsetX: number,
    offsetY: number,
    blurAtHead = 0,
    broadensWithAge = 0,
  ) => {
    grooveBuckets.forEach((path, bucket) => {
      context.save();
      context.translate(offsetX, offsetY);
      context.globalAlpha *= grooveLife[bucket];
      context.strokeStyle = color;
      context.lineWidth = widthAtHead + bucket * broadensWithAge;
      context.filter = blurAtHead + bucket * 0.42 > 0
        ? `blur(${blurAtHead + bucket * 0.42}px)`
        : "none";
      context.stroke(path);
      context.restore();
    });
  };
  context.save();
  context.clip(paperPath(width, height));
  context.globalCompositeOperation = "source-over";
  context.lineCap = "round";
  context.lineJoin = "round";

  strokeGroove("rgba(142,58,38,.13)", 2.8, 0, 0, 1.05, 0.72);
  strokeGroove("rgba(61,29,23,.34)", 1.18, 0.58, 0.76, 0, 0.18);
  strokeGroove("rgba(255,235,190,.16)", 0.52, -0.46, -0.62);
  strokeGroove("rgba(69,32,24,.42)", 0.7, 0, 0, 0, 0.12);

  if (headProgress > 0.012) {
    const freshStart = pointAt(segment, Math.max(0, headProgress - 0.2));
    const freshInk = context.createLinearGradient(freshStart.x, freshStart.y, head.x, head.y);
    freshInk.addColorStop(0, "rgba(117,47,33,0)");
    freshInk.addColorStop(0.55, "rgba(151,65,40,.18)");
    freshInk.addColorStop(1, "rgba(234,164,83,.54)");
    context.globalCompositeOperation = "lighter";
    context.filter = "blur(.42px)";
    context.strokeStyle = freshInk;
    context.shadowColor = "rgba(147,66,42,.38)";
    context.shadowBlur = 4.5;
    context.lineWidth = 1.06;
    context.beginPath();
    context.moveTo(freshStart.x, freshStart.y);
    context.lineTo(head.x, head.y);
    context.stroke();
  }
  context.restore();

  context.save();
  context.globalCompositeOperation = "lighter";
  context.lineCap = "round";
  context.lineJoin = "round";

  // A faint spell-thread wakes beneath the moving point. It is thin enough to
  // indicate the exact chord rather than becoming a second decorative line.
  if (headProgress > 0.015) {
    const filamentStart = pointAt(segment, Math.max(0, headProgress - 0.3));
    const filament = context.createLinearGradient(filamentStart.x, filamentStart.y, head.x, head.y);
    filament.addColorStop(0, "rgba(118,55,45,0)");
    filament.addColorStop(0.52, "rgba(142,69,48,.06)");
    filament.addColorStop(0.86, "rgba(205,133,72,.18)");
    filament.addColorStop(1, "rgba(255,226,158,.42)");
    context.strokeStyle = filament;
    context.shadowColor = "rgba(125,70,106,.28)";
    context.shadowBlur = 5;
    context.lineWidth = 0.72;
    context.beginPath();
    context.moveTo(filamentStart.x, filamentStart.y);
    context.lineTo(head.x, head.y);
    context.stroke();
  }

  // The copper wake remains on the ruled line; only the dust motes below are
  // allowed to drift away from it. This keeps the tracing hint mechanically
  // honest while making it feel enchanted rather than electrically lit.
  for (let index = 15; index >= 1; index -= 1) {
    const tail = index / 15;
    const fromProgress = headProgress - 0.34 * tail;
    const toProgress = headProgress - 0.34 * (index - 1) / 15;
    if (toProgress <= 0) continue;
    const from = pointAt(segment, fromProgress);
    const to = pointAt(segment, toProgress);
    const alpha = (1 - tail) ** 1.45;
    context.strokeStyle = `rgba(225, 157, 79, ${alpha * 0.34})`;
    context.shadowColor = `rgba(145, 63, 46, ${alpha * 0.62})`;
    context.shadowBlur = 2 + alpha * 8;
    context.lineWidth = 0.6 + alpha * 1.35;
    context.beginPath();
    context.moveTo(from.x, from.y);
    context.lineTo(to.x, to.y);
    context.stroke();
  }

  const glowRadius = clamp(8, radius * 0.095, 14) * (0.9 + flux * 0.16);

  // The corona is a superposition of drifting, anisotropic volumes. None of
  // them retains a closed silhouette, so the light breathes like a small
  // phenomenon rather than translating as a pre-drawn icon.
  const lobes = [
    { tint: [255, 231, 170], alpha: 0.32, stretch: 1.24, squash: 0.66, speed: 0.41 },
    { tint: [194, 166, 211], alpha: 0.15, stretch: 0.86, squash: 0.52, speed: -0.57 },
    { tint: [224, 142, 80], alpha: 0.2, stretch: 1.06, squash: 0.43, speed: 0.73 },
  ] as const;
  lobes.forEach((lobe, index) => {
    const lobePhase = spellTime * lobe.speed + seedPhase + index * 2.13;
    const offset = 0.65 + index * 0.42;
    const lobeX = luminousHead.x + Math.cos(lobePhase * 1.31) * offset;
    const lobeY = luminousHead.y + Math.sin(lobePhase * 0.87) * offset;
    const breathing = 0.87 + flux * 0.16 + Math.sin(lobePhase * 2.37) * 0.055;
    context.save();
    context.translate(lobeX, lobeY);
    context.rotate(lobePhase * 0.29);
    context.scale(lobe.stretch * breathing, lobe.squash / Math.max(0.72, breathing));
    const lobeGlow = context.createRadialGradient(0, 0, 0, 0, 0, glowRadius);
    const [red, green, blue] = lobe.tint;
    lobeGlow.addColorStop(0, `rgba(${red},${green},${blue},${lobe.alpha * (0.7 + flux * 0.3)})`);
    lobeGlow.addColorStop(0.38, `rgba(${red},${green},${blue},${lobe.alpha * 0.45})`);
    lobeGlow.addColorStop(1, `rgba(${red},${green},${blue},0)`);
    context.fillStyle = lobeGlow;
    context.beginPath();
    context.arc(0, 0, glowRadius, 0, Math.PI * 2);
    context.fill();
    context.restore();
  });

  const coreGlow = context.createRadialGradient(
    luminousHead.x,
    luminousHead.y,
    0,
    luminousHead.x,
    luminousHead.y,
    glowRadius * 0.72,
  );
  coreGlow.addColorStop(0, `rgba(255,249,218,${0.76 + flux * 0.2})`);
  coreGlow.addColorStop(0.2, `rgba(242,203,125,${0.4 + flux * 0.18})`);
  coreGlow.addColorStop(0.62, "rgba(142,75,75,.13)");
  coreGlow.addColorStop(1, "rgba(94,66,112,0)");
  context.fillStyle = coreGlow;
  context.beginPath();
  context.arc(luminousHead.x, luminousHead.y, glowRadius * 0.72, 0, Math.PI * 2);
  context.fill();

  // Open, unequally timed filaments continuously shed and reform around the
  // core. Their curves have no rotational symmetry and never close into a
  // recognisable emblem.
  for (let wisp = 0; wisp < 4; wisp += 1) {
    const wispPhase = spellTime * (0.46 + wisp * 0.073) + seedPhase * (1 + wisp * 0.21) + wisp * 1.91;
    const startRadius = 1.1 + wisp * 0.38;
    const reach = 4.2 + wisp * 1.05 + Math.sin(wispPhase * 1.77) * 1.25;
    const startX = luminousHead.x + Math.cos(wispPhase) * startRadius;
    const startY = luminousHead.y + Math.sin(wispPhase) * startRadius;
    const endAngle = wispPhase + 0.74 + Math.sin(wispPhase * 0.69) * 0.42;
    const endX = luminousHead.x + Math.cos(endAngle) * reach;
    const endY = luminousHead.y + Math.sin(endAngle) * reach;
    const controlX = luminousHead.x + Math.cos(wispPhase + 1.18) * reach * 0.72;
    const controlY = luminousHead.y + Math.sin(wispPhase + 1.18) * reach * 0.72;
    context.strokeStyle = wisp % 3 === 1
      ? `rgba(192,166,210,${0.12 + flux * 0.12})`
      : `rgba(245,203,132,${0.16 + flux * 0.15})`;
    context.shadowColor = wisp % 3 === 1 ? "rgba(118,86,142,.42)" : "rgba(180,98,49,.42)";
    context.shadowBlur = 3 + flux * 3;
    context.lineWidth = 0.28 + (1 - wisp / 4) * 0.24;
    context.beginPath();
    context.moveTo(startX, startY);
    context.quadraticCurveTo(controlX, controlY, endX, endY);
    context.stroke();
  }

  // Dust spirals around the line with deterministic motion so it feels alive
  // without the harsh random flicker of an electrical particle effect.
  for (let mote = 0; mote < 7; mote += 1) {
    const age = (headProgress * 11.5 + mote * 0.137 + sigil.serial * 0.071) % 1;
    const behind = 0.035 + age * 0.2;
    const base = pointAt(segment, headProgress - behind);
    const side = Math.sin(spellTime * (1.22 + mote * 0.047) + mote * 2.19 + seedPhase) * (1.4 + age * 4.2);
    const lift = Math.cos(spellTime * 0.73 + mote * 1.73 + seedPhase * 0.4) * 0.9;
    const moteX = base.x + normalX * side + dx / segmentLength * lift;
    const moteY = base.y + normalY * side + dy / segmentLength * lift;
    const moteAlpha = Math.sin(age * Math.PI) * 0.52;
    context.fillStyle = mote % 3 === 0
      ? `rgba(187,161,206,${moteAlpha * 0.52})`
      : `rgba(242,190,105,${moteAlpha})`;
    context.shadowColor = mote % 3 === 0 ? "rgba(132,99,154,.48)" : "rgba(185,99,49,.52)";
    context.shadowBlur = 3.5;
    context.beginPath();
    context.arc(moteX, moteY, 0.32 + (1 - age) * 0.55, 0, Math.PI * 2);
    context.fill();
  }

  const arrival = smoothstep(0.78, 1, headProgress);
  const arrivalPulse = Math.sin(arrival * Math.PI);
  if (arrivalPulse > 0.01) {
    context.strokeStyle = `rgba(214,169,116,${arrivalPulse * 0.34})`;
    context.shadowColor = "rgba(126,77,126,.42)";
    context.shadowBlur = 5;
    context.lineWidth = 0.55;
    context.beginPath();
    context.arc(segment.end.x, segment.end.y, 2.6 + arrival * 6.4, 0, Math.PI * 2);
    context.stroke();
  }

  context.shadowColor = `rgba(255,221,153,${0.48 + flux * 0.34})`;
  context.shadowBlur = 2.8 + flux * 3.2;
  context.fillStyle = `rgba(255,249,221,${0.84 + flux * 0.14})`;
  context.beginPath();
  context.arc(luminousHead.x, luminousHead.y, 0.72 + flux * 0.58, 0, Math.PI * 2);
  context.fill();
  context.restore();
}

/** Where the octagram's mechanism ties its threads into the page, in page fractions. */
const MECHANISM_ANCHORS = [[0.15, 0.21], [0.84, 0.25], [0.82, 0.78], [0.17, 0.81]] as const;

type MechanismThread = {
  start: { x: number; y: number };
  control1: { x: number; y: number };
  control2: { x: number; y: number };
  end: { x: number; y: number };
  angle: number;
  pinRadius: number;
};

/** The four threads from the octagram's outer ring to the corner pins, at this phase of the mechanism. */
function mechanismThreads(sigil: Octagram, width: number, height: number, phase: number): MechanismThread[] {
  const eased = 1 - Math.pow(1 - clamp(0, phase, 1), 4);
  const x = sigil.x * width;
  const y = sigil.y * height;
  const radius = sigil.radius * Math.min(width, height);
  return MECHANISM_ANCHORS.map(([u, v], index) => {
    const end = { x: width * u, y: height * v };
    const angle = sigil.rotation + index * Math.PI * 0.5 + eased * (index % 2 ? -0.22 : 0.22);
    const start = { x: x + Math.cos(angle) * radius * 1.76, y: y + Math.sin(angle) * radius * 1.46 };
    return {
      start,
      control1: { x: start.x + (end.x - start.x) * 0.33, y: start.y + (index % 2 ? -1 : 1) * 36 * eased },
      control2: { x: end.x - (end.x - start.x) * 0.22, y: end.y + (index % 2 ? 1 : -1) * 26 * eased },
      end,
      angle,
      pinRadius: 7 + eased * 5,
    };
  });
}

function threadPoint(thread: MechanismThread, at: number) {
  const s = clamp(0, at, 1);
  const r = 1 - s;
  const a = r * r * r;
  const b = 3 * r * r * s;
  const c = 3 * r * s * s;
  const d = s * s * s;
  return {
    x: a * thread.start.x + b * thread.control1.x + c * thread.control2.x + d * thread.end.x,
    y: a * thread.start.y + b * thread.control1.y + c * thread.control2.y + d * thread.end.y,
  };
}

/** A smouldering line's colour at a heat from 0 to 1: dull red, orange, a pale core. */
function emberStyle(heat: number, alpha: number) {
  const warm = smoothstep(0.08, 0.55, heat);
  const core = smoothstep(0.75, 1, heat);
  const r = 130 + (250 - 130) * warm + (255 - 250) * core;
  const g = 28 + (146 - 28) * warm + (222 - 146) * core;
  const b = 0 + 48 * warm + (166 - 48) * core;
  return `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${clamp(0, alpha, 1).toFixed(3)})`;
}

/**
 * The completed octagram's moments on the page, in seconds from its
 * completion: a held beat while the mechanism opens, then the octagram's
 * lines catch; the heat reaches the corner pins a while later.
 */
const SIGIL_IGNITES_AT = 1.1;
const SIGIL_PINS_AT = SIGIL_IGNITES_AT + 0.25 + 1.6;
/** How long the activation plays on the page; it has sunk back into the skin by then. */
const SIGIL_ACTIVATION_SECONDS = SIGIL_PINS_AT + 0.55;
/** The page comes loose and turns into the verso as the pins flare, in milliseconds. */
const VERSO_TURN_AT = Math.round((SIGIL_PINS_AT + 0.05) * 1000);

/**
 * The octagram taking effect, on the page itself. For a beat after it is
 * completed nothing is alight: the mechanism opens and the room slowly
 * darkens. Then its lines catch and smoulder; the heat runs out along the
 * mechanism's four threads like fuses, toasting the skin behind it, and a
 * front of heat runs through all of the page's writing. The corner pins
 * flare as the heat reaches them, and the page comes loose. Everything sinks
 * back into the skin by the end.
 */
function drawSigilActivation(
  glow: CanvasRenderingContext2D,
  scorch: CanvasRenderingContext2D | null,
  width: number,
  height: number,
  sigil: Octagram,
  seconds: number,
  mechanismPhase: number,
  writing: { ink: HTMLCanvasElement; scratch: HTMLCanvasElement; soft: HTMLCanvasElement },
) {
  const t = seconds;
  // Seconds since the octagram caught; negative during the beat before.
  const lit = t - SIGIL_IGNITES_AT;
  const x = sigil.x * width;
  const y = sigil.y * height;
  const sealRadius = sigil.radius * Math.min(width, height);
  const vertices = octagramVertices(sigil, width, height);
  const order = crossedOctagramOrder(vertices.length);
  const threads = mechanismThreads(sigil, width, height, mechanismPhase);
  // Everything sinks back into the skin before the page comes loose.
  const remaining = 1 - smoothstep(SIGIL_PINS_AT, SIGIL_PINS_AT + 0.4, t);
  const fuse = smoothstep(0, 1, clamp(0, (lit - 0.25) / 1.6, 1));

  if (scorch) {
    scorch.save();
    scorch.setTransform(1, 0, 0, 1, 0, 0);
    scorch.globalCompositeOperation = "source-over";
    scorch.fillStyle = "#fff";
    scorch.fillRect(0, 0, scorch.canvas.width, scorch.canvas.height);
    scorch.setTransform(scorch.canvas.width / width, 0, 0, scorch.canvas.height / height, 0, 0);
    // The room darkens slowly through the beat, until the octagram catches.
    const dusk = smoothstep(0.1, SIGIL_IGNITES_AT + 0.1, t) * remaining;
    const level = Math.round(255 * (1 - 0.18 * dusk));
    scorch.fillStyle = `rgb(${level},${level},${Math.round(level * 0.985)})`;
    scorch.fillRect(0, 0, width, height);
    // The skin toasts around the octagram and behind the running heat.
    const toasted = smoothstep(0.05, 0.9, lit) * remaining;
    const ring = scorch.createRadialGradient(x, y, sealRadius * 0.4, x, y, sealRadius * 2.1);
    ring.addColorStop(0, `rgba(196,140,92,${0.5 * toasted})`);
    ring.addColorStop(1, "rgba(196,140,92,0)");
    scorch.fillStyle = ring;
    scorch.fillRect(x - sealRadius * 2.2, y - sealRadius * 2.2, sealRadius * 4.4, sealRadius * 4.4);
    scorch.lineCap = "round";
    scorch.lineJoin = "round";
    scorch.lineWidth = 9;
    scorch.strokeStyle = `rgba(200,146,96,${0.42 * remaining})`;
    if (fuse > 0) {
      scorch.beginPath();
      threads.forEach((thread) => {
        const steps = 24;
        for (let step = 0; step <= steps; step += 1) {
          const point = threadPoint(thread, (fuse * step) / steps);
          if (step === 0) scorch.moveTo(point.x, point.y);
          else scorch.lineTo(point.x, point.y);
        }
      });
      scorch.stroke();
    }
    scorch.restore();
  }

  glow.save();
  glow.globalCompositeOperation = "lighter";
  glow.lineCap = "round";
  glow.lineJoin = "round";

  // The octagram's lines catch, bright, then settle into uneven embers that
  // cool.
  if (lit > 0) {
    const caught = smoothstep(0, 0.12, lit);
    const flare = caught * Math.exp(-Math.max(0, lit - 0.12) / 0.35);
    const smoulder = smoothstep(0, 0.2, lit) * (1 - smoothstep(1.2, 2.2, lit));
    [0, 1].forEach((group) => {
      const flicker = 0.72 + 0.28 * Math.sin(t * (8.3 + group * 2.9) + group * 2.4);
      const heat = clamp(0, flare + smoulder * 0.62 * flicker, 1);
      glow.strokeStyle = emberStyle(heat, (0.35 + 0.65 * heat) * caught * remaining);
      glow.shadowColor = emberStyle(heat * 0.7, 0.85 * caught * remaining);
      glow.shadowBlur = 9 + 10 * flare;
      glow.lineWidth = 1.5 + 1.6 * flare;
      glow.beginPath();
      order.forEach((vertexIndex, index) => {
        if (index % 2 !== group) return;
        const from = vertices[vertexIndex];
        const to = vertices[order[(index + 1) % order.length]];
        glow.moveTo(from.x, from.y);
        glow.lineTo(to.x, to.y);
      });
      glow.stroke();
    });
    glow.shadowBlur = 0;
    // A warm bloom at the octagram's heart as it catches.
    const bloomRadius = sealRadius * (0.7 + lit * 0.9);
    const bloom = glow.createRadialGradient(x, y, 0, x, y, bloomRadius);
    bloom.addColorStop(0, `rgba(255,214,150,${0.55 * flare})`);
    bloom.addColorStop(0.4, `rgba(232,120,52,${0.22 * flare})`);
    bloom.addColorStop(1, "rgba(160,60,20,0)");
    glow.fillStyle = bloom;
    glow.fillRect(x - bloomRadius, y - bloomRadius, bloomRadius * 2, bloomRadius * 2);
  }

  // The heat runs out along the threads: a bright tip, a cooling trail.
  if (fuse > 0) {
    threads.forEach((thread) => {
      const tail = threadPoint(thread, Math.max(0, fuse - 0.16));
      const tip = threadPoint(thread, fuse);
      const trail = glow.createLinearGradient(tail.x, tail.y, tip.x, tip.y);
      trail.addColorStop(0, emberStyle(0.2, 0));
      trail.addColorStop(0.7, emberStyle(0.55, 0.7 * remaining));
      trail.addColorStop(1, emberStyle(0.95, remaining));
      glow.strokeStyle = trail;
      glow.shadowColor = emberStyle(0.6, 0.8 * remaining);
      glow.shadowBlur = 8;
      glow.lineWidth = 2.2;
      glow.beginPath();
      const steps = 10;
      for (let step = 0; step <= steps; step += 1) {
        const point = threadPoint(thread, Math.max(0, fuse - 0.16) + (Math.min(fuse, 0.16) * step) / steps);
        if (step === 0) glow.moveTo(point.x, point.y);
        else glow.lineTo(point.x, point.y);
      }
      glow.stroke();
      glow.shadowBlur = 0;
      if (fuse < 1) {
        const spark = glow.createRadialGradient(tip.x, tip.y, 0, tip.x, tip.y, 9);
        spark.addColorStop(0, `rgba(255,236,190,${0.9 * remaining})`);
        spark.addColorStop(0.35, `rgba(250,146,48,${0.45 * remaining})`);
        spark.addColorStop(1, "rgba(160,40,0,0)");
        glow.fillStyle = spark;
        glow.fillRect(tip.x - 9, tip.y - 9, 18, 18);
      }
    });
  }
  // The pins flare as the heat reaches them.
  if (t >= SIGIL_PINS_AT) {
    const pin = Math.exp(-(t - SIGIL_PINS_AT) / 0.45) * smoothstep(SIGIL_PINS_AT, SIGIL_PINS_AT + 0.08, t) * remaining;
    glow.strokeStyle = emberStyle(0.9, pin);
    glow.shadowColor = emberStyle(0.7, pin);
    glow.shadowBlur = 14;
    glow.lineWidth = 2;
    glow.beginPath();
    threads.forEach((thread) => {
      glow.moveTo(thread.end.x + thread.pinRadius, thread.end.y);
      glow.arc(thread.end.x, thread.end.y, thread.pinRadius, 0, Math.PI * 2);
    });
    glow.stroke();
    glow.shadowBlur = 0;
  }

  // A front of heat runs through all the writing.
  const reach = Math.max(
    Math.hypot(x, y),
    Math.hypot(width - x, y),
    Math.hypot(x, height - y),
    Math.hypot(width - x, height - y),
  );
  const front = smoothstep(0, 1, clamp(0, (lit - 0.3) / 1.5, 1)) * reach * 1.08;
  if (front > 0) {
    const { ink, scratch, soft } = writing;
    const context = scratch.getContext("2d");
    const softContext = soft.getContext("2d");
    if (context && softContext) {
      const scale = scratch.width / width;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.globalCompositeOperation = "source-over";
      context.clearRect(0, 0, scratch.width, scratch.height);
      context.imageSmoothingQuality = "high";
      context.drawImage(ink, 0, 0, scratch.width, scratch.height);
      // The writing takes the heat's colour where the front is passing,
      // and keeps a dull glow behind it.
      context.globalCompositeOperation = "source-in";
      const heat = context.createRadialGradient(x * scale, y * scale, 0, x * scale, y * scale, Math.max(1, (front + 60) * scale));
      const band = Math.max(0.0001, 60 / (front + 60));
      heat.addColorStop(0, emberStyle(0.25, 0.3));
      heat.addColorStop(Math.max(0, 1 - band * 2), emberStyle(0.3, 0.35));
      heat.addColorStop(Math.max(0, 1 - band), emberStyle(0.9, 1));
      heat.addColorStop(1, emberStyle(0.4, 0));
      context.fillStyle = heat;
      context.fillRect(0, 0, scratch.width, scratch.height);
      softContext.setTransform(1, 0, 0, 1, 0, 0);
      softContext.clearRect(0, 0, soft.width, soft.height);
      softContext.filter = "blur(2px)";
      softContext.drawImage(scratch, 0, 0, soft.width, soft.height);
      softContext.filter = "none";
      glow.globalAlpha = remaining;
      glow.drawImage(scratch, 0, 0, width, height);
      glow.globalAlpha = 0.8 * remaining;
      glow.drawImage(soft, 0, 0, width, height);
      glow.globalAlpha = 1;
    }
  }
  glow.restore();
}

function drawOccultMechanism(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  sigil: Octagram,
  phase: number,
) {
  if (phase <= 0) return;
  const eased = 1 - Math.pow(1 - clamp(0, phase, 1), 4);
  const x = sigil.x * width;
  const y = sigil.y * height;
  const radius = sigil.radius * Math.min(width, height);
  const rust = `rgba(111, 48, 36, ${0.48 * eased})`;
  context.save();
  context.globalCompositeOperation = "source-over";
  context.strokeStyle = rust;
  context.fillStyle = `rgba(111, 48, 36, ${0.32 * eased})`;
  context.shadowColor = `rgba(137, 58, 36, ${0.34 * eased})`;
  context.shadowBlur = 5 + eased * 11;
  context.lineWidth = 0.72;

  [1.2, 1.47, 1.76].forEach((scale, index) => {
    context.save();
    context.translate(x, y);
    context.rotate((index % 2 === 0 ? 1 : -1) * eased * (0.52 + index * 0.31) + sigil.rotation * 0.2);
    context.setLineDash(index === 1 ? [2, 7, 1, 5] : index === 2 ? [1, 11] : []);
    context.beginPath();
    context.ellipse(0, 0, radius * scale, radius * scale * (0.84 + index * 0.035), index * 0.19, 0, Math.PI * 2);
    context.stroke();
    const teeth = 8 + index * 4;
    for (let tooth = 0; tooth < teeth; tooth += 1) {
      const angle = tooth / teeth * Math.PI * 2;
      const orbitX = Math.cos(angle) * radius * scale;
      const orbitY = Math.sin(angle) * radius * scale * (0.84 + index * 0.035);
      context.beginPath();
      context.arc(orbitX, orbitY, tooth % 3 === 0 ? 1.35 : 0.62, 0, Math.PI * 2);
      context.fill();
    }
    context.restore();
  });

  context.shadowBlur = 3 + eased * 6;
  mechanismThreads(sigil, width, height, phase).forEach(({ start, control1, control2, end: anchor, angle, pinRadius }) => {
    context.beginPath();
    context.moveTo(start.x, start.y);
    context.bezierCurveTo(control1.x, control1.y, control2.x, control2.y, anchor.x, anchor.y);
    context.stroke();
    context.save();
    context.translate(anchor.x, anchor.y);
    context.rotate(angle * 0.3);
    context.beginPath();
    context.arc(0, 0, pinRadius, 0, Math.PI * 2);
    context.stroke();
    context.beginPath();
    context.moveTo(-5, 0);
    context.lineTo(5, 0);
    context.moveTo(0, -5);
    context.lineTo(0, 5);
    context.stroke();
    context.restore();
  });
  context.restore();
}

function drawMagic(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  cast: Cast,
  phase: number,
  locale: Locale,
  points: InkPoint[],
  ritual: RitualState,
  parts: { geometry?: boolean; phrase?: boolean } = {},
) {
  if (phase <= 0) return;
  const drawGeometry = parts.geometry ?? true;
  const drawPhrase = parts.phrase ?? true;
  const x = (ritual.sigil?.x ?? cast.x) * width;
  const y = (ritual.sigil?.y ?? cast.y) * height;
  const eased = 1 - Math.pow(1 - clamp(0, phase, 1), 3);
  const ritualVertices = ritual.sigil ? octagramVertices(ritual.sigil, width, height) : null;
  const vertices = ritualVertices ?? sigilPoints(points);
  if (drawGeometry) {
    const guideOpacity = ritual.sigil && ritual.stage === "summoned" ? ritual.guideOpacity : 1;
    const sealOpacity = ritual.sigil && ritual.stage === "summoned" ? 0.62 : 0.7;
    context.save();
    context.globalAlpha *= guideOpacity;
    context.globalCompositeOperation = "source-over";
    context.strokeStyle = `rgba(111, 48, 36, ${sealOpacity * eased})`;
    context.fillStyle = `rgba(111, 48, 36, ${0.64 * eased})`;
    context.shadowColor = `rgba(145, 58, 37, ${(ritual.sigil && ritual.stage === "summoned" ? 0.25 : 0.48) * eased})`;
    context.shadowBlur = ritual.sigil ? 4 + eased * 6 : 3;
    context.lineWidth = ritual.sigil ? 1.05 : 0.9;
    if (vertices.length >= 3) {
      // The seal is derived from the actual hand movement. Its geometry can
      // never be a stock, perfectly centred magic circle.
      const step = ritualVertices ? 3 : vertices.length % 2 === 0 ? 3 : 2;
      const order = ritualVertices
        ? crossedOctagramOrder(vertices.length)
        : vertices.length >= 7
          ? Array.from({ length: vertices.length }, (_, index) => (index * step) % vertices.length)
          : vertices.map((_, index) => index);
      context.beginPath();
      order.forEach((vertexIndex, index) => {
        const vertex = vertices[vertexIndex];
        const scale = ritualVertices ? 1 : 0.84 + hash(index + cast.serial * 13) * 0.08;
        const px = x + (vertex.x - x) * scale;
        const py = y + (vertex.y - y) * scale;
        if (index === 0) context.moveTo(px, py);
        else context.lineTo(px, py);
      });
      context.closePath();
      context.stroke();

      vertices.forEach((vertex, index) => {
        const px = x + (vertex.x - x) * 0.9;
        const py = y + (vertex.y - y) * 0.9;
        context.beginPath();
        context.arc(px, py, 0.7 + hash(index + cast.serial) * 1.25, 0, Math.PI * 2);
        context.fill();
      });

      const extentX = Math.max(42, Math.max(...vertices.map((vertex) => Math.abs(vertex.x - x))) * (ritualVertices ? 1.18 : 1.14));
      const extentY = Math.max(32, Math.max(...vertices.map((vertex) => Math.abs(vertex.y - y))) * (ritualVertices ? 1.18 : 1.08));
      context.save();
      context.shadowBlur = ritual.sigil ? 8 : 0;
      context.setLineDash([1, 5, 2, 8]);
      context.globalAlpha *= 0.62;
      context.beginPath();
      context.ellipse(x, y, extentX, extentY, -0.035 + hash(cast.serial + 91) * 0.08, 0.18, Math.PI * 1.82);
      context.stroke();
      context.setLineDash([]);
      context.globalAlpha *= 0.55;
      context.beginPath();
      context.ellipse(x + 1.4, y - 0.8, extentX * 1.08, extentY * 1.12, 0.025, 2.65, Math.PI * 2 + 2.27);
      context.stroke();
      context.restore();
    }
    context.restore();

    if (ritual.stage === "unsealed" && ritual.sigil) {
      drawOccultMechanism(context, width, height, ritual.sigil, ritual.mechanismPhase);
    }

    context.save();
    context.globalAlpha *= guideOpacity;
    context.strokeStyle = `rgba(87, 42, 32, ${0.13 * eased})`;
    context.setLineDash([1, 11]);
    context.lineWidth = 0.8;
    const anchors = [
      [width * 0.16, height * 0.2],
      [width * 0.84, height * 0.24],
      [width * 0.73, height * 0.79],
    ];
    anchors.forEach(([ax, ay], index) => {
      const origin = vertices.length > 0 ? vertices[(index * 3) % vertices.length] : { x, y };
      context.beginPath();
      context.moveTo(origin.x, origin.y);
      context.bezierCurveTo(
        origin.x + (ax - origin.x) * 0.25,
        origin.y + (index - 1) * 70,
        ax - (ax - origin.x) * 0.22,
        ay - (index - 1) * 45,
        ax,
        ay,
      );
      context.stroke();
    });
    context.restore();
  }

  if (drawPhrase) {
    context.save();
    context.font = handFont(locale, width < 700 ? 11 : 13);
    const invocationRadius = ritual.sigil
      ? ritual.sigil.radius * Math.min(width, height) * 1.36
      : clamp(width < 700 ? 54 : 72, Math.min(width, height) * 0.11, width < 700 ? 82 : 118);
    ["memoria", "ordo", "limen", cast.name.toLocaleLowerCase()].forEach((word, index) => {
      const angle = -Math.PI * 0.72 + index * Math.PI * 0.49 + (hash(cast.serial + index * 17) - 0.5) * 0.12;
      context.save();
      context.translate(x + Math.cos(angle) * invocationRadius, y + Math.sin(angle) * invocationRadius * 0.72);
      context.rotate(angle + Math.PI * 0.5);
      drawInkLine(context, word, 0, 0, {
        align: "center",
        color: `rgba(87,42,32,${0.38 * eased})`,
        alpha: eased,
        pressure: 0.56,
        absorption: 0.84,
        letterSpacing: 0.035,
      });
      context.restore();
    });
    drawWrapped(context, COPY[locale].hidden, width * (width < 700 ? 0.18 : 0.58), height * (width < 700 ? 0.9 : 0.84), width * (width < 700 ? 0.48 : 0.28), width < 700 ? 17 : 20, {
      maxLines: 3,
      color: `rgba(87,42,32,${0.62 * eased})`,
    });
    if (ritual.stage !== "idle") {
      context.font = handFont(locale, width < 700 ? 10 : 12.5);
      drawWrapped(
        context,
        ritual.stage === "summoned" ? COPY[locale].traceStar : COPY[locale].harmlessMechanism,
        x,
        clamp(height * 0.18, y + invocationRadius * 0.88, height * 0.88),
        width * (width < 700 ? 0.48 : 0.3),
        width < 700 ? 16 : 19,
        {
          maxLines: 2,
          color: `rgba(111,48,36,${0.66 * eased})`,
          align: "center",
        },
      );
    }
    context.restore();
  }
}

function drawPhysicalSurface(
  context: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  size: CanvasSize,
  surface: HTMLCanvasElement,
) {
  context.save();
  context.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
  context.shadowColor = "rgba(0,0,0,.62)";
  context.shadowBlur = size.width < 700 ? 16 : 30;
  context.shadowOffsetX = size.width < 700 ? 2 : 7;
  context.shadowOffsetY = size.width < 700 ? 8 : 16;
  context.fillStyle = "#1a100b";
  context.fill(paperPath(size.width, size.height));
  context.restore();
  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.drawImage(surface, 0, 0, canvas.width, canvas.height);
  context.restore();
}

/** One frame of the opening scorch. The ink is already on the GPU, so only the scorch moves. */
function paintScorchFrame(canvas: HTMLCanvasElement, size: CanvasSize, surface: HTMLCanvasElement) {
  const context = canvas.getContext("2d");
  if (!context) return;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.drawImage(deskLayer(canvas, size), 0, 0);
  drawPhysicalSurface(context, canvas, size, surface);
}

function paintScene(
  canvas: HTMLCanvasElement,
  size: CanvasSize,
  state: VisualState,
  content: SiteContent,
  locale: Locale,
  textRenderer: PhysicalInkTextRenderer | null,
  parchmentRenderer: PhysicalParchmentRenderer | null,
  /**
   * For the verso's layers: write the ink with no lettering in it, and stop
   * once the ink is written, leaving the screen as it was.
   */
  options: { omitLettering?: boolean; inkOnly?: boolean } = {},
) {
  const context = canvas.getContext("2d");
  if (!context || size.width <= 0 || size.height <= 0) return;
  if (!options.inkOnly) {
    canvas.dataset.parchmentRenderer = parchmentRenderer?.available ? "height-field" : "canvas-fallback";
    canvas.dataset.textRenderer = textRenderer?.available ? "troika-sdf" : "canvas-fallback";
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(
      parchmentRenderer?.available ? deskLayer(canvas, size) : materialLayer(canvas, size),
      0,
      0,
    );
  }

  const inkSurface = inkSurfaceLayer(canvas, size);
  const inkContext = inkSurface.canvas.getContext("2d");
  if (!inkContext) return;
  inkContext.setTransform(1, 0, 0, 1, 0, 0);
  inkContext.globalCompositeOperation = "source-over";
  inkContext.globalAlpha = 1;
  inkContext.filter = "none";
  inkContext.clearRect(0, 0, inkSurface.canvas.width, inkSurface.canvas.height);
  inkContext.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
  inkContext.save();
  inkContext.clip(paperPath(size.width, size.height));
  const gpuText = textRenderer?.available
    ? { runs: [] as PhysicalInkTextRun[], locale, dpr: size.dpr }
    : null;
  if (gpuText) INK_TEXT_COLLECTIONS.set(inkContext, gpuText);
  const turn = pageTurnFrame(state);
  drawFolio(inkContext, size.width, size.height, locale, turn.chapter);
  // A spell keeps the shape of the stroke that woke it, even while the vellum
  // is drinking that stroke.
  const magicPoints = state.points.length > 0 ? state.points : state.draining.marks.at(-1) ?? [];
  drawChapter(inkContext, size.width, size.height, turn.chapter, content, locale, turn.phase);
  if (gpuText && textRenderer) {
    // Queue the awakened phrase before the GPU pass; its sigil and the user's
    // physical stroke are deliberately drawn afterwards, above static type.
    drawMagic(inkContext, size.width, size.height, state.cast, state.magicPhase, locale, magicPoints, state.ritual, {
      geometry: false,
      phrase: true,
    });
    INK_TEXT_COLLECTIONS.delete(inkContext);
    const textCanvas = textRenderer.renderFrame(gpuText.runs, size, inkSurface.surface);
    if (!textRenderer.available) {
      inkContext.restore();
      paintScene(canvas, size, state, content, locale, null, parchmentRenderer, options);
      return;
    }
    inkContext.setTransform(1, 0, 0, 1, 0, 0);
    if (!options.omitLettering) inkContext.drawImage(textCanvas, 0, 0);
    const glyphContext = inkSurface.glyph.getContext("2d");
    if (glyphContext) {
      glyphContext.clearRect(0, 0, inkSurface.glyph.width, inkSurface.glyph.height);
      glyphContext.drawImage(textCanvas, 0, 0);
    }
    inkContext.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
    if (!options.omitLettering) drawPendingInk(inkContext, textRenderer.pendingRuns);
    drawUserInk(inkContext, state, inkSurface);
    absorbPalimpsestInk(inkContext, turn.absorption, inkSurface.absorption, inkSurface.capillary);
    drawMagic(inkContext, size.width, size.height, state.cast, state.magicPhase, locale, magicPoints, state.ritual, {
      geometry: true,
      phrase: false,
    });
  } else {
    drawUserInk(inkContext, state, inkSurface);
    absorbPalimpsestInk(inkContext, turn.absorption, inkSurface.absorption, inkSurface.capillary);
    drawMagic(inkContext, size.width, size.height, state.cast, state.magicPhase, locale, magicPoints, state.ritual);
  }
  inkContext.restore();

  // The absorption map is fixed to the skin rather than to individual glyphs.
  // Everything written here therefore skips the same pores and fibres.
  inkContext.setTransform(1, 0, 0, 1, 0, 0);
  inkContext.save();
  inkContext.globalCompositeOperation = "destination-out";
  inkContext.drawImage(inkSurface.absorption, 0, 0);
  inkContext.restore();
  inkContext.save();
  inkContext.globalCompositeOperation = "source-atop";
  inkContext.globalAlpha = 0.78;
  inkContext.drawImage(inkSurface.grooves, 0, 0);
  inkContext.restore();
  if (options.inkOnly) return;

  const scorch = Math.min(state.scorch, turn.scorch);
  if (parchmentRenderer?.available) {
    const scorching = scorch < 1;
    if (scorching) updateScorchSources(inkSurface);
    const physicalSurface = parchmentRenderer.renderFrame(size, {
      albedo: inkSurface.albedo,
      height: inkSurface.surface,
      ink: inkSurface.canvas,
      scorchSoft: scorching ? inkSurface.scorchSoft : undefined,
      scorchHaze: scorching ? inkSurface.scorchHaze : undefined,
    }, {
      palimpsest: turn.ripple,
      mechanism: state.ritual.stage === "unsealed"
        ? Math.sin(clamp(0, state.ritual.mechanismPhase, 1) * Math.PI)
        : 0,
      mechanismCenter: state.ritual.sigil
        ? { x: state.ritual.sigil.x, y: state.ritual.sigil.y }
        : undefined,
      scorch,
    });
    if (!parchmentRenderer.available) {
      paintScene(canvas, size, state, content, locale, textRenderer, null, options);
      return;
    }
    drawPhysicalSurface(context, canvas, size, physicalSurface);
    return;
  }

  // Without the GPU surface there is no scorch; the ink fades instead.
  const inkPresence = smoothstep(0.04, 0.5, scorch);

  // Iron-gall ink first blooms into the skin, then leaves a sharper pigment
  // body above it.  Sharing these two passes is what makes type and gesture
  // read as marks from the same ink pot.
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.save();
  context.globalCompositeOperation = "multiply";
  context.globalAlpha = 0.085 * inkPresence;
  context.filter = `blur(${Math.max(0.4, size.dpr * 0.34)}px)`;
  context.drawImage(inkSurface.canvas, 0, 0);
  context.restore();
  context.save();
  context.globalCompositeOperation = "multiply";
  context.globalAlpha = 0.86 * inkPresence;
  context.drawImage(inkSurface.canvas, 0, 0);
  context.restore();

  // Re-light the finished inscription with the same relief that shaped the
  // parchment. Fibres now continue across ink instead of disappearing below
  // a perfectly clean digital glyph.
  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalCompositeOperation = "soft-light";
  context.globalAlpha = 0.18;
  context.drawImage(inkSurface.surface, 0, 0);
  context.restore();
}

function gestureName(points: InkPoint[]) {
  if (points.length < 3) return "VESTIGIUM";
  const first = points[0];
  const last = points[points.length - 1];
  let minX = first.x;
  let maxX = first.x;
  let minY = first.y;
  let maxY = first.y;
  points.forEach((point) => {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  });
  const diagonal = Math.hypot(maxX - minX, maxY - minY) || 1;
  const closure = Math.hypot(first.x - last.x, first.y - last.y) / diagonal;
  if (closure < 0.22 && points.length > 14) return "ORBIS";
  if (Math.abs(last.x - first.x) > Math.abs(last.y - first.y) * 1.6) return "LIMEN";
  if (last.y < first.y - 52) return "ASCENSUS";
  return "VESTIGIUM";
}

function chapterLabel(view: ViewId, content: SiteContent, locale: Locale) {
  return view === "home" ? COPY[locale].home : content.navigation[view];
}

function ScreenReaderChapter({ active, content, locale }: { active: number; content: SiteContent; locale: Locale }) {
  const view = VIEW_IDS[active] ?? "home";
  const copy = COPY[locale];
  if (view === "products") {
    return (
      <>
        <h2>{content.sections.productsTitle}</h2>
        {content.products.map((item) => (
          <article key={item.id}>
            <h3>{item.name}</h3>
            <p>{item.kind} · {item.status}</p>
            <p>{item.tagline}</p>
            <ul>{item.highlights.map((highlight) => <li key={highlight}>{highlight}</li>)}</ul>
            <p>{copy.tools}: {item.stack.join(", ")}</p>
          </article>
        ))}
      </>
    );
  }
  if (view === "work") {
    return (
      <>
        <h2>{content.sections.workTitle}</h2>
        {content.work.map((item) => <article key={item.title}><h3>{item.title}</h3><p>{item.summary}</p><dl><dt>{copy.fit}</dt><dd>{item.fit}</dd><dt>{copy.scope}</dt><dd>{item.scope}</dd><dt>{copy.outcome}</dt><dd>{item.outcome}</dd><dt>{copy.tools}</dt><dd>{item.stack}</dd></dl></article>)}
      </>
    );
  }
  if (view === "career") {
    return (
      <>
        <h2>{content.sections.careerTitle}</h2>
        {content.career.map((item) => <article key={`${item.company}-${item.period}`}><h3>{item.company}{item.project ? ` (${content.labels.project})` : ""}</h3><p>{item.period} — {item.role}</p><p>{item.summary}</p><ul>{item.details.map((detail) => <li key={detail}>{detail}</li>)}</ul><p>{item.stack}</p></article>)}
      </>
    );
  }
  if (view === "contact") return <><h2>{content.sections.contactTitle}</h2><p>{content.sections.contactLetter}</p><ul>{SOCIAL_LINKS.map((link) => <li key={link.href}><a href={link.href}>{link.label}</a></li>)}</ul></>;
  return (
    <>
      <h2>Ischca</h2>
      <p>{content.hero.lead}</p>
      <p>{content.hero.introduction}</p>
      <h3>{copy.craft}</h3>
      <p>{content.hero.craft}</p>
    </>
  );
}

const STYLES = `
  @font-face {
    font-family: "Ischca IM Fell English";
    src: url("${assetUrl("fonts/IMFellEnglish-Portfolio.woff")}") format("woff");
    font-style: normal;
    font-weight: 400;
    font-display: swap;
  }
  @font-face {
    font-family: "Ischca IM Fell English";
    src: url("${assetUrl("fonts/IMFellEnglish-Portfolio-Italic.woff")}") format("woff");
    font-style: italic;
    font-weight: 400;
    font-display: swap;
  }
  @font-face {
    font-family: "Ischca IM Fell English SC";
    src: url("${assetUrl("fonts/IMFellEnglishSC-Portfolio.woff")}") format("woff");
    font-style: normal;
    font-weight: 400;
    font-display: swap;
  }
  @font-face {
    font-family: "Ischca Fondamento";
    src: url("${assetUrl("fonts/Fondamento-Portfolio-Italic.woff")}") format("woff");
    font-style: italic;
    font-weight: 400;
    font-display: swap;
  }
  @font-face {
    font-family: "Ischca Yuji Syuku";
    src: url("${assetUrl("fonts/YujiSyuku-Portfolio.woff")}") format("woff");
    font-style: normal;
    font-weight: 400;
    font-display: swap;
  }
  @font-face {
    font-family: "Ischca Noto Serif JP";
    src: url("${assetUrl("fonts/NotoSerifJP-Portfolio.woff")}") format("woff");
    font-style: normal;
    font-weight: 400;
    font-display: swap;
  }
  @font-face {
    font-family: "Ischca Noto Serif JP";
    src: url("${assetUrl("fonts/NotoSerifJP-Portfolio-Semibold.woff")}") format("woff");
    font-style: normal;
    font-weight: 600;
    font-display: swap;
  }
  .canvas-grimoire-experience {
    --grimoire-stage-height: clamp(720px, 100svh, 960px);
    position: relative;
    width: 100%;
    height: calc(var(--grimoire-stage-height) + 800svh);
    min-height: calc(720px + 800svh);
    overflow: visible;
    isolation: isolate;
    background: #0c0907;
    color: #2d1c13;
  }
  .canvas-grimoire-stage {
    position: sticky;
    z-index: 1;
    top: 0;
    width: 100%;
    height: var(--grimoire-stage-height);
    overflow: hidden;
    isolation: isolate;
    background: #0c0907;
    perspective: 1800px;
  }
  .canvas-grimoire-surface {
    position: absolute;
    inset: 0;
    z-index: 1;
    width: 100%;
    height: 100%;
    display: block;
    touch-action: pan-y;
    user-select: none;
    -webkit-user-select: none;
    cursor: default;
  }
  .canvas-grimoire-hint {
    position: absolute;
    inset: 0;
    z-index: 2;
    width: 100%;
    height: 100%;
    display: block;
    pointer-events: none;
  }
  /* Scorch multiplies the parchment, exactly as the shader's scorch tint does. */
  .canvas-grimoire-scorch-hint {
    position: absolute;
    inset: 0;
    z-index: 2;
    width: 100%;
    height: 100%;
    display: block;
    pointer-events: none;
    mix-blend-mode: multiply;
  }
  .canvas-grimoire-stage[data-verso] .canvas-grimoire-scorch-hint {
    visibility: hidden;
  }
  .canvas-grimoire-stage[data-verso] .canvas-grimoire-surface,
  .canvas-grimoire-stage[data-verso] .canvas-grimoire-hint {
    will-change: opacity;
  }
  /*
   * The verso draws the turn itself, from a first frame identical to the page
   * (the octagram's effect and the darkened room included). The page goes
   * out under it, and is back under it before it leaves.
   */
  .canvas-grimoire-stage[data-verso="entering"] .canvas-grimoire-surface,
  .canvas-grimoire-stage[data-verso="entering"] .canvas-grimoire-hint,
  .canvas-grimoire-stage[data-verso="entering"] .canvas-grimoire-scorch-hint {
    visibility: visible;
    animation: grimoire-folio-handed-over .7s linear both;
  }
  .canvas-grimoire-stage[data-verso="active"] .canvas-grimoire-surface,
  .canvas-grimoire-stage[data-verso="active"] .canvas-grimoire-hint,
  .canvas-grimoire-stage[data-verso="recalling"] .canvas-grimoire-surface,
  .canvas-grimoire-stage[data-verso="recalling"] .canvas-grimoire-hint {
    opacity: 0;
  }
  @keyframes grimoire-folio-handed-over {
    0%, 55% { opacity: 1; }
    100% { opacity: 0; }
  }
  .canvas-grimoire-language {
    position: absolute;
    z-index: 4;
    top: clamp(18px, 3.8svh, 34px);
    right: clamp(24px, 4.2vw, 62px);
    color: rgba(51, 31, 21, .58);
    font-family: "Ischca IM Fell English SC", "Ischca Noto Serif JP", Georgia, serif;
    font-size: clamp(.72rem, 1.2vw, .9rem);
    letter-spacing: .12em;
    line-height: 1;
    text-decoration: none;
    text-transform: uppercase;
    transition: color 180ms ease, text-shadow 180ms ease, opacity 700ms ease;
  }
  .canvas-grimoire-language:hover,
  .canvas-grimoire-language:focus-visible {
    color: rgba(45, 27, 18, .92);
    text-shadow: 0 1px rgba(255, 252, 242, .45);
  }
  .canvas-grimoire-language:focus-visible {
    outline: 1px solid rgba(96, 40, 27, .72);
    outline-offset: 6px;
  }
  .canvas-grimoire-profile {
    position: absolute;
    z-index: 4;
    top: clamp(18px, 3.8svh, 34px);
    left: clamp(24px, 4.2vw, 62px);
    color: rgba(91, 45, 36, .82);
    font-family: "Ischca IM Fell English SC", "Ischca Noto Serif JP", Georgia, serif;
    font-size: clamp(.72rem, 1.2vw, .9rem);
    letter-spacing: .12em;
    line-height: 1;
    text-decoration: none;
    text-transform: uppercase;
    transition: color 180ms ease, text-shadow 180ms ease, opacity 700ms ease;
  }
  .canvas-grimoire-profile:hover,
  .canvas-grimoire-profile:focus-visible {
    color: rgba(60, 26, 18, 1);
    text-shadow: 0 1px rgba(255, 252, 242, .45);
  }
  .canvas-grimoire-profile:focus-visible {
    outline: 1px solid rgba(96, 40, 27, .72);
    outline-offset: 6px;
  }
  .canvas-grimoire-stage[data-scorch] .canvas-grimoire-language,
  .canvas-grimoire-stage[data-scorch] .canvas-grimoire-profile {
    opacity: 0;
  }
  .canvas-grimoire-stage[data-scorch="dark"] .canvas-grimoire-surface {
    opacity: 0;
  }
  .canvas-grimoire-stage[data-scorch="rising"] .canvas-grimoire-surface {
    transition: opacity 260ms ease;
  }
  .canvas-grimoire-product-links {
    position: absolute;
    display: flex;
    flex-wrap: wrap;
    gap: 0 18px;
    margin: 0;
    pointer-events: none;
    animation: canvas-grimoire-ink-in 900ms ease 260ms backwards;
    transition: opacity 420ms ease 120ms, visibility 0s linear 0s;
  }
  .canvas-grimoire-stage[data-ink-motion="moving"] .canvas-grimoire-product-links {
    opacity: 0;
    visibility: hidden;
    transition: opacity 140ms ease, visibility 0s linear 140ms;
  }
  .canvas-grimoire-product-link {
    padding: 7px 0;
    pointer-events: auto;
    color: rgba(91, 45, 36, .88);
    font-family: "Ischca IM Fell English SC", "Ischca Noto Serif JP", Georgia, serif;
    font-size: clamp(.74rem, 1.05vw, .86rem);
    letter-spacing: .08em;
    line-height: 1;
    text-decoration: underline;
    text-decoration-color: rgba(91, 45, 36, .32);
    text-decoration-thickness: 1px;
    text-underline-offset: .3em;
    transition: color 160ms ease, text-decoration-color 160ms ease;
  }
  .canvas-grimoire-product-link:hover,
  .canvas-grimoire-product-link:focus-visible {
    color: rgba(60, 26, 18, 1);
    text-decoration-color: currentColor;
  }
  .canvas-grimoire-product-link:focus-visible {
    outline: 1px solid rgba(96, 40, 27, .72);
    outline-offset: 3px;
  }
  @keyframes canvas-grimoire-ink-in {
    from { opacity: 0; filter: blur(1.4px); }
    to { opacity: 1; filter: none; }
  }
  .canvas-grimoire-actions {
    position: absolute;
    inset: 0;
    z-index: 3;
    pointer-events: none;
  }
  .canvas-grimoire-action {
    position: absolute;
    box-sizing: border-box;
    pointer-events: auto;
    border: 0;
    border-radius: 42%;
    padding: 0;
    margin: 0;
    background: transparent;
    color: transparent;
    font: inherit;
    text-decoration: none;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .canvas-grimoire-action:focus-visible,
  .canvas-grimoire-surface:focus-visible {
    outline: 2px solid rgba(96, 40, 27, .86);
    outline-offset: 4px;
    box-shadow: 0 0 0 7px rgba(219, 190, 126, .38);
  }
  .canvas-grimoire-surface:focus:not(:focus-visible) { outline: none; }
  .canvas-grimoire-live,
  .canvas-grimoire-sr {
    position: absolute !important;
    width: 1px !important;
    height: 1px !important;
    padding: 0 !important;
    margin: -1px !important;
    overflow: hidden !important;
    clip: rect(0, 0, 0, 0) !important;
    white-space: nowrap !important;
    border: 0 !important;
  }
  @media (max-width: 699px) {
    .canvas-grimoire-experience {
      --grimoire-stage-height: max(780px, 100svh);
      height: calc(var(--grimoire-stage-height) + 680svh);
      min-height: calc(780px + 680svh);
    }
    .canvas-grimoire-stage { top: 0; }
    .canvas-grimoire-language {
      top: 20px;
      right: 24px;
      font-size: .7rem;
    }
    .canvas-grimoire-profile {
      top: 20px;
      left: 24px;
      font-size: .7rem;
    }
    .canvas-grimoire-product-link {
      padding: 8px 0;
      font-size: .74rem;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .canvas-grimoire-action { scroll-behavior: auto; }
    .canvas-grimoire-product-links { animation: none; }
    .canvas-grimoire-stage[data-verso] .canvas-grimoire-surface,
    .canvas-grimoire-stage[data-verso] .canvas-grimoire-hint { animation-duration: 1ms !important; }
  }
`;

type CanvasGrimoireExperienceProps = {
  content: SiteContent;
  locale: Locale;
  alternateHref: string;
  alternateLabel: string;
  /** The HTML edition with every product, skill, and role in full. */
  profileHref: string;
};

export function CanvasGrimoireExperience({
  content,
  locale,
  alternateHref,
  alternateLabel,
  profileHref,
}: CanvasGrimoireExperienceProps) {
  const descriptionId = useId();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hintCanvasRef = useRef<HTMLCanvasElement>(null);
  const scorchHintCanvasRef = useRef<HTMLCanvasElement>(null);
  const wrapperRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const textRendererRef = useRef<PhysicalInkTextRenderer | null>(null);
  const parchmentRendererRef = useRef<PhysicalParchmentRenderer | null>(null);
  const sizeRef = useRef<CanvasSize>({ width: 0, height: 0, dpr: 1 });
  const visualRef = useRef<VisualState>({
    scorch: 0,
    active: 0,
    chapterPhase: 1,
    palimpsest: { from: 0, to: 0, progress: 0 },
    magicPhase: 0,
    awakened: false,
    points: [],
    ritualStrokes: [],
    marks: [],
    draining: { marks: [], strength: 0 },
    cast: { x: 0.5, y: 0.5, name: "VESTIGIUM", serial: 0 },
    ritual: { stage: "idle", sigil: null, mechanismPhase: 0, guideOpacity: 0 },
  });
  const drawingRef = useRef(false);
  const lengthRef = useRef(0);
  const animationRef = useRef<number | null>(null);
  const hintAnimationRef = useRef<number | null>(null);
  const hintModeRef = useRef<"tracing" | "burst" | null>(null);
  const paintFrameRef = useRef<number | null>(null);
  const versoTimersRef = useRef<number[]>([]);
  const reducedMotionRef = useRef(false);
  const inkReadyRef = useRef(false);
  /** Pools still filling or wicking; each frame moves their edges. */
  const spreadingPoolsRef = useRef(new Set<InkPool>());
  const poolFrameRef = useRef<number | null>(null);
  const poolSerialRef = useRef(0);
  const drainTimerRef = useRef<number | null>(null);
  const drainFrameRef = useRef<number | null>(null);
  /** The last scroll, key, wheel or touch on the vellum. Hints wait for silence. */
  const lastInputRef = useRef(0);
  /** Set once the reader has drawn a circle; the vellum stops suggesting one. */
  const circleLearnedRef = useRef(false);
  /** Set once the reader has turned a page: the circle then comes first, the arrow later. */
  const pageTurnedRef = useRef(false);
  /** The circle that summoned the octagram, kept for the verso's layer of the reader's ink. */
  const circleStrokeRef = useRef<InkPoint[]>([]);
  const [scorchPhase, setScorchPhase] = useState<"dark" | "rising" | "settled">("dark");
  const [active, setActive] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [announcement, setAnnouncement] = useState<string>(COPY[locale].keyboard);
  const [versoPhase, setVersoPhase] = useState<"surface" | "priming" | VersoPhase>("surface");
  const [versoPipeline, setVersoPipeline] = useState<VersoPipeline | null>(null);

  const labels = useMemo(
    () => VIEW_IDS.map((view) => chapterLabel(view, content, locale)),
    [content, locale],
  );

  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    paintScene(
      canvas,
      sizeRef.current,
      visualRef.current,
      content,
      locale,
      textRendererRef.current,
      parchmentRendererRef.current,
    );
    // Every late asset repaints, so this is current whenever the scorch asks.
    const text = textRendererRef.current;
    inkReadyRef.current = Boolean(parchmentRendererRef.current?.available)
      && Boolean(vellumTexture?.complete && vellumTexture.naturalWidth > 0)
      && document.fonts.status === "loaded"
      && (text ? text.available && text.pendingRuns.length === 0 : !PhysicalInkTextRenderer.isSupported());
  }, [content, locale]);

  const schedulePaint = useCallback(() => {
    if (paintFrameRef.current !== null) return;
    paintFrameRef.current = requestAnimationFrame(() => {
      paintFrameRef.current = null;
      paint();
    });
  }, [paint]);

  /** Moves every pool's edge toward the ink beneath it until all have settled. */
  const spreadPools = useCallback(() => {
    if (poolFrameRef.current !== null) return;
    let previous = performance.now();
    const step = (now: number) => {
      const elapsed = Math.max(0, now - previous);
      previous = now;
      const pools = spreadingPoolsRef.current;
      pools.forEach((pool) => {
        const target = inkPoolTarget(pool, now);
        if (reducedMotionRef.current && pool.settledAt !== null) pool.radius = target;
        else pool.radius += (target - pool.radius) * (1 - Math.exp(-elapsed / INK_POOL_EASE_MS));
        if (pool.settledAt !== null && Math.abs(target - pool.radius) < 0.03) {
          pool.radius = target;
          pools.delete(pool);
        }
      });
      schedulePaint();
      poolFrameRef.current = pools.size > 0 ? requestAnimationFrame(step) : null;
    };
    poolFrameRef.current = requestAnimationFrame(step);
  }, [schedulePaint]);

  const cancelDrain = useCallback(() => {
    if (drainTimerRef.current !== null) {
      window.clearTimeout(drainTimerRef.current);
      drainTimerRef.current = null;
    }
  }, []);

  /**
   * Lets the vellum drink the reader's marks. After a pause it takes all of
   * them, with the spell their last gesture woke; when a circle is recognised
   * it takes only the earlier marks, so the circle stands alone.
   */
  const drainMarks = useCallback((includeCurrent: boolean) => {
    const state = visualRef.current;
    const takeCurrent = includeCurrent && state.ritual.stage === "idle" && !drawingRef.current;
    const marks = takeCurrent
      ? [...state.marks, ...(state.points.length > 0 ? [state.points] : [])]
      : state.marks;
    if (marks.length === 0) return;
    if (drainFrameRef.current !== null) cancelAnimationFrame(drainFrameRef.current);
    state.marks = [];
    if (takeCurrent) state.points = [];
    state.draining = { marks, strength: 0 };
    const magicFrom = takeCurrent ? state.magicPhase : 0;
    const finish = () => {
      drainFrameRef.current = null;
      state.draining = { marks: [], strength: 0 };
      if (takeCurrent && state.ritual.stage === "idle") {
        state.magicPhase = 0;
        state.awakened = false;
      }
      paint();
    };
    if (reducedMotionRef.current) {
      finish();
      return;
    }
    const started = performance.now();
    const step = (now: number) => {
      const progress = clamp(0, (now - started) / MARK_DRAIN_MS, 1);
      state.draining.strength = smoothstep(0, 1, progress);
      if (takeCurrent && state.ritual.stage === "idle" && magicFrom > 0) {
        state.magicPhase = magicFrom * (1 - smoothstep(0, 0.85, progress));
      }
      if (progress >= 1) {
        finish();
        return;
      }
      paint();
      drainFrameRef.current = requestAnimationFrame(step);
    };
    drainFrameRef.current = requestAnimationFrame(step);
  }, [paint]);

  const scheduleDrain = useCallback(() => {
    cancelDrain();
    drainTimerRef.current = window.setTimeout(() => {
      drainTimerRef.current = null;
      drainMarks(true);
    }, MARK_DRAIN_DELAY_MS);
  }, [cancelDrain, drainMarks]);

  useEffect(() => {
    let disposed = false;
    let instance: PhysicalInkTextRenderer | null = null;
    if (!PhysicalInkTextRenderer.isSupported()) return;
    void PhysicalInkTextRenderer.create({
      fontFaces: locale === "ja"
        ? [
            { url: assetUrl("fonts/YujiSyuku-Portfolio.woff"), weight: 400, family: "manuscript" },
            { url: assetUrl("fonts/NotoSerifJP-Portfolio.woff"), weight: 400, family: "reference" },
            { url: assetUrl("fonts/NotoSerifJP-Portfolio-Semibold.woff"), weight: 600, family: "reference" },
            { url: assetUrl("fonts/IMFellEnglish-Portfolio.woff"), weight: 400, family: "display" },
          ]
        : [
            { url: assetUrl("fonts/IMFellEnglish-Portfolio.woff"), weight: 400, family: "manuscript" },
            { url: assetUrl("fonts/Fondamento-Portfolio-Italic.woff"), weight: 400, italic: true, family: "manuscript" },
            { url: assetUrl("fonts/IMFellEnglishSC-Portfolio.woff"), weight: 400, family: "reference" },
            { url: assetUrl("fonts/IMFellEnglish-Portfolio.woff"), weight: 400, family: "display" },
          ],
      maxDevicePixelRatio: 2,
      onInvalidate: schedulePaint,
    }).then((renderer) => {
      if (disposed) {
        renderer?.dispose();
        return;
      }
      instance = renderer;
      textRendererRef.current = renderer;
      schedulePaint();
    });
    return () => {
      disposed = true;
      if (textRendererRef.current === instance) textRendererRef.current = null;
      instance?.dispose();
    };
  }, [locale, schedulePaint]);

  useEffect(() => {
    let disposed = false;
    let instance: PhysicalParchmentRenderer | null = null;
    void PhysicalParchmentRenderer.create({
      maxDevicePixelRatio: 2,
      onInvalidate: schedulePaint,
    }).then((renderer) => {
      if (disposed) {
        renderer?.dispose();
        return;
      }
      instance = renderer;
      parchmentRendererRef.current = renderer;
      schedulePaint();
    });
    return () => {
      disposed = true;
      if (parchmentRendererRef.current === instance) parchmentRendererRef.current = null;
      instance?.dispose();
    };
  }, [schedulePaint]);

  const cancelAnimation = useCallback(() => {
    if (animationRef.current !== null) {
      cancelAnimationFrame(animationRef.current);
      animationRef.current = null;
    }
  }, []);

  const clearVersoTimers = useCallback(() => {
    versoTimersRef.current.forEach((timer) => window.clearTimeout(timer));
    versoTimersRef.current = [];
  }, []);

  // The turn starts once it is due and the verso has its sheets on the GPU;
  // a turn that started earlier would upload them in its first frames.
  const versoPrimedRef = useRef(false);
  const turnDueRef = useRef(false);
  const startTurn = useCallback(() => {
    turnDueRef.current = false;
    setVersoPhase("entering");
    versoTimersRef.current.push(window.setTimeout(() => setVersoPhase("active"), VERSO_TIMINGS.entering));
  }, []);
  const handleVersoPrimed = useCallback(() => {
    versoPrimedRef.current = true;
    if (turnDueRef.current) startTurn();
  }, [startTurn]);
  const openVerso = useCallback(() => {
    clearVersoTimers();
    versoPrimedRef.current = false;
    turnDueRef.current = false;
    setVersoPhase("priming");
    if (reducedMotionRef.current) {
      setVersoPhase("active");
      return;
    }
    // The octagram takes effect on the page first; the page comes loose as
    // the heat reaches the corner pins. If the verso is still not ready well
    // after that, the turn goes ahead without waiting further.
    versoTimersRef.current = [
      window.setTimeout(() => {
        if (versoPrimedRef.current) startTurn();
        else turnDueRef.current = true;
      }, VERSO_TURN_AT),
      window.setTimeout(() => {
        if (turnDueRef.current) startTurn();
      }, VERSO_TURN_AT + 2500),
    ];
  }, [clearVersoTimers, startTurn]);

  const returnToSurface = useCallback(() => {
    clearVersoTimers();
    setVersoPhase("recalling");
    setAnnouncement(locale === "ja" ? "分解したレイヤーをポートフォリオへ戻している。" : "The separated layers are returning to the portfolio.");
    if (reducedMotionRef.current) {
      setVersoPhase("surface");
      setAnnouncement(COPY[locale].keyboard);
      return;
    }
    versoTimersRef.current = [
      window.setTimeout(() => setVersoPhase("closing"), VERSO_TIMINGS.recalling),
      window.setTimeout(() => {
        setVersoPhase("surface");
        setAnnouncement(COPY[locale].keyboard);
      }, VERSO_TIMINGS.recalling + VERSO_TIMINGS.closing),
    ];
  }, [clearVersoTimers, locale]);

  const clearTracingHint = useCallback(() => {
    const canvas = hintCanvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
  }, []);

  const cancelTracingHint = useCallback(() => {
    if (hintAnimationRef.current !== null) {
      cancelAnimationFrame(hintAnimationRef.current);
      hintAnimationRef.current = null;
    }
    hintModeRef.current = null;
    clearTracingHint();
  }, [clearTracingHint]);

  /** The completed octagram takes effect on the page itself; the verso follows. */
  const playSigilActivation = useCallback((sigil: Octagram) => {
    cancelTracingHint();
    if (reducedMotionRef.current) return;
    const canvas = hintCanvasRef.current;
    const context = canvas?.getContext("2d");
    const mainCanvas = canvasRef.current;
    if (!canvas || !context || !mainCanvas) return;
    const serial = sigil.serial;
    const scorchCanvas = scorchHintCanvasRef.current;
    const scorchContext = scorchCanvas?.getContext("2d") ?? null;
    const size = sizeRef.current;
    const scratch = document.createElement("canvas");
    scratch.width = Math.max(1, Math.round(size.width / 2));
    scratch.height = Math.max(1, Math.round(size.height / 2));
    const soft = document.createElement("canvas");
    soft.width = scratch.width;
    soft.height = scratch.height;
    const writing = { ink: inkSurfaceLayer(mainCanvas, size).canvas, scratch, soft };
    const started = performance.now();
    let lastPaint = 0;
    hintModeRef.current = "burst";
    const clearScorch = () => {
      if (!scorchCanvas || !scorchContext) return;
      scorchContext.setTransform(1, 0, 0, 1, 0, 0);
      scorchContext.clearRect(0, 0, scorchCanvas.width, scorchCanvas.height);
    };
    const activate = (now: number) => {
      const currentSigil = visualRef.current.ritual.sigil;
      const seconds = (now - started) / 1000;
      if (!currentSigil || currentSigil.serial !== serial || seconds >= SIGIL_ACTIVATION_SECONDS) {
        hintAnimationRef.current = null;
        hintModeRef.current = null;
        clearTracingHint();
        clearScorch();
        return;
      }
      if (now - lastPaint >= 20) {
        lastPaint = now;
        const current = sizeRef.current;
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.setTransform(current.dpr, 0, 0, current.dpr, 0, 0);
        drawSigilActivation(context, scorchContext, current.width, current.height, sigil, seconds, visualRef.current.ritual.mechanismPhase, writing);
      }
      hintAnimationRef.current = requestAnimationFrame(activate);
    };
    hintAnimationRef.current = requestAnimationFrame(activate);
  }, [cancelTracingHint, clearTracingHint]);

  const playRitualBurst = useCallback((sigil: Octagram) => {
    cancelTracingHint();
    if (reducedMotionRef.current) return;
    const canvas = hintCanvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const serial = sigil.serial;
    const duration = 1120;
    const started = performance.now();
    let lastPaint = 0;
    hintModeRef.current = "burst";
    const animate = (now: number) => {
      const currentSigil = visualRef.current.ritual.sigil;
      if (!currentSigil || currentSigil.serial !== serial) {
        hintAnimationRef.current = null;
        hintModeRef.current = null;
        clearTracingHint();
        return;
      }
      if (now - lastPaint >= 20) {
        lastPaint = now;
        const phase = clamp(0, (now - started) / duration, 1);
        const size = sizeRef.current;
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
        const mainCanvas = canvasRef.current;
        const material = mainCanvas ? inkSurfaceLayer(mainCanvas, size) : null;
        drawRitualCompletionBurst(context, size.width, size.height, sigil, phase, material);
        if (phase >= 1) {
          hintAnimationRef.current = null;
          hintModeRef.current = null;
          clearTracingHint();
          return;
        }
      }
      hintAnimationRef.current = requestAnimationFrame(animate);
    };
    hintAnimationRef.current = requestAnimationFrame(animate);
  }, [cancelTracingHint, clearTracingHint]);

  const startTracingHint = useCallback(() => {
    cancelTracingHint();
    const canvas = hintCanvasRef.current;
    const context = canvas?.getContext("2d");
    const sigil = visualRef.current.ritual.sigil;
    if (!canvas || !context || !sigil || visualRef.current.ritual.stage !== "summoned") return;
    const serial = sigil.serial;
    const started = performance.now();
    let lastPaint = 0;
    hintModeRef.current = "tracing";

    const render = (phase: number) => {
      const size = sizeRef.current;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
      const mainCanvas = canvasRef.current;
      const material = mainCanvas ? inkSurfaceLayer(mainCanvas, size) : null;
      drawTracingHint(context, size.width, size.height, sigil, phase, material);
    };

    if (reducedMotionRef.current) {
      render(0.07);
      return;
    }

    const animate = (now: number) => {
      const ritual = visualRef.current.ritual;
      if (ritual.stage !== "summoned" || ritual.sigil?.serial !== serial) {
        hintAnimationRef.current = null;
        hintModeRef.current = null;
        clearTracingHint();
        return;
      }
      // Leave a short silence between circuits so this reads as an invitation,
      // rather than a permanent loading spinner. The overlay is intentionally
      // capped around 30fps and never re-renders the parchment or its text.
      if (now - lastPaint >= 32) {
        lastPaint = now;
        const cycle = (now - started) % 13500;
        if (cycle >= 750 && cycle <= 12750) render((cycle - 750) / 12000);
        else clearTracingHint();
      }
      hintAnimationRef.current = requestAnimationFrame(animate);
    };
    hintAnimationRef.current = requestAnimationFrame(animate);
  }, [cancelTracingHint, clearTracingHint]);

  const selectChapter = useCallback((index: number) => {
    const next = (index + VIEW_IDS.length) % VIEW_IDS.length;
    cancelAnimation();
    cancelTracingHint();
    const wrapper = wrapperRef.current;
    const stage = stageRef.current;
    if (!wrapper || !stage) return;
    const rect = wrapper.getBoundingClientRect();
    const stickyTop = Number.parseFloat(getComputedStyle(stage).top) || 0;
    const travel = Math.max(1, wrapper.offsetHeight - stage.offsetHeight);
    const sectionStart = window.scrollY + rect.top - stickyTop;
    window.scrollTo({
      top: sectionStart + travel * (next / (VIEW_IDS.length - 1)),
      behavior: reducedMotionRef.current ? "auto" : "smooth",
    });
    setAnnouncement(labels[next]);
  }, [cancelAnimation, cancelTracingHint, labels]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => { reducedMotionRef.current = media.matches; };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    const stage = stageRef.current;
    if (!wrapper || !stage) return;
    let frame: number | null = null;
    let needsMeasure = true;
    let sectionStart = 0;
    let travel = 1;
    let lastPaintKey = "";
    let lastInkMotion = "";
    const update = () => {
      frame = null;
      if (needsMeasure) {
        const rect = wrapper.getBoundingClientRect();
        const stickyTop = Number.parseFloat(getComputedStyle(stage).top) || 0;
        sectionStart = window.scrollY + rect.top - stickyTop;
        travel = Math.max(1, wrapper.offsetHeight - stage.offsetHeight);
        needsMeasure = false;
      }
      const scrollProgress = clamp(0, (window.scrollY - sectionStart) / travel, 1);
      const position = scrollProgress * (VIEW_IDS.length - 1);
      const base = Math.min(VIEW_IDS.length - 1, Math.floor(position));
      const local = position - base;
      const rawTransitionProgress = base >= VIEW_IDS.length - 1 || local < 0.14
        ? 0
        : smoothstep(0.14, 0.98, local);
      // The sticky parchment does not move with every scroll pixel. Quantizing
      // only its internal ink phase avoids redundant full-surface GPU uploads
      // while retaining more steps than the eye can distinguish in this slow
      // transition.
      const transitionProgress = Math.round(rawTransitionProgress * 120) / 120;
      const to = transitionProgress > 0 ? Math.min(VIEW_IDS.length - 1, base + 1) : base;
      const nextActive = reducedMotionRef.current
        ? Math.min(VIEW_IDS.length - 1, Math.round(position))
        : transitionProgress >= 0.74 ? to : base;
      const state = visualRef.current;
      state.palimpsest = reducedMotionRef.current
        ? { from: nextActive, to: nextActive, progress: 0 }
        : { from: base, to, progress: transitionProgress };
      state.chapterPhase = 1;
      if (state.active !== nextActive) {
        state.active = nextActive;
        state.points = [];
        state.ritualStrokes = [];
        // By now the turn has drunk the reader's marks with the old page.
        state.marks = [];
        state.draining = { marks: [], strength: 0 };
        if (drainTimerRef.current !== null) {
          window.clearTimeout(drainTimerRef.current);
          drainTimerRef.current = null;
        }
        if (drainFrameRef.current !== null) {
          cancelAnimationFrame(drainFrameRef.current);
          drainFrameRef.current = null;
        }
        spreadingPoolsRef.current.clear();
        pageTurnedRef.current = true;
        state.magicPhase = 0;
        state.awakened = false;
        state.ritual = { stage: "idle", sigil: null, mechanismPhase: 0, guideOpacity: 0 };
        setActive(nextActive);
        setAnnouncement(labels[nextActive]);
      }
      // Text links belong to a settled folio. While one chapter's ink drains
      // and the next bleeds in, they step aside instead of floating over the
      // other chapter's text.
      // Scrolling is not snapped, so a reader may stop just inside a turn. The
      // first few hundredths of a turn barely touch the old page, and the last
      // few leave the new one fully scorched, so both count as a still folio.
      const inkMotion = transitionProgress > 0.04 && transitionProgress < 0.96 ? "moving" : "still";
      if (inkMotion !== lastInkMotion) {
        lastInkMotion = inkMotion;
        stage.dataset.inkMotion = inkMotion;
      }
      const paintKey = `${base}:${to}:${transitionProgress}:${nextActive}`;
      if (paintKey !== lastPaintKey) {
        lastPaintKey = paintKey;
        paint();
      }
    };
    const schedule = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(update);
    };
    window.addEventListener("scroll", schedule, { passive: true });
    const scheduleMeasure = () => {
      needsMeasure = true;
      schedule();
    };
    window.addEventListener("resize", scheduleMeasure);
    update();
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", scheduleMeasure);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [labels, paint]);

  useEffect(() => {
    const wrapper = stageRef.current;
    const canvas = canvasRef.current;
    const hintCanvas = hintCanvasRef.current;
    const scorchHintCanvas = scorchHintCanvasRef.current;
    if (!wrapper || !canvas || !hintCanvas || !scorchHintCanvas) return;
    const resize = () => {
      const rect = wrapper.getBoundingClientRect();
      const width = Math.max(1, rect.width);
      const height = Math.max(1, rect.height);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const previousSize = sizeRef.current;
      const state = visualRef.current;
      if (
        previousSize.width > 0
        && previousSize.height > 0
        && (previousSize.width !== width || previousSize.height !== height)
        && (
          state.points.length > 0
          || state.ritualStrokes.length > 0
          || state.marks.length > 0
          || state.draining.marks.length > 0
        )
      ) {
        const scaleX = width / previousSize.width;
        const scaleY = height / previousSize.height;
        const widthScale = Math.sqrt(scaleX * scaleY);
        const rescale = (stroke: InkPoint[]) => stroke.map((point) => ({
          ...point,
          x: point.x * scaleX,
          y: point.y * scaleY,
          width: clamp(0.5, point.width * widthScale, 3.1),
        }));
        state.points = rescale(state.points);
        state.ritualStrokes = state.ritualStrokes.map(rescale);
        state.marks = state.marks.map(rescale);
        state.draining = { ...state.draining, marks: state.draining.marks.map(rescale) };
      }
      sizeRef.current = { width, height, dpr };
      const physicalWidth = Math.round(width * dpr);
      const physicalHeight = Math.round(height * dpr);
      if (canvas.width !== physicalWidth || canvas.height !== physicalHeight) {
        canvas.width = physicalWidth;
        canvas.height = physicalHeight;
      }
      if (hintCanvas.width !== physicalWidth || hintCanvas.height !== physicalHeight) {
        hintCanvas.width = physicalWidth;
        hintCanvas.height = physicalHeight;
      }
      // Resizing clears this canvas; the hint scheduler rebuilds its marks.
      if (scorchHintCanvas.width !== physicalWidth || scorchHintCanvas.height !== physicalHeight) {
        scorchHintCanvas.width = physicalWidth;
        scorchHintCanvas.height = physicalHeight;
      }
      setSize((current) => current.width === width && current.height === height ? current : { width, height });
      paint();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(wrapper);
    resize();
    return () => observer.disconnect();
  }, [paint]);

  useEffect(() => {
    let disposed = false;
    const repaint = () => { if (!disposed) paint(); };
    loadVellumTexture(repaint);
    void document.fonts.ready.then(repaint);
    document.fonts.addEventListener("loadingdone", repaint);
    return () => {
      disposed = true;
      document.fonts.removeEventListener("loadingdone", repaint);
    };
  }, [paint]);

  useEffect(() => {
    setAnnouncement(COPY[locale].keyboard);
    paint();
  }, [locale, paint]);

  useEffect(() => {
    const state = visualRef.current;
    const stage = stageRef.current;
    if (!stage) return;
    let frame: number | null = null;
    let rushing = false;
    const rush = () => { rushing = true; };
    const stopListening = () => {
      window.removeEventListener("scroll", rush);
      stage.removeEventListener("pointerdown", rush);
    };
    const settle = () => {
      frame = null;
      stopListening();
      state.scorch = 1;
      setScorchPhase("settled");
      paint();
    };
    // The scorch belongs to the title page. A page restored further down, or a
    // reader who has asked for less motion, gets the settled ink at once.
    if (reducedMotionRef.current || window.scrollY > 4) {
      settle();
      return;
    }
    window.addEventListener("scroll", rush, { passive: true });
    stage.addEventListener("pointerdown", rush);

    const mounted = performance.now();
    let pageShownAt: number | null = null;
    let started = false;
    let previous = mounted;
    let elapsed = 0;
    let linksShown = false;
    const paintScorch = (progress: number) => {
      state.scorch = progress;
      const canvas = canvasRef.current;
      // A page turn started by scrolling owns the ink texture. Repaint fully
      // so that its scorch and this one combine.
      const turning = pageTurnFrame(state).scorch < 1;
      const surface = turning ? null : parchmentRendererRef.current?.renderScorch(progress);
      if (canvas && surface) paintScorchFrame(canvas, sizeRef.current, surface);
      else paint();
    };
    const step = (now: number) => {
      if (!started) {
        // Moving on before the scorch starts is no reason to wait for it.
        if (rushing) {
          settle();
          return;
        }
        const waited = now - mounted;
        if (pageShownAt === null && (parchmentRendererRef.current?.hasFrame || waited >= SCORCH_WAIT_LIMIT_MS)) {
          pageShownAt = now;
          setScorchPhase("rising");
        }
        const held = pageShownAt !== null && now - pageShownAt >= SCORCH_HOLD_MS;
        if (waited < SCORCH_WAIT_LIMIT_MS && !(inkReadyRef.current && held)) {
          frame = requestAnimationFrame(step);
          return;
        }
        started = true;
        previous = now;
      }
      elapsed += (now - previous) * (rushing ? SCORCH_RUSH : 1);
      previous = now;
      const progress = elapsed / SCORCH_DURATION_MS;
      if (progress >= 1) {
        settle();
        return;
      }
      if (progress >= 0.6 && !linksShown) {
        linksShown = true;
        setScorchPhase("settled");
      }
      paintScorch(progress);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => {
      stopListening();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [paint]);

  // Once the reader has been still for a while, the vellum suggests the next
  // gesture: scrolling first, then drawing a circle. Any input sends the hint
  // back into the skin at once.
  useEffect(() => {
    const stage = stageRef.current;
    const overlay = scorchHintCanvasRef.current;
    const context = overlay?.getContext("2d");
    if (!stage || !overlay || !context) return;
    type HintKind = "arrow" | "circle";
    type Showing = {
      kind: HintKind;
      mark: ScorchHintMark;
      started: number;
      rise: number;
      hold: number;
      sink: number;
      gain: number;
      dismissedAt: number | null;
      dismissFrame: ScorchHintFrame | null;
      holdRendered: boolean;
    };
    let showing: Showing | null = null;
    let restUntil = 0;
    let lastKind: HintKind | null = null;
    let settledAt: number | null = null;
    let noRoom: string | null = null;
    let frame: number | null = null;
    let wake: number | null = null;
    let lastRender = 0;
    lastInputRef.current = performance.now();

    const stopWaiting = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      if (wake !== null) window.clearTimeout(wake);
      frame = null;
      wake = null;
    };
    const clearShowing = () => {
      stopWaiting();
      if (showing) clearScorchHintMark(context, showing.mark);
      showing = null;
    };
    const ease = (progress: number) => 0.5 - 0.5 * Math.cos(Math.PI * progress);
    const frameAt = (hint: Showing, now: number): ScorchHintFrame | null => {
      const span = 1 + 1 / hint.gain;
      const elapsed = now - hint.started;
      if (reducedMotionRef.current) {
        return elapsed < hint.rise + hint.hold + hint.sink
          ? { front: span, gain: hint.gain, hold: HINT_HOLD, sinking: false }
          : null;
      }
      if (elapsed < hint.rise) {
        return { front: ease(elapsed / hint.rise) * span, gain: hint.gain, hold: HINT_HOLD, sinking: false };
      }
      if (elapsed < hint.rise + hint.hold) return { front: span, gain: hint.gain, hold: HINT_HOLD, sinking: false };
      const sinking = (elapsed - hint.rise - hint.hold) / hint.sink;
      if (sinking >= 1) return null;
      return { front: ease(sinking) * span, gain: hint.gain, hold: HINT_HOLD, sinking: true };
    };
    const ensureFrame = () => {
      if (wake !== null) {
        window.clearTimeout(wake);
        wake = null;
      }
      if (frame === null) frame = requestAnimationFrame(step);
    };
    const step = (now: number) => {
      frame = null;
      const hint = showing;
      if (!hint) return;
      if (stage.hasAttribute("data-verso")) {
        clearShowing();
        return;
      }
      let current: ScorchHintFrame | null;
      if (hint.dismissedAt !== null && hint.dismissFrame) {
        const progress = (now - hint.dismissedAt) / HINT_DISMISS_MS;
        if (progress >= 1 || reducedMotionRef.current) {
          clearShowing();
          return;
        }
        current = { ...hint.dismissFrame, hold: hint.dismissFrame.hold * (1 - smoothstep(0, 1, progress)) };
      } else {
        current = frameAt(hint, now);
        if (!current) {
          clearShowing();
          restUntil = now + HINT_REST_MS;
          return;
        }
      }
      const elapsed = now - hint.started;
      const holding = hint.dismissedAt === null && (reducedMotionRef.current || (elapsed >= hint.rise && elapsed < hint.rise + hint.hold));
      // The overlay is capped near 30fps and never repaints the parchment.
      if (now - lastRender >= 32 || (holding && !hint.holdRendered)) {
        lastRender = now;
        renderScorchHintMark(context, hint.mark, current);
        if (holding) hint.holdRendered = true;
      }
      if (holding && hint.holdRendered) {
        // Nothing moves while a hint holds; wake when it starts to sink.
        const remaining = reducedMotionRef.current
          ? hint.rise + hint.hold + hint.sink - elapsed
          : hint.rise + hint.hold - elapsed;
        wake = window.setTimeout(() => {
          wake = null;
          ensureFrame();
        }, Math.max(16, remaining));
        return;
      }
      frame = requestAnimationFrame(step);
    };

    const onInput = () => {
      const now = performance.now();
      lastInputRef.current = now;
      lastKind = null;
      if (showing && showing.dismissedAt === null) {
        showing.dismissFrame = frameAt(showing, now) ?? { front: 0, gain: showing.gain, hold: 0, sinking: false };
        showing.dismissedAt = now;
        ensureFrame();
      }
    };
    const onResize = () => {
      clearShowing();
      noRoom = null;
    };

    const buildArrow = () => {
      const size = sizeRef.current;
      const placement = scrollArrowPlacement(size);
      return scrollArrowMark(placement.centerX, placement.tipY, placement.length, size.dpr, size.height);
    };
    const buildCircle = () => {
      const canvas = canvasRef.current;
      const size = sizeRef.current;
      if (!canvas) return null;
      const stageRect = stage.getBoundingClientRect();
      const blocked: ScorchHintBox[] = Array.from(stage.querySelectorAll(
        ".canvas-grimoire-language, .canvas-grimoire-profile, .canvas-grimoire-product-links, .canvas-grimoire-action",
      )).map((element) => {
        const rect = element.getBoundingClientRect();
        return { x: rect.left - stageRect.left - 8, y: rect.top - stageRect.top - 8, width: rect.width + 16, height: rect.height + 16 };
      });
      const arrow = scrollArrowPlacement(size);
      blocked.push({ x: arrow.centerX - 44, y: arrow.tipY - arrow.length - 22, width: 88, height: arrow.length + 44 });
      const spot = findOpenVellum(inkSurfaceLayer(canvas, size).canvas, size, blocked);
      return spot ? drawCircleMark(spot.x, spot.y, spot.radius, size.dpr, size.height) : null;
    };

    const tick = () => {
      if (showing) return;
      const now = performance.now();
      const state = visualRef.current;
      const size = sizeRef.current;
      if (state.scorch < 1) return;
      settledAt ??= now;
      const eligible = !stage.hasAttribute("data-scorch")
        && !stage.hasAttribute("data-verso")
        && stage.dataset.inkMotion !== "moving"
        && document.visibilityState === "visible"
        && !drawingRef.current
        && state.ritual.stage === "idle"
        && state.points.length === 0
        && state.marks.length === 0
        && state.draining.marks.length === 0
        && size.width > 0;
      if (!eligible || now < restUntil) return;
      const idle = now - Math.max(lastInputRef.current, settledAt);
      const lastPage = state.active >= VIEW_IDS.length - 1;
      const arrowAfter = state.active === 0 && !pageTurnedRef.current ? HINT_ARROW_FIRST_MS : HINT_ARROW_LATER_MS;
      const circleAfter = pageTurnedRef.current ? HINT_CIRCLE_AFTER_TURN_MS : HINT_CIRCLE_MS;
      const arrowDue = !lastPage && idle >= arrowAfter;
      const roomKey = `${state.active}:${size.width}x${size.height}`;
      const circleDue = !circleLearnedRef.current && idle >= circleAfter && noRoom !== roomKey;
      let kind: HintKind | null = null;
      if (arrowDue && circleDue) kind = lastKind === "arrow" ? "circle" : "arrow";
      else if (arrowDue) kind = "arrow";
      else if (circleDue) kind = "circle";
      if (!kind) return;
      const mark = kind === "arrow" ? buildArrow() : buildCircle();
      if (!mark) {
        if (kind === "circle") noRoom = roomKey;
        return;
      }
      lastKind = kind;
      showing = kind === "arrow"
        ? {
            kind, mark, started: now, gain: 1 / 0.5,
            rise: HINT_ARROW_RISE_MS, hold: HINT_ARROW_HOLD_MS, sink: HINT_ARROW_SINK_MS,
            dismissedAt: null, dismissFrame: null, holdRendered: false,
          }
        : {
            kind, mark, started: now, gain: 1 / 0.24,
            rise: HINT_CIRCLE_SWEEP_MS, hold: HINT_CIRCLE_HOLD_MS, sink: HINT_CIRCLE_SINK_MS,
            dismissedAt: null, dismissFrame: null, holdRendered: false,
          };
      lastRender = 0;
      ensureFrame();
    };

    const interval = window.setInterval(tick, 200);
    window.addEventListener("scroll", onInput, { passive: true });
    window.addEventListener("wheel", onInput, { passive: true });
    window.addEventListener("keydown", onInput);
    window.addEventListener("resize", onResize);
    stage.addEventListener("pointerdown", onInput);
    stage.addEventListener("touchstart", onInput, { passive: true });
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("scroll", onInput);
      window.removeEventListener("wheel", onInput);
      window.removeEventListener("keydown", onInput);
      window.removeEventListener("resize", onResize);
      stage.removeEventListener("pointerdown", onInput);
      stage.removeEventListener("touchstart", onInput);
      clearShowing();
    };
  }, []);

  useEffect(() => () => {
    cancelAnimation();
    cancelTracingHint();
    clearVersoTimers();
    cancelDrain();
    if (paintFrameRef.current !== null) cancelAnimationFrame(paintFrameRef.current);
    if (poolFrameRef.current !== null) cancelAnimationFrame(poolFrameRef.current);
    if (drainFrameRef.current !== null) cancelAnimationFrame(drainFrameRef.current);
  }, [cancelAnimation, cancelTracingHint, cancelDrain, clearVersoTimers]);

  useEffect(() => {
    if (versoPhase === "surface") return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && versoPhase === "active") returnToSurface();
    };
    window.addEventListener("keydown", handleEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleEscape);
    };
  }, [returnToSurface, versoPhase]);


  /**
   * Takes the front page apart into the visual elements it is stacked from.
   * Each layer is drawn by the page's own code with everything else left out;
   * the page is then painted back as it was. The work is spread over a few
   * frames so the octagram's burst keeps its frame rate.
   */
  const buildVisualLayers = async (sourceCanvas: HTMLCanvasElement, readerStrokes: InkPoint[][]): Promise<VisualLayerSet> => {
    // Each step waits two frames, so the GPU work of one step is done before
    // the next adds its own on top of a frame of the burst.
    const nextFrame = () => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    // Let the burst take its first frames before any of this.
    await new Promise<void>((resolve) => window.setTimeout(resolve, 260));
    const size = sizeRef.current;
    const layer = inkSurfaceLayer(sourceCanvas, size);
    const parchment = parchmentRendererRef.current?.available ? parchmentRendererRef.current : null;
    const text = textRendererRef.current?.available ? textRendererRef.current : null;
    const width = Math.max(1, Math.round(size.width));
    const height = Math.max(1, Math.round(size.height));
    const blank = () => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      return canvas;
    };
    const copied = (source: CanvasImageSource) => {
      const canvas = blank();
      canvas.getContext("2d")?.drawImage(source, 0, 0, width, height);
      return canvas;
    };
    /** The page's own pass: pores drink the ink, grooves darken it. */
    const absorbed = (canvas: HTMLCanvasElement) => {
      const context = canvas.getContext("2d");
      if (!context) return canvas;
      context.save();
      context.globalCompositeOperation = "destination-out";
      context.drawImage(layer.absorption, 0, 0, width, height);
      context.globalCompositeOperation = "source-atop";
      context.globalAlpha = 0.78;
      context.drawImage(layer.grooves, 0, 0, width, height);
      context.restore();
      return canvas;
    };
    const state = visualRef.current;

    // Desk: the table and the shadow the paper casts on it.
    const desk = copied(deskLayer(sourceCanvas, size));
    const deskContext = desk.getContext("2d");
    if (deskContext) {
      deskContext.save();
      deskContext.shadowColor = "rgba(0,0,0,.62)";
      deskContext.shadowBlur = size.width < 700 ? 16 : 30;
      deskContext.shadowOffsetX = size.width < 700 ? 2 : 7;
      deskContext.shadowOffsetY = size.width < 700 ? 8 : 16;
      deskContext.fillStyle = "#1a100b";
      deskContext.fill(paperPath(width, height));
      deskContext.restore();
    }
    const vellum = copied(layer.albedo);

    // Fibres: a solid coat of the page's ink, put through the page's pass.
    const fibres = blank();
    const fibreContext = fibres.getContext("2d");
    if (fibreContext) {
      fibreContext.save();
      fibreContext.clip(paperPath(width, height));
      // Lighter than the page's ink, so the sheets under it still show.
      fibreContext.fillStyle = "rgba(45, 28, 19, .7)";
      fibreContext.fillRect(0, 0, width, height);
      fibreContext.restore();
      absorbed(fibres);
    }
    await nextFrame();

    // Relief: the same shader over plain grey paper and no ink, so only the
    // light and shadow of the paper's height remain.
    let relief: HTMLCanvasElement | null = null;
    if (parchment) {
      // One frame over the textures already on the GPU, with plain paper and
      // no ink: nothing is uploaded for it, and the page's next frame sets
      // its own effects again.
      const frame = parchment.renderEffects({ plainPaper: true, withoutInk: true });
      if (frame) relief = copied(frame);
    }
    await nextFrame();

    // Lettering and ornaments: the page painted with nothing but its own
    // content. The glyphs still go to their own buffer but not into the ink,
    // so the ink holds the drawings alone. (Taking the glyphs out afterwards
    // leaves a trace: the type is laid at less than full opacity.)
    const clean: VisualState = {
      ...state,
      scorch: 1,
      palimpsest: { from: state.active, to: state.active, progress: 0 },
      magicPhase: 0,
      awakened: false,
      points: [],
      ritualStrokes: [],
      marks: [],
      draining: { marks: [], strength: 0 },
      ritual: { stage: "idle", sigil: null, mechanismPhase: 0, guideOpacity: 0 },
    };
    paintScene(sourceCanvas, size, clean, content, locale, text, parchment, { omitLettering: true, inkOnly: true });
    const lettering = text ? copied(layer.glyph) : null;
    const ornaments = copied(layer.canvas);
    paint();
    // The clean folio's writing, kept on a copy for placing the circle
    // invitation later; by then the page has long had its own ink back.
    const written = blank();
    const writtenContext = written.getContext("2d");
    if (writtenContext) {
      writtenContext.drawImage(ornaments, 0, 0);
      if (lettering) writtenContext.drawImage(lettering, 0, 0);
    }
    await nextFrame();

    // Sigil: the octagram and its words, settled.
    const sigil = blank();
    const sigilContext = sigil.getContext("2d");
    if (sigilContext && state.ritual.sigil) {
      drawMagic(sigilContext, width, height, state.cast, 1, locale, [], { ...state.ritual, mechanismPhase: 1, guideOpacity: 1 });
    }

    // The reader's ink: their circle, the traced chords and any marks left.
    const readerInk = blank();
    const readerContext = readerInk.getContext("2d");
    if (readerContext) {
      [...state.marks, ...readerStrokes].forEach((stroke) => drawInkStroke(readerContext, stroke));
      absorbed(readerInk);
    }
    await nextFrame();

    // Light: the tracing light at one moment of its circuit, and the two
    // invitations scorched where the page would put them. The circle's place
    // is found later, by finishLight, when nothing is animating.
    const light = blank();
    const lightContext = light.getContext("2d");
    const scratch = blank();
    const scratchContext = scratch.getContext("2d", { willReadFrequently: true });
    const scorchOntoLight = (mark: ScorchHintMark | null) => {
      if (!mark || !lightContext || !scratchContext) return false;
      renderScorchHintMark(scratchContext, mark, { front: 1 + 1 / 0.24, gain: 1 / 0.24, hold: HINT_HOLD, sinking: false });
      // The overlay multiplies the paper; on its own sheet, white is nothing.
      const x = Math.round(mark.box.x);
      const y = Math.round(mark.box.y);
      const image = scratchContext.getImageData(x, y, mark.pixelWidth, mark.pixelHeight);
      const pixels = image.data;
      for (let index = 0; index < pixels.length; index += 4) {
        const darkest = Math.min(pixels[index], pixels[index + 1], pixels[index + 2]);
        pixels[index + 3] = 255 - darkest;
      }
      scratchContext.putImageData(image, x, y);
      lightContext.drawImage(scratch, x, y, mark.pixelWidth, mark.pixelHeight, x, y, mark.pixelWidth, mark.pixelHeight);
      return true;
    };
    if (lightContext && state.ritual.sigil) drawTracingHint(lightContext, width, height, state.ritual.sigil, 0.31, layer, false);
    const arrow = scrollArrowPlacement(size);
    scorchOntoLight(scrollArrowMark(arrow.centerX, arrow.tipY, arrow.length, 1, height));
    let lightFinished = false;
    const finishLight = () => {
      if (lightFinished) return false;
      lightFinished = true;
      const spot = findOpenVellum(written, size, [
        { x: arrow.centerX - 44, y: arrow.tipY - arrow.length - 22, width: 88, height: arrow.length + 44 },
      ]);
      return spot ? scorchOntoLight(drawCircleMark(spot.x, spot.y, spot.radius, 1, height)) : false;
    };

    const composite = copied(sourceCanvas);
    const litComposite = copied(sourceCanvas);
    // The page keeps moving after this (the mechanism opens for two seconds),
    // so the verso takes the composite again at the moment it turns: once
    // plain, and once with the overlays the octagram is drawing on as the
    // reader sees them (the toasted skin multiplied in, the glow over it).
    const retakeComposite = () => {
      const context = composite.getContext("2d");
      if (context) {
        context.clearRect(0, 0, width, height);
        context.drawImage(sourceCanvas, 0, 0, width, height);
      }
      const lit = litComposite.getContext("2d");
      if (!lit) return;
      lit.globalCompositeOperation = "source-over";
      lit.clearRect(0, 0, width, height);
      lit.drawImage(sourceCanvas, 0, 0, width, height);
      const scorchOverlay = scorchHintCanvasRef.current;
      if (scorchOverlay) {
        lit.globalCompositeOperation = "multiply";
        lit.drawImage(scorchOverlay, 0, 0, width, height);
        lit.globalCompositeOperation = "destination-in";
        lit.drawImage(sourceCanvas, 0, 0, width, height);
        lit.globalCompositeOperation = "source-over";
      }
      const glowOverlay = hintCanvasRef.current;
      if (glowOverlay) lit.drawImage(glowOverlay, 0, 0, width, height);
    };
    const octagram = state.ritual.sigil;
    return {
      width,
      height,
      desk,
      vellum,
      relief,
      fibres,
      lettering,
      ornaments,
      sigil,
      readerInk,
      light,
      composite,
      finishLight,
      octagram: octagram ? { x: octagram.x, y: octagram.y, radius: octagram.radius } : null,
      retakeComposite,
      litComposite,
    };
  };

  /**
   * What the verso reads: the page's own buffers and renderers, handed over
   * as they are. Its re-renders go through the renderer the page uses; the
   * page's next paint restores the page's own values.
   */
  const versoPipelineFor = (sourceCanvas: HTMLCanvasElement, readerStrokes: InkPoint[][]): VersoPipeline => {
    const layer = inkSurfaceLayer(sourceCanvas, sizeRef.current);
    const parchment = parchmentRendererRef.current?.available ? parchmentRendererRef.current : null;
    const text = textRendererRef.current?.available ? textRendererRef.current : null;
    let scorchCopiesFresh = false;
    return {
      visualLayers: buildVisualLayers(sourceCanvas, readerStrokes),
      screen: sourceCanvas,
      photo: vellumTexture?.complete && vellumTexture.naturalWidth > 0 ? vellumTexture : null,
      albedo: layer.albedo,
      height: layer.surface,
      absorption: layer.absorption,
      capillary: layer.capillary,
      grooves: layer.grooves,
      glyph: text ? layer.glyph : null,
      ink: layer.canvas,
      scorchSoft: layer.scorchSoft,
      scorchHaze: layer.scorchHaze,
      renderSurface: parchment
        ? (effects) => {
            // The scorch reads soft copies of the ink; refresh them once
            // before the first frame that needs them.
            if ((effects.scorch ?? 1) < 1 && !scorchCopiesFresh) {
              updateScorchSources(layer);
              scorchCopiesFresh = true;
              return parchment.renderFrame(sizeRef.current, {
                albedo: layer.albedo,
                height: layer.surface,
                ink: layer.canvas,
                scorchSoft: layer.scorchSoft,
                scorchHaze: layer.scorchHaze,
              }, effects);
            }
            return parchment.renderEffects(effects);
          }
        : null,
      inspectSurface: parchment ? () => parchment.inspect() : null,
      setSurfaceTiming: parchment ? (enabled) => parchment.setTiming(enabled) : null,
      inspectText: text ? () => text.inspect() : null,
    };
  };

  const pointFromEvent = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const beginInk = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (versoPhase !== "surface") return;
    if (event.button !== 0 || !event.isPrimary) return;
    const tracingRitual = visualRef.current.ritual.stage === "summoned";
    cancelAnimation();
    cancelDrain();
    if (!tracingRitual) cancelTracingHint();
    const point = pointFromEvent(event);
    event.currentTarget.setPointerCapture(event.pointerId);
    drawingRef.current = true;
    lengthRef.current = 0;
    // The previous gesture stays on the vellum as an ordinary mark. The vellum
    // drinks it later, together with everything else written here.
    if (visualRef.current.ritual.stage === "idle" && visualRef.current.points.length > 0) {
      visualRef.current.marks = [...visualRef.current.marks, visualRef.current.points].slice(-MARK_LIMIT);
    }
    poolSerialRef.current += 1;
    const pool: InkPool = {
      radius: INK_POOL_MIN * 0.6,
      seed: poolSerialRef.current * 7.31 + 3.7,
      born: performance.now(),
      settledAt: null,
      dropped: false,
    };
    spreadingPoolsRef.current.add(pool);
    visualRef.current.points = [{ ...point, width: 1.12, time: event.timeStamp, pool }];
    if (visualRef.current.ritual.stage === "unsealed") {
      visualRef.current.ritual = { stage: "idle", sigil: null, mechanismPhase: 0, guideOpacity: 0 };
      visualRef.current.ritualStrokes = [];
      visualRef.current.awakened = false;
      visualRef.current.magicPhase = 0;
    } else if (visualRef.current.ritual.stage === "idle") {
      visualRef.current.ritualStrokes = [];
      visualRef.current.awakened = false;
      visualRef.current.magicPhase = 0;
    } else {
      // Beginning the tracing interaction dismisses any remainder of the
      // introductory apparition immediately; the user's ink now owns the seal.
      visualRef.current.ritual.guideOpacity = 0;
      if (hintModeRef.current !== "tracing") startTracingHint();
    }
    paint();
    spreadPools();
  };

  const moveInk = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const point = pointFromEvent(event);
    const previous = visualRef.current.points.at(-1);
    if (!previous) return;
    const distance = Math.hypot(point.x - previous.x, point.y - previous.y);
    if (distance < 1.4) return;
    // The nib has left its pool: what pooled so far stays, and the line grows from it.
    const pool = visualRef.current.points[0]?.pool;
    if (pool && pool.settledAt === null) pool.settledAt = performance.now();
    const elapsed = Math.max(1, event.timeStamp - previous.time);
    const velocity = distance / elapsed;
    const pressure = event.pressure > 0 ? event.pressure : 0.42;
    const direction = Math.atan2(point.y - previous.y, point.x - previous.x);
    const nibAngle = -Math.PI / 4;
    const nibContact = 0.7 + 1.35 * Math.abs(Math.sin(direction - nibAngle));
    const speed = clamp(0.76, 1.04 - velocity * 0.1, 1.04);
    const targetWidth = clamp(0.68, nibContact * speed * (0.88 + pressure * 0.22), 2.65);
    const width = previous.width * 0.54 + targetWidth * 0.46;
    visualRef.current.points.push({ ...point, width, time: event.timeStamp });
    lengthRef.current += distance;
    schedulePaint();
  };

  const finishInk = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    const points = visualRef.current.points;
    const size = sizeRef.current;
    const ritual = visualRef.current.ritual;
    // A nib that lifts where it touched down leaves its whole drop behind.
    const pool = points[0]?.pool;
    if (pool && pool.settledAt === null) {
      pool.settledAt = performance.now();
      pool.dropped = true;
    }
    if (pool) {
      spreadingPoolsRef.current.add(pool);
      spreadPools();
    }
    scheduleDrain();
    if (ritual.stage === "summoned" && ritual.sigil) {
      const traced = canvasRef.current ? INK_SURFACE_LAYERS.get(canvasRef.current) : undefined;
      if (traced) markHintLightInkStale(traced);
      if (lengthRef.current >= 8 && points.length >= 2) {
        visualRef.current.ritualStrokes = [...visualRef.current.ritualStrokes, points];
      } else if (pool) {
        // Keep only the drop. A stray scribble would count against the
        // accuracy of the tracing; a drop has no length to count.
        visualRef.current.ritualStrokes = [...visualRef.current.ritualStrokes, [points[0]]];
      }
      visualRef.current.points = [];
      if (!gesturesTraceOctagram(visualRef.current.ritualStrokes, ritual.sigil, size.width, size.height)) {
        setAnnouncement(COPY[locale].circleReady);
        paint();
        return;
      }
      cancelTracingHint();
      const completedStrokes = visualRef.current.ritualStrokes;
      const sourceCanvas = canvasRef.current;
      if (sourceCanvas) setVersoPipeline(versoPipelineFor(sourceCanvas, [circleStrokeRef.current, ...completedStrokes]));
      visualRef.current.points = [];
      visualRef.current.ritualStrokes = [];
      visualRef.current.magicPhase = 1;
      visualRef.current.awakened = true;
      visualRef.current.ritual = { ...ritual, stage: "unsealed", mechanismPhase: 0, guideOpacity: 1 };
      setAnnouncement(COPY[locale].mechanismOpen);
      playSigilActivation(ritual.sigil);
      openVerso();
      if (reducedMotionRef.current) {
        visualRef.current.ritual.mechanismPhase = 1;
        paint();
        return;
      }
      const mechanismStarted = performance.now();
      const moveMechanism = (now: number) => {
        const elapsed = clamp(0, (now - mechanismStarted) / 2200, 1);
        visualRef.current.ritual.mechanismPhase = 1 - Math.pow(1 - elapsed, 3);
        paint();
        if (elapsed < 1) animationRef.current = requestAnimationFrame(moveMechanism);
        else animationRef.current = null;
      };
      animationRef.current = requestAnimationFrame(moveMechanism);
      return;
    }

    if (lengthRef.current < 72 || points.length < 5) {
      paint();
      return;
    }

    const centroid = points.reduce((sum, point) => ({ x: sum.x + point.x, y: sum.y + point.y }), { x: 0, y: 0 });
    const serial = visualRef.current.cast.serial + 1;
    const circle = circleFromGesture(points, size.width, size.height, serial);
    if (circle) circleStrokeRef.current = points.map((point) => ({ ...point }));
    const cast = {
      x: circle?.x ?? centroid.x / points.length / Math.max(1, size.width),
      y: circle?.y ?? centroid.y / points.length / Math.max(1, size.height),
      name: circle ? "ORBIS" : gestureName(points),
      serial,
    };
    visualRef.current.cast = cast;
    visualRef.current.awakened = true;
    visualRef.current.ritual = circle
      ? { stage: "summoned", sigil: circle, mechanismPhase: 0, guideOpacity: 1 }
      : { stage: "idle", sigil: null, mechanismPhase: 0, guideOpacity: 0 };
    visualRef.current.ritualStrokes = [];
    setAnnouncement(circle ? COPY[locale].circleReady : `${COPY[locale].awake}: ${cast.name}`);
    if (circle) {
      circleLearnedRef.current = true;
      // The circle stands alone: the vellum takes back the earlier marks.
      drainMarks(false);
      playRitualBurst(circle);
      // The verso needs a WebGL context of its own. Creating one waits on the
      // GPU, which during the final burst is busy with the page's frames, so
      // it is made in a quiet moment while the octagram is being traced.
      window.setTimeout(() => {
        const whenIdle = window.requestIdleCallback ?? ((callback: () => void) => window.setTimeout(callback, 0));
        whenIdle(() => void prepareVersoRenderer());
      }, 2400);
    }
    const fadeGuideThenTrace = () => {
      if (!circle) return;
      if (reducedMotionRef.current) {
        visualRef.current.ritual.guideOpacity = 0;
        paint();
        startTracingHint();
        return;
      }
      const fadeStarted = performance.now();
      const fadeGuide = (now: number) => {
        const elapsed = clamp(0, (now - fadeStarted) / 1180, 1);
        visualRef.current.ritual.guideOpacity = 1 - smoothstep(0.18, 1, elapsed);
        paint();
        if (elapsed < 1) animationRef.current = requestAnimationFrame(fadeGuide);
        else {
          animationRef.current = null;
          visualRef.current.ritual.guideOpacity = 0;
          startTracingHint();
        }
      };
      animationRef.current = requestAnimationFrame(fadeGuide);
    };
    if (reducedMotionRef.current) {
      visualRef.current.magicPhase = 1;
      paint();
      fadeGuideThenTrace();
      return;
    }
    const started = performance.now();
    const animate = (now: number) => {
      const elapsed = clamp(0, (now - started) / 1050, 1);
      visualRef.current.magicPhase = 1 - Math.pow(1 - elapsed, 3);
      paint();
      if (elapsed < 1) animationRef.current = requestAnimationFrame(animate);
      else {
        animationRef.current = null;
        fadeGuideThenTrace();
      }
    };
    animationRef.current = requestAnimationFrame(animate);
  };

  const handleKeys = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (/^[1-5]$/.test(event.key)) {
      event.preventDefault();
      selectChapter(Number(event.key) - 1);
      return;
    }
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      selectChapter(active + 1);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      selectChapter(active - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      selectChapter(0);
    } else if (event.key === "End") {
      event.preventDefault();
      selectChapter(VIEW_IDS.length - 1);
    }
  };

  const activeView = VIEW_IDS[active] ?? "home";
  const contactLinks = activeView === "contact" ? contactSpots(size.width || 1000) : [];
  const productRows = activeView === "products" ? productLinkRows(content, size.width || 1000, size.height || 800) : [];

  return (
    <section
      ref={wrapperRef}
      className="canvas-grimoire-experience"
      aria-label={locale === "ja" ? "Ischca のインタラクティブポートフォリオ" : "Ischca interactive portfolio"}
      onKeyDown={handleKeys}
    >
      <style>{STYLES}</style>
      <div
        ref={stageRef}
        className="canvas-grimoire-stage"
        data-scorch={scorchPhase === "settled" ? undefined : scorchPhase}
        data-verso={versoPhase === "surface" || versoPhase === "priming" ? undefined : versoPhase}
      >
        <canvas
          ref={canvasRef}
          className="canvas-grimoire-surface"
          role="img"
          aria-label={`${labels[active]}. ${COPY[locale].draw}`}
          aria-describedby={descriptionId}
          aria-hidden={versoPhase !== "surface" && versoPhase !== "priming"}
          tabIndex={versoPhase === "surface" ? 0 : -1}
          onPointerDown={beginInk}
          onPointerMove={moveInk}
          onPointerUp={finishInk}
          onPointerCancel={finishInk}
        />
        <canvas ref={scorchHintCanvasRef} className="canvas-grimoire-scorch-hint" aria-hidden="true" />
        <canvas ref={hintCanvasRef} className="canvas-grimoire-hint" aria-hidden="true" />
        {versoPhase === "surface" && (
          <a
            className="canvas-grimoire-language"
            href={alternateHref}
            lang={locale === "ja" ? "en" : "ja"}
            hrefLang={locale === "ja" ? "en" : "ja"}
          >
            {alternateLabel}
          </a>
        )}
        {versoPhase === "surface" && (
          <a className="canvas-grimoire-profile" href={profileHref}>
            {content.labels.readInFull}
            <span aria-hidden="true"> →</span>
          </a>
        )}

        {versoPhase === "surface" && productRows.length > 0 && (
          <nav className="canvas-grimoire-actions" aria-label={content.navigation.products} key={`products-${size.width}`}>
            {productRows.map((row) => (
              <p
                className="canvas-grimoire-product-links"
                style={{ left: `${row.x * 100}%`, top: `${row.y * 100}%`, rotate: `${row.angle}rad`, transformOrigin: "0 50%" }}
                key={row.product}
              >
                {row.links.map((link) => (
                  <a
                    className="canvas-grimoire-product-link"
                    href={link.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`${row.product} — ${link.label}`}
                    key={link.href}
                  >
                    {link.label}
                    <span aria-hidden="true"> ↗</span>
                  </a>
                ))}
              </p>
            ))}
          </nav>
        )}

        {versoPhase === "surface" && contactLinks.length > 0 && (
          <nav className="canvas-grimoire-actions" aria-label={content.navigation.contact}>
            {contactLinks.map((link) => (
              <a
                className="canvas-grimoire-action"
                href={link.href}
                target="_blank"
                rel="noreferrer"
                aria-label={link.label}
                style={{
                  left: `${link.x * 100}%`,
                  top: `${link.y * 100}%`,
                  width: `${link.width * 100}%`,
                  height: `${link.height * 100}%`,
                }}
                key={link.href}
              >
                <span className="canvas-grimoire-sr">{link.label}</span>
              </a>
            ))}
          </nav>
        )}
        {versoPhase !== "surface" && (
          <VersoExplodedView
            phase={versoPhase}
            locale={locale}
            activeChapter={active}
            pipeline={versoPipeline}
            turnAt={VERSO_TURN_AT}
            onPrimed={handleVersoPrimed}
            onReturn={returnToSurface}
          />
        )}
      </div>

      <div id={descriptionId} className="canvas-grimoire-sr">
        <p>{COPY[locale].keyboard}</p>
        <p>{COPY[locale].draw}</p>
        <ScreenReaderChapter active={active} content={content} locale={locale} />
      </div>
      <div className="canvas-grimoire-live" aria-live="polite" aria-atomic="true">{announcement}</div>
    </section>
  );
}
