import { useCallback, useEffect, useRef, useState } from "react";
import type { Locale } from "../../content/site";
import {
  checkerboard,
  dimensionsOf,
  excerpt,
  formatBytes,
  isolate,
  loadSources,
  probeCopy,
  REPOSITORY,
  SOURCE_PATHS,
  stretchAlpha,
  type Bilingual,
  type Channel,
  type Excerpt,
  type SourceFile,
} from "./VersoPipelineView";

export type InspectedImage = {
  label: Bilingual;
  source: CanvasImageSource;
  /** "light" puts dark marks on a light ground; "stretch" shows a faint alpha brightened. */
  display?: "light" | "stretch";
};

type Props = {
  locale: Locale;
  name: Bilingual;
  technical: string;
  note: Bilingual;
  images: readonly InspectedImage[];
  /** The function on the page that draws this layer. */
  code?: { file: SourceFile; symbol: string };
};

const CHANNELS: readonly Channel[] = ["rgb", "r", "g", "b", "a"];

const COPY = {
  ja: {
    size: "大きさ",
    bytes: "メモリー",
    drawnBy: "描いている処理",
    probe: "カーソル位置の値",
    help: "画像はドラッグで移動、ホイールで拡大、ダブルクリックで元の大きさ",
    code: "この層を描いているソース",
    onGithub: "GitHub で開く",
    loading: "ソースを読み込み中",
    missing: "対応するソースが見つからない",
    stretched: (factor: string) => `表示用に透明度を ${factor} 倍に強調（保存されている値ではない）`,
  },
  en: {
    size: "Size",
    bytes: "Memory",
    drawnBy: "Drawn by",
    probe: "Value under the cursor",
    help: "Drag to pan, scroll to zoom, double-click to fit",
    code: "Source that draws this layer",
    onGithub: "Open on GitHub",
    loading: "Loading source",
    missing: "The matching source was not found",
    stretched: (factor: string) => `Alpha stretched ×${factor} for display; the stored values are unchanged`,
  },
} as const;

/**
 * A close look at one visual layer of the front page: the image itself, its
 * channels and pixel values, and the function on the page that draws it.
 */
export function LayerInspector({ locale, name, technical, note, images, code }: Props) {
  const copy = COPY[locale];
  const [view, setView] = useState(0);
  const [channel, setChannel] = useState<Channel>("rgb");
  const [probe, setProbe] = useState<{ x: number; y: number; rgba: number[] } | null>(null);
  const [excerptState, setExcerptState] = useState<Excerpt | null | "loading">(code ? "loading" : null);
  const viewRef = useRef<HTMLCanvasElement>(null);
  const isolatedRef = useRef(new WeakMap<object, Map<Channel, HTMLCanvasElement>>());
  const stretchedRef = useRef(new WeakMap<object, { canvas: HTMLCanvasElement; factor: number }>());
  const probeRef = useRef(new WeakMap<object, CanvasRenderingContext2D>());
  const panRef = useRef({ zoom: 1, x: 0, y: 0 });
  const current = images[Math.min(view, Math.max(0, images.length - 1))] ?? null;
  const dimensions = current ? dimensionsOf(current.source) : { width: 0, height: 0 };

  useEffect(() => {
    if (!code) return;
    let cancelled = false;
    void loadSources().then((sources) => {
      if (!cancelled) setExcerptState(excerpt(sources[code.file], SOURCE_PATHS[code.file], { symbol: code.symbol }));
    });
    return () => { cancelled = true; };
  }, [code]);

  const shown = useCallback(() => {
    if (!current) return null;
    if (channel === "rgb" && current.display === "stretch") {
      const stretched = stretchAlpha(current.source, stretchedRef.current);
      return { source: stretched.canvas as CanvasImageSource, light: false };
    }
    return { source: isolate(current.source, channel, isolatedRef.current), light: channel === "rgb" && current.display === "light" };
  }, [channel, current]);

  const draw = useCallback(() => {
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
    const image = shown();
    const styles = getComputedStyle(canvas);
    checkerboard(
      context,
      width,
      height,
      styles.getPropertyValue(image?.light ? "--li-paper-dark" : "--li-check-dark").trim() || "#061219",
      styles.getPropertyValue(image?.light ? "--li-paper-light" : "--li-check-light").trim() || "#0a1a22",
      Math.round(10 * dpr),
    );
    if (!image || dimensions.width === 0) return;
    const fit = Math.min(width / dimensions.width, height / dimensions.height) * 0.94;
    const scale = fit * panRef.current.zoom;
    context.imageSmoothingEnabled = scale < 2;
    context.imageSmoothingQuality = "high";
    context.drawImage(
      image.source,
      (width - dimensions.width * scale) / 2 + panRef.current.x * dpr,
      (height - dimensions.height * scale) / 2 + panRef.current.y * dpr,
      dimensions.width * scale,
      dimensions.height * scale,
    );
  }, [dimensions.height, dimensions.width, shown]);

  useEffect(() => {
    panRef.current = { zoom: 1, x: 0, y: 0 };
    setProbe(null);
  }, [view]);

  useEffect(() => {
    draw();
    const canvas = viewRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    let dragging: { x: number; y: number } | null = null;
    const pointAt = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const fit = Math.min(rect.width / dimensions.width, rect.height / dimensions.height) * 0.94;
      const scale = fit * panRef.current.zoom;
      const x = Math.floor((event.clientX - rect.left - (rect.width - dimensions.width * scale) / 2 - panRef.current.x) / scale);
      const y = Math.floor((event.clientY - rect.top - (rect.height - dimensions.height * scale) / 2 - panRef.current.y) / scale);
      return x >= 0 && y >= 0 && x < dimensions.width && y < dimensions.height ? { x, y } : null;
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
        draw();
        return;
      }
      const point = current ? pointAt(event) : null;
      if (!point || !current) {
        setProbe(null);
        return;
      }
      const readable = probeCopy(current.source, probeRef.current);
      setProbe({ ...point, rgba: readable ? Array.from(readable.getImageData(point.x, point.y, 1, 1).data) : [] });
    };
    const onUp = (event: PointerEvent) => {
      dragging = null;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const zoom = Math.min(24, Math.max(1, panRef.current.zoom * Math.exp(-event.deltaY * 0.0015)));
      const applied = zoom / panRef.current.zoom;
      const cursorX = event.clientX - rect.left - rect.width / 2;
      const cursorY = event.clientY - rect.top - rect.height / 2;
      panRef.current.x = zoom === 1 ? 0 : cursorX - (cursorX - panRef.current.x) * applied;
      panRef.current.y = zoom === 1 ? 0 : cursorY - (cursorY - panRef.current.y) * applied;
      panRef.current.zoom = zoom;
      draw();
    };
    const onDoubleClick = () => {
      panRef.current = { zoom: 1, x: 0, y: 0 };
      draw();
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("dblclick", onDoubleClick);
    return () => {
      observer.disconnect();
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("dblclick", onDoubleClick);
    };
  }, [current, dimensions.height, dimensions.width, draw]);

  const stretched = current?.display === "stretch" && channel === "rgb"
    ? stretchedRef.current.get(current.source as object)?.factor
    : undefined;
  const loadedExcerpt = excerptState === "loading" ? null : excerptState;

  return (
    <section className="layer-inspector" lang={locale} aria-label={name[locale]}>
      <div className="li-view">
        <canvas ref={viewRef} tabIndex={0} aria-label={`${name[locale]}. ${copy.help}`} />
        <div className="li-bar">
          {images.length > 1 && (
            <div className="li-tabs" role="tablist">
              {images.map((image, index) => (
                <button key={image.label.en} type="button" role="tab" aria-selected={index === view} onClick={() => setView(index)}>
                  {image.label[locale]}
                </button>
              ))}
            </div>
          )}
          <div className="li-channels" role="group" aria-label="Channel">
            {CHANNELS.map((option) => (
              <button key={option} type="button" aria-pressed={channel === option} onClick={() => setChannel(option)}>
                {option.toUpperCase()}
              </button>
            ))}
          </div>
        </div>
        {stretched !== undefined && <p className="li-stretch">{copy.stretched(stretched.toFixed(1))}</p>}
        <p className="li-probe">
          {probe
            ? `${copy.probe}  x ${probe.x}  y ${probe.y}  ·  R ${probe.rgba[0] ?? "—"}  G ${probe.rgba[1] ?? "—"}  B ${probe.rgba[2] ?? "—"}  A ${probe.rgba[3] ?? "—"}`
            : copy.help}
        </p>
      </div>
      <div className="li-side">
        <header>
          <h3>{name[locale]} <code>{technical}</code></h3>
          <p>{note[locale]}</p>
        </header>
        <dl className="li-facts">
          <div><dt>{copy.size}</dt><dd>{dimensions.width} × {dimensions.height} px</dd></div>
          <div><dt>{copy.bytes}</dt><dd>{formatBytes(dimensions.width * dimensions.height * 4)}</dd></div>
          {code && <div><dt>{copy.drawnBy}</dt><dd>{code.symbol}()</dd></div>}
        </dl>
        {code && (
          <div className="li-code">
            <p className="li-code-head">
              <span>{copy.code}</span>
              {loadedExcerpt && <span className="li-code-path">{`${loadedExcerpt.path}:${loadedExcerpt.startLine}–${loadedExcerpt.endLine}`}</span>}
              {loadedExcerpt && (
                <a href={`${REPOSITORY}${loadedExcerpt.path}#L${loadedExcerpt.startLine}-L${loadedExcerpt.endLine}`} target="_blank" rel="noopener noreferrer">
                  {copy.onGithub}
                </a>
              )}
            </p>
            <pre>
              {loadedExcerpt
                ? loadedExcerpt.lines.map((line, index) => (
                    <span key={`${index}-${line}`} className="li-code-line"><b>{loadedExcerpt.startLine + index}</b>{line || " "}</span>
                  ))
                : excerptState === "loading" ? copy.loading : copy.missing}
            </pre>
          </div>
        )}
      </div>
      <style>{STYLES}</style>
    </section>
  );
}

const STYLES = `
  .layer-inspector {
    --li-line: rgba(118, 232, 255, .16);
    --li-text: #d8f8ff;
    --li-muted: rgba(190, 236, 248, .56);
    --li-accent: #f0b468;
    --li-check-dark: #061219;
    --li-check-light: #0a1a22;
    --li-paper-dark: #c9c5bd;
    --li-paper-light: #d6d2ca;
    --li-mono: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
    position: absolute;
    inset: 0;
    display: grid;
    grid-template-columns: minmax(0, 1.5fr) minmax(260px, 1fr);
    gap: clamp(14px, 2vw, 28px);
    padding: clamp(14px, 1.8vw, 24px);
    overflow: hidden;
    border: 1px solid var(--li-line);
    background: rgba(2, 9, 13, .9);
    color: var(--li-text);
    font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Noto Sans JP", sans-serif;
    backdrop-filter: blur(6px);
  }
  .li-view { display: flex; flex-direction: column; gap: 6px; min-height: 0; }
  .li-view canvas {
    flex: 1;
    width: 100%;
    min-height: 0;
    border: 1px solid var(--li-line);
    border-radius: 6px;
    cursor: crosshair;
    touch-action: none;
  }
  .li-bar { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px; }
  .li-tabs, .li-channels { display: flex; flex-wrap: wrap; gap: 4px; }
  .li-tabs button, .li-channels button {
    padding: 4px 9px;
    border: 1px solid var(--li-line);
    border-radius: 4px;
    background: rgba(7, 24, 32, .78);
    color: var(--li-muted);
    font: .68rem var(--li-mono);
    cursor: pointer;
  }
  .li-tabs button[aria-selected="true"], .li-channels button[aria-pressed="true"] {
    border-color: var(--li-accent);
    color: var(--li-text);
  }
  .li-stretch { margin: 0; color: var(--li-accent); font: .66rem var(--li-mono); }
  .li-probe {
    min-height: 1.2em;
    margin: 0;
    overflow: hidden;
    color: var(--li-muted);
    font: .68rem var(--li-mono);
    white-space: pre;
    text-overflow: ellipsis;
  }
  .li-side { display: flex; flex-direction: column; gap: 12px; min-height: 0; overflow-y: auto; scrollbar-width: thin; }
  .li-side h3 { margin: 0 0 6px; font-size: 1rem; font-weight: 600; }
  .li-side h3 code { margin-left: 6px; color: var(--li-accent); font: .72rem var(--li-mono); }
  .li-side header p { margin: 0; color: var(--li-muted); font-size: .8rem; line-height: 1.65; }
  .li-facts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; margin: 0; }
  .li-facts div { min-width: 0; padding: 6px 8px; border: 1px solid var(--li-line); border-radius: 5px; background: rgba(7, 24, 32, .78); }
  .li-facts dt { color: var(--li-muted); font-size: .6rem; }
  .li-facts dd { margin: 2px 0 0; overflow: hidden; font: .72rem var(--li-mono); white-space: nowrap; text-overflow: ellipsis; }
  .li-code { display: grid; min-height: 0; border: 1px solid var(--li-line); border-radius: 6px; background: rgba(7, 24, 32, .78); }
  .li-code-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 12px;
    margin: 0;
    padding: 8px 12px;
    border-bottom: 1px solid var(--li-line);
    color: var(--li-muted);
    font-size: .66rem;
  }
  .li-code-path { font-family: var(--li-mono); }
  .li-code-head a { margin-left: auto; color: var(--li-accent); }
  .li-code pre { max-height: 40vh; margin: 0; overflow: auto; padding: 8px 0; font: .66rem/1.55 var(--li-mono); scrollbar-width: thin; }
  .li-code-line { display: block; padding-right: 12px; white-space: pre; }
  .li-code-line b {
    display: inline-block;
    width: 5.2ch;
    margin-right: 12px;
    color: var(--li-muted);
    font-weight: 400;
    text-align: right;
    opacity: .6;
    user-select: none;
  }
  @media (max-width: 899px) {
    .layer-inspector { display: flex; flex-direction: column; overflow-y: auto; }
    .layer-inspector > * { flex: none; }
    .li-view canvas { flex: none; height: 44vh; }
    .li-side { overflow: visible; }
  }
`;
