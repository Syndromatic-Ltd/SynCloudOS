/*
 * SynCloudOS
 * Copyright © 2026 Syndromatic Ltd. All rights reserved.
 *
 * Designed by Kavish Krishnakumar in Manchester.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but with ABSOLUTELY NO WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <http://www.gnu.org/licenses/>.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { renderNSEViewSnapshot } from "../Graphics/snapshotNSEView";
import { PageCurlRenderer, type PageCurlFrame, type PageCurlMargin } from "./PageCurlRenderer";
import { getPageNotepadMargin, getPageTearMargin, smoothPageProgress } from "./pageGeometry";
import { presentationSettled } from "./presentationSettled";
import { drawnAs, pageBackFrontSurfaceKey, pageSurfaceKey } from "./pageSurfaceKey";
import type { PageCurlCylinder, PageEdge, PageGeometry, PageMotionPreset, PageTearPose } from "./pageTypes";

/** How long the page's content must hold still before it is redrawn for the curl. */
const SNAPSHOT_SETTLE_MS = 60;
/** How long a curl waits for the page to be drawn before it falls back to the 2D fold. */
const SURFACE_WAIT_MS = 450;
const isCompact = () => typeof window !== "undefined" && window.innerWidth < 760;
/** Byte budget for cached 2D page-curl snapshots (56 MiB compact/mobile, 72 MiB desktop). */
function surfaceCacheMaxBytes(): number {
  return (isCompact() ? 56 : 72) * 1024 * 1024;
}
function releaseCanvasIfUnreferenced(cache: Map<string, DrawnPage>, canvas: HTMLCanvasElement): void {
  for (const entry of cache.values()) {
    if (entry.canvas === canvas) return;
  }
  canvas.width = 0;
  canvas.height = 0;
}

/** Drawn pages kept for reuse; a shared cache covers the current spread, its neighbours and the pages printed ahead. */
const SURFACE_CACHE_LIMIT = 28;

const cacheFits = new WeakMap<Map<string, DrawnPage>, string>();
/** Empties the cache when the pages it holds were drawn at another size, or for another kind of underside. */
export function fitSurfaceCache(cache: Map<string, DrawnPage>, page: HTMLElement, underside: string): void {
  const fit = `${page.offsetWidth}x${page.offsetHeight} ${underside}`;
  if (cacheFits.get(cache) === fit) return;
  cacheFits.set(cache, fit);
  cache.clear();
}

const nearSurfaces = new WeakMap<Map<string, DrawnPage>, ReadonlySet<string>>();
/** Names the pages near the open ones, which make way for others only once nothing else can. */
export function keepSurfacesNear(cache: Map<string, DrawnPage>, near: ReadonlySet<string>): void { nearSurfaces.set(cache, near); }

/**
 * Keeps a drawn page as the most recently used, dropping others past the budget: first those
 * far from the open pages, least recently used first. A `spare` page is dropped itself, and
 * false returned, rather than have a near one make way for it.
 */
export function rememberSurface(cache: Map<string, DrawnPage>, key: string, drawn: DrawnPage, spare = false): boolean {
  const previous = cache.get(key);
  cache.delete(key);
  cache.set(key, drawn);
  if (previous && previous.canvas !== drawn.canvas) releaseCanvasIfUnreferenced(cache, previous.canvas);
  const maxBytes = surfaceCacheMaxBytes();
  const over = () => {
    if (cache.size <= 2) return false;
    let bytes = 0;
    for (const canvas of new Set(Array.from(cache.values(), (entry) => entry.canvas))) bytes += canvas.width * canvas.height * 4;
    return cache.size > SURFACE_CACHE_LIMIT || bytes > maxBytes;
  };
  const near = nearSurfaces.get(cache);
  const dropWhile = (droppable: (other: string) => boolean) => {
    for (const [other, entry] of [...cache]) {
      if (!over()) return;
      if (other === key || !droppable(other)) continue;
      cache.delete(other);
      releaseCanvasIfUnreferenced(cache, entry.canvas);
    }
  };
  dropWhile((other) => !near?.has(other));
  if (!spare) dropWhile(() => true);
  if (!spare || !over()) return true;
  cache.delete(key);
  releaseCanvasIfUnreferenced(cache, drawn.canvas);
  return false;
}
/** A page is first drawn at this scale, quickly, so a turn never waits on a full-resolution draw. */
const PREVIEW_SCALE = 1;
/** The scale a page is redrawn at once the browser is idle: the screen's own, up to 3x. */
function fullScale(): number {
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  return Math.max(PREVIEW_SCALE, Math.min(3, dpr));
}
/** The scale a page is printed at ahead of time: near enough the screen's that a turn never shows the change. */
export function pressScale(): number {
  return Math.min(fullScale(), isCompact() ? 1.5 : 2);
}
/** The longest the canvas covers a newly shown page while its images decode. */
const HOLD_LIMIT_MS = 800;

/** The CSS fold's own see-through ghost is not paper; the renderer paints the print through. */
const CURL_GHOST = ".nse-page__curl-ghost";

const NO_MARGIN: PageCurlMargin = Object.freeze({ left: 0, top: 0, right: 0, bottom: 0 });

/** A pose with nothing lifted: the whole page lies flat. */
const FLAT: PageCurlCylinder = Object.freeze({
  bendX: Number.MAX_SAFE_INTEGER, bendY: 0, normalX: 1, normalY: 0, radius: 0, sweep: Math.PI,
});

export interface PageCurlSurfaceOptions {
  /** Curl or tear mode with motion allowed. */
  readonly enabled: boolean;
  readonly geometry: PageGeometry;
  readonly motion: PageMotionPreset;
  readonly frontRef: RefObject<HTMLElement | null>;
  readonly backRef: RefObject<HTMLElement | null>;
  /** The page revealed beneath, drawn ahead of time: a forward turn makes it the front. */
  readonly insideRef: RefObject<HTMLElement | null>;
  readonly underside: PageCurlFrame["underside"];
  readonly subscribeFrame: (listener: (geometry: PageGeometry) => void) => () => void;
  /** Optional shared cache across leaves of a page controller. */
  readonly surfaceCache?: Map<string, DrawnPage>;
  /** Changes synchronously when the page controller swaps the leaf's content. */
  readonly pageKey?: string;
  /** Whether a pageKey swap holds the cached flat WebGL surface over the DOM (default true). */
  readonly holdOnPageSwap?: boolean;
}

/** Which renderer owns a curl: the 3D roll, or the 2D fold as a fallback. */
export type PageCurlRendererKind = "webgl" | "css";

export interface PageCurlSurface {
  readonly canvasRef: (canvas: HTMLCanvasElement | null) => void;
  /**
   * The renderer that owns the page. It is chosen as a curl starts moving and
   * holds until the page rests, so a curl never switches renderer part-way;
   * only a curl that has not yet lifted may still move up to the 3D roll.
   */
  readonly renderer: PageCurlRendererKind;
  /** True while the WebGL canvas is drawing the page. */
  readonly active: boolean;
  /** True once the page's surfaces are drawn and a curl can start in 3D. */
  readonly ready: boolean;
  readonly margin: PageCurlMargin;
  /**
   * Null when a curl can start now; otherwise settles once the page is drawn,
   * so the curl starts in 3D, or after a short wait, when this one falls back
   * to the 2D fold.
   */
  readonly whenReady: () => Promise<void> | null;
  /** True while the page is still being drawn and a curl would have to wait. */
  readonly pending: () => boolean;
  /** True when this motion can't be drawn in 3D: its wait ran out, or the page can't be drawn. */
  readonly fellBack: () => boolean;
  /**
   * The colour of the paper a tear's stub is made of, read from the page
   * midway along its binding; null where none of it is opaque.
   */
  readonly stubColour: (binding: PageEdge) => string | null;
}

type Rgb = readonly [number, number, number];

/** A computed CSS colour as 0–1 RGB; undefined when it is transparent or unreadable. */
function parseColour(colour: string): Rgb | undefined {
  const match = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?/.exec(colour);
  if (!match) return undefined;
  const alpha = match[4] === undefined ? 1 : match[4].endsWith("%") ? parseFloat(match[4]) / 100 : parseFloat(match[4]);
  if (alpha < 0.5) return undefined;
  return [Number(match[1]) / 255, Number(match[2]) / 255, Number(match[3]) / 255];
}

/** Parses the last opaque colour out of a CSS background-image gradient when background-color is transparent. */
function parseGradientPaper(backgroundImage: string): Rgb | undefined {
  if (!backgroundImage || backgroundImage === "none") return undefined;
  const matches = backgroundImage.match(/rgba?\([^)]+\)/g);
  if (!matches?.length) return undefined;
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    const parsed = parseColour(matches[i]!);
    if (parsed) return parsed;
  }
  return undefined;
}

function backgroundColourOf(element: Element): Rgb | undefined {
  const computed = getComputedStyle(element);
  return parseColour(computed.backgroundColor) ?? parseGradientPaper(computed.backgroundImage);
}

/**
 * The colour of the paper at a point on screen: the opaque background of the
 * innermost element of `root` under it, as it paints. Read from the page's
 * own styles, so it never waits on the GPU.
 */
function paperAt(root: HTMLElement, x: number, y: number): Rgb | undefined {
  let found = backgroundColourOf(root);
  let node: Element = root;
  for (let depth = 0; depth < 32; depth += 1) {
    let next: Element | null = null;
    for (const child of Array.from(node.children)) {
      const box = child.getBoundingClientRect();
      if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) next = child;
    }
    if (!next) break;
    found = backgroundColourOf(next) ?? found;
    node = next;
  }
  return found;
}

/** The blank paper of a page: prefers the innermost opaque background inside the
 *  page (e.g. dark or textured paper) over the outer face preset fallback. */
function paperOf(container: HTMLElement): Rgb | undefined {
  const box = container.getBoundingClientRect();
  const findInside = (x: number, y: number): Rgb | undefined => {
    let found: Rgb | undefined;
    let node: Element = container;
    for (let depth = 0; depth < 32; depth += 1) {
      let next: Element | null = null;
      for (const child of Array.from(node.children)) {
        const childBox = child.getBoundingClientRect();
        if (x >= childBox.left && x <= childBox.right && y >= childBox.top && y <= childBox.bottom) next = child;
      }
      if (!next) break;
      found = backgroundColourOf(next) ?? found;
      node = next;
    }
    return found;
  };
  return findInside(box.left + box.width * 0.97, box.top + box.height * 0.97)
    ?? findInside(box.left + box.width * 0.5, box.top + box.height * 0.5)
    ?? backgroundColourOf(container);
}

const rgbString = (rgb: Rgb) => `rgb(${rgb.map((channel) => Math.round(channel * 255)).join(", ")})`;

/** A drawn page, with the colour of the blank paper it was drawn on. */
export interface DrawnPage {
  readonly canvas: HTMLCanvasElement;
  readonly paper: Rgb | undefined;
  /** Device pixels per CSS pixel it was drawn at. */
  readonly scale: number;
  /** When true, PageCurlRenderer samples this canvas horizontally mirrored in the shader. */
  readonly flippedX?: boolean;
}

/** The page's own content, when the container holds exactly one element laid out within it. */
function soleContent(container: HTMLElement): HTMLElement | null {
  let content: HTMLElement | null = null;
  for (const node of Array.from(container.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE && !node.textContent?.trim()) continue;
    if (node.nodeType === Node.COMMENT_NODE) continue;
    if (content || !(node instanceof HTMLElement)) return null;
    content = node;
  }
  return content && content.offsetParent === container ? content : null;
}

/** The longest a page's own transitions are waited out before it is drawn. */
const SETTLE_LIMIT_MS = 120;

/**
 * Resolves once the page's own transitions and animations have run their
 * course, so a page is never drawn caught halfway through a fade.
 */
async function settled(container: HTMLElement): Promise<void> {
  const running = typeof container.getAnimations === "function" ? container.getAnimations({ subtree: true }) : [];
  const finite = running.filter((animation) => Number.isFinite(Number(animation.effect?.getComputedTiming().endTime)));
  if (!finite.length) return;
  await Promise.race([
    Promise.all(finite.map((animation) => animation.finished.catch(() => undefined))),
    new Promise<void>((done) => setTimeout(done, SETTLE_LIMIT_MS)),
  ]);
}

/**
 * Draws a page container for the curl. Where it holds a single content
 * element, that element is drawn on the front face's paper, so the same page
 * drawn from the revealed layer and from the front face comes out alike and
 * one can stand in for the other. Otherwise the container is drawn whole.
 */
// Marks let a trace show page drawing and fallbacks against the frames they cost.
function markCurl(phase: "draw-start" | "draw-end" | "fallback", detail: Record<string, unknown>) {
  if (typeof performance !== "undefined" && typeof performance.mark === "function") performance.mark(`syncloudos:page-curl:${phase}`, { detail });
}

export async function drawPage(...args: Parameters<typeof drawPageNow>): ReturnType<typeof drawPageNow> {
  const scale = args[2]?.scale ?? null;
  markCurl("draw-start", { scale });
  try { return await drawPageNow(...args); }
  finally { markCurl("draw-end", { scale }); }
}

async function drawPageNow(
  container: HTMLElement,
  paper: string,
  { exclude, signal, idle = false, scale = fullScale() }: { exclude?: readonly string[]; signal?: AbortSignal; idle?: boolean; scale?: number } = {}
): Promise<DrawnPage> {
  if (!container.offsetWidth || !container.offsetHeight) {
    throw new Error("NSEPage cannot snapshot an unlaid-out page container.");
  }
  const options = { unclipped: true, idle, scale, exclude: exclude ? [...exclude] : undefined, signal };
  await settled(container);
  const content = soleContent(container);
  if (!content) {
    const whole = await renderNSEViewSnapshot(container, options);
    return { canvas: whole.canvas, paper: paperOf(container) ?? parseColour(getComputedStyle(container).backgroundColor) ?? parseColour(paper), scale };
  }
  if (!content.offsetWidth || !content.offsetHeight) {
    throw new Error("NSEPage cannot snapshot an unlaid-out page content node.");
  }
  const drawn = await renderNSEViewSnapshot(content, options);
  const drawnScale = drawn.canvas.width / Math.max(1, content.offsetWidth);
  const page = document.createElement("canvas");
  page.width = Math.max(1, Math.round(container.offsetWidth * drawnScale));
  page.height = Math.max(1, Math.round(container.offsetHeight * drawnScale));
  const context = page.getContext("2d");
  const blank = paperOf(container) ?? parseColour(paper);
  if (!context) return { canvas: drawn.canvas, paper: blank, scale };
  context.fillStyle = paper;
  context.fillRect(0, 0, page.width, page.height);
  context.drawImage(drawn.canvas, content.offsetLeft * drawnScale, content.offsetTop * drawnScale, content.offsetWidth * drawnScale, content.offsetHeight * drawnScale);
  return { canvas: page, paper: blank, scale };
}

/** What a leaf's reverse is known by: the page on it, where it carries one. */
const backSurfaceKey = (back: HTMLElement) => pageBackFrontSurfaceKey(back) ?? pageSurfaceKey(back);

/**
 * How a book leaf is lit on its way over. Its print-through goes as it nears the facing
 * page. Its shadow and the shade in its bend deepen all the way down, and only as it
 * touches do they give way to the spine's own shading, so it lands as the page it becomes.
 */
export function bookLeafLight(progress: number): Required<Pick<PageCurlFrame, "settle" | "closeness" | "printThrough">> {
  return {
    settle: smoothPageProgress((progress - 0.92) / 0.08),
    closeness: smoothPageProgress((progress - 0.2) / 0.55) * (1 - smoothPageProgress((progress - 0.93) / 0.07)),
    printThrough: 1 - smoothPageProgress((progress - 0.45) / 0.4),
  };
}

function frameFor(
  geometry: PageGeometry,
  motion: PageMotionPreset,
  margin: PageCurlFrame["margin"],
  underside: PageCurlFrame["underside"]
): PageCurlFrame {
  const book = motion.curlPath === "book" && geometry.curlCylinder !== null;
  return {
    ...(book ? bookLeafLight(geometry.progress) : undefined),
    // Before the leaf lifts, and after it lands, the page simply lies flat.
    cylinder: geometry.curlCylinder ?? FLAT,
    size: geometry.size,
    margin,
    perspective: motion.perspective,
    // The 3D roll needs a fuller shadow than the CSS fold's flat gradient.
    shadowStrength: Math.min(1, 0.6 + motion.shadowStrength),
    underside,
    tear: geometry.tear,
  };
}

/**
 * Renders a curling page in 3D. The page's printed side and underside are
 * redrawn into textures whenever its content settles, and the page revealed
 * beneath is drawn ahead of time, so a curl can begin at once; while one is
 * moving, a WebGL roll replaces the page's own layers. A curl that starts
 * before the page is drawn waits briefly for it; only where WebGL is
 * unavailable or the page can't be drawn does the CSS fold stand in.
 */
export function usePageCurlSurface({ enabled, geometry, motion, frontRef, backRef, insideRef, underside, subscribeFrame, surfaceCache, pageKey, holdOnPageSwap = true }: PageCurlSurfaceOptions): PageCurlSurface {
  const rendererRef = useRef<PageCurlRenderer | null>(null);
  const canvasElementRef = useRef<HTMLCanvasElement | null>(null);
  const [ready, setReady] = useState(false);
  const readyRef = useRef(false);
  const [hasSurface, setHasSurface] = useState(false);
  const [holding, setHolding] = useState(false);
  const holdRef = useRef<object | null>(null);
  const unavailableRef = useRef(false);
  const [unavailable, setUnavailable] = useState(false);
  const timedOutRef = useRef(false);
  const rendererLockRef = useRef<PageCurlRendererKind | null>(null);
  const liftedRef = useRef(false);
  const generationRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localCacheRef = useRef(new Map<string, DrawnPage>());
  const cacheRef = useRef<Map<string, DrawnPage>>(surfaceCache ?? localCacheRef.current);
  cacheRef.current = surfaceCache ?? localCacheRef.current;
  const previousPageKeyRef = useRef<string | undefined>(pageKey);
  const prefetchRef = useRef<ReturnType<typeof setTimeout> | number | null>(null);
  const prefetchAbortRef = useRef<AbortController | null>(null);
  const upgradeAbortRef = useRef<AbortController | null>(null);
  const waitRef = useRef<{ promise: Promise<void>; resolve: () => void } | null>(null);
  const phaseRef = useRef(geometry.phase);
  phaseRef.current = geometry.phase;
  const liveFrameGeometryRef = useRef<PageGeometry | null>(null);
  if (geometry.phase === "idle") liveFrameGeometryRef.current = null;
  const staleRef = useRef(false);
  const undersideRef = useRef(underside);
  undersideRef.current = underside;
  // A book leaf reaches over the spine onto its neighbour; a torn sheet flies
  // well clear of its page.
  const margin = useRef(NO_MARGIN);
  const { width: pageWidth, height: pageHeight } = geometry.size;
  const tearing = geometry.mode === "tear";
  const tearMargin = useMemo(
    () => tearing ? getPageTearMargin(geometry.edge, geometry.corner, { width: pageWidth, height: pageHeight }, motion.perspective) : NO_MARGIN,
    [geometry.corner, geometry.edge, motion.perspective, pageHeight, pageWidth, tearing]
  );
  const nextMargin = motion.curlPath === "notepad"
    ? getPageNotepadMargin({ width: pageWidth, height: pageHeight }, typeof window === "undefined" ? 0 : window.innerWidth)
    : geometry.projection === "spread"
      ? underside === "print-through"
        ? {
            left: geometry.edge === "right" ? pageWidth : 24,
            right: geometry.edge === "left" ? pageWidth : 24,
            top: Math.round(pageHeight * 0.08),
            bottom: Math.round(pageHeight * 0.08),
          }
        : { left: pageWidth, right: pageWidth, top: Math.round(pageHeight * 0.12), bottom: Math.round(pageHeight * 0.12) }
      : tearing
        ? tearMargin
        : { left: 24, right: 24, top: Math.round(pageHeight * 0.06), bottom: Math.round(pageHeight * 0.06) };
  if ((["left", "top", "right", "bottom"] as const).some((side) => nextMargin[side] !== margin.current[side])) margin.current = nextMargin;
  const moving = geometry.phase !== "idle";
  // A torn sheet has flown; its stub is left to the page's remnant.
  const torn = geometry.torn && geometry.mode === "tear";
  const curled = !torn && (geometry.curlCylinder !== null || geometry.tear !== null);
  // Drawing ahead stops the moment a curl moves: the main thread is the curl's.
  if (moving && prefetchAbortRef.current) {
    prefetchAbortRef.current.abort();
    prefetchAbortRef.current = null;
  }
  if (moving && upgradeAbortRef.current) {
    upgradeAbortRef.current.abort();
    upgradeAbortRef.current = null;
  }
  if (moving && curled) liftedRef.current = true;
  let renderer: PageCurlRendererKind;
  if (!enabled || unavailable) {
    renderer = "css";
  } else if (moving) {
    // Chosen once per motion. A 2D-locked curl moves up to 3D only if the page
    // is ready before anything has lifted, which no one can see.
    if (rendererLockRef.current === null || (rendererLockRef.current === "css" && ready && !liftedRef.current)) {
      rendererLockRef.current = ready ? "webgl" : "css";
    }
    renderer = rendererLockRef.current;
  } else {
    rendererLockRef.current = null;
    liftedRef.current = false;
    // At rest, a page left curled is drawn by whichever renderer has a surface.
    renderer = hasSurface ? "webgl" : "css";
  }
  const active = renderer === "webgl" && hasSurface && !torn && (moving || curled || holding);

  const markReady = useCallback((value: boolean) => {
    readyRef.current = value;
    setReady(value);
    if (value && waitRef.current) {
      waitRef.current.resolve();
      waitRef.current = null;
    }
  }, []);

  const giveUp = useCallback(() => {
    unavailableRef.current = true;
    markCurl("fallback", { reason: "unavailable" });
    setUnavailable(true);
    waitRef.current?.resolve();
    waitRef.current = null;
  }, []);

  const canvasRef = useCallback((canvas: HTMLCanvasElement | null) => {
    canvasElementRef.current = canvas;
    if (!canvas) {
      rendererRef.current?.dispose();
      rendererRef.current = null;
    }
  }, []);

  const remember = useCallback((key: string, drawn: DrawnPage) => { rememberSurface(cacheRef.current, key, drawn); }, []);

  const recall = useCallback((key: string) => {
    const drawn = cacheRef.current.get(key);
    if (drawn) remember(key, drawn);
    return drawn;
  }, [remember]);

  /**
   * The page on a leaf's reverse, as the renderer wants it: mirrored. A page is drawn once,
   * wherever it shows; the reverse face samples that same drawing flipped.
   */
  const recallBack = useCallback((back: HTMLElement): DrawnPage | undefined => {
    const facing = pageBackFrontSurfaceKey(back);
    if (!facing) return recall(pageSurfaceKey(back));
    const drawn = recall(facing);
    return drawn && { ...drawn, flippedX: !drawn.flippedX };
  }, [recall]);

  /** Keeps a drawn reverse face, unmirrored under its page's own key where it has one. */
  const rememberBack = useCallback((back: HTMLElement, drawn: DrawnPage) => {
    const facing = pageBackFrontSurfaceKey(back);
    if (facing) remember(facing, { ...drawn, flippedX: !drawn.flippedX });
    else remember(pageSurfaceKey(back), drawn);
  }, [remember]);

  /**
   * Hands the renderer the page's current surfaces if they are drawn already.
   * Returns `"full"` when both faces are cached, `"front"` when the front is
   * cached (enough to hold the flat page over freshly-mounted DOM images while
   * the reverse face finishes drawing), or `"none"`.
   */
  const adoptDrawn = useCallback((): "full" | "front" | "none" => {
    const front = frontRef.current, back = backRef.current;
    if (!front || !back) return "none";
    const frontPage = recall(pageSurfaceKey(front));
    if (!frontPage) return "none";
    if (!rendererRef.current && canvasElementRef.current) {
      rendererRef.current = PageCurlRenderer.create(canvasElementRef.current, () => {
        rendererRef.current = null;
        giveUp();
      });
    }
    const renderer = rendererRef.current;
    if (!renderer) return "none";
    const backPage = undersideRef.current === "back" ? recallBack(back) : frontPage;
    const resolvedBack = backPage ?? frontPage;
    renderer.setSurfaces(frontPage.canvas, resolvedBack.canvas, frontPage.paper, {
      flipFrontX: frontPage.flippedX,
      flipBackX: resolvedBack.flippedX,
    });
    setHasSurface(true);
    if (backPage) {
      markReady(true);
      return "full";
    }
    markReady(false);
    return "front";
  }, [backRef, frontRef, giveUp, markReady, recall, recallBack]);

  // On a phone, whose full-scale pages are large, the page behind waits at the press's scale until it opens.
  const behind = geometry.direction === "backward";
  const isBelowFullScale = useCallback((key: string) => (cacheRef.current.get(key)?.scale ?? 0) < fullScale(), []);

  // Draws the page beneath ahead of time, so turning onto it is instant: a quick
  // preview first, then the full-resolution page in idle slices. Never while a
  // curl or any other animation is running: the main thread is theirs.
  const schedulePrefetch = useCallback((paper: string) => {
    if (prefetchRef.current !== null) {
      if (typeof cancelIdleCallback === "function") cancelIdleCallback(prefetchRef.current as number);
      else clearTimeout(prefetchRef.current as ReturnType<typeof setTimeout>);
    }
    const generation = generationRef.current;
    const task = () => {
      prefetchRef.current = null;
      const inside = insideRef.current;
      if (!inside?.isConnected || phaseRef.current !== "idle" || generation !== generationRef.current) return;
      // Pre-decode images in the revealed layer so freshly mounted turns never blink blank.
      for (const img of inside.querySelectorAll("img")) void img.decode().catch(() => undefined);
      const key = pageSurfaceKey(inside);
      const scale = behind && isCompact() ? pressScale() : fullScale();
      const isDrawn = () => (cacheRef.current.get(key)?.scale ?? 0) >= scale;
      if (isDrawn()) return;
      prefetchAbortRef.current?.abort();
      const abort = new AbortController();
      prefetchAbortRef.current = abort;
      void (async () => {
        await presentationSettled(inside.ownerDocument, abort.signal);
        const print = async (options: { idle?: boolean; scale: number }) => {
          const drawn = await drawnAs(key, () => pageSurfaceKey(inside), () => drawPage(inside, paper, { ...options, signal: abort.signal }));
          if (drawn) remember(key, drawn);
          return drawn;
        };
        if (!cacheRef.current.has(key) && !await print({ scale: PREVIEW_SCALE })) return;
        if (!isDrawn()) await print({ idle: true, scale });
      })().catch(() => undefined).finally(() => {
        if (prefetchAbortRef.current === abort) prefetchAbortRef.current = null;
      });
    };
    prefetchRef.current = typeof requestIdleCallback === "function"
      ? requestIdleCallback(task, { timeout: 250 })
      : setTimeout(task, 60);
  }, [behind, insideRef, remember]);

  // Redraws the resting page's preview faces at full resolution once the browser is
  // idle, and hands them to the renderer if the page is still resting on them.
  const scheduleUpgrade = useCallback((paper: string) => {
    const front = frontRef.current, back = backRef.current;
    if (!front || !back || !front.isConnected) return;
    const withBack = undersideRef.current === "back";
    const frontKey = pageSurfaceKey(front), backKey = backSurfaceKey(back);
    if (!isBelowFullScale(frontKey) && (!withBack || !isBelowFullScale(backKey))) return;
    upgradeAbortRef.current?.abort();
    const abort = new AbortController();
    upgradeAbortRef.current = abort;
    const generation = generationRef.current;
    void (async () => {
      await presentationSettled(front.ownerDocument, abort.signal);
      if (isBelowFullScale(frontKey)) {
        const drawn = await drawnAs(frontKey, () => pageSurfaceKey(front), () => drawPage(front, paper, { signal: abort.signal, idle: true }));
        if (!drawn) return;
        remember(frontKey, drawn);
      }
      if (withBack && isBelowFullScale(backKey)) {
        const drawn = await drawnAs(backKey, () => backSurfaceKey(back), () =>
          drawPage(back, paper, { exclude: [CURL_GHOST], signal: abort.signal, idle: true }));
        if (!drawn) return;
        rememberBack(back, drawn);
      }
      if (generation !== generationRef.current || phaseRef.current !== "idle" || !rendererRef.current) return;
      adoptDrawn();
    })().catch(() => undefined).finally(() => {
      if (upgradeAbortRef.current === abort) upgradeAbortRef.current = null;
    });
  }, [adoptDrawn, backRef, frontRef, isBelowFullScale, remember, rememberBack]);

  const draw = useCallback(() => {
    timerRef.current = null;
    const front = frontRef.current, back = backRef.current, canvas = canvasElementRef.current;
    if (!front || !back || !canvas || !front.isConnected) return;
    // Pages are drawn only while they rest, so the drawing shows settled content.
    if (phaseRef.current !== "idle") return;
    const generation = generationRef.current;
    const paper = getComputedStyle(front).backgroundColor;
    const frontKey = pageSurfaceKey(front);
    const withBack = undersideRef.current === "back";
    void (async () => {
      // A launch zoom or a cover swing keeps its frames; the page is drawn after.
      // A turn already waiting on it goes first.
      if (!waitRef.current) await presentationSettled(front.ownerDocument);
      if (generation !== generationRef.current) return;
      if (!rendererRef.current) {
        await PageCurlRenderer.prepare(canvas);
        if (generation !== generationRef.current || canvasElementRef.current !== canvas) return;
        rendererRef.current ??= PageCurlRenderer.create(canvas, () => {
          rendererRef.current = null;
          giveUp();
        });
        if (!rendererRef.current) {
          giveUp();
          return;
        }
      }
      if (phaseRef.current !== "idle") {
        staleRef.current = true;
        return;
      }
      const frontPage = recall(frontKey)
        ?? await drawnAs(frontKey, () => pageSurfaceKey(front), () => drawPage(front, paper, { scale: PREVIEW_SCALE }));
      if (frontPage) remember(frontKey, frontPage);
      let backDrawn = true;
      if (frontPage && withBack && !recallBack(back)) {
        const backPage = await drawnAs(backSurfaceKey(back), () => backSurfaceKey(back), () =>
          drawPage(back, paper, { exclude: [CURL_GHOST], scale: PREVIEW_SCALE }));
        if (backPage) rememberBack(back, backPage);
        backDrawn = backPage !== null;
      }
      if (generation !== generationRef.current || !rendererRef.current) return;
      if (!frontPage || !backDrawn) {
        // The page changed under the drawing: draw what it shows now.
        timerRef.current ??= setTimeout(draw, SNAPSHOT_SETTLE_MS);
        return;
      }
      // A turn that began meanwhile keeps the surface it started with; the
      // page is drawn again once it rests.
      if (phaseRef.current !== "idle") {
        staleRef.current = true;
        return;
      }
      adoptDrawn();
      schedulePrefetch(paper);
      scheduleUpgrade(paper);
    })().catch(() => {
      // An unreadable page (a cross-origin image, say) can't be drawn for the curl.
      if (generation === generationRef.current) giveUp();
    });
  }, [adoptDrawn, backRef, frontRef, giveUp, recall, recallBack, remember, rememberBack, scheduleUpgrade, schedulePrefetch]);

  const latestHoldFrameRef = useRef<PageCurlFrame | null>(null);
  latestHoldFrameRef.current = frameFor(
    { ...geometry, curlCylinder: null, tear: null },
    motion,
    margin.current,
    underside,
  );

  // A page turned onto shows fresh elements whose images have yet to decode;
  // painted at once they would blink empty. The canvas, already holding the
  // page drawn ahead of time, covers it lying flat until they have, so the
  // hand-over from 3D back to the page itself is never seen.
  const holdUntilPainted = useCallback((sync = true) => {
    const front = frontRef.current;
    if (!front) return;
    const token = {};
    holdRef.current = token;
    if (sync) flushSync(() => setHolding(true));
    else setHolding(true);
    const drawFlatHold = () => {
      if (holdRef.current !== token) return;
      const frame = latestHoldFrameRef.current;
      if (frame) rendererRef.current?.draw(frame);
    };
    const release = () => {
      if (holdRef.current !== token) return;
      holdRef.current = null;
      setHolding(false);
    };
    const decoded = Promise.all(Array.from(front.querySelectorAll("img"), (image) => image.decode().catch(() => undefined)));
    void decoded.then(() => new Promise<void>((done) => requestAnimationFrame(() => {
      drawFlatHold();
      requestAnimationFrame(() => {
        drawFlatHold();
        done();
      });
    }))).then(release);
    setTimeout(release, HOLD_LIMIT_MS);
  }, [frontRef]);

  const invalidate = useCallback((shouldHold = false, syncHold = true) => {
    generationRef.current += 1;
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
    // A turn under way keeps the surfaces it started with, so it never falls
    // back to the CSS curl part-way; the page is redrawn once it rests.
    if (phaseRef.current !== "idle") {
      staleRef.current = true;
      return;
    }
    if (unavailableRef.current) {
      unavailableRef.current = false;
      setUnavailable(false);
    }
    // Turned onto a page drawn ahead of time, the curl is ready at once (or
    // holds the flat front over freshly-mounted DOM images while the new back
    // draws); the next page beneath is drawn shortly after either way.
    const adopted = adoptDrawn();
    if (adopted === "none") {
      setHasSurface(false);
      markReady(false);
    } else if (shouldHold) holdUntilPainted(syncHold);
    timerRef.current = setTimeout(draw, SNAPSHOT_SETTLE_MS);
  }, [adoptDrawn, draw, holdUntilPainted, markReady]);

  // Hold the cached flat surface synchronously BEFORE paint when the page
  // controller commits a new spread, instead of racing an async MutationObserver
  // after bridge.layFlat() has already dropped `active` to false.
  useLayoutEffect(() => {
    const previous = previousPageKeyRef.current;
    previousPageKeyRef.current = pageKey;
    if (!enabled || pageKey === undefined || previous === undefined || previous === pageKey) return;
    if (typeof WebGL2RenderingContext === "undefined") return;
    invalidate(holdOnPageSwap, false);
  }, [enabled, holdOnPageSwap, invalidate, pageKey]);

  // Any change to what the page shows makes the textures stale.
  // Background mutations on an already-resting page (e.g. PrintReplica sync or
  // chrome state attributes) silently refresh textures without popping the
  // WebGL hold canvas back over the live DOM.
  useEffect(() => {
    if (!enabled || typeof WebGL2RenderingContext === "undefined" || typeof MutationObserver === "undefined") return;
    const front = frontRef.current, back = backRef.current;
    if (!front || !back) return;
    // Only the pages' contents matter: the face and flap roots' own clipping
    // styles change with every pose, and the pages are drawn unclipped.
    const observer = new MutationObserver((records) => {
      if (records.some((record) => record.type !== "attributes" || (record.target !== front && record.target !== back))) invalidate(false);
    });
    const onLoad = () => invalidate();
    for (const element of [front, back]) {
      observer.observe(element, { subtree: true, childList: true, characterData: true, attributes: true });
      element.addEventListener("load", onLoad, true);
    }
    // Switching light/dark mode or theme on an ancestor invalidates every
    // cached page texture so curled faces never mix dark and light captures.
    const onAppearanceChange = () => {
      cacheRef.current.clear();
      invalidate(false);
    };
    const appearanceObserver = new MutationObserver(onAppearanceChange);
    const appearanceTargets = new Set<Element>();
    const modeHost = front.closest("[data-mode]");
    const schemeHost = front.closest("[data-nse-colour-scheme-resolved]");
    if (modeHost) appearanceTargets.add(modeHost);
    if (schemeHost) appearanceTargets.add(schemeHost);
    if (front.ownerDocument.documentElement) appearanceTargets.add(front.ownerDocument.documentElement);
    for (const target of appearanceTargets) {
      appearanceObserver.observe(target, {
        attributes: true,
        attributeFilter: ["data-mode", "data-nse-colour-scheme-resolved", "data-nse-theme", "data-theme"],
      });
    }
    const media = front.ownerDocument.defaultView?.matchMedia?.("(prefers-color-scheme: dark)") ?? null;
    media?.addEventListener?.("change", onAppearanceChange);
    invalidate();
    return () => {
      observer.disconnect();
      appearanceObserver.disconnect();
      media?.removeEventListener?.("change", onAppearanceChange);
      for (const element of [front, back]) element.removeEventListener("load", onLoad, true);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = null;
      generationRef.current += 1;
    };
  }, [backRef, enabled, frontRef, invalidate]);

  // A resize or a different underside makes every drawing stale. A leaf that has only
  // just appeared changes neither: the drawings its neighbour made are still good.
  const { width, height } = geometry.size;
  useEffect(() => {
    if (!enabled || typeof WebGL2RenderingContext === "undefined") return;
    if (frontRef.current) fitSurfaceCache(cacheRef.current, frontRef.current, underside);
    invalidate();
  }, [enabled, frontRef, height, invalidate, underside, width]);
  useEffect(() => {
    if (!enabled || moving || typeof WebGL2RenderingContext === "undefined") return;
    // A wait that ran out applied to that motion only.
    timedOutRef.current = false;
    if (staleRef.current) {
      // The page changed during the turn that has just ended.
      staleRef.current = false;
      invalidate();
      return;
    }
    if (!ready && timerRef.current === null) timerRef.current = setTimeout(draw, SNAPSHOT_SETTLE_MS);
    // A turn aborts the full-resolution redraw; resume it once the page rests again.
    else if (ready && frontRef.current) scheduleUpgrade(getComputedStyle(frontRef.current).backgroundColor);
  }, [draw, enabled, frontRef, invalidate, moving, ready, scheduleUpgrade]);

  const whenReady = useCallback((): Promise<void> | null => {
    if (!enabled || readyRef.current || unavailableRef.current || timedOutRef.current || typeof WebGL2RenderingContext === "undefined") return null;
    if (!waitRef.current) {
      let resolve!: () => void;
      const promise = new Promise<void>((done) => { resolve = done; });
      const wait = { promise, resolve };
      waitRef.current = wait;
      setTimeout(() => {
        if (waitRef.current !== wait) return;
        // Not drawn in time: this curl goes ahead in 2D.
        waitRef.current = null;
        markCurl("fallback", { reason: "timeout", waitedMs: SURFACE_WAIT_MS });
        timedOutRef.current = true;
        resolve();
      }, SURFACE_WAIT_MS);
    }
    return waitRef.current.promise;
  }, [enabled]);

  const stubColour = useCallback((binding: PageEdge): string | null => {
    const front = frontRef.current;
    if (!front) return null;
    const box = front.getBoundingClientRect();
    // A few px in from the binding, midway along it: the paper the stub is made of.
    const inset = 4 * (box.width / Math.max(1, front.offsetWidth));
    const point = binding === "top" ? { x: box.left + box.width / 2, y: box.top + inset }
      : binding === "bottom" ? { x: box.left + box.width / 2, y: box.bottom - inset }
        : binding === "left" ? { x: box.left + inset, y: box.top + box.height / 2 }
          : { x: box.right - inset, y: box.top + box.height / 2 };
    const colour = paperAt(front, point.x, point.y);
    return colour ? rgbString(colour) : null;
  }, [frontRef]);

  /**
   * The page couldn't be drawn in time for this motion, or can't be drawn at all. Where
   * the browser has no WebGL 2, there is no 3D curl to wait for and the fold remains.
   */
  const fellBack = useCallback(
    () => enabled && typeof WebGL2RenderingContext !== "undefined" && (unavailableRef.current || timedOutRef.current),
    [enabled]
  );

  const pending = useCallback(
    () => enabled && !readyRef.current && !unavailableRef.current && !timedOutRef.current && typeof WebGL2RenderingContext !== "undefined",
    [enabled]
  );

  // React-rendered poses (turn starts, settles) draw before the browser paints them.
  // While holding a newly committed page flat, always draw FLAT even before the
  // parent page controller's layout effect resets progress from 1 -> 0.
  // While moving, draw the latest fast-path frame if one exists so an incidental
  // parent re-render (e.g. chrome hiding mid-turn) never flashes stale progress=0.
  useLayoutEffect(() => {
    if (!active) return;
    const drawGeometry = holding && !moving
      ? { ...geometry, curlCylinder: null, tear: null }
      : moving && liveFrameGeometryRef.current
        ? liveFrameGeometryRef.current
        : geometry;
    rendererRef.current?.draw(frameFor(drawGeometry, motion, margin.current, underside));
  }, [active, geometry, holding, motion, moving, underside]);

  // Drag and turn frames bypass React; note when the page lifts, whichever
  // renderer draws it, so the renderer is never swapped under a lifted page.
  useEffect(() => {
    if (!enabled) return;
    return subscribeFrame((frameGeometry) => {
      liveFrameGeometryRef.current = frameGeometry.phase === "idle" ? null : frameGeometry;
      if (frameGeometry.phase !== "idle" && (frameGeometry.curlCylinder || frameGeometry.tear)) liftedRef.current = true;
    });
  }, [enabled, subscribeFrame]);

  // Draw each fast frame as it is applied.
  useEffect(() => {
    if (!active) return;
    return subscribeFrame((frameGeometry) => {
      rendererRef.current?.draw(frameFor(frameGeometry, motion, margin.current, underside));
    });
  }, [active, motion, subscribeFrame, underside]);

  useEffect(() => () => {
    if (prefetchRef.current !== null) {
      if (typeof cancelIdleCallback === "function") cancelIdleCallback(prefetchRef.current as number);
      else clearTimeout(prefetchRef.current as ReturnType<typeof setTimeout>);
      prefetchRef.current = null;
    }
    prefetchAbortRef.current?.abort();
    upgradeAbortRef.current?.abort();
    rendererRef.current?.dispose();
    rendererRef.current = null;
    waitRef.current?.resolve();
    waitRef.current = null;
  }, []);

  return { canvasRef, renderer, active, ready, margin: margin.current, whenReady, pending, fellBack, stubColour };
}
