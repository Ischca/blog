import { useEffect, useRef, useState } from "react";
import type { Locale } from "../../content/site";
import { PARCHMENT_DEFAULTS } from "./PhysicalParchmentRenderer";
import type { VersoPipeline } from "./VersoPipelineView";

type Props = {
  locale: Locale;
  pipeline: VersoPipeline;
};

type Axis = "x" | "y";

/** Samples across the page. The real surface mesh is coarser; see the note. */
const GRID_COLUMNS = 360;
const RUST = 0xb95b45;

const COPY = {
  ja: {
    eyebrow: "羊皮紙の断面",
    title: "紙の高さ uHeight",
    note: "ページが実際に使っている紙の高さ（uHeight の R）と、インクの凹み（インクの不透明度 × uInkDepth）を {grid} 点で読み出し、起伏を誇張して立体にしたもの。実際の描画と同じく、大きなうねりだけを面の形に使い、繊維の細かい凹凸は陰影（法線）で表している。断面とグラフは、ならす前の値をそのまま使う。",
    cut: "断面の位置",
    axis: "断面の向き",
    across: "縦に切る",
    along: "横に切る",
    exaggeration: "起伏の誇張",
    azimuth: "光の方位",
    elevation: "光の高さ",
    profile: "断面に沿った高さ",
    height: "高さ（R）",
    ink: "インク",
    stats: "読み出した高さ",
    min: "最小",
    max: "最大",
    mean: "平均",
    help: "ドラッグで回転、ホイールで拡大",
    loading: "紙の高さを読み出し中",
    unavailable: "この環境では紙の高さを読み出せない。",
  },
  en: {
    eyebrow: "Cross-section of the vellum",
    title: "Paper height uHeight",
    note: "The paper height the page actually uses (R of uHeight) and the ink's depression (ink opacity × uInkDepth), read at {grid} points and raised into relief with the height exaggerated. As in the real surface, only the broad shape moves the mesh and the fibres are left to the shading (normals). The section and the plot use the unaveraged values.",
    cut: "Section position",
    axis: "Section direction",
    across: "Cut vertically",
    along: "Cut horizontally",
    exaggeration: "Exaggeration",
    azimuth: "Light azimuth",
    elevation: "Light elevation",
    profile: "Height along the section",
    height: "Height (R)",
    ink: "Ink",
    stats: "Heights read",
    min: "Min",
    max: "Max",
    mean: "Mean",
    help: "Drag to orbit, scroll to zoom",
    loading: "Reading the paper height",
    unavailable: "The paper height cannot be read here.",
  },
} as const;

type Field = {
  columns: number;
  rows: number;
  /** Effective height per sample (paper height minus ink depth), NaN off the paper. */
  height: Float32Array;
  /**
   * The same heights with the fibres averaged out. The real surface displaces
   * only its broad shape and leaves the fibres to the normals; so does this.
   */
  macro: Float32Array;
  /** Raw R channel per sample, 0–255, NaN off the paper. */
  raw: Float32Array;
  ink: Float32Array;
  aspect: number;
};

function sample(source: CanvasImageSource, columns: number, rows: number) {
  const canvas = document.createElement("canvas");
  canvas.width = columns;
  canvas.height = rows;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(source, 0, 0, columns, rows);
  return context.getImageData(0, 0, columns, rows).data;
}

function readField(pipeline: VersoPipeline): Field | null {
  const width = pipeline.height.width;
  const height = pipeline.height.height;
  if (width === 0 || height === 0) return null;
  const aspect = width / height;
  const columns = GRID_COLUMNS;
  const rows = Math.max(2, Math.round(columns / aspect));
  const heights = sample(pipeline.height, columns, rows);
  const ink = sample(pipeline.ink, columns, rows);
  if (!heights || !ink) return null;
  const count = columns * rows;
  const field: Field = {
    columns,
    rows,
    height: new Float32Array(count),
    macro: new Float32Array(count),
    raw: new Float32Array(count),
    ink: new Float32Array(count),
    aspect,
  };
  for (let index = 0; index < count; index += 1) {
    const paper = heights[index * 4 + 3] / 255;
    const inkAlpha = ink[index * 4 + 3] / 255;
    field.ink[index] = inkAlpha;
    // The anti-aliased rim of the paper is part height, part nothing.
    if (paper < 0.99) {
      field.height[index] = Number.NaN;
      field.raw[index] = Number.NaN;
      continue;
    }
    // Canvas colours are premultiplied; undo it to read the stored height.
    const r = heights[index * 4] / Math.max(paper, 1 / 255);
    field.raw[index] = Math.min(255, r);
    field.height[index] = Math.min(1, r / 255) - inkAlpha * PARCHMENT_DEFAULTS.inkDepth;
  }
  // A separable box average over the paper only, three samples each way.
  const radius = 3;
  const pass = (source: Float32Array, target: Float32Array, step: number, length: number, lines: number, stride: number) => {
    for (let line = 0; line < lines; line += 1) {
      for (let position = 0; position < length; position += 1) {
        let sum = 0;
        let weight = 0;
        for (let offset = -radius; offset <= radius; offset += 1) {
          const at = position + offset;
          if (at < 0 || at >= length) continue;
          const value = source[line * stride + at * step];
          if (Number.isNaN(value)) continue;
          sum += value;
          weight += 1;
        }
        const index = line * stride + position * step;
        target[index] = Number.isNaN(source[index]) || weight === 0 ? Number.NaN : sum / weight;
      }
    }
  };
  const across = new Float32Array(count);
  pass(field.height, across, 1, columns, rows, columns);
  pass(across, field.macro, columns, rows, columns, 1);
  return field;
}

/** Fine relief for the shading: a normal map from the full-resolution heights. */
function normalMap(source: HTMLCanvasElement) {
  const width = Math.min(1440, source.width);
  const height = Math.max(1, Math.round(width * source.height / Math.max(1, source.width)));
  const pixels = sample(source, width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!pixels || !context) return canvas;
  const output = context.createImageData(width, height);
  const at = (x: number, y: number) => {
    const clampedX = Math.min(width - 1, Math.max(0, x));
    const clampedY = Math.min(height - 1, Math.max(0, y));
    const index = (clampedY * width + clampedX) * 4;
    return pixels[index + 3] < 250 ? Number.NaN : pixels[index] / 255;
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const centre = at(x, y);
      const index = (y * width + x) * 4;
      if (Number.isNaN(centre)) {
        output.data.set([128, 128, 255, 255], index);
        continue;
      }
      const left = at(x - 1, y);
      const right = at(x + 1, y);
      const up = at(x, y - 1);
      const down = at(x, y + 1);
      const dx = (Number.isNaN(left) ? centre : left) - (Number.isNaN(right) ? centre : right);
      const dy = (Number.isNaN(down) ? centre : down) - (Number.isNaN(up) ? centre : up);
      const length = Math.hypot(dx * 6, dy * 6, 1);
      output.data[index] = Math.round((dx * 6 / length * 0.5 + 0.5) * 255);
      output.data[index + 1] = Math.round((dy * 6 / length * 0.5 + 0.5) * 255);
      output.data[index + 2] = Math.round((1 / length * 0.5 + 0.5) * 255);
      output.data[index + 3] = 255;
    }
  }
  context.putImageData(output, 0, 0);
  return canvas;
}

/** The surface colour before lighting: paper albedo with the ink laid over it. */
function materialColour(pipeline: VersoPipeline) {
  const canvas = document.createElement("canvas");
  const width = Math.min(2048, pipeline.albedo.width);
  canvas.width = width;
  canvas.height = Math.round(width * pipeline.albedo.height / Math.max(1, pipeline.albedo.width));
  const context = canvas.getContext("2d");
  if (!context) return canvas;
  context.drawImage(pipeline.albedo, 0, 0, canvas.width, canvas.height);
  context.drawImage(pipeline.ink, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Diagonal hatching, as a section is drawn on an engineering plate. */
function hatching() {
  const canvas = document.createElement("canvas");
  canvas.width = 32;
  canvas.height = 32;
  const context = canvas.getContext("2d");
  if (!context) return canvas;
  context.fillStyle = "#2b130d";
  context.fillRect(0, 0, 32, 32);
  context.strokeStyle = "rgba(240, 180, 104, .75)";
  context.lineWidth = 2;
  for (let offset = -32; offset <= 32; offset += 10) {
    context.beginPath();
    context.moveTo(offset, 32);
    context.lineTo(offset + 32, 0);
    context.stroke();
  }
  return canvas;
}

export function ParchmentSection({ locale, pipeline }: Props) {
  const copy = COPY[locale];
  const viewRef = useRef<HTMLCanvasElement>(null);
  const profileRef = useRef<HTMLCanvasElement>(null);
  const [field, setField] = useState<Field | null>(null);
  const [failed, setFailed] = useState(false);
  const [cut, setCut] = useState(0.5);
  const [axis, setAxis] = useState<Axis>("x");
  const [exaggeration, setExaggeration] = useState(12);
  const [azimuth, setAzimuth] = useState(Math.round(Math.atan2(PARCHMENT_DEFAULTS.light.y, PARCHMENT_DEFAULTS.light.x) * 180 / Math.PI));
  const [elevation, setElevation] = useState(38);
  const settingsRef = useRef({ cut, axis, exaggeration, azimuth, elevation });
  const sceneRef = useRef<{ update: () => void; dispose: () => void } | null>(null);
  settingsRef.current = { cut, axis, exaggeration, azimuth, elevation };

  useEffect(() => {
    const result = readField(pipeline);
    if (result) setField(result);
    else setFailed(true);
  }, [pipeline]);

  // The relief: a real three.js scene built from the sampled heights.
  useEffect(() => {
    const canvas = viewRef.current;
    if (!canvas || !field) return;
    let disposed = false;
    let cleanup: (() => void) | null = null;
    void import("three").then((three) => {
      if (disposed) return;
      const renderer = new three.WebGLRenderer({ canvas, antialias: true, alpha: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.localClippingEnabled = true;
      renderer.outputColorSpace = three.SRGBColorSpace;
      const scene = new three.Scene();
      const camera = new three.PerspectiveCamera(32, 1, 0.01, 40);
      camera.up.set(0, 0, 1);
      const orbit = { theta: -1.18, phi: 0.98, distance: 4.4 };
      /** The camera looks at the middle of the piece the cut leaves standing. */
      const target = new three.Vector3();

      const halfWidth = field.aspect;
      const geometry = new three.PlaneGeometry(halfWidth * 2, 2, field.columns - 1, field.rows - 1);
      const colour = new three.CanvasTexture(materialColour(pipeline));
      colour.colorSpace = three.SRGBColorSpace;
      colour.anisotropy = renderer.capabilities.getMaxAnisotropy();
      const clip = new three.Plane(new three.Vector3(-1, 0, 0), 0);
      const fibres = new three.CanvasTexture(normalMap(pipeline.height));
      const material = new three.MeshStandardMaterial({
        map: colour,
        normalMap: fibres,
        roughness: 0.92,
        metalness: 0,
        side: three.DoubleSide,
        alphaTest: 0.5,
        clippingPlanes: [clip],
      });
      const relief = new three.Mesh(geometry, material);
      scene.add(relief);

      const hatch = new three.CanvasTexture(hatching());
      hatch.wrapS = three.RepeatWrapping;
      hatch.wrapT = three.RepeatWrapping;
      const sectionMaterial = new three.MeshBasicMaterial({ map: hatch, side: three.DoubleSide });
      const sectionGeometry = new three.BufferGeometry();
      const section = new three.Mesh(sectionGeometry, sectionMaterial);
      scene.add(section);
      const edgeMaterial = new three.LineBasicMaterial({ color: RUST });
      const edgeGeometry = new three.BufferGeometry();
      const edge = new three.Line(edgeGeometry, edgeMaterial);
      scene.add(edge);

      scene.add(new three.AmbientLight(0xffffff, 0.38));
      const sun = new three.DirectionalLight(0xfff2df, 1.55);
      scene.add(sun);

      // Off-paper samples sit at the lowest height so the cut never dives.
      let lowest = Number.POSITIVE_INFINITY;
      field.macro.forEach((value) => { if (!Number.isNaN(value)) lowest = Math.min(lowest, value); });
      const heightAt = (index: number) => {
        const value = field.macro[index];
        return Number.isNaN(value) ? lowest : value;
      };

      const update = () => {
        const settings = settingsRef.current;
        const scale = PARCHMENT_DEFAULTS.displacement * settings.exaggeration;
        const positions = geometry.attributes.position as import("three").BufferAttribute;
        for (let index = 0; index < positions.count; index += 1) {
          positions.setZ(index, (heightAt(index) - 0.5) * scale);
        }
        positions.needsUpdate = true;
        geometry.computeVertexNormals();
        material.normalScale.set(0.35 + settings.exaggeration * 0.03, 0.35 + settings.exaggeration * 0.03);

        // The section follows the same samples, from the surface down to a base.
        const base = (lowest - 0.5) * scale - 0.06;
        const vertices: number[] = [];
        const uvs: number[] = [];
        const indices: number[] = [];
        const edgePoints: number[] = [];
        if (settings.axis === "x") {
          const column = Math.min(field.columns - 1, Math.max(0, Math.round(settings.cut * (field.columns - 1))));
          const x = -halfWidth + column / (field.columns - 1) * halfWidth * 2;
          clip.normal.set(-1, 0, 0);
          clip.constant = x + 0.0005;
          target.set((-halfWidth + x) / 2, 0, 0);
          for (let row = 0; row < field.rows; row += 1) {
            const y = 1 - row / (field.rows - 1) * 2;
            const z = (heightAt(row * field.columns + column) - 0.5) * scale;
            vertices.push(x, y, z, x, y, base);
            uvs.push(row / 6, z * 30, row / 6, base * 30);
            edgePoints.push(x + 0.001, y, z + 0.001);
          }
        } else {
          const row = Math.min(field.rows - 1, Math.max(0, Math.round(settings.cut * (field.rows - 1))));
          const y = 1 - row / (field.rows - 1) * 2;
          clip.normal.set(0, 1, 0);
          clip.constant = -y + 0.0005;
          target.set(0, (1 + y) / 2, 0);
          for (let column = 0; column < field.columns; column += 1) {
            const x = -halfWidth + column / (field.columns - 1) * halfWidth * 2;
            const z = (heightAt(row * field.columns + column) - 0.5) * scale;
            vertices.push(x, y, z, x, y, base);
            uvs.push(column / 6, z * 30, column / 6, base * 30);
            edgePoints.push(x, y - 0.001, z + 0.001);
          }
        }
        const points = vertices.length / 6;
        for (let index = 0; index < points - 1; index += 1) {
          const top = index * 2;
          indices.push(top, top + 1, top + 2, top + 1, top + 3, top + 2);
        }
        sectionGeometry.setAttribute("position", new three.Float32BufferAttribute(vertices, 3));
        sectionGeometry.setAttribute("uv", new three.Float32BufferAttribute(uvs, 2));
        sectionGeometry.setIndex(indices);
        sectionGeometry.computeBoundingSphere();
        edgeGeometry.setAttribute("position", new three.Float32BufferAttribute(edgePoints, 3));
        edgeGeometry.computeBoundingSphere();

        const azimuthRadians = settings.azimuth * Math.PI / 180;
        const elevationRadians = settings.elevation * Math.PI / 180;
        sun.position.set(
          Math.cos(elevationRadians) * Math.cos(azimuthRadians) * 4,
          Math.cos(elevationRadians) * Math.sin(azimuthRadians) * 4,
          Math.sin(elevationRadians) * 4,
        );
        render();
      };

      const render = () => {
        const rect = canvas.getBoundingClientRect();
        const width = Math.max(1, rect.width);
        const height = Math.max(1, rect.height);
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        camera.position.set(
          target.x + Math.sin(orbit.phi) * Math.cos(orbit.theta) * orbit.distance,
          target.y + Math.sin(orbit.phi) * Math.sin(orbit.theta) * orbit.distance,
          target.z + Math.cos(orbit.phi) * orbit.distance,
        );
        camera.lookAt(target);
        camera.updateProjectionMatrix();
        renderer.render(scene, camera);
      };

      let dragging: { x: number; y: number } | null = null;
      const onDown = (event: PointerEvent) => {
        dragging = { x: event.clientX, y: event.clientY };
        canvas.setPointerCapture(event.pointerId);
      };
      const onMove = (event: PointerEvent) => {
        if (!dragging) return;
        orbit.theta -= (event.clientX - dragging.x) * 0.008;
        orbit.phi = Math.min(1.45, Math.max(0.12, orbit.phi - (event.clientY - dragging.y) * 0.006));
        dragging = { x: event.clientX, y: event.clientY };
        render();
      };
      const onUp = (event: PointerEvent) => {
        dragging = null;
        if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      };
      const onWheel = (event: WheelEvent) => {
        event.preventDefault();
        orbit.distance = Math.min(9, Math.max(1.6, orbit.distance * Math.exp(event.deltaY * 0.0012)));
        render();
      };
      canvas.addEventListener("pointerdown", onDown);
      canvas.addEventListener("pointermove", onMove);
      canvas.addEventListener("pointerup", onUp);
      canvas.addEventListener("pointercancel", onUp);
      canvas.addEventListener("wheel", onWheel, { passive: false });
      const observer = new ResizeObserver(render);
      observer.observe(canvas);

      sceneRef.current = { update, dispose: () => undefined };
      update();
      cleanup = () => {
        observer.disconnect();
        canvas.removeEventListener("pointerdown", onDown);
        canvas.removeEventListener("pointermove", onMove);
        canvas.removeEventListener("pointerup", onUp);
        canvas.removeEventListener("pointercancel", onUp);
        canvas.removeEventListener("wheel", onWheel);
        geometry.dispose();
        sectionGeometry.dispose();
        edgeGeometry.dispose();
        material.dispose();
        sectionMaterial.dispose();
        edgeMaterial.dispose();
        colour.dispose();
        fibres.dispose();
        hatch.dispose();
        renderer.dispose();
        sceneRef.current = null;
      };
    });
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, [field, pipeline]);

  useEffect(() => {
    sceneRef.current?.update();
  }, [cut, axis, exaggeration, azimuth, elevation]);

  // The profile: the same samples along the cut, as a plotted line.
  useEffect(() => {
    const canvas = profileRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context || !field) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    const width = rect.width;
    const height = rect.height;
    context.clearRect(0, 0, width, height);
    const count = axis === "x" ? field.rows : field.columns;
    const line = Math.round(cut * ((axis === "x" ? field.columns : field.rows) - 1));
    const raw: number[] = [];
    const ink: number[] = [];
    for (let index = 0; index < count; index += 1) {
      const sampleIndex = axis === "x" ? index * field.columns + line : line * field.columns + index;
      raw.push(field.raw[sampleIndex]);
      ink.push(field.ink[sampleIndex]);
    }
    const values = raw.filter((value) => !Number.isNaN(value));
    const low = Math.floor(Math.min(...values) - 2);
    const high = Math.ceil(Math.max(...values) + 2);
    const left = 34;
    const right = width - 8;
    const top = 8;
    const bottom = height - 22;
    context.strokeStyle = "rgba(118, 232, 255, .18)";
    context.fillStyle = "rgba(190, 236, 248, .56)";
    context.font = "10px ui-monospace, Menlo, monospace";
    context.lineWidth = 1;
    for (let tick = 0; tick <= 4; tick += 1) {
      const value = low + (high - low) * tick / 4;
      const y = bottom - (bottom - top) * tick / 4;
      context.beginPath();
      context.moveTo(left, y);
      context.lineTo(right, y);
      context.stroke();
      context.fillText(value.toFixed(0), 4, y + 3);
    }
    const xAt = (index: number) => left + (right - left) * index / Math.max(1, count - 1);
    // Ink sits as a band along the foot: where the cut crosses writing.
    ink.forEach((alpha, index) => {
      if (alpha <= 0.02) return;
      context.fillStyle = `rgba(240, 180, 104, ${Math.min(0.9, alpha)})`;
      context.fillRect(xAt(index) - 0.6, bottom + 4, 1.4, 6);
    });
    context.strokeStyle = "#76e8ff";
    context.lineWidth = 1.2;
    context.beginPath();
    let drawing = false;
    raw.forEach((value, index) => {
      if (Number.isNaN(value)) {
        drawing = false;
        return;
      }
      const x = xAt(index);
      const y = bottom - (bottom - top) * (value - low) / Math.max(1, high - low);
      if (!drawing) context.moveTo(x, y);
      else context.lineTo(x, y);
      drawing = true;
    });
    context.stroke();
    context.fillStyle = "rgba(190, 236, 248, .56)";
    context.fillText(`${copy.ink}`, left, height - 4);
  }, [axis, copy.ink, cut, field]);

  const stats = (() => {
    if (!field) return null;
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    let sum = 0;
    let count = 0;
    field.raw.forEach((value) => {
      if (Number.isNaN(value)) return;
      min = Math.min(min, value);
      max = Math.max(max, value);
      sum += value;
      count += 1;
    });
    return count > 0 ? { min, max, mean: sum / count } : null;
  })();

  return (
    <section className="verso-section" aria-label={copy.eyebrow} lang={locale}>
      <div className="vs-view">
        <canvas ref={viewRef} aria-label={`${copy.eyebrow}. ${copy.help}`} />
        <p className="vs-help">{failed ? copy.unavailable : field ? copy.help : copy.loading}</p>
      </div>
      <div className="vs-side">
        <header>
          <p className="vs-eyebrow">{copy.eyebrow}</p>
          <h3>{copy.title}</h3>
          <p className="vs-note">{copy.note.replace("{grid}", field ? `${field.columns} × ${field.rows}` : "—")}</p>
        </header>
        <div className="vs-axis" role="group" aria-label={copy.axis}>
          {(["x", "y"] as const).map((option) => (
            <button key={option} type="button" aria-pressed={axis === option} onClick={() => setAxis(option)}>
              {option === "x" ? copy.across : copy.along}
            </button>
          ))}
        </div>
        <div className="vs-controls">
          <label>
            <span>{copy.cut}</span>
            <input type="range" min={0} max={1} step={0.002} value={cut} onChange={(event) => setCut(Number(event.currentTarget.value))} />
            <output>{Math.round(cut * 100)}%</output>
          </label>
          <label>
            <span>{copy.exaggeration}</span>
            <input type="range" min={1} max={60} step={1} value={exaggeration} onChange={(event) => setExaggeration(Number(event.currentTarget.value))} />
            <output>×{exaggeration}</output>
          </label>
          <label>
            <span>{copy.azimuth}</span>
            <input type="range" min={0} max={360} step={1} value={azimuth} onChange={(event) => setAzimuth(Number(event.currentTarget.value))} />
            <output>{azimuth}°</output>
          </label>
          <label>
            <span>{copy.elevation}</span>
            <input type="range" min={5} max={90} step={1} value={elevation} onChange={(event) => setElevation(Number(event.currentTarget.value))} />
            <output>{elevation}°</output>
          </label>
        </div>
        <figure className="vs-profile">
          <figcaption>{copy.profile} · {copy.height}</figcaption>
          <canvas ref={profileRef} aria-hidden="true" />
        </figure>
        {stats && (
          <dl className="vs-stats" aria-label={copy.stats}>
            <div><dt>{copy.min}</dt><dd>{stats.min.toFixed(1)}</dd></div>
            <div><dt>{copy.max}</dt><dd>{stats.max.toFixed(1)}</dd></div>
            <div><dt>{copy.mean}</dt><dd>{stats.mean.toFixed(1)}</dd></div>
            <div><dt>uInkDepth</dt><dd>{PARCHMENT_DEFAULTS.inkDepth}</dd></div>
          </dl>
        )}
      </div>
      <style>{STYLES}</style>
    </section>
  );
}

const STYLES = `
  .verso-section {
    --vs-line: rgba(118, 232, 255, .16);
    --vs-text: #d8f8ff;
    --vs-muted: rgba(190, 236, 248, .56);
    --vs-accent: #f0b468;
    --vs-mono: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
    position: absolute;
    inset: 0;
    display: grid;
    grid-template-columns: minmax(0, 1.6fr) minmax(260px, 1fr);
    gap: clamp(14px, 2vw, 28px);
    padding: clamp(14px, 1.8vw, 24px);
    overflow: hidden;
    border: 1px solid var(--vs-line);
    background: rgba(2, 9, 13, .9);
    color: var(--vs-text);
    font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Noto Sans JP", sans-serif;
    backdrop-filter: blur(6px);
  }
  .vs-view { position: relative; min-height: 0; }
  .vs-view canvas {
    display: block;
    width: 100%;
    height: 100%;
    border: 1px solid var(--vs-line);
    border-radius: 6px;
    background:
      radial-gradient(circle at 50% 40%, rgba(18, 70, 88, .28), transparent 62%),
      #03090d;
    cursor: grab;
    touch-action: none;
  }
  .vs-view canvas:active { cursor: grabbing; }
  .vs-help {
    position: absolute;
    left: 12px;
    bottom: 10px;
    margin: 0;
    color: var(--vs-muted);
    font: .66rem var(--vs-mono);
    pointer-events: none;
  }
  .vs-side {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-height: 0;
    overflow-y: auto;
    scrollbar-width: thin;
  }
  .vs-eyebrow { margin: 0 0 4px; color: var(--vs-muted); font-size: .72rem; letter-spacing: .08em; }
  .verso-section h3 { margin: 0 0 6px; font: 600 1rem var(--vs-mono); letter-spacing: .04em; }
  .vs-note { margin: 0; color: var(--vs-muted); font-size: .78rem; line-height: 1.65; }
  .vs-axis { display: flex; gap: 4px; }
  .vs-axis button {
    padding: 5px 11px;
    border: 1px solid var(--vs-line);
    border-radius: 4px;
    background: rgba(7, 24, 32, .78);
    color: var(--vs-muted);
    font: .7rem var(--vs-mono);
    cursor: pointer;
  }
  .vs-axis button[aria-pressed="true"] { border-color: var(--vs-accent); color: var(--vs-text); }
  .vs-controls { display: grid; gap: 8px; }
  .vs-controls label {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 2px 10px;
    align-items: center;
    font-size: .74rem;
  }
  .vs-controls label span { grid-column: 1 / -1; }
  .vs-controls input { width: 100%; accent-color: var(--vs-accent); }
  .vs-controls output { min-width: 4.5ch; font: .72rem var(--vs-mono); text-align: right; }
  .vs-profile { margin: 0; }
  .vs-profile figcaption { margin-bottom: 4px; color: var(--vs-muted); font: .66rem var(--vs-mono); }
  .vs-profile canvas {
    display: block;
    width: 100%;
    height: 132px;
    border: 1px solid var(--vs-line);
    border-radius: 6px;
    background: rgba(7, 24, 32, .6);
  }
  .vs-stats {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 6px;
    margin: 0;
  }
  .vs-stats div {
    padding: 6px 8px;
    border: 1px solid var(--vs-line);
    border-radius: 5px;
    background: rgba(7, 24, 32, .78);
  }
  .vs-stats dt { color: var(--vs-muted); font-size: .6rem; }
  .vs-stats dd { margin: 2px 0 0; font: .74rem var(--vs-mono); }
  @media (max-width: 899px) {
    .verso-section {
      display: flex;
      flex-direction: column;
      overflow-y: auto;
    }
    .verso-section > * { flex: none; }
    .vs-view { height: 46vh; }
    .vs-side { overflow: visible; }
  }
`;
