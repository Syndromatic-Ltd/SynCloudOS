/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AFXSpringAnimation } from "../../FX/AnimationFX/AFXSpringAnimation";
import { useNSEAppearance } from "../Appearance";
import { FocusScope } from "../Focus";
import { useNSEBackGesture } from "../Navigation/backGestureCoordinator";
import "./stack-sheet.css";

/** Below this window width (CSS px), `sheetPresentationStyle: "automatic"` uses the bottom-rising stack card (#48). */
export const NSE_STACK_SHEET_MAX_WIDTH = 600;

const STACK_BACKDROP = { scale: 0.93, drop: 10, dim: 0.45 } as const;
const DISMISS_SHARE = 0.33;
const DISMISS_FLICK_PX_PER_SEC = 900;
const TRAVEL_EXTRA = 40;

export function nsePrefersStackSheet(width: number | null): boolean {
  return width !== null && width > 0 && width < NSE_STACK_SHEET_MAX_WIDTH;
}

function rubberBand(distance: number, limit = 120): number {
  if (distance <= 0) return 0;
  return limit * (1 - 1 / ((distance * 0.55) / limit + 1));
}

function sunkTransform(progress: number): string {
  const drop = STACK_BACKDROP.drop * progress;
  const scale = 1 - (1 - STACK_BACKDROP.scale) * progress;
  return `translate3d(0, ${drop.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
}

export interface StackSheetSurfaceProps {
  readonly scopeId: string;
  readonly title?: string;
  readonly titleId: string;
  readonly labelledBy?: string;
  readonly describedBy?: string;
  readonly appearance?: "dark" | "light";
  readonly layerClassName?: string;
  readonly dialogClassName?: string;
  readonly fullSizeContentView?: boolean;
  readonly reducedMotion: boolean;
  readonly portalContainer: HTMLElement | null;
  readonly onCancel: () => void;
  readonly children: ReactNode;
}

/**
 * @internal Adaptive phone `"stack"` sheet presentation (#48): rises full-width from the bottom edge
 * over a smoothly scaled and dimmed window surface, with a grabber handle, spring drag-to-dismiss,
 * tap-backdrop cancel, Escape handling, focus containment, and soft-keyboard avoidance.
 */
export function StackSheetSurface({
  scopeId,
  title,
  titleId,
  labelledBy,
  describedBy,
  appearance,
  layerClassName,
  dialogClassName,
  fullSizeContentView = false,
  reducedMotion,
  portalContainer,
  onCancel,
  children,
}: StackSheetSurfaceProps) {
  const inheritedColourScheme = useNSEAppearance().resolvedColourScheme;
  const colourScheme = appearance ?? inheritedColourScheme;
  const dimRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLElement | null>(null);
  const backdropRef = useRef<HTMLElement | null>(null);
  const backdropSavedTransform = useRef<string>("");
  const backdropSavedRadius = useRef<string>("");
  const backdropSavedOrigin = useRef<string>("");
  const frameRef = useRef<number | null>(null);
  const yRef = useRef(0);
  const travelRef = useRef(480);
  const dismissingRef = useRef(false);
  const dragRef = useRef<{ pointerId: number; startY: number; samples: Array<{ t: number; y: number }> } | null>(null);
  const [keyboardInset, setKeyboardInset] = useState(0);

  const resolvePortalHost = useCallback((): { surface: HTMLElement; backdrop: HTMLElement | null; fixed: boolean } | null => {
    const anchor = portalContainer;
    if (!anchor) return null;
    const stageSurface = anchor.closest<HTMLElement>(".webspring-app-view-surface");
    const stageBody = anchor.closest<HTMLElement>(".webspring-app-view-body-surface");
    if (stageSurface && stageBody && stageSurface.contains(stageBody)) {
      return { surface: stageSurface, backdrop: stageBody, fixed: false };
    }
    const windowSurface = anchor.closest<HTMLElement>(".nse-window__surface");
    const windowContent = anchor.closest<HTMLElement>(".nse-window__content");
    if (windowSurface) {
      return { surface: windowSurface, backdrop: windowContent, fixed: false };
    }
    return { surface: anchor, backdrop: null, fixed: false };
  }, [portalContainer]);

  const [host, setHost] = useState<{ surface: HTMLElement; backdrop: HTMLElement | null; fixed: boolean } | null>(null);

  useLayoutEffect(() => {
    setHost(resolvePortalHost());
  }, [resolvePortalHost]);

  const cancelFrame = useCallback(() => {
    if (frameRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
  }, []);

  const applyProgress = useCallback((offsetPx: number) => {
    yRef.current = offsetPx;
    const travel = Math.max(120, travelRef.current);
    const openProgress = Math.max(0, Math.min(1, 1 - offsetPx / travel));
    const card = cardRef.current;
    const dim = dimRef.current;
    const backdrop = backdropRef.current;
    if (card) {
      card.style.transform = reducedMotion ? "none" : `translate3d(0, ${offsetPx.toFixed(2)}px, 0)`;
      if (reducedMotion) card.style.opacity = String(openProgress);
    }
    if (dim) {
      dim.style.opacity = (STACK_BACKDROP.dim * openProgress).toFixed(3);
    }
    if (backdrop && !reducedMotion) {
      if (openProgress <= 0.001) {
        backdrop.style.transform = backdropSavedTransform.current;
        backdrop.style.borderRadius = backdropSavedRadius.current;
      } else {
        backdrop.style.transform = sunkTransform(openProgress);
        backdrop.style.borderRadius = `${(14 * openProgress).toFixed(1)}px`;
      }
    }
  }, [reducedMotion]);

  const animateTo = useCallback((targetY: number, velocityPxPerSec: number, onComplete?: () => void) => {
    cancelFrame();
    const fromY = yRef.current;
    const distance = Math.abs(targetY - fromY);
    if (reducedMotion || distance < 0.5 || typeof requestAnimationFrame !== "function") {
      applyProgress(targetY);
      onComplete?.();
      return;
    }
    const direction = targetY >= fromY ? 1 : -1;
    // AFXSpringAnimation.initialVelocity is progress per second towards `to`.
    const progressVelocity = Math.max(-12, Math.min(12, (velocityPxPerSec * direction) / Math.max(40, distance)));
    const spring = new AFXSpringAnimation({
      targetId: "nse-stack-sheet",
      keyPath: "opacity",
      from: fromY,
      to: targetY,
      perceptualDuration: targetY === 0 ? 0.34 : 0.28,
      bounce: targetY === 0 ? 0.12 : 0,
      initialVelocity: progressVelocity,
    });
    const totalMs = Math.max(120, Math.min(900, spring.settlingDuration * 1000));
    const start = performance.now();
    const step = (now: number) => {
      const elapsedSec = Math.min(spring.settlingDuration, Math.max(0, (now - start) / 1000));
      const sampled = spring.sample(elapsedSec);
      const nextY = typeof sampled === "number" ? sampled : targetY;
      applyProgress(nextY);
      if (now - start < totalMs) {
        frameRef.current = requestAnimationFrame(step);
      } else {
        frameRef.current = null;
        applyProgress(targetY);
        onComplete?.();
      }
    };
    frameRef.current = requestAnimationFrame(step);
  }, [applyProgress, cancelFrame, reducedMotion]);

  useLayoutEffect(() => {
    if (!host) return undefined;
    const card = cardRef.current;
    const backdrop = host.backdrop;
    backdropRef.current = backdrop;
    if (backdrop) {
      backdropSavedTransform.current = backdrop.style.transform;
      backdropSavedRadius.current = backdrop.style.borderRadius;
      backdropSavedOrigin.current = backdrop.style.transformOrigin;
      backdrop.style.transformOrigin = "center top";
    }
    const measured = card?.getBoundingClientRect().height || 420;
    travelRef.current = Math.max(200, measured + TRAVEL_EXTRA);
    applyProgress(reducedMotion ? 0 : travelRef.current);
    animateTo(0, 0);
    return () => {
      cancelFrame();
      if (backdrop) {
        backdrop.style.transform = backdropSavedTransform.current;
        backdrop.style.borderRadius = backdropSavedRadius.current;
        backdrop.style.transformOrigin = backdropSavedOrigin.current;
      }
      backdropRef.current = null;
    };
  }, [animateTo, applyProgress, cancelFrame, host, reducedMotion]);

  // Soft-keyboard avoidance via VisualViewport.
  useEffect(() => {
    const win = cardRef.current?.ownerDocument.defaultView;
    const vv = win?.visualViewport;
    if (!win || !vv) return undefined;
    const update = () => {
      const covered = Math.max(0, Math.round(win.innerHeight - vv.height - vv.offsetTop));
      setKeyboardInset(covered);
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, [host]);

  const dismissWithMotion = useCallback((velocityPxPerSec = 0) => {
    if (dismissingRef.current) return;
    dismissingRef.current = true;
    animateTo(travelRef.current, Math.max(0, velocityPxPerSec), () => {
      onCancel();
    });
  }, [animateTo, onCancel]);

  useNSEBackGesture(
    host ? `stack-sheet:${scopeId}` : null,
    host ? () => dismissWithMotion(0) : null,
    { win: host?.surface.ownerDocument.defaultView ?? null },
  );

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (dismissingRef.current || (event.pointerType === "mouse" && event.button !== 0)) return;
    cancelFrame();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const measured = cardRef.current?.getBoundingClientRect().height || 420;
    travelRef.current = Math.max(200, measured + TRAVEL_EXTRA);
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY - yRef.current,
      samples: [{ t: event.timeStamp || performance.now(), y: event.clientY }],
    };
  }, [cancelFrame]);

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const rawDelta = event.clientY - drag.startY;
    const nextY = rawDelta < 0 ? -rubberBand(-rawDelta) : rawDelta;
    applyProgress(nextY);
    const now = event.timeStamp || performance.now();
    drag.samples.push({ t: now, y: event.clientY });
    while (drag.samples.length > 5) drag.samples.shift();
  }, [applyProgress]);

  const onPointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    const first = drag.samples[0];
    const last = drag.samples.at(-1);
    const dt = first && last ? Math.max(1, last.t - first.t) / 1000 : 1;
    const velocity = first && last ? (last.y - first.y) / dt : 0;
    const offset = yRef.current;
    const shouldDismiss = offset > 4 && (velocity >= DISMISS_FLICK_PX_PER_SEC || (offset >= travelRef.current * DISMISS_SHARE && velocity > -250));
    if (shouldDismiss) {
      dismissWithMotion(Math.max(0, velocity));
    } else {
      animateTo(0, offset < 0 ? Math.min(1200, Math.max(0, velocity)) : Math.max(-1600, Math.min(1600, velocity)));
    }
  }, [animateTo, dismissWithMotion]);

  if (!host) return null;

  return createPortal(
    <FocusScope options={{ scopeId, kind: "modal", modal: true, trapFocus: true, asChild: true }}>
      <div
        className={["nse-stack-sheet-layer", layerClassName].filter(Boolean).join(" ")}
        data-nse-control="sheet"
        data-nse-style="stack"
        data-nse-sheet-presentation="stack"
        data-fixed={host.fixed ? "true" : undefined}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            dismissWithMotion(0);
          }
        }}
      >
        <div
          ref={dimRef}
          className="nse-stack-sheet-dim"
          data-nse-part="backdrop"
          aria-hidden="true"
          onClick={() => dismissWithMotion(0)}
        />
        <section
          ref={cardRef}
          className={["nse-stack-sheet-card", "nse-sheet", dialogClassName].filter(Boolean).join(" ")}
          role="dialog"
          aria-modal="true"
          aria-labelledby={labelledBy ?? (title && !fullSizeContentView ? titleId : undefined)}
          aria-describedby={describedBy}
          aria-label={!labelledBy && title && fullSizeContentView ? title : !labelledBy && !title ? "Sheet" : undefined}
          tabIndex={-1}
          data-nse-part="sheet"
          data-nse-colour-scheme-resolved={colourScheme}
          data-mode={colourScheme}
          style={{ "--nse-stack-sheet-keyboard-inset": `${keyboardInset}px` } as CSSProperties}
        >
          <div
            className="nse-stack-sheet-handle"
            data-nse-part="handle"
            aria-hidden="true"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          >
            <span className="nse-stack-sheet-grabber" data-nse-part="indicator" />
          </div>
          {title && !fullSizeContentView ? (
            <div className="nse-stack-sheet-header">
              <h2 id={titleId} className="nse-stack-sheet-title nse-sheet-title">{title}</h2>
            </div>
          ) : null}
          <div className="nse-stack-sheet-body" data-nse-part="content">
            {children}
          </div>
        </section>
      </div>
    </FocusScope>,
    host.surface,
  );
}
