/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. AGPL-3.0-or-later. */

import { useRef } from "react";
import { AFXSpringValue } from "../../FX/AnimationFX/AFXSpringValue";
import { getSystemReducedMotion, useNSEAnimationEnvironment } from "../Animation/NSEAnimationEnvironment";
import { useProvidedNSEAppearance } from "../Appearance/NSEAppearanceProvider";
import type { NSEThemeMotion } from "../Theme/contract/motion";

export interface RubberBandSpring {
  readonly perceptualDuration: number;
  readonly bounce: number;
}

export interface RubberBandReleaseSettings {
  readonly spring: RubberBandSpring;
  readonly reducedMotion: boolean;
}

/** The release spring used outside any appearance provider. */
export const rubberBandFallbackSpring: RubberBandSpring = Object.freeze({ perceptualDuration: 0.4, bounce: 0 });

/** Below this many pixels the band counts as closed. */
export const RUBBER_BAND_REST_PX = 0.25;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Tunes the release spring from a theme's `scrollBoundary` motion; a curve-timed role keeps its duration with no bounce. */
export function rubberBandSpringFromMotion(motion: NSEThemeMotion | undefined): RubberBandSpring {
  if (!motion || !Number.isFinite(motion.duration)) return rubberBandFallbackSpring;
  const bounce = "bounce" in motion && Number.isFinite(motion.bounce) ? clamp(motion.bounce, -0.99, 0.99) : 0;
  return Object.freeze({ perceptualDuration: clamp(motion.duration, 0.07, 10), bounce });
}

/** Latest release settings for imperative listeners, read at release time so effects need not resubscribe. */
export function useRubberBandReleaseSettings(): { readonly current: RubberBandReleaseSettings } {
  const appearance = useProvidedNSEAppearance();
  const { reducedMotion } = useNSEAnimationEnvironment();
  const settings = useRef<RubberBandReleaseSettings>({ spring: rubberBandFallbackSpring, reducedMotion: false });
  settings.current = {
    spring: appearance ? rubberBandSpringFromMotion(appearance.theme.motion?.scrollBoundary) : rubberBandFallbackSpring,
    reducedMotion,
  };
  return settings;
}

export interface RubberBandRelease {
  cancel(): void;
}

/**
 * Springs a visible rubber-band offset back to zero, carrying the release velocity (px/s) into the spring.
 * Under reduced motion it paints zero at once. Calls `paint` every frame and `done` once at rest.
 */
export function startRubberBandRelease(
  resolveView: () => Window,
  from: Readonly<{ x: number; y: number }>,
  velocity: Readonly<{ x: number; y: number }>,
  settings: RubberBandReleaseSettings,
  paint: (x: number, y: number) => void,
  done: () => void,
): RubberBandRelease {
  const reduced = settings.reducedMotion || getSystemReducedMotion();
  const closed = Math.abs(from.x) <= RUBBER_BAND_REST_PX && Math.abs(from.y) <= RUBBER_BAND_REST_PX;
  if (reduced || closed) {
    paint(0, 0);
    done();
    return { cancel() {} };
  }
  const springs = [from.x, from.y].map((value, index) => {
    const spring = new AFXSpringValue({ ...settings.spring, value, restDelta: RUBBER_BAND_REST_PX, restVelocity: 1 });
    spring.setValue(value, index === 0 ? velocity.x : velocity.y);
    spring.setTarget(0);
    return spring;
  }) as [AFXSpringValue, AFXSpringValue];
  let frame = 0;
  let frameView: Window | null = null;
  let last = now(resolveView());
  const tick = () => {
    const view = resolveView();
    const time = now(view);
    const seconds = Math.max(0, (time - last) / 1000);
    last = time;
    const movingX = springs[0].step(seconds);
    const movingY = springs[1].step(seconds);
    if (!movingX && !movingY) {
      frame = 0;
      frameView = null;
      paint(0, 0);
      done();
      return;
    }
    paint(springs[0].value, springs[1].value);
    frameView = view;
    frame = view.requestAnimationFrame(tick);
  };
  frameView = resolveView();
  frame = frameView.requestAnimationFrame(tick);
  return {
    cancel() {
      if (frame !== 0) (frameView ?? resolveView()).cancelAnimationFrame(frame);
      frame = 0;
      frameView = null;
    },
  };
}

function now(view: Window): number {
  return typeof view.performance?.now === "function" ? view.performance.now() : Date.now();
}
