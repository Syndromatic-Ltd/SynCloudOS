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

import { useEffect, useRef, type PropsWithChildren } from "react";
import { FocusPortProvider } from "../Focus/NSEFocusPort";
import { OverlayProvider } from "./OverlayProvider";
import type { OverlayRuntimePort } from "./overlayTypes";
import {
  createStandaloneNSEControlRuntime,
  type StandaloneControlRuntime,
} from "./createStandaloneNSEControlRuntime";

export interface StandaloneControlHostProps extends PropsWithChildren {
  readonly document?: Document;
  readonly window?: Window;
  readonly presentation?: OverlayRuntimePort["environment"]["presentation"];
  readonly parentResponderId?: string;
}

function defaultStandalonePresentation(view: Window): OverlayRuntimePort["environment"]["presentation"] {
  const width = typeof view.innerWidth === "number" && view.innerWidth > 0 ? view.innerWidth : 1280;
  const height = typeof view.innerHeight === "number" && view.innerHeight > 0 ? view.innerHeight : 800;
  const bounds = Object.freeze({ x: 0, y: 0, width, height });
  const snapshot = Object.freeze({
    revision: 1,
    geometryState: "current" as const,
    safeAreaAvailability: "available" as const,
    contentBounds: bounds,
    hostViewportBounds: bounds,
    horizontalSizeClass: (width < 768 ? "compact" : width < 1280 ? "regular" : "wide") as "compact" | "regular" | "wide",
    orientation: (height > width ? "portrait" : "landscape") as "portrait" | "landscape",
    workArea: bounds,
    visualViewportBounds: bounds,
    safeAreaInsets: Object.freeze({ blockStart: 0, inlineEnd: 0, blockEnd: 0, inlineStart: 0 }),
    virtualKeyboardInset: 0,
    devicePixelRatio: typeof view.devicePixelRatio === "number" && view.devicePixelRatio > 0 ? view.devicePixelRatio : 1,
    primaryPointer: "fine" as const,
    hover: true,
    touch: false,
    reducedMotion: false,
    reducedTransparency: false,
    forcedColours: false,
  });
  return Object.freeze({
    getSnapshot: () => snapshot,
    subscribe: () => () => undefined,
  });
}

/**
 * Gives standalone controls the same overlay, scheduler and focus
 * authority used by a mounted SynCloudOS runtime. Each host owns one manager
 * and one runtime for its lifetime; sibling hosts never share registrations.
 */
export function StandaloneControlHost({
  document: suppliedDocument,
  window: suppliedWindow,
  presentation: suppliedPresentation,
  parentResponderId,
  children,
}: StandaloneControlHostProps) {
  const runtimeRef = useRef<StandaloneControlRuntime | null>(null);
  if (!runtimeRef.current) {
    const resolvedDocument = suppliedDocument ?? globalThis.document;
    const resolvedWindow = suppliedWindow ?? resolvedDocument?.defaultView ?? globalThis.window;
    if (!resolvedDocument || !resolvedWindow) {
      throw new Error("StandaloneControlHost requires a DOM document and window.");
    }
    runtimeRef.current = createStandaloneNSEControlRuntime({
      document: resolvedDocument,
      window: resolvedWindow,
      presentation: suppliedPresentation ?? defaultStandalonePresentation(resolvedWindow),
      parentResponderId,
    });
  }
  const standalone = runtimeRef.current;
  const lifecycleGenerationRef = useRef(0);

  useEffect(() => {
    const lifecycleGeneration = lifecycleGenerationRef.current + 1;
    lifecycleGenerationRef.current = lifecycleGeneration;
    standalone.start();
    return () => {
      queueMicrotask(() => {
        if (lifecycleGenerationRef.current === lifecycleGeneration) standalone.dispose();
      });
    };
  }, [standalone]);

  return (
    <FocusPortProvider port={standalone.focusPort}>
      <OverlayProvider
        manager={standalone.manager}
        runtimePort={standalone.runtime}
        defaultParentResponderId={standalone.parentResponderId}
      >
        {children}
      </OverlayProvider>
    </FocusPortProvider>
  );
}
