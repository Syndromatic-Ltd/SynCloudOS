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

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  generateSmoothSurfaceClipPath,
  generateSmoothSurfacePath
} from "./smoothSurfacePath";
import {
  getMobileSmoothSurfaceOptions,
  normaliseSmoothSurfaceRequest,
  nseSmoothSurfaceMobileQuery
} from "./smoothSurface";
import type { SmoothSurfaceRequest, SmoothSurfaceResolvedOptions } from "./smoothSurfaceTypes";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

// Bounded LRU cache of generated squircle SVG path + CSS clip-path strings.
const smoothPathCache = new Map<string, { readonly path: string; readonly clipPath: string }>();
function cachedSmoothGeometry(width: number, height: number, options: SmoothSurfaceResolvedOptions, optionsKey: string) {
  const key = `${width}:${height}:${optionsKey}`;
  const hit = smoothPathCache.get(key);
  if (hit) return hit;
  const path = generateSmoothSurfacePath(width, height, options);
  const clipPath = generateSmoothSurfaceClipPath(width, height, options);
  const entry = { path, clipPath };
  if (smoothPathCache.size >= 256) {
    const oldest = smoothPathCache.keys().next().value;
    if (oldest !== undefined) smoothPathCache.delete(oldest);
  }
  smoothPathCache.set(key, entry);
  return entry;
}

// Single shared ResizeObserver per document view instead of one ResizeObserver per SmoothSurface instance.
const sharedResizeObservers = new WeakMap<Window, { observer: ResizeObserver; callbacks: WeakMap<Element, () => void> }>();
function observeSmoothSurfaceResize(element: HTMLElement, callback: () => void): () => void {
  const view = element.ownerDocument.defaultView;
  if (!view || typeof view.ResizeObserver === "undefined") {
    if (typeof window !== "undefined") {
      window.addEventListener("resize", callback);
      return () => window.removeEventListener("resize", callback);
    }
    return () => undefined;
  }
  let entry = sharedResizeObservers.get(view);
  if (!entry) {
    const callbacks = new WeakMap<Element, () => void>();
    const observer = new view.ResizeObserver((entries) => {
      for (let i = 0; i < entries.length; i += 1) {
        callbacks.get(entries[i]!.target)?.();
      }
    });
    entry = { observer, callbacks };
    sharedResizeObservers.set(view, entry);
  }
  entry.callbacks.set(element, callback);
  entry.observer.observe(element);
  return () => {
    entry!.callbacks.delete(element);
    entry!.observer.unobserve(element);
  };
}

export interface SmoothSurfaceGeometry {
  width: number;
  height: number;
  path: string;
  clipPath: string;
  ready: boolean;
}

export function useSmoothSurface<T extends HTMLElement>(
  element: T | null,
  request: SmoothSurfaceRequest
): SmoothSurfaceGeometry {
  const options = normaliseSmoothSurfaceRequest(request);
  const [isMobile, setIsMobile] = useState(false);
  const geometryOptions: SmoothSurfaceResolvedOptions | false = options === false
    ? false
    : isMobile
      ? getMobileSmoothSurfaceOptions(options)
      : options;
  const optionsKey = JSON.stringify({ options: geometryOptions, isMobile });
  const [geometry, setGeometry] = useState<SmoothSurfaceGeometry>({
    width: 0,
    height: 0,
    path: "",
    clipPath: "",
    ready: false
  });
  const optionsRef = useRef<SmoothSurfaceResolvedOptions | false>(geometryOptions);
  optionsRef.current = geometryOptions;
  const ownershipRef = useRef<{
    element: T;
    clipPath: string;
    webkitClipPath: string;
  } | null>(null);

  useIsoLayoutEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const media = window.matchMedia(nseSmoothSurfaceMobileQuery);
    const updateMobileState = () => setIsMobile(media.matches);

    updateMobileState();
    media.addEventListener?.("change", updateMobileState);
    return () => media.removeEventListener?.("change", updateMobileState);
  }, []);

  useIsoLayoutEffect(() => {
    if (!element) return undefined;
    const ownership = {
      element,
      clipPath: element.style.clipPath,
      webkitClipPath: element.style.getPropertyValue("-webkit-clip-path")
    };
    ownershipRef.current = ownership;

    return () => {
      element.style.clipPath = ownership.clipPath;
      element.style.setProperty("-webkit-clip-path", ownership.webkitClipPath);
      element.removeAttribute("data-nse-smooth-surface-state");
      if (ownershipRef.current?.element === element) ownershipRef.current = null;
    };
  }, [element]);

  useIsoLayoutEffect(() => {
    if (!element) {
      setGeometry((current) => current.ready ? { width: 0, height: 0, path: "", clipPath: "", ready: false } : current);
      return undefined;
    }

    if (optionsRef.current === false) {
      const ownership = ownershipRef.current;
      if (ownership?.element === element) {
        element.style.clipPath = ownership.clipPath;
        element.style.setProperty("-webkit-clip-path", ownership.webkitClipPath);
      }
      element.removeAttribute("data-nse-smooth-surface-state");
      setGeometry((current) => current.ready ? { width: 0, height: 0, path: "", clipPath: "", ready: false } : current);
      return undefined;
    }

    let frameId = 0;

    const measure = () => {
      frameId = 0;
      const rect = element.getBoundingClientRect();
      const layoutWidth = element.offsetWidth || element.clientWidth || rect.width;
      const layoutHeight = element.offsetHeight || element.clientHeight || rect.height;
      const width = Math.round(layoutWidth * 100) / 100;
      const height = Math.round(layoutHeight * 100) / 100;
      const currentOptions = optionsRef.current;
      if (width <= 0 || height <= 0 || currentOptions === false) return;

      const { path, clipPath } = cachedSmoothGeometry(width, height, currentOptions, optionsKey);
      if (element.style.clipPath !== clipPath) {
        element.style.clipPath = clipPath;
        element.style.setProperty("-webkit-clip-path", clipPath);
      }
      if (element.getAttribute("data-nse-smooth-surface-state") !== "ready") {
        element.setAttribute("data-nse-smooth-surface-state", "ready");
      }
      setGeometry((current) =>
        current.ready && current.width === width && current.height === height && current.clipPath === clipPath
          ? current
          : { width, height, path, clipPath, ready: true }
      );
    };

    const scheduleMeasure = () => {
      if (frameId !== 0) return;
      frameId = window.requestAnimationFrame(measure);
    };

    element.setAttribute("data-nse-smooth-surface-state", "pending");
    scheduleMeasure();

    const unobserve = observeSmoothSurfaceResize(element, scheduleMeasure);
    return () => {
      if (frameId !== 0) window.cancelAnimationFrame(frameId);
      unobserve();
    };
  }, [element, optionsKey]);

  return useMemo(() => geometry, [geometry]);
}
