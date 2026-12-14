/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. AGPL-3.0-or-later. */

import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import type { AFXAnimationHandle, AFXAnimationTiming } from "../../FX/AnimationFX/animationTypes";
import { springParameters, springSettlingDuration } from "../../FX/AnimationFX/AFXTimingFunction";
import { useNSEAnimationEnvironment } from "../Animation/NSEAnimationEnvironment";
import { compileNSEPresentation, type PresentationTrack } from "../Animation/NSEPresentation";
import { useProvidedNSEAppearance } from "../Appearance/NSEAppearanceProvider";
import type { NSEThemeMotion } from "../Theme/contract/motion";
import "./nseNavigationTransition.css";

/** A hierarchy move: push drills in from the trailing edge, pop returns to the page underneath. */
export type NSENavigationTransitionDirection = "push" | "pop";

export interface NSENavigationTransitionSpecOptions {
  readonly reducedMotion: boolean;
  /** Mirrors travel for right-to-left layouts. */
  readonly rtl?: boolean;
  /** The theme's `presentation` (push) or `dismissal` (pop) motion. */
  readonly motion?: NSEThemeMotion;
}

export interface NSENavigationTransitionSpecs {
  readonly duration: number;
  readonly timing: AFXAnimationTiming;
  readonly incoming: Readonly<{ tracks: readonly PresentationTrack[] }>;
  readonly outgoing: Readonly<{ tracks: readonly PresentationTrack[] }>;
}

/** How far the page underneath travels, as a percentage of its width. */
const parallax = 30;
const reducedDuration = 0.12;
/** Critically-damped iOS-style AFXSpring defaults for hierarchy push/pop. */
const defaultNavigationSpring: Readonly<Record<NSENavigationTransitionDirection, Readonly<{ duration: number; bounce: number }>>> = Object.freeze({
  push: Object.freeze({ duration: 0.38, bounce: 0 }),
  pop: Object.freeze({ duration: 0.35, bounce: 0 }),
});

function timingFromMotion(motion: NSEThemeMotion): Readonly<{ duration: number; timing: AFXAnimationTiming }> {
  if ("timingFunction" in motion) {
    const [x1, y1, x2, y2] = motion.timingFunction;
    return { duration: motion.duration, timing: { kind: "cubic-bezier", x1, y1, x2, y2 } };
  }
  const { mass, stiffness, damping } = springParameters(motion.duration, motion.bounce);
  return { duration: springSettlingDuration(mass, stiffness, damping), timing: { kind: "spring", mass, stiffness, damping } };
}

/**
 * The two panes' tracks for a push or pop. Push slides the incoming pane in over the page, which recedes by
 * 30% and dims; pop reverses both in lockstep. Reduced motion is a short crossfade with no travel.
 */
export function nseNavigationTransitionSpecs(direction: NSENavigationTransitionDirection, options: NSENavigationTransitionSpecOptions): NSENavigationTransitionSpecs {
  const themed = options.motion && Number.isFinite(options.motion.duration) && options.motion.duration > 0
    ? timingFromMotion(options.motion)
    : timingFromMotion(defaultNavigationSpring[direction]);
  const duration = themed.duration;
  const timing = themed.timing;
  if (options.reducedMotion) {
    return {
      duration: Math.min(reducedDuration, duration),
      timing: "ease-out",
      incoming: { tracks: [{ keyPath: "opacity", values: [0, 1] }] },
      outgoing: { tracks: [{ keyPath: "opacity", values: [1, 0] }] },
    };
  }
  const sign = options.rtl ? -1 : 1;
  const travel = (from: number, to: number): PresentationTrack => ({ keyPath: "transform", unit: "%", values: [{ x: sign * from || 0 }, { x: sign * to || 0 }] });
  // Dimming is painted by a GPU-composited scrim overlay in CSS instead of
  // animating CSS filter: brightness(), which flickers and breaks backdrop-filter on mobile.
  return direction === "push"
    ? { duration, timing, incoming: { tracks: [travel(100, 0)] }, outgoing: { tracks: [travel(0, -parallax)] } }
    : { duration, timing, incoming: { tracks: [travel(-parallax, 0)] }, outgoing: { tracks: [travel(0, 100)] } };
}

/** One push or pop between two page keys. */
export interface NSENavigationTransition {
  readonly id: number;
  readonly from: string;
  readonly to: string;
  readonly direction: NSENavigationTransitionDirection;
}

let transitionSequence = 0;

/**
 * Tracks the shown page and reports a transition whenever it changes in a hierarchy direction.
 * A new change mid-transition replaces the running one, so the two panes on screen are always its pair.
 */
export function useNSENavigationTransition(
  pageKey: string | null,
  directionFor: (from: string, to: string) => NSENavigationTransitionDirection | null,
): readonly [NSENavigationTransition | null, (id: number) => void] {
  const [state, setState] = useState<{ readonly key: string | null; readonly transition: NSENavigationTransition | null }>(() => ({ key: pageKey, transition: null }));
  let current = state;
  if (state.key !== pageKey) {
    const direction = state.key !== null && pageKey !== null ? directionFor(state.key, pageKey) : null;
    current = { key: pageKey, transition: direction ? { id: ++transitionSequence, from: state.key!, to: pageKey!, direction } : null };
    setState(current);
  }
  const finish = useCallback((id: number) => {
    setState(previous => previous.transition?.id === id ? { key: previous.key, transition: null } : previous);
  }, []);
  return [current.transition, finish] as const;
}

/** Attributes for the element that stacks the two panes while a transition runs. */
export function nseNavigationTransitionAttributes(transition: NSENavigationTransition | null): Readonly<Record<string, string | undefined>> {
  return { "data-nse-navigation-transition": transition?.direction };
}

/** Attributes for one pane: which side of the move it is on, and whether it travels on top. */
export function nseNavigationPaneAttributes(transition: NSENavigationTransition | null, key: string): Readonly<Record<string, string | undefined>> {
  if (!transition || (key !== transition.from && key !== transition.to)) return {};
  const role = key === transition.to ? "incoming" : "outgoing";
  const top = transition.direction === "push" ? role === "incoming" : role === "outgoing";
  return { "data-nse-navigation-pane": role, "data-nse-navigation-layer": top ? "top" : "under" };
}

/**
 * Runs a transition on the two panes `resolve` finds, timed from the theme's presentation (push) or
 * dismissal (pop) motion, and calls `finish` when both settle. Without an animator, or with a pane
 * missing, it finishes at once. Cancelling (unmount, or a newer transition) removes every effect.
 */
export function useNSENavigationTransitionAnimation(
  transition: NSENavigationTransition | null,
  resolve: (key: string) => HTMLElement | null,
  finish: (id: number) => void,
  reducedMotion = false,
): void {
  const environment = useNSEAnimationEnvironment();
  const appearance = useProvidedNSEAppearance();
  const viewId = `nse-navigation-transition:${useId()}`;
  const latest = useRef({ resolve, finish, reducedMotion: reducedMotion || environment.reducedMotion, appearance, animator: environment.animator });
  latest.current = { resolve, finish, reducedMotion: reducedMotion || environment.reducedMotion, appearance, animator: environment.animator };
  useLayoutEffect(() => {
    if (!transition) return undefined;
    const { resolve: find, finish: done, reducedMotion: reduced, appearance: provided, animator } = latest.current;
    const incoming = find(transition.to), outgoing = find(transition.from);
    if (!animator || !incoming || !outgoing) { done(transition.id); return undefined; }
    let lease: ReturnType<typeof animator.animations.acquireOwner>;
    try { lease = animator.animations.acquireOwner({ appId: animator.ownerAppId, viewId }); }
    catch { done(transition.id); return undefined; }
    const rtl = incoming.ownerDocument.defaultView?.getComputedStyle(incoming).direction === "rtl";
    // Prefer spring theme motion when provided; otherwise use the default
    // critically-damped AFXSpring so hierarchy push/pop never falls back to a
    // fast flat ease-out glide.
    const candidateMotion = provided?.theme.motion?.presentation;
    const motion = candidateMotion && "bounce" in candidateMotion ? candidateMotion : undefined;
    const specs = nseNavigationTransitionSpecs(transition.direction, { reducedMotion: reduced, rtl, motion });
    // A target the platform sees as hidden (or a backgrounded page) gets its end state written inline
    // rather than animated; both panes outlive the transition, so put their own inline values back.
    const saved = [incoming, outgoing].map(element => [element, element.style.transform, element.style.filter, element.style.opacity] as const);
    const restore = () => {
      for (const [element, transform, filter, opacity] of saved) {
        element.style.transform = transform;
        element.style.filter = filter;
        element.style.opacity = opacity;
      }
    };
    // A settled platform animation keeps its fill after its handle is cancelled, so the panes' own
    // animations from this transition are cancelled directly when it ends.
    const existing = new Map([incoming, outgoing].map(element => [element, new Set(element.getAnimations?.() ?? [])] as const));
    const cancelHeldFills = () => {
      for (const [element, before] of existing) {
        for (const animation of element.getAnimations?.() ?? []) if (!before.has(animation)) animation.cancel();
      }
    };
    const handles: AFXAnimationHandle[] = [];
    let active = true;
    try {
      handles.push(animator.animations.animate(outgoing, compileNSEPresentation({ duration: specs.duration, timing: specs.timing, tracks: specs.outgoing.tracks }, "outgoing", "exit"), lease, 1));
      handles.push(animator.animations.animate(incoming, compileNSEPresentation({ duration: specs.duration, timing: specs.timing, tracks: specs.incoming.tracks }, "incoming"), lease, 2));
      void Promise.allSettled(handles.map(handle => handle.finished)).then(() => { if (active) done(transition.id); });
    } catch {
      done(transition.id);
    }
    return () => {
      active = false;
      for (const handle of handles) handle.cancel("navigation transition ended");
      lease.release();
      cancelHeldFills();
      restore();
    };
  }, [transition, viewId]);
}
