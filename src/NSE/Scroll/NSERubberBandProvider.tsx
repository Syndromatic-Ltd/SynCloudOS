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

import { useContext, useEffect, type ReactNode } from "react";
import { isNSEHTMLElement } from "../Focus/domRealm";
import { PresentingDocumentContext } from "../Overlays/presentingDocument";
import { NSEVelocityTracker } from "../Gestures/NSEVelocityTracker";
import { rubberBandDistance, rubberBandOffset } from "./index";
import { RUBBER_BAND_REST_PX, startRubberBandRelease, useRubberBandReleaseSettings, type RubberBandRelease } from "./rubberBandRelease";

export interface RubberBandProviderProps {
  children?: ReactNode;
  /** Turn the global effect on/off. Default true. */
  enabled?: boolean;
  /** Stiffness coefficient (~0.55; larger = looser). */
  coeff?: number;
  /** Milliseconds of wheel-idle before the bounce springs back. Default 90. */
  settleDelay?: number;
}

interface BounceState {
  element: HTMLElement;
  raw: number;
  offset: number;
  timer: number;
  release: RubberBandRelease | null;
  tracker: NSEVelocityTracker;
  kids: HTMLElement[];
}

function getNow(view: Window) {
  return typeof view.performance?.now === "function" ? view.performance.now() : Date.now();
}

/**
Gives every scrollable surface under it iOS-style rubber-band overscroll, with no per-component
wiring, for both wheel/trackpad and touch input. Capture-phase, non-passive listeners find the scroll
container under the pointer/finger and, when it is already at a boundary, take over and apply a
hyperbolically damped translate that springs back on release, carrying the release velocity.

Conservative and correct: it translates a scroll surface's in-flow children (never the container), so
the container's background/clip stay put and the revealed gap shows the surface's own background, never
the desktop behind it. This makes overscroll automagic for plain app shells that scroll their own root
with several children — no per-app wrapper or wiring. Pinned children (position absolute/fixed) are
decorative/background layers and stay put; only the scrolling content bounces. It skips containers a
component already manages with `useNSERubberBandScroll` (`data-nse-rubberband="managed"`), opt-outs
(`data-nse-rubberband="off"`), the document root, empty or pathologically large surfaces, and any
surface with a child carrying a transform it didn't apply (an in-flight animation it shouldn't fight).
Per-element state is kept for the element's lifetime so a rested surface re-engages on the next pull.
*/
export function RubberBandProvider({
  children,
  enabled = true,
  coeff = 0.55,
  settleDelay = 90
}: RubberBandProviderProps) {
  const presentingDocument = useContext(PresentingDocumentContext);
  const releaseSettings = useRubberBandReleaseSettings();
  useEffect(() => {
    const doc = presentingDocument ?? (typeof document !== "undefined" ? document : null);
    if (!enabled || !doc) return;
    const view = doc.defaultView ?? window;
    const states = new WeakMap<HTMLElement, BounceState>();
    // A WeakMap isn't iterable, so track live bounce states separately purely so
    // pending timers/frames and inline transforms can be cleaned on unmount.
    const active = new Set<BounceState>();
    // Backstop against translating an unvirtualized mega-list every frame (those should use
    // NSEVirtualList, which is `managed` and skipped here anyway). Generous — apps scroll a handful.
    const MAX_BOUNCE_CHILDREN = 120;

    // The in-flow element children of a scroll surface — the content that should bounce. Pinned
    // (absolute/fixed) children are decorative/background layers and stay put; a child carrying a
    // foreign transform means an animation we shouldn't fight, so the whole surface opts out (null).
    // Logical provider boundaries use display:contents, on which transforms have no visual effect;
    // flatten those wrappers until we reach the real painted children.
    const inFlowChildren = (element: HTMLElement): HTMLElement[] | null => {
      const kids: HTMLElement[] = [];
      const collect = (child: Element): boolean => {
        if (!isNSEHTMLElement(child)) return true;
        const style = view.getComputedStyle(child);
        if (style.position === "absolute" || style.position === "fixed") return true;
        if (style.transform !== "none") return false;
        if (style.display === "contents") {
          for (const nested of child.children) {
            if (!collect(nested)) return false;
          }
          return true;
        }
        kids.push(child);
        return kids.length <= MAX_BOUNCE_CHILDREN;
      };
      for (const child of element.children) {
        if (!collect(child)) return null;
      }
      return kids;
    };

    const findScrollable = (start: EventTarget | null): HTMLElement | null => {
      let element = isNSEHTMLElement(start) ? start : null;
      while (element && element !== doc.body && element !== doc.documentElement) {
        const mark = element.dataset.nseRubberband;
        if (mark === "off" || mark === "managed") return null;
        const style = view.getComputedStyle(element);
        const overflowY = style.overflowY;
        const scrollable = overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay";
        if (scrollable && element.scrollHeight > element.clientHeight + 1) {
          // Engage any scroll surface with at least one (and not a pathological number of) element
          // children. Which children translate — and the guard against fighting an in-flight
          // transform — are resolved lazily in step(), only when a bounce actually begins.
          const count = element.childElementCount;
          if (count < 1 || count > MAX_BOUNCE_CHILDREN) return null;
          return element;
        }
        element = element.parentElement;
      }
      return null;
    };

    const stopBounceLoop = (state: BounceState) => {
      state.release?.cancel();
      state.release = null;
    };

    const paint = (state: BounceState, nextOffset: number) => {
      state.offset = Math.abs(nextOffset) <= RUBBER_BAND_REST_PX ? 0 : nextOffset;
      state.element.style.setProperty("--nse-rubber-band-offset-y", `${state.offset}px`);
      for (const kid of state.kids) {
        kid.style.transition = "none";
        kid.style.transform = state.offset === 0 ? "" : `translateY(${state.offset}px)`;
      }
    };

    const clearBounce = (state: BounceState) => {
      state.raw = 0;
      state.offset = 0;
      stopBounceLoop(state);
      view.clearTimeout(state.timer);
      state.element.style.removeProperty("--nse-rubber-band-offset-y");
      for (const kid of state.kids) {
        kid.style.transition = "";
        kid.style.transform = "";
      }
      active.delete(state);
    };

    const settle = (state: BounceState) => {
      view.clearTimeout(state.timer);
      const velocity = state.tracker.velocity(getNow(view));
      state.tracker.reset();
      state.raw = 0;
      stopBounceLoop(state);
      active.add(state);
      let finished = false;
      let running: RubberBandRelease | null = null;
      running = startRubberBandRelease(
        () => view,
        { x: 0, y: state.offset },
        velocity,
        releaseSettings.current,
        (_x, y) => paint(state, y),
        () => {
          finished = true;
          if (state.release === running) state.release = null;
          clearBounce(state);
        },
      );
      state.release = finished ? null : running;
    };

    // Rubber-band step for one element. `delta` is positive when scrolling toward the bottom.
    // Returns true when engaged. State is kept (never deleted) so re-engagement always works.
    const step = (element: HTMLElement, delta: number): boolean => {
      const size = element.clientHeight;
      const atTop = element.scrollTop <= 0;
      const atBottom = element.scrollTop >= element.scrollHeight - size - 1;
      let state = states.get(element);
      const wasSettling = Boolean(state && state.release !== null);
      if (state && wasSettling) {
        stopBounceLoop(state);
        state.raw = rubberBandDistance(state.offset, size, coeff);
      }
      const prevRaw = state ? state.raw : 0;

      let raw = prevRaw;
      if (raw > 0) raw = Math.max(0, raw - delta);
      else if (raw < 0) raw = Math.min(0, raw - delta);
      else if (delta < 0 && atTop) raw = -delta;
      else if (delta > 0 && atBottom) raw = -delta;
      else return false;

      // Beginning a fresh bounce from rest — (re)capture the in-flow children to translate. Bail if
      // any carries a foreign transform (inFlowChildren → null) so we never fight an in-flight slide.
      if (prevRaw === 0) {
        // Re-engaging while a JS settle is still running: reuse the kids we're
        // already animating. Re-detecting via inFlowChildren() would reject them
        // (they carry our own transform) and drop the input.
        if (!wasSettling || !state) {
          const kids = inFlowChildren(element);
          if (!kids || kids.length === 0) return false;
          if (state) state.kids = kids;
          else {
            state = { element, raw: 0, offset: 0, timer: 0, release: null, tracker: new NSEVelocityTracker(), kids };
            states.set(element, state);
          }
        }
      }
      if (!state) return false;

      state.raw = raw;
      view.clearTimeout(state.timer);
      active.add(state);
      paint(state, rubberBandOffset(raw, size, coeff));
      state.tracker.addSample(getNow(view), 0, state.offset);
      return true;
    };

    const scheduleSettle = (element: HTMLElement) => {
      const state = states.get(element);
      if (!state) return;
      view.clearTimeout(state.timer);
      active.add(state);
      state.timer = view.setTimeout(() => settle(state), settleDelay);
    };

    let lastWheelTarget: EventTarget | null = null;
    let lastWheelScrollable: HTMLElement | null = null;
    let lastWheelAt = 0;

    const handleWheel = (event: WheelEvent) => {
      const now = getNow(view);
      let element: HTMLElement | null;
      // Reuse the resolved scroll container for rapid wheel bursts on the same target (avoids repeated getComputedStyle walks).
      if (event.target === lastWheelTarget && now - lastWheelAt < 250 && (!lastWheelScrollable || lastWheelScrollable.isConnected)) {
        element = lastWheelScrollable;
      } else {
        element = findScrollable(event.target);
        lastWheelTarget = event.target;
        lastWheelScrollable = element;
      }
      lastWheelAt = now;
      if (!element) return;
      if (step(element, event.deltaY)) {
        event.preventDefault();
        scheduleSettle(element);
      }
    };

    // Touch: lazily attach non-passive touchmove ONLY while a finger is actively dragging
    // an eligible scrollable container (zero global non-passive touchmove listener at rest).
    let touched: HTMLElement | null = null;
    let lastTouch = 0;
    let touchMoveAttached = false;
    const opts = { passive: false, capture: true } as AddEventListenerOptions;
    const passiveOpts = { passive: true, capture: true } as AddEventListenerOptions;

    const handleTouchMove = (event: TouchEvent) => {
      if (!touched || event.touches.length !== 1) return;
      const y = event.touches[0]!.clientY;
      const delta = lastTouch - y;
      lastTouch = y;
      if (step(touched, delta)) event.preventDefault();
    };
    const detachTouchMove = () => {
      if (!touchMoveAttached) return;
      touchMoveAttached = false;
      doc.removeEventListener("touchmove", handleTouchMove, { capture: true } as EventListenerOptions);
    };
    const handleTouchStart = (event: TouchEvent) => {
      touched = event.touches.length === 1 ? findScrollable(event.target) : null;
      if (touched) {
        lastTouch = event.touches[0]!.clientY;
        states.get(touched)?.tracker.reset();
        if (!touchMoveAttached) {
          touchMoveAttached = true;
          doc.addEventListener("touchmove", handleTouchMove, opts);
        }
      } else {
        detachTouchMove();
      }
    };
    const endTouch = () => {
      detachTouchMove();
      if (!touched) return;
      const state = states.get(touched);
      if (state) settle(state);
      touched = null;
    };

    doc.addEventListener("wheel", handleWheel, opts);
    doc.addEventListener("touchstart", handleTouchStart, passiveOpts);
    doc.addEventListener("touchend", endTouch, passiveOpts);
    doc.addEventListener("touchcancel", endTouch, passiveOpts);
    return () => {
      doc.removeEventListener("wheel", handleWheel, { capture: true } as EventListenerOptions);
      doc.removeEventListener("touchstart", handleTouchStart, { capture: true } as EventListenerOptions);
      detachTouchMove();
      doc.removeEventListener("touchend", endTouch, { capture: true } as EventListenerOptions);
      doc.removeEventListener("touchcancel", endTouch, { capture: true } as EventListenerOptions);
      for (const state of active) clearBounce(state);
      active.clear();
    };
  }, [enabled, coeff, settleDelay, presentingDocument, releaseSettings]);

  return children as ReactNode;
}
