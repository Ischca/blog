import { useCallback, useEffect, useRef, useState } from "react";
import type {
  BufferGeometry,
  CanvasTexture,
  FogExp2,
  Group,
  LineBasicMaterial,
  LineLoop,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Points,
  PointsMaterial,
  Raycaster,
  Scene,
  Texture,
  Vector2,
  WebGLRenderer,
} from "three";
import type { Locale } from "../../content/site";
import { LayerInspector } from "./LayerInspector";
import { ParchmentSection } from "./ParchmentSection";
import {
  VersoPipelineView,
  type Bilingual,
  type NodeId,
  type SourceFile,
  type VersoPipeline,
  type VisualLayerSet,
} from "./VersoPipelineView";

export type VersoPhase = "priming" | "entering" | "active" | "recalling" | "closing";

/**
 * How long the turn into the verso and each part of the way back last, in
 * milliseconds. The turn about the octagram takes its time: the octagram's
 * moments are meant to be slow.
 */
export const VERSO_TIMINGS = { entering: 4200, recalling: 2400, closing: 2000 } as const;

type Props = {
  phase: VersoPhase;
  locale: Locale;
  activeChapter: number;
  /** The page's buffers, renderers and its visual layers. */
  pipeline: VersoPipeline | null;
  /**
   * When the page turns, in milliseconds from the octagram's completion. The
   * page keeps changing until then, so its composite is taken again just
   * before.
   */
  turnAt: number;
  /** Called once the sheets are on the GPU and the shaders compiled, so the turn can start. */
  onPrimed?: () => void;
  onReturn: () => void;
};

type Runtime = typeof import("three");

type LayerId = "desk" | "vellum" | "relief" | "fibres" | "lettering" | "ornaments" | "sigil" | "reader" | "light" | "composite";

/** What opening a layer shows. */
type LayerDetail =
  | { kind: "pipeline"; node: NodeId }
  | { kind: "section" }
  | { kind: "inspect"; technical: string; code: { file: SourceFile; symbol: string } };

type LayerDefinition = {
  id: LayerId;
  /** The layer's name on its plane and in the list. */
  title: string;
  name: Bilingual;
  note: Bilingual;
  color: string;
  /** The opaque sheets at the bottom of the stack; the rest are transparent. */
  opaque: boolean;
  detail: LayerDetail;
};

/** Where a sheet has something drawn, at a coarse resolution, for pointing. */
type HitMap = { width: number; height: number; alpha: Uint8ClampedArray };

/** The tab in a sheet's top left corner, as a share of the sheet's size. */
type LabelBand = { u: number; v: number };

type LayerMesh = Mesh<PlaneGeometry, MeshBasicMaterial> & {
  userData: {
    layerIndex: number;
    offsetX: number;
    offsetY: number;
    offsetZ: number;
    /** How far the sheet has risen out of the stack, from 0 to 1. */
    lift: number;
  };
};

type TabMesh = Mesh<PlaneGeometry, MeshBasicMaterial>;

/** Where the stack rests in the space, and how it is turned. */
type StackPose = { x: number; y: number; z: number; rx: number; ry: number; rz: number; scale: number };

type SceneRuntime = {
  renderer: WebGLRenderer;
  scene: Scene;
  fog: FogExp2;
  camera: PerspectiveCamera;
  group: Group;
  layers: LayerMesh[];
  outlines: LineLoop<BufferGeometry, LineBasicMaterial>[];
  /** Each sheet's numbered tab, drawn just after its sheet so it can fade on its own. */
  tabs: TabMesh[];
  textures: CanvasTexture[];
  /** Every texture the scene needs on the GPU before the page turns. */
  uploads: Texture[];
  /** The stack at rest, and the scale at which one sheet exactly fills the view. */
  restPose: StackPose;
  matchedPose: StackPose;
  /**
   * The completed octagram on the sheets: where it lies on a sheet, which
   * sheet carries it, and the direction from it to the camera when the stack
   * faces the reader.
   */
  octagram: {
    x: number;
    y: number;
    index: number;
    sight: { x: number; y: number; z: number };
  };
  /**
   * How much of the lit composite, the page with the octagram's effect on
   * it, still shows over the plain one, from 1 to 0.
   */
  afterglow: { value: number };
  /** Draws the lit composite's texture again after retakeComposite. */
  refreshLit: () => void;
  /** Read from a sheet the first time the pointer needs it, not while the burst plays. */
  hitMapFor: (index: number) => HitMap | null;
  labelBands: LabelBand[];
  /** One step up the stack, in the stack's own axes. */
  step: { x: number; y: number; z: number };
  /** Draws a sheet again after its layer's image has changed. */
  refreshSheet: (id: LayerId) => void;
  stars: Points;
  starMaterial: PointsMaterial;
  raycaster: Raycaster;
  pointer: Vector2;
  dispose: () => void;
};

const CYAN = "#76e8ff";
const PALE = "#d8f8ff";
const AMBER = "#f0b468";
const RUST = "#b95b45";
const INSPECTION_HOLD_MS = 1500;
/** A landscape sheet's width; a portrait page is limited by height instead. */
const PLANE_WIDTH = 5.6;
/** How far a chosen sheet rises out of the stack. */
const SHEET_LIFT = 0.34;
/** The composite lies over the stack as a veil until it is chosen. */
const COMPOSITE_REST = 0.42;
const FOG_DENSITY = 0.03;
const OUTLINE_REST = 0.34;

/**
 * The front page's visual elements, bottom to top, in the order they are
 * stacked. Every plane shows an image drawn by the page's own code with the
 * other elements left out; opening a layer looks at it closely.
 */
const LAYERS: readonly LayerDefinition[] = [
  {
    id: "desk",
    title: "DESK",
    name: { ja: "机", en: "Desk" },
    note: { ja: "紙の下の机と、紙が落とす影。", en: "The desk under the page and the shadow the page casts on it." },
    color: CYAN,
    opaque: true,
    detail: { kind: "inspect", technical: "deskLayer", code: { file: "page", symbol: "deskLayer" } },
  },
  {
    id: "vellum",
    title: "VELLUM",
    name: { ja: "羊皮紙", en: "Vellum" },
    note: { ja: "写真から作った紙の色と模様。光を当てる前の状態。", en: "The paper's colour and grain, made from a photograph, before any light." },
    color: PALE,
    opaque: true,
    detail: { kind: "pipeline", node: "albedo" },
  },
  {
    id: "relief",
    title: "RELIEF",
    name: { ja: "起伏の陰影", en: "Relief" },
    note: { ja: "紙の高さから生まれる光と影だけ。紙を無地にしてインクを抜き、表と同じシェーダーで描いたもの。", en: "Only the light and shadow of the paper's height: the same shader as the page, with plain paper and no ink." },
    color: CYAN,
    opaque: true,
    detail: { kind: "section" },
  },
  {
    id: "fibres",
    title: "FIBRES",
    name: { ja: "にじみと溝", en: "Fibres" },
    note: { ja: "インクで塗りつぶした面に、紙の吸い込みと溝を当てたもの。インクが繊維に吸われる所と、溜まって濃くなる所が分かる。", en: "A solid coat of ink put through the paper's absorption and grooves: where fibres drink the ink and where it pools darker." },
    color: AMBER,
    opaque: false,
    detail: { kind: "pipeline", node: "absorption" },
  },
  {
    id: "lettering",
    title: "LETTERING",
    name: { ja: "文字", en: "Lettering" },
    note: { ja: "本文と見出しの文字。Troika が文字の距離場から GPU で描く。", en: "The body text and headings, drawn on the GPU by Troika from glyph distance fields." },
    color: PALE,
    opaque: false,
    detail: { kind: "pipeline", node: "glyph" },
  },
  {
    id: "ornaments",
    title: "ORNAMENTS",
    name: { ja: "装飾", en: "Ornaments" },
    note: { ja: "罫線、花形の飾り、印章などの手描きの図形。インクから文字を抜いたもの。", en: "Rules, fleurons, seals and other drawn figures: the ink with the lettering taken out." },
    color: AMBER,
    opaque: false,
    detail: { kind: "inspect", technical: "drawFleuron", code: { file: "page", symbol: "drawFleuron" } },
  },
  {
    id: "sigil",
    title: "SIGIL",
    name: { ja: "魔法陣", en: "Sigil" },
    note: { ja: "八芒星と、周りの呪文の文字。", en: "The octagram and the words around it." },
    color: RUST,
    opaque: false,
    detail: { kind: "inspect", technical: "drawMagic", code: { file: "page", symbol: "drawMagic" } },
  },
  {
    id: "reader",
    title: "READER'S INK",
    name: { ja: "読者のインク", en: "Reader's ink" },
    note: { ja: "見ている人が描いた円、なぞった八芒星の線、クリックの点。", en: "The circle the reader drew, the chords they traced and any dots they left." },
    color: AMBER,
    opaque: false,
    detail: { kind: "inspect", technical: "drawInkStroke", code: { file: "page", symbol: "drawInkStroke" } },
  },
  {
    id: "light",
    title: "LIGHT",
    name: { ja: "光と誘い", en: "Light" },
    note: { ja: "なぞるときの光と、スクロールの矢印と円の誘い。", en: "The light that runs along the chords, and the scroll arrow and circle the page suggests." },
    color: AMBER,
    opaque: false,
    detail: { kind: "inspect", technical: "drawTracingHint", code: { file: "page", symbol: "drawTracingHint" } },
  },
  {
    id: "composite",
    title: "COMPOSITE",
    name: { ja: "完成", en: "Composite" },
    note: { ja: "表に見えていた絵。下の層を重ねたもの。", en: "The page as the reader saw it: every layer below, stacked." },
    color: PALE,
    opaque: false,
    detail: { kind: "pipeline", node: "surface" },
  },
];

const COPY = {
  ja: {
    title: "LAYER STACK",
    eyebrow: "表の画面を重ねて作っている10枚の層",
    instruction: "空間をドラッグして回転 · 層を長押しして開く · スクロールで重なりの間隔を変更",
    return: "RETURN TO SURFACE",
    recalling: "RECALLING LAYERS",
    chapter: "SECTION",
    layer: "LAYER",
    hold: "HOLD TO OPEN",
    release: "BACK TO ALL LAYERS",
    index: "層",
    open: "この層を開く",
    unavailable: "この環境では描けない層",
  },
  en: {
    title: "LAYER STACK",
    eyebrow: "The ten layers the front page is stacked from",
    instruction: "DRAG SPACE TO ORBIT · HOLD A LAYER TO OPEN · SCROLL TO SPREAD",
    return: "RETURN TO SURFACE",
    recalling: "RECALLING LAYERS",
    chapter: "SECTION",
    layer: "LAYER",
    hold: "HOLD TO OPEN",
    release: "BACK TO ALL LAYERS",
    index: "LAYERS",
    open: "OPEN THIS LAYER",
    unavailable: "Not drawn in this browser",
  },
} as const;

/** The image each layer shows, from the page's own drawing. */
function layerImage(layers: VisualLayerSet, id: LayerId): HTMLCanvasElement | null {
  switch (id) {
    case "desk": return layers.desk;
    case "vellum": return layers.vellum;
    case "relief": return layers.relief;
    case "fibres": return layers.fibres;
    case "lettering": return layers.lettering;
    case "ornaments": return layers.ornaments;
    case "sigil": return layers.sigil;
    case "reader": return layers.readerInk;
    case "light": return layers.light;
    case "composite": return layers.composite;
  }
}

const CHAPTERS = ["PROFILE", "PRODUCTS", "SERVICES", "EXPERIENCE", "CONTACT"];

type VersoRenderer = { renderer: WebGLRenderer; canvas: HTMLCanvasElement };
let preparedRenderer: Promise<VersoRenderer | null> | null = null;

/**
 * Creates the verso's WebGL context ahead of time. Creating a context waits
 * on the GPU process, so the page calls this from a quiet moment while the
 * reader traces the octagram, rather than during the burst that follows.
 */
export function prepareVersoRenderer() {
  preparedRenderer ??= import("three").then(createRenderer, () => null);
  return preparedRenderer;
}

function takeVersoRenderer(three: Runtime) {
  const prepared = preparedRenderer;
  preparedRenderer = null;
  return prepared ?? Promise.resolve(createRenderer(three));
}

/** While the page turns into the verso and back, a lower resolution is enough. */
function settlingPixelRatio() {
  return Math.min(window.devicePixelRatio || 1, 1.25);
}

function createRenderer(three: Runtime): VersoRenderer | null {
  const canvas = document.createElement("canvas");
  canvas.className = "verso-exploded-canvas";
  canvas.setAttribute("aria-hidden", "true");
  try {
    const renderer = new three.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: window.devicePixelRatio <= 1.5,
      powerPreference: "high-performance",
    });
    renderer.setClearColor(0x02070b, 1);
    renderer.outputColorSpace = three.SRGBColorSpace;
    // Asking for a shader's log waits for the GPU to finish everything queued
    // before it, which during the burst is most of a frame; these shaders are
    // three.js's own and do not change.
    renderer.debug.checkShaderErrors = false;
    // So do the first questions about extensions, and the first sizing of the
    // drawing buffer: all asked here, while the page is quiet. three.js keeps
    // the answers.
    renderer.capabilities.getMaxAnisotropy();
    renderer.extensions.get("KHR_parallel_shader_compile");
    renderer.setDrawingBufferSize(window.innerWidth, window.innerHeight, settlingPixelRatio());
    return { renderer, canvas };
  } catch {
    return null;
  }
}

export function VersoExplodedView({
  phase,
  locale,
  activeChapter,
  pipeline,
  turnAt,
  onPrimed,
  onReturn,
}: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  const turnAtRef = useRef(turnAt);
  turnAtRef.current = turnAt;
  const onPrimedRef = useRef(onPrimed);
  onPrimedRef.current = onPrimed;
  /** The verso mounts as the octagram is completed; the turn is timed from then. */
  const mountedAtRef = useRef(performance.now());
  const returnButtonRef = useRef<HTMLButtonElement>(null);
  const fpsRef = useRef<HTMLSpanElement>(null);
  const holdIndicatorRef = useRef<HTMLDivElement>(null);
  const runtimeRef = useRef<SceneRuntime | null>(null);
  const phaseRef = useRef(phase);
  const explosionRef = useRef(1);
  const targetExplosionRef = useRef(1);
  const inspectedRef = useRef<number | null>(null);
  /** The sheet the pointer or the list is on; null leaves the stack at rest. */
  const emphasisRef = useRef<number | null>(null);
  const selectedRef = useRef(LAYERS.length - 1);
  const [selected, setSelected] = useState(LAYERS.length - 1);
  const [inspected, setInspected] = useState<number | null>(null);
  /** Set when the pipeline's height stage asks for the cross-section. */
  const [sectionRequested, setSectionRequested] = useState(false);
  const [visualLayers, setVisualLayers] = useState<VisualLayerSet | null>(null);
  const copy = COPY[locale];

  const selectLayer = useCallback((index: number) => {
    emphasisRef.current = index;
    if (selectedRef.current === index) return;
    selectedRef.current = index;
    setSelected(index);
  }, []);

  /** The stack goes back to rest; the readout keeps naming the last layer. */
  const releaseEmphasis = useCallback(() => {
    emphasisRef.current = null;
  }, []);

  const inspectLayer = useCallback((index: number | null) => {
    inspectedRef.current = index;
    setInspected(index);
    setSectionRequested(false);
    if (index !== null) selectLayer(index);
  }, [selectLayer]);

  useEffect(() => {
    phaseRef.current = phase;
    if (phase === "recalling" || phase === "closing") inspectLayer(null);
  }, [inspectLayer, phase]);

  useEffect(() => {
    if (phase === "active") returnButtonRef.current?.focus({ preventScroll: true });
  }, [phase]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || inspectedRef.current === null) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      inspectLayer(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [inspectLayer]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !pipeline) return;
    let cancelled = false;
    let animation = 0;
    let lightTimer = 0;
    let adopted: HTMLCanvasElement | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let removeEvents = () => {};

    void import("three").then((three) => Promise.all([
      three,
      takeVersoRenderer(three),
      pipeline.visualLayers,
    ])).then(([three, prepared, layers]) => {
      if (cancelled) {
        prepared?.renderer.dispose();
        return;
      }
      setVisualLayers(layers);
      // Without WebGL there is nothing to prepare; the turn need not wait.
      if (!prepared) {
        onPrimedRef.current?.();
        return;
      }
      const canvas = prepared.canvas;
      stage.append(canvas);
      adopted = canvas;
      const runtime = createScene(three, prepared.renderer, layers);
      runtimeRef.current = runtime;

      let width = 1;
      let height = 1;
      let pixelRatio = 0;
      // While the page turns into the verso and back, the whole view rotates
      // and darkens; full resolution would only cost frames. It returns once
      // the verso has settled.
      const desiredPixelRatio = () => (
        phaseRef.current === "active" ? Math.min(window.devicePixelRatio || 1, 2) : settlingPixelRatio()
      );
      const drawingBuffer = new three.Vector2();
      const applySize = () => {
        pixelRatio = desiredPixelRatio();
        // Resizing the drawing buffer reallocates it; the prepared renderer
        // usually has the right size already.
        runtime.renderer.getDrawingBufferSize(drawingBuffer);
        if (
          drawingBuffer.x !== Math.floor(width * pixelRatio)
          || drawingBuffer.y !== Math.floor(height * pixelRatio)
          || runtime.renderer.getPixelRatio() !== pixelRatio
        ) {
          runtime.renderer.setDrawingBufferSize(width, height, pixelRatio);
        }
        runtime.camera.aspect = width / height;
        runtime.camera.updateProjectionMatrix();
      };
      const resize = () => {
        const rect = canvas.getBoundingClientRect();
        width = Math.max(1, rect.width);
        height = Math.max(1, rect.height);
        applySize();
      };
      resizeObserver = new ResizeObserver(resize);
      resizeObserver.observe(canvas);
      resize();

      let activePointer: number | null = null;
      let lastX = 0;
      let lastY = 0;
      let draggedLayer: LayerMesh | null = null;
      const dragPlane = new three.Plane();
      const dragPlaneNormal = new three.Vector3();
      const dragPlaneOrigin = new three.Vector3();
      const dragIntersection = new three.Vector3();
      let previousDragWorldPoint: import("three").Vector3 | null = null;
      let orbiting = false;
      let velocityX = 0;
      let velocityY = 0;
      let hoverX = 0;
      let hoverY = 0;
      let hoverDirty = false;
      let holding: {
        pointerId: number;
        layer: LayerMesh;
        startX: number;
        startY: number;
        startedAt: number;
      } | null = null;
      const setIndicator = (x: number, y: number, progress: number, active: boolean) => {
        const indicator = holdIndicatorRef.current;
        if (!indicator) return;
        indicator.style.setProperty("--hold-x", `${x}px`);
        indicator.style.setProperty("--hold-y", `${y}px`);
        indicator.style.setProperty("--hold-progress", `${clamp(0, progress, 1) * 360}deg`);
        indicator.dataset.active = active ? "true" : "false";
      };
      const setPointer = (clientX: number, clientY: number) => {
        const rect = canvas.getBoundingClientRect();
        runtime.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        runtime.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        runtime.raycaster.setFromCamera(runtime.pointer, runtime.camera);
      };
      // A clear sheet is picked where something is drawn on it or by its
      // tab; elsewhere the pointer passes through to the sheets behind. The
      // composite is a veil over the whole stack, so only its tab picks it.
      const hitLayer = (clientX: number, clientY: number) => {
        setPointer(clientX, clientY);
        const hits = runtime.raycaster.intersectObjects(runtime.layers, false);
        for (const hit of hits) {
          const mesh = hit.object as LayerMesh;
          const index = mesh.userData.layerIndex;
          if (pointsAtTab(runtime.labelBands[index], hit.uv)) return mesh;
          if (LAYERS[index].id !== "composite" && pointsAtInk(runtime.hitMapFor(index), hit.uv)) return mesh;
        }
        return null;
      };
      const beginLayerDrag = (layer: LayerMesh, clientX: number, clientY: number) => {
        runtime.camera.getWorldDirection(dragPlaneNormal);
        layer.getWorldPosition(dragPlaneOrigin);
        dragPlane.setFromNormalAndCoplanarPoint(dragPlaneNormal, dragPlaneOrigin);
        setPointer(clientX, clientY);
        previousDragWorldPoint = runtime.raycaster.ray.intersectPlane(dragPlane, dragIntersection)
          ? dragIntersection.clone()
          : null;
      };
      const moveLayerInScreenPlane = (layer: LayerMesh, clientX: number, clientY: number) => {
        setPointer(clientX, clientY);
        if (!previousDragWorldPoint || !runtime.raycaster.ray.intersectPlane(dragPlane, dragIntersection)) return;
        runtime.group.updateWorldMatrix(true, false);
        const previousLocal = runtime.group.worldToLocal(previousDragWorldPoint.clone());
        const currentLocal = runtime.group.worldToLocal(dragIntersection.clone());
        layer.userData.offsetX += currentLocal.x - previousLocal.x;
        layer.userData.offsetY += currentLocal.y - previousLocal.y;
        layer.userData.offsetZ += currentLocal.z - previousLocal.z;
        previousDragWorldPoint.copy(dragIntersection);
      };
      const pointerDown = (event: PointerEvent) => {
        if (phaseRef.current !== "active" || inspectedRef.current !== null || event.button !== 0) return;
        activePointer = event.pointerId;
        lastX = event.clientX;
        lastY = event.clientY;
        const hit = hitLayer(event.clientX, event.clientY);
        orbiting = !hit;
        draggedLayer = null;
        // Pressing empty space puts the stack back at rest, as a touch has
        // no hover to do it.
        if (!hit) releaseEmphasis();
        if (hit && inspectedRef.current === null) {
          velocityX = 0;
          velocityY = 0;
          selectLayer(hit.userData.layerIndex);
          holding = {
            pointerId: event.pointerId,
            layer: hit,
            startX: event.clientX,
            startY: event.clientY,
            startedAt: performance.now(),
          };
          const rect = canvas.getBoundingClientRect();
          setIndicator(event.clientX - rect.left, event.clientY - rect.top, 0, true);
        }
        canvas.setPointerCapture(event.pointerId);
      };
      const pointerMove = (event: PointerEvent) => {
        if (activePointer === null) {
          hoverX = event.clientX;
          hoverY = event.clientY;
          hoverDirty = true;
          return;
        }
        if (event.pointerId !== activePointer) return;
        if (holding) {
          const distance = Math.hypot(event.clientX - holding.startX, event.clientY - holding.startY);
          if (distance <= 9) return;
          draggedLayer = holding.layer;
          holding = null;
          setIndicator(0, 0, 0, false);
          beginLayerDrag(draggedLayer, event.clientX, event.clientY);
          lastX = event.clientX;
          lastY = event.clientY;
          canvas.style.cursor = "grabbing";
          return;
        }
        const dx = event.clientX - lastX;
        const dy = event.clientY - lastY;
        lastX = event.clientX;
        lastY = event.clientY;
        if (draggedLayer) {
          moveLayerInScreenPlane(draggedLayer, event.clientX, event.clientY);
        } else if (orbiting) {
          velocityY = dx * 0.0032;
          velocityX = dy * 0.0026;
          runtime.group.rotation.y += velocityY;
          runtime.group.rotation.x += velocityX;
        }
      };
      const pointerUp = (event: PointerEvent) => {
        if (event.pointerId !== activePointer) return;
        holding = null;
        setIndicator(0, 0, 0, false);
        activePointer = null;
        draggedLayer = null;
        previousDragWorldPoint = null;
        orbiting = false;
        if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      };
      const wheel = (event: WheelEvent) => {
        if (phaseRef.current !== "active" || inspectedRef.current !== null) return;
        event.preventDefault();
        targetExplosionRef.current = clamp(0.58, targetExplosionRef.current + event.deltaY * 0.0011, 2.25);
      };
      canvas.addEventListener("pointerdown", pointerDown);
      canvas.addEventListener("pointermove", pointerMove);
      canvas.addEventListener("pointerup", pointerUp);
      canvas.addEventListener("pointercancel", pointerUp);
      // A finger also leaves the canvas as it lifts; only a mouse leaving
      // means the reader has looked away from the stack.
      const pointerLeave = (event: PointerEvent) => {
        if (event.pointerType === "mouse" && activePointer === null) releaseEmphasis();
      };
      canvas.addEventListener("wheel", wheel, { passive: false });
      canvas.addEventListener("pointerleave", pointerLeave);
      removeEvents = () => {
        canvas.removeEventListener("pointerdown", pointerDown);
        canvas.removeEventListener("pointermove", pointerMove);
        canvas.removeEventListener("pointerup", pointerUp);
        canvas.removeEventListener("pointercancel", pointerUp);
        canvas.removeEventListener("wheel", wheel);
        canvas.removeEventListener("pointerleave", pointerLeave);
      };

      const setGroup = (pose: StackPose) => {
        runtime.group.position.set(pose.x, pose.y, pose.z);
        runtime.group.rotation.set(pose.rx, pose.ry, pose.rz);
        runtime.group.scale.setScalar(pose.scale);
      };
      const snapshot = (): StackSnapshot => ({
        pose: {
          x: runtime.group.position.x,
          y: runtime.group.position.y,
          z: runtime.group.position.z,
          rx: runtime.group.rotation.x,
          ry: runtime.group.rotation.y,
          rz: runtime.group.rotation.z,
          scale: runtime.group.scale.x,
        },
        fog: runtime.fog.density,
        sheets: runtime.layers.map((layer, index) => ({
          x: layer.position.x,
          y: layer.position.y,
          z: layer.position.z,
          opacity: layer.material.opacity,
          tab: runtime.tabs[index].material.opacity,
          outline: runtime.outlines[index].material.opacity,
        })),
      });
      const restingPosition = (index: number) => {
        const centered = index - (runtime.layers.length - 1) / 2;
        return { x: centered * runtime.step.x, y: centered * runtime.step.y, z: centered * runtime.step.z };
      };
      /** One sheet filling the view exactly: the page as it was, in the stack's space. */
      const applyMatchedStack = () => {
        setGroup(runtime.matchedPose);
        runtime.fog.density = 0;
        runtime.layers.forEach((layer, index) => {
          layer.position.set(0, 0, 0);
          layer.userData.lift = 0;
          layer.material.opacity = LAYERS[index].id === "composite" ? 1 : restingOpacity(LAYERS[index]);
          runtime.tabs[index].material.opacity = 0;
          runtime.outlines[index].material.opacity = 0;
        });
      };
      const pivot = { euler: new three.Euler(), quaternion: new three.Quaternion(), vector: new three.Vector3(), sight: new three.Vector3() };
      /**
       * The stack turned by tilt of the way to its resting angle and drawn
       * back, with the octagram held exactly where the page had it.
       */
      const pivotPose = (tilt: number): StackPose => {
        const octagram = runtime.octagram;
        const matched = runtime.matchedPose;
        const rest = runtime.restPose;
        const scale = mix(matched.scale, matched.scale * 0.6, tilt);
        pivot.euler.set(rest.rx * tilt, rest.ry * tilt, rest.rz * tilt);
        pivot.vector.set(octagram.x * scale, octagram.y * scale, 0).applyEuler(pivot.euler);
        return {
          x: matched.x + matched.scale * octagram.x - pivot.vector.x,
          y: matched.y + matched.scale * octagram.y - pivot.vector.y,
          z: -pivot.vector.z,
          rx: pivot.euler.x,
          ry: pivot.euler.y,
          rz: pivot.euler.z,
          scale,
        };
      };
      /** The line from the octagram to the reader, in the stack's own turned axes. */
      const sightInStack = () => {
        const octagram = runtime.octagram;
        pivot.quaternion.setFromEuler(runtime.group.rotation).invert();
        return pivot.sight.set(octagram.sight.x, octagram.sight.y, octagram.sight.z).applyQuaternion(pivot.quaternion);
      };
      /**
       * The turn about the octagram, in seconds. The page hands over with the
       * octagram's effect still on it, which fades as the page lifts away. The
       * page tilts back into the space about the octagram, which stays where
       * it was drawn, and the sheets under the page fall back along the line
       * from the octagram to the reader, so the octagram runs straight down
       * through the stack. The stack settles and the page fades to its veil.
       * Going back, the page simply comes back together.
       */
      const poseAroundOctagram = (phaseNow: "entering" | "recalling" | "closing", seconds: number) => {
        const count = runtime.layers.length;
        const top = count - 1;
        runtime.afterglow.value = phaseNow === "entering" ? 1 - ease(within(seconds, 0, 0.7)) : 0;
        if (phaseNow === "entering") {
          const t = seconds;
          const tilt = ease(within(t, 0.05, 3));
          const settle = ease(within(t, 2, 2));
          setGroup(mixPose(pivotPose(tilt), runtime.restPose, settle));
          runtime.fog.density = FOG_DENSITY * tilt;
          const sight = sightInStack();
          const marks = ease(within(t, 2.8, 1));
          const veil = ease(within(t, 2.1, 1.4));
          runtime.layers.forEach((layer, index) => {
            const along = (index - top) * runtime.step.z * ease(within(t, 0.2 + ((top - index) / (count - 1)) * 0.8, 1.8));
            const rest = restingPosition(index);
            layer.position.set(mix(sight.x * along, rest.x, settle), mix(sight.y * along, rest.y, settle), mix(sight.z * along, rest.z, settle));
            layer.userData.lift = 0;
            const definition = LAYERS[index];
            layer.material.opacity = definition.id === "composite"
              ? mix(1, COMPOSITE_REST, veil)
              : restingOpacity(definition);
            runtime.tabs[index].material.opacity = layer.material.opacity * marks;
            runtime.outlines[index].material.opacity = OUTLINE_REST * marks;
          });
          return;
        }
        if (phaseNow === "closing") return;
        const from = recallFrom ?? snapshot();
        const t = seconds;
        const back = ease(within(t, 0, 1.3));
        const untilt = ease(within(t, 0.8, 1.5));
        setGroup(mixPose(from.pose, pivotPose(1 - untilt), back));
        runtime.fog.density = mix(from.fog, 0, untilt);
        const sight = sightInStack();
        const marks = ease(within(t, 0, 0.6));
        const together = ease(within(t, 0.4, 0.9));
        runtime.layers.forEach((layer, index) => {
          const was = from.sheets[index];
          const along = (index - top) * runtime.step.z * (1 - together);
          layer.position.set(mix(was.x, sight.x * along, back), mix(was.y, sight.y * along, back), mix(was.z, sight.z * along, back));
          layer.userData.lift = 0;
          const definition = LAYERS[index];
          // The dark coat of the fibres would show while the sheets face the
          // reader before the page is back over them; it leaves first.
          layer.material.opacity = definition.id === "composite"
            ? mix(mix(was.opacity, 0, ease(within(t, 0, 0.5))), 1, ease(within(t, 1.15, 0.65)))
            : definition.id === "fibres"
              ? mix(was.opacity, 0, ease(within(t, 0, 0.6)))
              : mix(was.opacity, restingOpacity(definition), back);
          runtime.tabs[index].material.opacity = mix(was.tab, 0, marks);
          runtime.outlines[index].material.opacity = mix(was.outline, 0, marks);
        });
      };
      /** Once the verso has settled, the stack is exactly at rest for the reader to move. */
      const settleStack = () => {
        setGroup(runtime.restPose);
        runtime.fog.density = FOG_DENSITY;
      };

      let previous = performance.now();
      let frameCount = 0;
      let fpsStarted = previous;
      let primed = false;
      // Counted from the octagram's completion, when the verso mounted, not
      // from when its scene was ready a few frames later.
      const mountedAt = mountedAtRef.current;
      let lastPhase: VersoPhase | null = null;
      let phaseStartedAt = performance.now();
      let recallFrom: StackSnapshot | null = null;
      let uploaded = 0;
      let primingFrame = 0;
      let compiling: "no" | "pending" | "done" = "no";
      let inspectionPaused = false;
      const render = (now: number) => {
        if (document.hidden) {
          previous = now;
          animation = requestAnimationFrame(render);
          return;
        }
        const phaseNow = phaseRef.current;
        if (phaseNow === "priming") {
          // While the burst plays, the sheets go to the GPU one every other
          // frame, so no frame of the burst carries more than one; then the
          // shaders compile and one frame is drawn. The turn that follows has
          // nothing left to upload.
          primingFrame += 1;
          if (uploaded < runtime.uploads.length) {
            if (uploaded >= runtime.textures.length) {
              // The tabs are small; they all go in one frame.
              while (uploaded < runtime.uploads.length) {
                runtime.renderer.initTexture(runtime.uploads[uploaded]);
                uploaded += 1;
              }
            } else if (primingFrame % 2 === 0) {
              runtime.renderer.initTexture(runtime.uploads[uploaded]);
              uploaded += 1;
            }
          } else if (compiling === "no") {
            // Compiled in the background where the browser can, so the first
            // frame does not wait for the GPU driver.
            compiling = "pending";
            const done = () => { compiling = "done"; };
            void runtime.renderer.compileAsync(runtime.scene, runtime.camera).then(done, done);
          }
          // The page keeps moving until just before the turn (the mechanism
          // opens, the octagram takes effect); the composite is taken then.
          const settled = now - mountedAt >= turnAtRef.current - 30;
          if (uploaded === runtime.uploads.length && compiling === "done" && settled && !primed) {
            primed = true;
            // The page has kept moving since the layers were taken; the
            // turn's first frame must be the page as it now looks. Taken here,
            // it reaches the GPU in a frame drawn while the verso is still
            // hidden, with the stack as the page: the frame the verso fades
            // in on.
            layers.retakeComposite();
            runtime.refreshSheet("composite");
            runtime.refreshLit();
            applyMatchedStack();
            runtime.renderer.render(runtime.scene, runtime.camera);
            onPrimedRef.current?.();
          }
          previous = now;
          animation = requestAnimationFrame(render);
          return;
        }
        if (inspectedRef.current !== null && inspectionPaused) {
          previous = now;
          animation = requestAnimationFrame(render);
          return;
        }
        inspectionPaused = inspectedRef.current !== null;
        if (desiredPixelRatio() !== pixelRatio) applySize();
        const delta = Math.min(0.05, (now - previous) / 1000);
        previous = now;
        frameCount += 1;
        if (now - fpsStarted >= 750) {
          if (fpsRef.current) fpsRef.current.textContent = `${Math.round(frameCount * 1000 / (now - fpsStarted))} FPS`;
          frameCount = 0;
          fpsStarted = now;
        }

        if (hoverDirty && activePointer === null && inspectedRef.current === null && phaseNow === "active") {
          hoverDirty = false;
          const hover = hitLayer(hoverX, hoverY);
          canvas.style.cursor = hover ? "grab" : "move";
          if (hover) selectLayer(hover.userData.layerIndex);
          else releaseEmphasis();
        }
        if (holding) {
          const progress = (now - holding.startedAt) / INSPECTION_HOLD_MS;
          const rect = canvas.getBoundingClientRect();
          setIndicator(holding.startX - rect.left, holding.startY - rect.top, progress, true);
          if (progress >= 1) {
            const completed = holding;
            holding = null;
            activePointer = null;
            setIndicator(0, 0, 0, false);
            if (canvas.hasPointerCapture(completed.pointerId)) canvas.releasePointerCapture(completed.pointerId);
            inspectLayer(completed.layer.userData.layerIndex);
            canvas.style.cursor = "default";
          }
        }

        if (phaseNow !== lastPhase) {
          const previousPhase = lastPhase;
          lastPhase = phaseNow;
          phaseStartedAt = now;
          if (phaseNow === "recalling") recallFrom = snapshot();
          if (phaseNow === "active" && previousPhase === "entering") {
            settleStack();
            // The octagram the reader completed is one of the sheets: it
            // comes forward as the stack settles, and is named.
            selectLayer(runtime.octagram.index);
          }
        }
        if (phaseNow !== "active") {
          poseAroundOctagram(phaseNow, (now - phaseStartedAt) / 1000);
          runtime.stars.rotation.z += delta * 0.015;
          runtime.renderer.render(runtime.scene, runtime.camera);
          animation = requestAnimationFrame(render);
          return;
        }
        if (!lightTimer) {
          // The circle invitation's place is read back from the GPU; once the
          // verso has settled that costs a frame no one is watching.
          lightTimer = window.setTimeout(() => {
            if (layers.finishLight()) runtime.refreshSheet("light");
          }, 240);
        }
        explosionRef.current = damp(explosionRef.current, targetExplosionRef.current, 4.4, delta);
        velocityX *= Math.pow(0.025, delta);
        velocityY *= Math.pow(0.025, delta);
        if (!orbiting && inspectedRef.current === null) {
          runtime.group.rotation.x += velocityX;
          runtime.group.rotation.y += velocityY;
        }
        const spread = explosionRef.current;
        const inspectedNow = inspectedRef.current;
        if (inspectedNow !== null) {
          velocityX = 0;
          velocityY = 0;
        }
        const emphasis = inspectedNow !== null ? null : emphasisRef.current;
        const step = runtime.step;
        runtime.layers.forEach((layer, index) => {
          const definition = LAYERS[index];
          const centered = index - (runtime.layers.length - 1) / 2;
          const chosen = emphasis === index;
          layer.userData.lift = damp(layer.userData.lift, chosen ? 1 : 0, 8, delta);
          const lift = layer.userData.lift;
          const targetX = centered * step.x * spread + layer.userData.offsetX;
          const targetY = centered * step.y * spread + layer.userData.offsetY + lift * SHEET_LIFT;
          const targetZ = centered * step.z * spread + layer.userData.offsetZ + lift * 0.18;
          layer.position.x = damp(layer.position.x, targetX, 10.5, delta);
          layer.position.y = damp(layer.position.y, targetY, 10.5, delta);
          layer.position.z = damp(layer.position.z, targetZ, 6.2, delta);
          // At rest every sheet shows in full. A chosen sheet stands out:
          // those in front of it clear almost away, those behind it dim.
          const targetOpacity = emphasis === null
            ? restingOpacity(definition)
            : chosen ? 1 : index > emphasis ? 0.08 : 0.22;
          layer.material.opacity = inspectedNow !== null ? 0 : damp(layer.material.opacity, targetOpacity, 7, delta);
          runtime.tabs[index].material.opacity = layer.material.opacity;
          const outline = runtime.outlines[index].material;
          const outlineOpacity = emphasis === null ? OUTLINE_REST : chosen ? 0.95 : 0.08;
          outline.opacity = inspectedNow !== null ? 0 : damp(outline.opacity, outlineOpacity, 7, delta);
        });

        runtime.stars.rotation.z += delta * 0.015;
        runtime.stars.rotation.y = runtime.group.rotation.y * -0.08;
        runtime.starMaterial.opacity = inspectedNow === null ? 0.32 + Math.sin(now * 0.0012) * 0.08 : 0.12;
        runtime.renderer.render(runtime.scene, runtime.camera);
        animation = requestAnimationFrame(render);
      };
      animation = requestAnimationFrame(render);
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(animation);
      window.clearTimeout(lightTimer);
      resizeObserver?.disconnect();
      removeEvents();
      runtimeRef.current?.dispose();
      runtimeRef.current = null;
      adopted?.remove();
    };
  }, [inspectLayer, pipeline, releaseEmphasis, selectLayer]);

  const activeLayer = LAYERS[selected] ?? LAYERS[0];
  const inspectedLayer = inspected === null ? null : LAYERS[inspected];
  const recalling = phase === "recalling" || phase === "closing";
  const detail = inspectedLayer && pipeline ? inspectedLayer.detail : null;

  return (
    <section
      className="verso-exploded"
      aria-label={copy.title}
      data-phase={phase}
      data-inspecting={inspectedLayer ? "true" : "false"}
      data-detail={detail ? "live" : undefined}
    >
      <style>{VERSO_STYLES}</style>
      <div ref={stageRef} className="verso-exploded-stage" aria-hidden="true" />
      {detail && pipeline && inspectedLayer && (
        <div className="verso-detail">
          {detail.kind === "section" || sectionRequested
            ? <ParchmentSection locale={locale} pipeline={pipeline} />
            : detail.kind === "pipeline"
              ? <VersoPipelineView locale={locale} pipeline={pipeline} initial={detail.node} onSection={() => setSectionRequested(true)} />
              : (
                <LayerInspector
                  locale={locale}
                  name={inspectedLayer.name}
                  technical={detail.technical}
                  note={inspectedLayer.note}
                  images={(() => {
                    const image = visualLayers ? layerImage(visualLayers, inspectedLayer.id) : null;
                    return image
                      ? [{ label: inspectedLayer.name, source: image, display: inspectedLayer.opaque ? undefined : "light" as const }]
                      : [];
                  })()}
                  code={detail.code}
                />
              )}
        </div>
      )}
      <div ref={holdIndicatorRef} className="verso-hold-indicator" data-active="false" aria-hidden="true">
        <i /><span>{copy.hold}</span>
      </div>
      <header className="verso-hud-header">
        <span>{copy.eyebrow}</span>
        <strong>{copy.title}</strong>
      </header>
      <nav
        className="verso-layer-index"
        aria-label={copy.index}
        onMouseLeave={releaseEmphasis}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) releaseEmphasis();
        }}
      >
        {LAYERS.map((layer, index) => (
          <button
            key={layer.id}
            type="button"
            aria-pressed={index === selected}
            disabled={phase !== "active" || inspectedLayer !== null}
            onMouseEnter={() => selectLayer(index)}
            onFocus={() => selectLayer(index)}
            onClick={() => inspectLayer(index)}
          >
            <b>{String(index + 1).padStart(2, "0")}</b>
            <span>{layer.title}</span>
            <i>{layer.name[locale]}</i>
          </button>
        ))}
      </nav>
      <aside className="verso-layer-readout" aria-live="polite">
        <span>{copy.layer} / {String(selected + 1).padStart(2, "0")} OF {LAYERS.length}</span>
        <strong>{activeLayer.title}</strong>
        <em>{activeLayer.name[locale]}</em>
        <small>{activeLayer.note[locale]}</small>
        <button
          type="button"
          className="verso-layer-open"
          onClick={() => inspectLayer(selected)}
          disabled={phase !== "active" || inspectedLayer !== null}
        >
          {copy.open}
        </button>
      </aside>
      <div className="verso-telemetry" aria-hidden="true">
        <span>WEBGL / LIVE</span>
        <span>{copy.chapter} {String(activeChapter + 1).padStart(2, "0")} / {CHAPTERS[activeChapter]}</span>
        <span>DPR {typeof window === "undefined" ? "—" : Math.min(window.devicePixelRatio || 1, 2).toFixed(2)}</span>
        <span ref={fpsRef}>— FPS</span>
      </div>
      <p className="verso-instruction">{copy.instruction}</p>
      <button
        ref={returnButtonRef}
        className="verso-return"
        type="button"
        onClick={inspectedLayer ? () => inspectLayer(null) : onReturn}
        disabled={recalling || phase === "entering" || phase === "priming"}
      >
        <i aria-hidden="true" />
        <span>{recalling ? copy.recalling : inspectedLayer ? copy.release : copy.return}</span>
      </button>
    </section>
  );
}

function restingOpacity(definition: LayerDefinition) {
  return definition.id === "composite" ? COMPOSITE_REST : 1;
}

/** Where every sheet was when the reader asked to go back. */
type StackSnapshot = {
  pose: StackPose;
  fog: number;
  sheets: { x: number; y: number; z: number; opacity: number; tab: number; outline: number }[];
};

/** Slow to start and slow to settle, as the page's other motion is. */
function ease(value: number) {
  const t = clamp(0, value, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** How far through the span from start, of the given length, progress is. */
function within(progress: number, start: number, length: number) {
  return clamp(0, (progress - start) / length, 1);
}

function mix(from: number, to: number, amount: number) {
  return from + (to - from) * amount;
}

function mixPose(from: StackPose, to: StackPose, amount: number): StackPose {
  return {
    x: mix(from.x, to.x, amount),
    y: mix(from.y, to.y, amount),
    z: mix(from.z, to.z, amount),
    rx: mix(from.rx, to.rx, amount),
    ry: mix(from.ry, to.ry, amount),
    rz: mix(from.rz, to.rz, amount),
    scale: mix(from.scale, to.scale, amount),
  };
}

/**
 * The page with the octagram's effect on it (the lit composite), mixed over
 * the composite while the turn starts and faded as the page lifts away.
 */
const AFTERGLOW_UNIFORMS = /* glsl */ `
uniform sampler2D uLit;
uniform float uAfterglow;
`;

const AFTERGLOW_MIX = /* glsl */ `
if (uAfterglow > 0.0) {
  diffuseColor.rgb = mix(diffuseColor.rgb, texture2D(uLit, vMapUv).rgb, uAfterglow);
}
`;

function createScene(
  three: Runtime,
  renderer: WebGLRenderer,
  visual: VisualLayerSet,
): SceneRuntime {
  const scene = new three.Scene();
  const fog = new three.FogExp2(0x02070b, FOG_DENSITY);
  scene.fog = fog;
  // A long lens, so the sheets at the back stay nearly as large as those in
  // front, as in a drawing of an exploded stack.
  const camera = new three.PerspectiveCamera(32, 1, 0.1, 90);
  camera.position.set(0, 0.1, 16.5);
  const group = new three.Group();
  const aspect = visual.width / Math.max(1, visual.height);
  const portrait = aspect < 0.9;
  // Fanned like cards: each sheet up the stack sits nearer and lower, by more
  // than the height of its tab, so every tab stays in sight above the next.
  const step = portrait ? { x: 0.04, y: -0.3, z: 0.46 } : { x: 0.1, y: -0.3, z: 0.6 };
  // Clear of the list of layers on the left and the readout on the right.
  const restPose: StackPose = portrait
    ? { x: 0, y: 0.1, z: 0, rx: -0.3, ry: 0.3, rz: 0, scale: 1 }
    : { x: -0.7, y: 0.22, z: 0, rx: -0.12, ry: 0.46, rz: 0, scale: 1 };
  group.position.set(restPose.x, restPose.y, restPose.z);
  group.rotation.set(restPose.rx, restPose.ry, restPose.rz);
  scene.add(group);

  const planeHeight = Math.min(PLANE_WIDTH / aspect, portrait ? 3.3 : 4.2);
  const planeWidth = planeHeight * aspect;
  // Facing the camera on its axis, at this scale one sheet covers the view
  // exactly as the page covers the screen.
  const viewHeight = 2 * Math.tan((camera.fov * Math.PI) / 360) * camera.position.z;
  const matchedPose: StackPose = { x: 0, y: camera.position.y, z: 0, rx: 0, ry: 0, rz: 0, scale: viewHeight / planeHeight };
  const geometry = new three.PlaneGeometry(planeWidth, planeHeight, 1, 1);
  const outlineGeometry = new three.BufferGeometry().setFromPoints([
    new three.Vector3(-planeWidth / 2, -planeHeight / 2, 0),
    new three.Vector3(planeWidth / 2, -planeHeight / 2, 0),
    new three.Vector3(planeWidth / 2, planeHeight / 2, 0),
    new three.Vector3(-planeWidth / 2, planeHeight / 2, 0),
  ]);
  const anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  const textures: CanvasTexture[] = [];
  const uploads: Texture[] = [];
  const layers: LayerMesh[] = [];
  const outlines: LineLoop<BufferGeometry, LineBasicMaterial>[] = [];
  const tabs: TabMesh[] = [];
  const sheetInks: (HTMLCanvasElement | null)[] = [];
  const hitMaps: (HitMap | null | undefined)[] = [];
  const hitMapFor = (index: number) => {
    if (hitMaps[index] === undefined) hitMaps[index] = hitMapOf(sheetInks[index] ?? null);
    return hitMaps[index] ?? null;
  };
  const labelBands: LabelBand[] = [];
  const tabTextures: CanvasTexture[] = [];
  // The page with the octagram's effect on it, faded out as the page turns.
  const compositeDefinition = LAYERS.find((layer) => layer.id === "composite")!;
  const litTexture = new three.CanvasTexture(drawLayerTexture(compositeDefinition, visual.litComposite, aspect).canvas);
  litTexture.colorSpace = three.SRGBColorSpace;
  litTexture.minFilter = three.LinearFilter;
  litTexture.generateMipmaps = false;
  const afterglow = { value: 0 };
  const refreshLit = () => {
    litTexture.image = drawLayerTexture(compositeDefinition, visual.litComposite, aspect).canvas;
    litTexture.needsUpdate = true;
  };
  const sheetTexture = (source: HTMLCanvasElement) => {
    const texture = new three.CanvasTexture(source);
    texture.colorSpace = three.SRGBColorSpace;
    // Mipmaps keep the small type steady while the stack turns.
    texture.minFilter = three.LinearMipmapLinearFilter;
    texture.magFilter = three.LinearFilter;
    texture.anisotropy = anisotropy;
    return texture;
  };
  LAYERS.forEach((definition, index) => {
    const image = layerImage(visual, definition.id);
    const sheet = drawLayerTexture(definition, image, aspect);
    const texture = sheetTexture(sheet.canvas);
    textures.push(texture);
    sheetInks.push(sheet.ink);
    const material = new three.MeshBasicMaterial({
      map: texture,
      transparent: true,
      opacity: restingOpacity(definition),
      depthWrite: false,
      side: three.DoubleSide,
    });
    // The composite starts the turn as the lit page; zero afterglow changes
    // nothing.
    if (definition.id === "composite") {
      material.onBeforeCompile = (shader) => {
        shader.uniforms.uLit = { value: litTexture };
        shader.uniforms.uAfterglow = afterglow;
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", `#include <common>
${AFTERGLOW_UNIFORMS}`)
          .replace("#include <map_fragment>", `#include <map_fragment>
${AFTERGLOW_MIX}`);
      };
      material.customProgramCacheKey = () => "verso-afterglow";
    }
    const mesh = new three.Mesh(geometry, material) as LayerMesh;
    const centered = index - (LAYERS.length - 1) / 2;
    mesh.position.set(centered * step.x, centered * step.y, centered * step.z);
    mesh.userData = { layerIndex: index, offsetX: 0, offsetY: 0, offsetZ: 0, lift: 0 };
    // three.js sorts the sheets by depth, back to front, as the stack turns.
    // The outline and the tab sit exactly where their sheet does, so each is
    // drawn just after its own sheet and before the next.
    const outline = new three.LineLoop(outlineGeometry, new three.LineBasicMaterial({
      color: definition.color,
      transparent: true,
      opacity: OUTLINE_REST,
      depthWrite: false,
    }));
    mesh.add(outline);
    outlines.push(outline);
    const tab = drawTabTexture(definition, index, sheet.canvas.width, sheet.canvas.height);
    const tabTexture = sheetTexture(tab.canvas);
    tabTexture.repeat.set(tab.repeat.x, tab.repeat.y);
    tabTexture.offset.set(tab.offset.x, tab.offset.y);
    labelBands.push(tab.band);
    const tabMesh = new three.Mesh(geometry, new three.MeshBasicMaterial({
      map: tabTexture,
      transparent: true,
      opacity: restingOpacity(definition),
      depthWrite: false,
      side: three.DoubleSide,
    }));
    mesh.add(tabMesh);
    tabs.push(tabMesh);
    uploads.push(texture);
    tabTextures.push(tabTexture);
    layers.push(mesh);
    group.add(mesh);
  });
  // The sheets go to the GPU first, one every other frame; the tabs and the
  // lit page after.
  uploads.push(...tabTextures, litTexture);

  // The octagram on a sheet, and the line from it to the camera when the
  // stack faces the reader: sheets moved along it keep the octagram still.
  // Without one, the page turns about its middle.
  const centre = visual.octagram ?? { x: 0.5, y: 0.5 };
  const octagramX = (centre.x - 0.5) * planeWidth;
  const octagramY = (0.5 - centre.y) * planeHeight;
  const sight = camera.position.clone().sub(new three.Vector3(
    matchedPose.x + matchedPose.scale * octagramX,
    matchedPose.y + matchedPose.scale * octagramY,
    0,
  )).normalize();
  const octagram: SceneRuntime["octagram"] = {
    x: octagramX,
    y: octagramY,
    index: LAYERS.findIndex((layer) => layer.id === "sigil"),
    sight: { x: sight.x, y: sight.y, z: sight.z },
  };

  const starPositions = new Float32Array(260 * 3);
  for (let index = 0; index < 260; index += 1) {
    const seed = hash(index * 17.31 + 4.2);
    starPositions[index * 3] = (hash(index * 7.13) - 0.5) * 30;
    starPositions[index * 3 + 1] = (hash(index * 11.91) - 0.5) * 18;
    starPositions[index * 3 + 2] = -4 - seed * 18;
  }
  const starGeometry = new three.BufferGeometry();
  starGeometry.setAttribute("position", new three.BufferAttribute(starPositions, 3));
  const starMaterial = new three.PointsMaterial({
    color: 0x76e8ff,
    size: 0.025,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
    blending: three.AdditiveBlending,
  });
  const stars = new three.Points(starGeometry, starMaterial);
  scene.add(stars);

  const grid = new three.GridHelper(30, 40, 0x15485a, 0x0b2632);
  grid.rotation.x = Math.PI / 2;
  grid.position.z = -7;
  (grid.material as import("three").Material).transparent = true;
  (grid.material as import("three").Material).opacity = 0.28;
  scene.add(grid);

  const refreshSheet = (id: LayerId) => {
    const index = LAYERS.findIndex((layer) => layer.id === id);
    if (index < 0) return;
    const sheet = drawLayerTexture(LAYERS[index], layerImage(visual, id), aspect);
    textures[index].image = sheet.canvas;
    textures[index].needsUpdate = true;
    sheetInks[index] = sheet.ink;
    hitMaps[index] = undefined;
  };

  const raycaster = new three.Raycaster();
  const pointer = new three.Vector2();
  const dispose = () => {
    geometry.dispose();
    outlineGeometry.dispose();
    layers.forEach((layer) => layer.material.dispose());
    outlines.forEach((outline) => outline.material.dispose());
    tabs.forEach((tab) => tab.material.dispose());
    uploads.forEach((texture) => texture.dispose());
    starGeometry.dispose();
    starMaterial.dispose();
    (grid.geometry as import("three").BufferGeometry).dispose();
    (grid.material as import("three").Material).dispose();
    renderer.dispose();
  };
  return {
    renderer,
    scene,
    fog,
    camera,
    group,
    layers,
    outlines,
    tabs,
    textures,
    uploads,
    restPose,
    matchedPose,
    octagram,
    afterglow,
    refreshLit,
    hitMapFor,
    labelBands,
    step,
    refreshSheet,
    stars,
    starMaterial,
    raycaster,
    pointer,
    dispose,
  };
}

/**
 * Faint layers are drawn over themselves on their sheet, so they still read
 * at the size of the stack. Opening the layer shows its true pixels.
 */
const SHEET_INK_PASSES: Partial<Record<LayerId, number>> = { ornaments: 3, light: 2 };

/**
 * One sheet: the layer's own pixels. Ink on a clear sheet would vanish
 * against the dark space, so a soft pale glow follows whatever is drawn; the
 * rest of the sheet stays clear.
 */
function drawLayerTexture(definition: LayerDefinition, image: HTMLCanvasElement | null, aspect: number) {
  const longSide = 1280;
  const width = aspect >= 1 ? longSide : Math.round(longSide * aspect);
  const height = aspect >= 1 ? Math.round(longSide / aspect) : longSide;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  let ink = image;
  const context = canvas.getContext("2d");
  if (!context) return { canvas, ink };
  const passes = SHEET_INK_PASSES[definition.id] ?? 1;
  if (image && passes > 1) {
    const boosted = document.createElement("canvas");
    boosted.width = width;
    boosted.height = height;
    const boostedContext = boosted.getContext("2d");
    if (boostedContext) {
      for (let pass = 0; pass < passes; pass += 1) boostedContext.drawImage(image, 0, 0, width, height);
      ink = boosted;
    }
  }
  const glows = ink && !definition.opaque && definition.id !== "fibres" && definition.id !== "composite";
  if (ink && glows) {
    // Drawn small and stretched back, the copy comes out soft for nothing.
    const small = document.createElement("canvas");
    small.width = Math.max(1, Math.round(width / 6));
    small.height = Math.max(1, Math.round(height / 6));
    const smallContext = small.getContext("2d");
    if (smallContext) {
      smallContext.imageSmoothingQuality = "high";
      smallContext.drawImage(ink, 0, 0, small.width, small.height);
      smallContext.globalCompositeOperation = "source-in";
      smallContext.fillStyle = "rgb(241, 232, 214)";
      smallContext.fillRect(0, 0, small.width, small.height);
      context.save();
      context.globalAlpha = 0.46;
      context.imageSmoothingQuality = "high";
      context.drawImage(small, 0, 0, width, height);
      context.restore();
    }
  }
  if (ink) {
    context.drawImage(ink, 0, 0, width, height);
  } else {
    context.fillStyle = "rgba(190, 236, 248, .5)";
    context.font = "22px ui-monospace, SFMono-Regular, Menlo, monospace";
    context.fillText("NOT DRAWN IN THIS BROWSER", 48, height / 2);
  }
  return { canvas, ink };
}

/** Clear margin around a tab, so its mipmaps never smear past its edge. */
const TAB_PADDING = 16;

/**
 * A sheet's tab: its number and name on a dark plate, at the sheet's top left
 * corner and the same pixel scale as the sheet. Returned with where it lies
 * on the sheet, for the tab mesh's texture and for pointing.
 */
function drawTabTexture(definition: LayerDefinition, index: number, sheetWidth: number, sheetHeight: number) {
  const label = `${String(index + 1).padStart(2, "0")} / ${definition.title}`;
  const font = "600 26px ui-monospace, SFMono-Regular, Menlo, monospace";
  const canvas = document.createElement("canvas");
  let context = canvas.getContext("2d");
  let labelWidth = 240;
  if (context) {
    context.font = font;
    context.letterSpacing = "3px";
    labelWidth = Math.ceil(context.measureText(label).width) + 48;
  }
  const labelHeight = 50;
  canvas.width = labelWidth + TAB_PADDING * 2;
  canvas.height = labelHeight + TAB_PADDING * 2;
  context = canvas.getContext("2d");
  if (context) {
    context.fillStyle = "rgba(2, 8, 12, .8)";
    context.fillRect(TAB_PADDING, TAB_PADDING, labelWidth, labelHeight);
    context.font = font;
    context.letterSpacing = "3px";
    context.fillStyle = definition.color;
    context.fillText(label, TAB_PADDING + 24, TAB_PADDING + 34);
  }
  // The padded canvas starts a margin above and left of the sheet's corner.
  const repeat = { x: sheetWidth / canvas.width, y: sheetHeight / canvas.height };
  const originU = -TAB_PADDING / sheetWidth;
  const originV = 1 - (labelHeight + TAB_PADDING) / sheetHeight;
  return {
    canvas,
    band: { u: labelWidth / sheetWidth, v: labelHeight / sheetHeight },
    repeat,
    offset: { x: -originU * repeat.x, y: -originV * repeat.y },
  };
}

function hitMapOf(image: HTMLCanvasElement | null): HitMap | null {
  if (!image) return null;
  const width = 192;
  const height = Math.max(1, Math.round(width * image.height / Math.max(1, image.width)));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  // Shrinking with the high quality filter averages a thin line into its
  // cell rather than skipping it.
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height).data;
  const alpha = new Uint8ClampedArray(width * height);
  for (let index = 0; index < alpha.length; index += 1) alpha[index] = pixels[index * 4 + 3];
  return { width, height, alpha };
}

function pointsAtTab(band: LabelBand, uv: Vector2 | undefined) {
  return Boolean(uv && uv.x <= band.u && uv.y >= 1 - band.v);
}

function pointsAtInk(map: HitMap | null, uv: Vector2 | undefined) {
  if (!uv || !map) return false;
  const x = clamp(0, Math.floor(uv.x * map.width), map.width - 1);
  const y = clamp(0, Math.floor((1 - uv.y) * map.height), map.height - 1);
  return map.alpha[y * map.width + x] > 10;
}

function damp(current: number, target: number, lambda: number, delta: number) {
  return current + (target - current) * (1 - Math.exp(-lambda * delta));
}

function clamp(minimum: number, value: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

function hash(value: number) {
  return Math.abs(Math.sin(value * 12.9898) * 43758.5453) % 1;
}

/** The verso's own styles; the page's side of the turn stays with the surface. */
const VERSO_STYLES = `
  .verso-exploded {
    position: absolute;
    inset: 0;
    z-index: 8;
    overflow: hidden;
    background:
      radial-gradient(circle at 50% 48%, rgba(18, 70, 88, .22), transparent 44%),
      linear-gradient(145deg, #020608 0%, #030a0f 54%, #010304 100%);
    color: #c9f6ff;
    font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
    letter-spacing: .08em;
    isolation: isolate;
  }
  .verso-exploded[data-phase="priming"] {
    visibility: hidden;
    opacity: 0;
    pointer-events: none;
  }
  .verso-exploded::before {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 2;
    pointer-events: none;
    background:
      linear-gradient(rgba(88, 222, 248, .024) 1px, transparent 1px) 0 0 / 100% 4px,
      radial-gradient(circle at 50% 50%, transparent 48%, rgba(0, 0, 0, .58) 100%);
    mix-blend-mode: screen;
  }
  .verso-exploded::after {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 1;
    pointer-events: none;
    border: 1px solid rgba(98, 224, 250, .13);
    box-shadow: inset 0 0 140px rgba(0, 3, 5, .82);
  }
  /*
   * The verso draws the turn itself. It fades in over the page on a first
   * frame identical to it; its frame and its readouts come once the stack
   * has opened, and leave before it closes. It leaves once the page has come
   * back together under it.
   */
  .verso-exploded[data-phase="entering"] {
    animation: verso-hand-in .32s ease-out both;
  }
  .verso-exploded[data-phase="entering"]::before,
  .verso-exploded[data-phase="entering"]::after,
  .verso-exploded[data-phase="entering"] > :is(.verso-hud-header, .verso-layer-index, .verso-layer-readout, .verso-telemetry, .verso-instruction, .verso-return) {
    animation: verso-hand-in .8s ease 3.2s both;
  }
  .verso-exploded:is([data-phase="recalling"], [data-phase="closing"])::before,
  .verso-exploded:is([data-phase="recalling"], [data-phase="closing"])::after,
  .verso-exploded:is([data-phase="recalling"], [data-phase="closing"]) > :is(.verso-hud-header, .verso-layer-index, .verso-layer-readout, .verso-telemetry, .verso-instruction, .verso-return) {
    opacity: 0;
    transition: opacity .35s ease;
  }
  .verso-exploded[data-phase="closing"] {
    animation: verso-hand-out .45s ease 1.55s both;
    pointer-events: none;
  }
  @keyframes verso-hand-in {
    from { opacity: 0; }
    to { opacity: 1; }
  }
  @keyframes verso-hand-out {
    from { opacity: 1; }
    to { opacity: 0; }
  }
  .verso-exploded-stage {
    position: absolute;
    inset: 0;
    z-index: 0;
  }
  .verso-exploded-canvas {
    position: absolute;
    inset: 0;
    z-index: 0;
    width: 100%;
    height: 100%;
    display: block;
    touch-action: none;
  }
  .verso-hud-header,
  .verso-layer-readout,
  .verso-telemetry,
  .verso-instruction,
  .verso-return,
  .verso-hold-indicator {
    position: absolute;
    z-index: 3;
  }
  .verso-hold-indicator {
    --hold-x: 0px;
    --hold-y: 0px;
    --hold-progress: 0deg;
    top: 0;
    left: 0;
    display: grid;
    width: 58px;
    height: 58px;
    place-items: center;
    border-radius: 50%;
    opacity: 0;
    pointer-events: none;
    transform: translate3d(calc(var(--hold-x) - 29px), calc(var(--hold-y) - 29px), 0) scale(.78);
    transition: opacity 90ms linear, transform 160ms cubic-bezier(.2, .8, .2, 1);
  }
  .verso-hold-indicator[data-active="true"] {
    opacity: 1;
    transform: translate3d(calc(var(--hold-x) - 29px), calc(var(--hold-y) - 29px), 0) scale(1);
  }
  .verso-hold-indicator::before {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: conic-gradient(from -90deg, rgba(164, 246, 255, .98) var(--hold-progress), rgba(82, 216, 244, .14) 0);
    filter: drop-shadow(0 0 7px rgba(93, 228, 255, .62));
    -webkit-mask: radial-gradient(circle, transparent 57%, #000 59%);
    mask: radial-gradient(circle, transparent 57%, #000 59%);
  }
  .verso-hold-indicator::after {
    content: "";
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: #e7fcff;
    box-shadow: 0 0 12px 3px rgba(95, 229, 255, .72);
  }
  .verso-hold-indicator i {
    position: absolute;
    inset: 9px;
    border: 1px solid rgba(107, 228, 251, .24);
    border-radius: 50%;
  }
  .verso-hold-indicator span {
    position: absolute;
    top: 66px;
    left: 50%;
    width: max-content;
    color: rgba(193, 244, 253, .72);
    font-size: .48rem;
    letter-spacing: .18em;
    transform: translateX(-50%);
    text-shadow: 0 0 8px rgba(75, 214, 244, .5);
  }
  .verso-hud-header {
    top: clamp(24px, 5vh, 52px);
    left: clamp(24px, 5vw, 70px);
    display: grid;
    gap: 7px;
    pointer-events: none;
  }
  .verso-hud-header::before,
  .verso-layer-readout::before {
    content: "";
    width: 42px;
    height: 1px;
    margin-bottom: 3px;
    background: linear-gradient(90deg, #78eaff, transparent);
    box-shadow: 0 0 12px rgba(95, 226, 255, .7);
  }
  .verso-hud-header span,
  .verso-layer-readout span,
  .verso-telemetry,
  .verso-instruction {
    color: rgba(131, 226, 245, .62);
    font-size: clamp(.56rem, .82vw, .7rem);
  }
  .verso-hud-header strong {
    color: rgba(221, 250, 255, .92);
    font-size: clamp(.9rem, 1.6vw, 1.18rem);
    font-weight: 500;
    letter-spacing: .18em;
    text-shadow: 0 0 18px rgba(84, 222, 248, .34);
  }
  .verso-layer-readout {
    top: 50%;
    right: clamp(22px, 4.5vw, 68px);
    display: grid;
    width: min(270px, 25vw);
    gap: 7px;
    transform: translateY(-50%);
    pointer-events: none;
  }
  /* Every layer by name: the stack hides most of them behind the front plane. */
  .verso-layer-index {
    position: absolute;
    z-index: 5;
    top: 50%;
    left: clamp(18px, 3.4vw, 54px);
    display: grid;
    gap: 3px;
    transform: translateY(-46%);
  }
  .verso-layer-index button {
    display: grid;
    grid-template-columns: 2.2em auto auto;
    align-items: baseline;
    gap: 8px;
    padding: 5px 10px 5px 8px;
    border: 0;
    border-left: 1px solid rgba(118, 232, 255, .2);
    background: transparent;
    color: rgba(190, 236, 248, .6);
    font: inherit;
    font-size: clamp(.5rem, .72vw, .64rem);
    letter-spacing: .12em;
    text-align: left;
    cursor: pointer;
  }
  .verso-layer-index button b { color: rgba(118, 232, 255, .55); font-weight: 400; }
  .verso-layer-index button i {
    color: rgba(240, 180, 104, .72);
    font-size: .92em;
    font-style: normal;
    letter-spacing: .08em;
  }
  .verso-layer-index button[aria-pressed="true"] {
    border-left-color: #f0b468;
    background: linear-gradient(90deg, rgba(240, 180, 104, .12), transparent);
    color: #e6fbff;
  }
  .verso-layer-index button:disabled { cursor: default; }
  .verso-layer-index button:focus-visible { outline: 1px solid rgba(240, 180, 104, .9); outline-offset: 2px; }
  .verso-exploded[data-inspecting="true"] .verso-layer-index { opacity: 0; pointer-events: none; }
  /* Holding a layer opens it; this is the same, for keys and plain clicks. */
  .verso-layer-open {
    justify-self: start;
    margin-top: 8px;
    padding: 6px 12px;
    border: 1px solid rgba(240, 180, 104, .7);
    background: rgba(3, 12, 18, .7);
    color: #f6dcb4;
    font: inherit;
    font-size: clamp(.5rem, .7vw, .62rem);
    letter-spacing: .14em;
    cursor: pointer;
    pointer-events: auto;
  }
  .verso-layer-open:disabled { opacity: .4; cursor: default; }
  .verso-layer-open:focus-visible { outline: 1px solid rgba(240, 180, 104, .9); outline-offset: 4px; }
  .verso-layer-readout strong {
    color: rgba(218, 248, 255, .94);
    font-size: clamp(.8rem, 1.3vw, 1rem);
    font-weight: 500;
    text-shadow: 0 0 16px rgba(80, 221, 250, .38);
  }
  .verso-layer-readout em {
    margin-bottom: 9px;
    color: rgba(185, 91, 69, .8);
    font-size: clamp(.57rem, .8vw, .67rem);
    font-style: normal;
  }
  .verso-layer-readout small {
    color: rgba(140, 218, 234, .54);
    font-size: clamp(.52rem, .72vw, .62rem);
    line-height: 1.35;
  }
  .verso-exploded[data-inspecting="true"] .verso-layer-readout,
  .verso-exploded[data-inspecting="true"] .verso-instruction {
    opacity: 0;
    transition: opacity 240ms ease;
  }
  .verso-exploded[data-inspecting="true"] .verso-exploded-canvas { cursor: default !important; }
  .verso-exploded[data-inspecting="true"] .verso-exploded-canvas {
    opacity: .08;
    transition: opacity 360ms ease;
  }
  .verso-telemetry {
    left: clamp(24px, 5vw, 70px);
    bottom: clamp(76px, 10vh, 108px);
    display: grid;
    gap: 6px;
    pointer-events: none;
  }
  .verso-telemetry span:first-child { color: rgba(185, 91, 69, .88); }
  .verso-instruction {
    right: clamp(24px, 4.5vw, 68px);
    bottom: clamp(76px, 10vh, 108px);
    max-width: min(520px, 46vw);
    margin: 0;
    line-height: 1.5;
    text-align: right;
    pointer-events: none;
  }
  .verso-return {
    right: clamp(24px, 4.5vw, 68px);
    bottom: clamp(24px, 4vh, 46px);
    display: flex;
    align-items: center;
    gap: 12px;
    border: 0;
    padding: 8px 0 8px 12px;
    background: transparent;
    color: rgba(209, 247, 255, .86);
    font-size: clamp(.65rem, .9vw, .76rem);
    letter-spacing: .16em;
    cursor: pointer;
  }
  .verso-return i {
    position: relative;
    width: 28px;
    height: 28px;
    border: 1px solid rgba(96, 224, 250, .5);
    border-radius: 50%;
    box-shadow: 0 0 14px rgba(62, 202, 234, .18), inset 0 0 10px rgba(62, 202, 234, .12);
  }
  .verso-return i::before {
    content: "";
    position: absolute;
    top: 7px;
    left: 8px;
    width: 9px;
    height: 9px;
    border-bottom: 1px solid currentColor;
    border-left: 1px solid currentColor;
    transform: rotate(45deg);
  }
  .verso-return::after {
    content: "";
    position: absolute;
    right: 0;
    bottom: 2px;
    left: 12px;
    height: 1px;
    background: linear-gradient(90deg, rgba(105, 230, 255, .62), transparent);
    transform: scaleX(.24);
    transform-origin: right;
    transition: transform 220ms ease;
  }
  .verso-return:hover::after,
  .verso-return:focus-visible::after { transform: scaleX(1); }
  .verso-return:hover i,
  .verso-return:focus-visible i {
    color: #e7fbff;
    border-color: rgba(132, 237, 255, .9);
    box-shadow: 0 0 24px rgba(62, 202, 234, .42), inset 0 0 14px rgba(62, 202, 234, .18);
  }
  .verso-return:focus-visible {
    outline: 1px solid rgba(112, 231, 255, .72);
    outline-offset: 7px;
  }
  .verso-return:disabled {
    cursor: wait;
    opacity: .58;
  }
  .verso-return:disabled i { animation: verso-recall-spin 1.2s linear infinite; }
  @keyframes verso-recall-spin { to { transform: rotate(-360deg); } }
  .verso-detail {
    position: absolute;
    z-index: 6;
    top: clamp(84px, 11vh, 112px);
    right: clamp(14px, 3vw, 44px);
    bottom: clamp(84px, 11vh, 104px);
    left: clamp(14px, 3vw, 44px);
    animation: verso-detail-in 520ms cubic-bezier(.2, .7, .2, 1) both;
  }
  @keyframes verso-detail-in {
    from { opacity: 0; transform: translateY(14px) scale(.985); }
    to { opacity: 1; transform: none; }
  }
  .verso-exploded[data-detail="live"] .verso-layer-readout,
  .verso-exploded[data-detail="live"] .verso-instruction,
  .verso-exploded[data-detail="live"] .verso-hold-indicator { opacity: 0; pointer-events: none; }
  @media (max-width: 699px) {
    .verso-detail { top: 64px; right: 8px; bottom: 76px; left: 8px; }
    .verso-layer-index {
      top: 126px;
      right: 10px;
      bottom: auto;
      left: 10px;
      display: flex;
      overflow-x: auto;
      transform: none;
    }
    .verso-layer-index button { flex: none; grid-template-columns: auto auto auto; }
    .verso-hud-header {
      top: 22px;
      left: 22px;
    }
    .verso-layer-readout {
      top: auto;
      right: auto;
      bottom: 112px;
      left: 22px;
      width: min(70vw, 280px);
      transform: none;
    }
    .verso-layer-readout small,
    .verso-layer-readout em { display: none; }
    .verso-exploded[data-inspecting="true"] .verso-hud-header,
    .verso-exploded[data-inspecting="true"] .verso-telemetry { opacity: .18; }
    .verso-telemetry {
      top: 88px;
      bottom: auto;
      left: 22px;
    }
    .verso-telemetry span:nth-child(3),
    .verso-telemetry span:nth-child(4) { display: none; }
    .verso-instruction {
      right: 22px;
      bottom: 112px;
      max-width: 48vw;
      font-size: .5rem;
    }
    .verso-return {
      right: 22px;
      bottom: 30px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .verso-exploded { animation-duration: 1ms !important; }
    .verso-detail { animation: none; }
  }
`;
