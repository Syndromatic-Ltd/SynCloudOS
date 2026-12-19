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

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type PropsWithChildren,
} from "react";
import { freezeNSETheme, type NSETheme } from "../Theme/NSETheme";
import { installNSEHookMirror } from "../Theme/contract/hookMirrorDOM";
import type { NSEAppearance } from "./NSEAppearance";
import { atmoTheme } from "./atmoTheme";
import { projectNSEAppearance } from "./appearanceProjection";
import type {
  EffectiveAppearance,
  NSEAppearanceServicePort,
  NSEChromeAppearance,
  NSEColourScheme,
  NSEContrast,
  NSEResolvedAppearance,
  NSEResolvedColourScheme,
  NSETransparency,
} from "./nseAppearanceTypes";
import "../Structure/layers.css";
import "../Structure/defaults.css";
import "./atmo-theme.css";
import "./nse-appearance.css";


const defaultResolvedAppearance: NSEResolvedAppearance = Object.freeze({
  theme: atmoTheme,
  chrome: "standard",
  requestedColourScheme: "auto",
  resolvedColourScheme: "light",
  contrast: "normal",
  transparency: "normal",
});

const NSEAppearanceContext = createContext<EffectiveAppearance>(defaultResolvedAppearance);
const emptySubscribe = () => () => undefined;

/** First-paint Atmo tabbar vectors preloaded immediately at high priority so
 *  initially visible selected and resting tabs never flash blank on boot. */
export const ATMO_FIRST_PAINT_VECTOR_TOKENS: readonly string[] = Object.freeze([
  ...(["first", "middle", "last", "only"] as const).flatMap((segment) =>
    (["sel", "up"] as const).flatMap((state) =>
      (["start", "body", "end"] as const).map((piece) => `--nse-atmo-svg-nse-tab-atmo-${segment}-${state}-${piece}`))),
]);

/** Interactive Atmo state vectors warmed lazily off-DOM on idle
 *  so first-press never flashes without mounting SVG Documents into the DOM. */
export const ATMO_INTERACTIVE_VECTOR_TOKENS: readonly string[] = Object.freeze([
  "--nse-atmo-svg-mb-only-down", "--nse-atmo-svg-mb-only-sel", "--nse-atmo-svg-mb-only-seldown",
  "--nse-atmo-svg-gt-first-down", "--nse-atmo-svg-gt-first-sel", "--nse-atmo-svg-gt-first-seldown",
  "--nse-atmo-svg-gt-middle-down", "--nse-atmo-svg-gt-middle-sel", "--nse-atmo-svg-gt-middle-seldown",
  "--nse-atmo-svg-gt-last-down", "--nse-atmo-svg-gt-last-sel", "--nse-atmo-svg-gt-last-seldown",
  "--nse-atmo-svg-gt-only-down", "--nse-atmo-svg-gt-only-sel", "--nse-atmo-svg-gt-only-seldown",
  "--nse-atmo-svg-si-only-focus",
  ...(["first", "middle", "last", "only"] as const).flatMap((segment) =>
    (["down", "sel", "seldown"] as const).flatMap((state) =>
      (["start", "body", "end"] as const).map((piece) => `--nse-atmo-svg-nse-tab-atmo-${segment}-${state}-${piece}`))),
]);

const warmedVectorUrls = new Set<string>();
const preloadedVectorUrls = new Set<string>();

function extractCssUrl(raw: string): string | null {
  const match = raw.match(/url\(\s*["']?([^"')]+)["']?\s*\)/u);
  return match?.[1] ?? null;
}

function isWebKitEngine(view: Window): boolean {
  const ua = view.navigator?.userAgent ?? "";
  return /AppleWebKit/u.test(ua) && !/Chrome|Chromium|CriOS|Edg/u.test(ua);
}

function ensureImagePreloadLink(doc: Document, url: string): void {
  if (!doc.head || preloadedVectorUrls.has(url)) return;
  preloadedVectorUrls.add(url);
  const link = doc.createElement("link");
  link.rel = "preload";
  link.as = "image";
  link.href = url;
  if ("fetchPriority" in link) (link as HTMLLinkElement & { fetchPriority: string }).fetchPriority = "high";
  doc.head.appendChild(link);
}

function scheduleAtmoVectorWarm(element: HTMLElement): () => void {
  const doc = element.ownerDocument;
  const view = doc.defaultView;
  if (!view || typeof view.fetch !== "function") return () => undefined;
  let cancelled = false;
  let handle: number | ReturnType<typeof setTimeout> | null = null;
  let repaintFrame: number | null = null;
  let cursor = 0;
  const webkit = isWebKitEngine(view);

  const nudgeWebKitRepaint = () => {
    if (!webkit || cancelled || !element.isConnected || repaintFrame !== null) return;
    repaintFrame = view.requestAnimationFrame(() => {
      repaintFrame = null;
      if (cancelled || !element.isConnected) return;
      // Force WebKit to re-rasterize cold-loaded external SVG CSS backgrounds
      // whose decode finished during an initial launch scale transform.
      const bezels = element.querySelectorAll<HTMLElement>('[data-nse-control="tab-view"] [data-nse-part="bezel"]');
      if (!bezels.length) return;
      for (const bezel of bezels) bezel.style.display = "none";
      void element.offsetWidth;
      for (const bezel of bezels) bezel.style.display = "";
    });
  };

  // Phase 0: Warm first-paint tabbar SVGs only when a tab view is actually
  // present in this host subtree (never fire 24 eager fetches on screens without
  // a tab bar). Deduplicate URLs via warmedVectorUrls.
  const hasTabView = Boolean(element.querySelector('[data-nse-control="tab-view"]'));
  if (hasTabView) {
    const initialStyle = view.getComputedStyle(element);
    const firstPaintBatch: Promise<unknown>[] = [];
    for (const token of ATMO_FIRST_PAINT_VECTOR_TOKENS) {
      const url = extractCssUrl(initialStyle.getPropertyValue(token));
      if (!url || url.startsWith("data:")) continue;
      ensureImagePreloadLink(doc, url);
      if (warmedVectorUrls.has(url)) continue;
      warmedVectorUrls.add(url);
      firstPaintBatch.push(view.fetch(url, { credentials: "same-origin" }).catch(() => undefined));
    }
    if (webkit && firstPaintBatch.length > 0) {
      void Promise.all(firstPaintBatch).then(nudgeWebKitRepaint);
    }
  }

  // Phase 1: Defer interactive pressed/selected state vectors until the user
  // actually interacts (or well after cold boot settles), so initial page load
  // fires zero speculative SVG fetches.
  const schedule = (fn: () => void) => {
    if (typeof view.requestIdleCallback === "function") {
      handle = view.requestIdleCallback(fn, { timeout: 6000 });
    } else {
      handle = setTimeout(fn, webkit ? 250 : 1000);
    }
  };

  let startedInteractive = false;
  const step = () => {
    handle = null;
    if (cancelled || !element.isConnected) return;
    const style = view.getComputedStyle(element);
    let warmed = 0;
    const batch: Promise<unknown>[] = [];
    while (cursor < ATMO_INTERACTIVE_VECTOR_TOKENS.length && warmed < 6) {
      const token = ATMO_INTERACTIVE_VECTOR_TOKENS[cursor++]!;
      const url = extractCssUrl(style.getPropertyValue(token));
      if (!url || url.startsWith("data:") || warmedVectorUrls.has(url)) continue;
      warmedVectorUrls.add(url);
      // Warm HTTP cache without instantiating Blink SVGImage Documents (~400 DOM nodes each).
      batch.push(view.fetch(url, { credentials: "same-origin" }).catch(() => undefined));
      warmed += 1;
    }
    if (webkit && batch.length > 0) {
      void Promise.all(batch).then(nudgeWebKitRepaint);
    }
    if (cursor < ATMO_INTERACTIVE_VECTOR_TOKENS.length && !cancelled) schedule(step);
  };

  const beginInteractiveWarm = () => {
    if (startedInteractive || cancelled) return;
    startedInteractive = true;
    doc.removeEventListener("pointerdown", beginInteractiveWarm, true);
    doc.removeEventListener("keydown", beginInteractiveWarm, true);
    schedule(step);
  };
  doc.addEventListener("pointerdown", beginInteractiveWarm, { capture: true, passive: true, once: true });
  doc.addEventListener("keydown", beginInteractiveWarm, { capture: true, passive: true, once: true });
  return () => {
    cancelled = true;
    doc.removeEventListener("pointerdown", beginInteractiveWarm, true);
    doc.removeEventListener("keydown", beginInteractiveWarm, true);
    if (repaintFrame !== null) view.cancelAnimationFrame(repaintFrame);
    if (handle === null) return;
    if (typeof view.cancelIdleCallback === "function" && typeof handle === "number") view.cancelIdleCallback(handle);
    else clearTimeout(handle);
  };
}

export interface NSEAppearanceProviderProps extends PropsWithChildren {
  readonly theme: NSETheme;
  readonly chrome?: NSEChromeAppearance;
  readonly colourScheme?: NSEColourScheme;
  readonly resolvedColourScheme?: NSEResolvedColourScheme;
  readonly contrast?: NSEContrast;
  readonly transparency?: NSETransparency;
  readonly appearanceService?: NSEAppearanceServicePort;
  /** Internal host integration: provide context while an existing root owns projection. */
  readonly projectBoundary?: boolean;
}

export function NSEAppearanceProvider({
  theme,
  chrome,
  colourScheme,
  resolvedColourScheme,
  contrast,
  transparency,
  appearanceService,
  projectBoundary = true,
  children,
}: NSEAppearanceProviderProps) {
  const inherited = useContext(NSEAppearanceContext);
  const frozenTheme = useMemo(() => freezeNSETheme(theme), [theme]);
  const subscribe = useCallback(
    (listener: () => void) => appearanceService?.subscribe(listener) ?? emptySubscribe(),
    [appearanceService],
  );
  const requestedSnapshot = useCallback(
    () => appearanceService?.get() ?? inherited.requestedColourScheme,
    [appearanceService, inherited.requestedColourScheme],
  );
  const resolvedSnapshot = useCallback(
    () => appearanceService?.resolved() ?? inherited.resolvedColourScheme,
    [appearanceService, inherited.resolvedColourScheme],
  );
  const serviceRequested = useSyncExternalStore(subscribe, requestedSnapshot, requestedSnapshot);
  const serviceResolved = useSyncExternalStore(subscribe, resolvedSnapshot, resolvedSnapshot);

  const requestedScheme = colourScheme ?? (appearanceService ? serviceRequested : inherited.requestedColourScheme);
  const resolvedScheme = requestedScheme === "auto"
    ? (resolvedColourScheme ?? (appearanceService ? serviceResolved : inherited.resolvedColourScheme))
    : requestedScheme;
  const value = useMemo<EffectiveAppearance>(() => Object.freeze({
    ...(inherited.isSystemSurface && { isSystemSurface: true as const }),
    theme: frozenTheme,
    chrome: chrome ?? inherited.chrome,
    requestedColourScheme: requestedScheme,
    resolvedColourScheme: resolvedScheme,
    contrast: contrast ?? inherited.contrast,
    transparency: transparency ?? inherited.transparency,
  }), [
    frozenTheme,
    chrome,
    contrast,
    inherited.chrome,
    inherited.contrast,
    inherited.transparency,
    inherited.isSystemSurface,
    requestedScheme,
    resolvedScheme,
    transparency,
  ]);
  return <AppearanceBoundary value={value} projectBoundary={projectBoundary}>{children}</AppearanceBoundary>;
}

/** Resolve a view or window appearance against the surrounding system appearance. */
export function ViewAppearanceBoundary({ appearance, children, projectBoundary = true }: PropsWithChildren<{
  readonly appearance: NSEAppearance | null;
  readonly projectBoundary?: boolean;
}>) {
  const inherited = useContext(NSEAppearanceContext);
  const { theme: selected, name, chrome, contrast, transparency } = appearance ?? {};
  const hasAppearance = appearance !== null;
  const value = useMemo<EffectiveAppearance>(() => {
    if (!hasAppearance) return inherited;
    const appTheme = selected && "kind" in selected ? selected : undefined;
    const systemTheme = selected && !("kind" in selected) ? freezeNSETheme(selected) : undefined;
    const scheme = name;
    return Object.freeze({
      ...inherited,
      theme: systemTheme ?? inherited.theme,
      appTheme: inherited.isSystemSurface ? undefined : appTheme ?? inherited.appTheme,
      ambientAppearance: inherited.isSystemSurface ? undefined : inherited.ambientAppearance ?? inherited,
      relocatesAppearance: inherited.isSystemSurface ? undefined : !projectBoundary || inherited.relocatesAppearance ? true : undefined,
      semanticAppearance: systemTheme ? undefined
        : appTheme && !inherited.isSystemSurface ? inherited.semanticAppearance ?? inherited : inherited.semanticAppearance,
      chrome: chrome ?? inherited.chrome,
      requestedColourScheme: scheme ?? inherited.requestedColourScheme,
      resolvedColourScheme: scheme ?? inherited.resolvedColourScheme,
      contrast: contrast ?? inherited.contrast,
      transparency: transparency ?? inherited.transparency,
    });
  }, [hasAppearance, selected, name, chrome, contrast, transparency, inherited, projectBoundary]);
  if (!projectBoundary) return <NSEAppearanceContext.Provider value={value}>{children}</NSEAppearanceContext.Provider>;
  return <AppearanceBoundary value={value} projectBoundary>{children}</AppearanceBoundary>;
}

/** System UI keeps the surrounding system appearance when its children move to a portal. */
export function SystemSurfaceAppearance({ children }: PropsWithChildren) {
  const inherited = useContext(NSEAppearanceContext);
  const value = useMemo<EffectiveAppearance>(() => {
    if (inherited.isSystemSurface) return inherited;
    return Object.freeze({
      ...(inherited.ambientAppearance ?? inherited),
      appTheme: undefined,
      ambientAppearance: undefined,
      relocatesAppearance: undefined,
      semanticAppearance: undefined,
      isSystemSurface: true,
    });
  }, [inherited]);
  return <NSEAppearanceContext.Provider value={value}>{children}</NSEAppearanceContext.Provider>;
}

export function useIsSystemSurfaceAppearance(): boolean {
  return useContext(NSEAppearanceContext).isSystemSurface === true;
}

export function useRelocatedAppearance(): EffectiveAppearance | undefined {
  const appearance = useContext(NSEAppearanceContext);
  return appearance.appTheme || appearance.relocatesAppearance ? appearance : undefined;
}

export function useInPlaceAppearanceProjection() {
  const appearance = useContext(NSEAppearanceContext);
  return useMemo(() => appearance.ambientAppearance ? projectNSEAppearance(appearance) : undefined, [appearance]);
}

/** Restore a presenting view's appearance in a separately mounted surface. */
export function RelocatedAppearance({ appearance, children }: PropsWithChildren<{
  readonly appearance: EffectiveAppearance | undefined;
}>) {
  const inherited = useContext(NSEAppearanceContext);
  return <NSEAppearanceContext.Provider value={appearance ?? inherited}>{children}</NSEAppearanceContext.Provider>;
}

function AppearanceBoundary({ value, projectBoundary, children }: PropsWithChildren<{
  readonly value: EffectiveAppearance;
  readonly projectBoundary: boolean;
}>) {
  const inherited = useContext(NSEAppearanceContext);
  const boundaryRef = useRef<HTMLDivElement>(null);
  const projection = useMemo(() => projectNSEAppearance(value), [value]);
  const isRootBoundary = projectBoundary && inherited === defaultResolvedAppearance;
  // Hooks the JSX runtime did not write (imperative DOM, unbundled apps) still get their mirror classes.
  useLayoutEffect(() => typeof document === "undefined" ? undefined : installNSEHookMirror(document), []);
  useEffect(() => {
    if (!isRootBoundary || !boundaryRef.current) return undefined;
    return scheduleAtmoVectorWarm(boundaryRef.current);
  }, [isRootBoundary, value.theme, value.resolvedColourScheme]);

  return (
    <NSEAppearanceContext.Provider value={value}>
      {projectBoundary
        ? <div ref={boundaryRef} className="nse-appearance-provider" {...projection} data-nse-role="appearance-provider">{children}</div>
        : children}
    </NSEAppearanceContext.Provider>
  );
}

export function useNSEAppearance(): NSEResolvedAppearance {
  return useContext(NSEAppearanceContext);
}

/** @internal The nearest provided appearance, or null outside any appearance provider. */
export function useProvidedNSEAppearance(): EffectiveAppearance | null {
  const appearance = useContext(NSEAppearanceContext);
  return appearance === defaultResolvedAppearance ? null : appearance;
}

export function useNSEAppearanceProjection() {
  const appearance = useContext(NSEAppearanceContext);
  return useMemo(() => projectNSEAppearance(appearance, true), [appearance]);
}
