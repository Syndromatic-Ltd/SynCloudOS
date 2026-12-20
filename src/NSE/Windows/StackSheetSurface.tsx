/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AFXSpringAnimation } from "../../FX/AnimationFX/AFXSpringAnimation";
import { useNSEPresenceExit } from "../Animation/NSEPresentation";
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

const easeOutQuad = (t: number) => 1 - (1 - t) * (1 - t);
const easeInCubic = (t: number) => t * t * t;

export function nsePrefersStackSheet(width: number | null): boolean {
  return width !== null && width > 0 && width < NSE_STACK_SHEET_MAX_WIDTH;
}

function rubberBand(distance: number, limit = 120): number {
  if (distance <= 0) return 0;
  return limit * (1 - 1 / ((distance * 0.55) / limit + 1));
}

function unband(moved: number, limit = 120): number {
  const r = Math.min(0.99, moved / limit);
  return ((1 / (1 - r) - 1) * limit) / 0.55;
}

function restoringVelocity(offset: number, velocity: number): number {
  if (offset < 0) return Math.min(1200, Math.max(0, velocity));
  return Math.max(-1600, Math.min(1600, velocity));
}

function frameClock(): (now: number) => number {
  let last: number | null = null;
  let elapsed = 0;
  return (now) => {
    if (last !== null) elapsed += Math.min(34, Math.max(0, now - last));
    last = now;
    return elapsed;
  };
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
  /** Keep the last painted body DOM visible if the child unmounts its content during a Presence exit (e.g. a disposed NSEViewController). */
  readonly preserveContentOnExit?: boolean;
  readonly children: ReactNode;
}

/**
 * @internal Adaptive phone `"stack"` sheet presentation (#48): rises full-width from the bottom edge
 * over a smoothly scaled and dimmed window surface, with Vitalica's tuned rubbery spring physics,
 * grabber handle, seamless bottom skirt on upward pull, hop-and-drop close animation, spring
 * drag-to-dismiss, tap-backdrop cancel, Escape handling, focus containment, and soft-keyboard avoidance.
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
  preserveContentOnExit = false,
  children,
}: StackSheetSurfaceProps) {
  const inheritedColourScheme = useNSEAppearance().resolvedColourScheme;
  const colourScheme = appearance ?? inheritedColourScheme;
  const layerRef = useRef<HTMLDivElement | null>(null);
  const dimRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const bodySnapshotRef = useRef<HTMLElement | null>(null);
  const backdropRef = useRef<HTMLElement | null>(null);
  const backdropSavedTransform = useRef<string>("");
  const backdropSavedRadius = useRef<string>("");
  const backdropSavedOrigin = useRef<string>("");
  const frameRef = useRef<number | null>(null);
  const yRef = useRef(0);
  const travelRef = useRef(480);
  const dismissingRef = useRef(false);
  const dismissedRef = useRef(false);
  const flingVelocityRef = useRef<number | null>(null);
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

  const headroom = useCallback((): number => {
    const card = cardRef.current;
    if (!card) return 16;
    return Math.max(4, Math.min(16, card.offsetTop - 70));
  }, []);

  const measureTravel = useCallback((): number => {
    const card = cardRef.current;
    const measured = card ? (card.offsetHeight || card.getBoundingClientRect().height || 420) : 420;
    travelRef.current = Math.max(200, measured + TRAVEL_EXTRA);
    return travelRef.current;
  }, []);

  const applyProgress = useCallback((offsetPx: number, presenceOverride?: number) => {
    yRef.current = offsetPx;
    const travel = Math.max(120, travelRef.current);
    const share = presenceOverride ?? (1 - offsetPx / travel);
    const p = Math.max(0, Math.min(1.08, share));
    const card = cardRef.current;
    const dim = dimRef.current;
    const backdrop = backdropRef.current;
    if (card) {
      card.style.transform = reducedMotion ? "none" : `translate3d(0, ${offsetPx.toFixed(2)}px, 0)`;
      if (reducedMotion && presenceOverride !== undefined) {
        card.style.opacity = String(Math.max(0, Math.min(1, presenceOverride)));
      }
    }
    if (dim) {
      dim.style.opacity = (STACK_BACKDROP.dim * Math.min(1, p)).toFixed(3);
    }
    if (backdrop && !reducedMotion) {
      if (p <= 0.001) {
        backdrop.style.transform = backdropSavedTransform.current;
        backdrop.style.borderRadius = backdropSavedRadius.current;
      } else {
        backdrop.style.transform = sunkTransform(p);
        backdrop.style.borderRadius = `${(14 * Math.min(1, p)).toFixed(1)}px`;
      }
    }
  }, [reducedMotion]);

  const runSpring = useCallback((
    targetY: number,
    velocityPxPerSec: number,
    bounce: number,
    perceptualDuration: number,
    onComplete?: () => void,
    until?: (y: number) => boolean,
  ) => {
    cancelFrame();
    const fromY = yRef.current;
    const distance = Math.abs(targetY - fromY);
    if (reducedMotion || distance < 0.5 || typeof requestAnimationFrame !== "function") {
      applyProgress(targetY);
      onComplete?.();
      return;
    }
    const progressVelocity = Math.abs(targetY - fromY) > 0.5
      ? Math.max(-1e4, Math.min(1e4, velocityPxPerSec / (targetY - fromY)))
      : 0;
    const spring = new AFXSpringAnimation({
      targetId: "nse-stack-sheet",
      keyPath: "opacity",
      from: fromY,
      to: targetY,
      perceptualDuration,
      bounce,
      initialVelocity: progressVelocity,
      options: { reducedMotion: "system" },
    });
    const settleAfter = Math.max(0.2, spring.settlingDuration);
    const clock = frameClock();
    const step = (now: number) => {
      const elapsedSec = clock(now) / 1000;
      const sampled = spring.sample(elapsedSec);
      const rawY = typeof sampled === "number" ? sampled : targetY;
      // Above rest, clamp bounce softly to headroom so tall sheets never cover the sunk title bar.
      const nextY = rawY < 0 && !dragRef.current ? -rubberBand(-rawY, headroom()) : rawY;
      if (elapsedSec >= settleAfter || (until && until(nextY))) {
        frameRef.current = null;
        applyProgress(until ? nextY : targetY);
        onComplete?.();
        return;
      }
      applyProgress(nextY);
      frameRef.current = requestAnimationFrame(step);
    };
    frameRef.current = requestAnimationFrame(step);
  }, [applyProgress, cancelFrame, headroom, reducedMotion]);

  const runTween = useCallback((ms: number, update: (t: number) => void, onComplete?: () => void) => {
    cancelFrame();
    if (typeof requestAnimationFrame !== "function") {
      update(1);
      onComplete?.();
      return;
    }
    const clock = frameClock();
    const step = (now: number) => {
      const t = Math.min(1, clock(now) / ms);
      update(t);
      if (t >= 1) {
        frameRef.current = null;
        onComplete?.();
        return;
      }
      frameRef.current = requestAnimationFrame(step);
    };
    frameRef.current = requestAnimationFrame(step);
  }, [cancelFrame]);

  const playDismissAnimation = useCallback((onDone: () => void) => {
    if (dismissedRef.current) {
      onDone();
      return;
    }
    dismissingRef.current = true;
    layerRef.current?.setAttribute("data-dismissing", "");
    cancelFrame();
    dragRef.current = null;
    const travel = measureTravel();
    const finish = () => {
      dismissedRef.current = true;
      onDone();
    };
    if (reducedMotion) {
      runTween(120, (t) => applyProgress(0, 1 - t), finish);
      return;
    }
    const fling = flingVelocityRef.current;
    flingVelocityRef.current = null;
    if (fling !== null) {
      // Released while moving down: carry on downwards with the drag's speed.
      runSpring(travel * 1.15, fling, 0, 0.42, finish, (y) => y >= travel);
      return;
    }
    // Button, backdrop tap, or Escape: Vitalica's tactile hop up, then drop away gathering speed.
    const from = yRef.current;
    const hop = from - Math.min(16, headroom());
    runTween(
      110,
      (t) => applyProgress(from + (hop - from) * easeOutQuad(t)),
      () => {
        runTween(
          250,
          (t) => applyProgress(hop + (travel - hop) * easeInCubic(t)),
          finish,
        );
      },
    );
  }, [applyProgress, cancelFrame, headroom, measureTravel, reducedMotion, runSpring, runTween]);

  // Participate in enclosing <Presence>: even programmatic or Close-button dismissals play the exit!
  const presenceExiting = useNSEPresenceExit((done) => {
    if (!host || !cardRef.current || dismissedRef.current) {
      done();
      return;
    }
    if (preserveContentOnExit && bodyRef.current && bodyRef.current.childElementCount === 0 && bodySnapshotRef.current) {
      const frozen = bodySnapshotRef.current.cloneNode(true) as HTMLElement;
      frozen.setAttribute("inert", "");
      frozen.setAttribute("aria-hidden", "true");
      bodyRef.current.appendChild(frozen);
    }
    playDismissAnimation(done);
  });

  useLayoutEffect(() => {
    if (!preserveContentOnExit || !host) return undefined;
    const body = bodyRef.current;
    if (!body) return undefined;
    const win = body.ownerDocument.defaultView;
    let pendingFrame: number | null = null;
    const captureNow = () => {
      pendingFrame = null;
      if (dismissingRef.current || body.childElementCount === 0) return;
      bodySnapshotRef.current = body.firstElementChild?.cloneNode(true) as HTMLElement | null;
    };
    const scheduleCapture = () => {
      if (dismissingRef.current || body.childElementCount === 0) return;
      if (pendingFrame !== null) return;
      if (win?.requestAnimationFrame) pendingFrame = win.requestAnimationFrame(captureNow);
      else captureNow();
    };
    captureNow();
    const Observer = win?.MutationObserver;
    // Do not observe attributes (hover/focus/spinner ticks); coalesce child/text updates to <= 1 clone per rAF.
    const observer = Observer ? new Observer(scheduleCapture) : null;
    observer?.observe(body, { subtree: true, childList: true, characterData: true });
    return () => {
      observer?.disconnect();
      if (pendingFrame !== null && win?.cancelAnimationFrame) win.cancelAnimationFrame(pendingFrame);
    };
  }, [host, preserveContentOnExit]);

  useLayoutEffect(() => {
    if (!host) return undefined;
    const card = cardRef.current;
    const backdrop = host.backdrop;
    backdropRef.current = backdrop;
    if (backdrop) {
      backdropSavedTransform.current = backdrop.style.transform;
      backdropSavedRadius.current = backdrop.style.borderRadius;
      backdropSavedOrigin.current = backdrop.style.transformOrigin;
      backdrop.style.transformOrigin = "50% 0";
    }
    const travel = measureTravel();
    if (reducedMotion) {
      applyProgress(0, 0);
      runTween(140, (t) => applyProgress(0, t), () => {
        if (card) card.style.removeProperty("opacity");
        applyProgress(0, 1);
      });
    } else {
      applyProgress(travel);
      // Vitalica's tuned bouncy rise: overshoots slightly before settling into place.
      runSpring(0, 0, 0.3, 0.52);
    }
    return () => {
      cancelFrame();
      if (backdrop) {
        backdrop.style.transform = backdropSavedTransform.current;
        backdrop.style.borderRadius = backdropSavedRadius.current;
        backdrop.style.transformOrigin = backdropSavedOrigin.current;
      }
      backdropRef.current = null;
    };
  }, [applyProgress, cancelFrame, host, measureTravel, reducedMotion, runSpring, runTween]);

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

  const dismissWithMotion = useCallback((flingVelocity: number | null = null) => {
    if (dismissingRef.current || presenceExiting) return;
    flingVelocityRef.current = flingVelocity;
    playDismissAnimation(() => {
      onCancel();
    });
  }, [onCancel, playDismissAnimation, presenceExiting]);

  useNSEBackGesture(
    host && !presenceExiting ? `stack-sheet:${scopeId}` : null,
    host && !presenceExiting ? () => dismissWithMotion(null) : null,
    { win: host?.surface.ownerDocument.defaultView ?? null },
  );

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (dismissingRef.current || presenceExiting || (event.pointerType === "mouse" && event.button !== 0)) return;
    cancelFrame();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    measureTravel();
    // Catch mid-overshoot seamlessly by inverting the upward rubber band.
    const offset = yRef.current >= 0 ? yRef.current : -unband(-yRef.current);
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY - offset,
      samples: [{ t: event.timeStamp || performance.now(), y: yRef.current }],
    };
    layerRef.current?.setAttribute("data-dragging", "");
  }, [cancelFrame, measureTravel, presenceExiting]);

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const rawDelta = event.clientY - drag.startY;
    const nextY = rawDelta < 0 ? -rubberBand(-rawDelta) : rawDelta;
    applyProgress(nextY);
    const now = event.timeStamp || performance.now();
    drag.samples.push({ t: now, y: nextY });
    while (drag.samples.length > 2 && now - drag.samples[0]!.t > 90) drag.samples.shift();
  }, [applyProgress]);

  const onPointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    layerRef.current?.removeAttribute("data-dragging");
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    const first = drag.samples[0];
    const now = event.timeStamp || performance.now();
    const dt = first ? Math.max(1, now - first.t) / 1000 : 1;
    const velocity = event.type === "pointercancel" || !first ? 0 : (yRef.current - first.y) / dt;
    const offset = yRef.current;
    const shouldDismiss = event.type !== "pointercancel"
      && offset > 4
      && (velocity >= DISMISS_FLICK_PX_PER_SEC || (offset >= travelRef.current * DISMISS_SHARE && velocity > -250));
    if (shouldDismiss) {
      dismissWithMotion(Math.min(4000, Math.max(velocity, 700)));
    } else {
      runSpring(0, restoringVelocity(offset, velocity), 0.24, 0.46);
    }
  }, [dismissWithMotion, runSpring]);

  if (!host) return null;

  return createPortal(
    <FocusScope options={{ scopeId, kind: "modal", modal: true, trapFocus: true, asChild: true }}>
      <div
        ref={layerRef}
        className={["nse-stack-sheet-layer", layerClassName].filter(Boolean).join(" ")}
        data-nse-control="sheet"
        data-nse-style="stack"
        data-nse-sheet-presentation="stack"
        data-fixed={host.fixed ? "true" : undefined}
        data-dismissing={presenceExiting ? "" : undefined}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            dismissWithMotion(null);
          }
        }}
      >
        <div
          ref={dimRef}
          className="nse-stack-sheet-dim"
          data-nse-part="backdrop"
          aria-hidden="true"
          onClick={() => dismissWithMotion(null)}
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
          <div ref={bodyRef} className="nse-stack-sheet-body" data-nse-part="content">
            {children}
          </div>
        </section>
      </div>
    </FocusScope>,
    host.surface,
  );
}
