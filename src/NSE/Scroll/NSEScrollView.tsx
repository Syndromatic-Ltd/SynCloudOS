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

import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { useNSERubberBandScroll } from "./index";
import { NSEScroller, type NSEScrollerHandle } from "./NSEScroller";
import { NSEScrollViewController, type ScrollerPolicy } from "./scrollTypes";
import { NSEEdgeInsetsZero, type NSEEdgeInsets } from "../Layout/NSEEdgeInsets";
import { ViewSafeAreaContext, nseEqualInsets, useNSEViewSafeArea } from "../Layout/useNSESafeArea";
import { nseUnowned } from "../Controllers/ownership";
import { NSEClipView } from "./NSEClipView";
import type { NSEClipViewHandle, NSEScrollRect } from "./scrollTypes";

/** The NSScrollView object reached through a committed React ref. */
export interface NSEScrollViewHandle {
  readonly contentView: NSEClipViewHandle;
  readonly documentVisibleRect: NSEScrollRect;
  scrollRectToVisible(rect: NSEScrollRect, behavior?: ScrollBehavior): void;
}

export interface ScrollViewGeometrySnapshot {
  readonly viewport: { readonly width: number; readonly height: number };
  readonly content: { readonly width: number; readonly height: number };
  readonly position: { readonly left: number; readonly top: number };
  readonly insets: NSEEdgeInsets;
}

export interface NSEScrollViewProps extends HTMLAttributes<HTMLDivElement> {
  children?: ReactNode;
  rubberBand?: boolean;
  /** Allow rubber-band overscroll even when content fits within the viewport. Default false. */
  alwaysBounce?: boolean;
  rubberBandCoeff?: number;
  axis?: "y" | "x" | "both";
  horizontalScrollerPolicy?: ScrollerPolicy;
  verticalScrollerPolicy?: ScrollerPolicy;
  automaticallyAdjustsContentInsets?: boolean;
  contentInsets?: NSEEdgeInsets;
  scrollerInsets?: NSEEdgeInsets;
  onScrollSnapshot?(): void;
  onGeometryChange?(snapshot: ScrollViewGeometrySnapshot): void;
  controllerRef?(controller: NSEScrollViewController | null): void;
}

/** Canonical scroll surface with distinct passive observation and rubber-band ownership. */
export const NSEScrollView = forwardRef<NSEScrollViewHandle, NSEScrollViewProps>(function NSEScrollView({
  children,
  rubberBand = true,
  alwaysBounce = false,
  rubberBandCoeff = 0.55,
  axis = "y",
  horizontalScrollerPolicy = "automatic",
  verticalScrollerPolicy = "automatic",
  automaticallyAdjustsContentInsets = true,
  contentInsets = NSEEdgeInsetsZero,
  scrollerInsets = NSEEdgeInsetsZero,
  onScrollSnapshot,
  onGeometryChange,
  controllerRef,
  className = "",
  style,
  onKeyDown,
  tabIndex,
  ...props
}: NSEScrollViewProps, ref) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const horizontalScrollerRef = useRef<NSEScrollerHandle>(null);
  const verticalScrollerRef = useRef<NSEScrollerHandle>(null);
  const safeArea = useNSEViewSafeArea(scrollRef, undefined, undefined, () => publishGeometry(), contentRef);
  const controller = useRef<NSEScrollViewController | null>(null);
  const callbacks = useRef({ onScrollSnapshot, onGeometryChange });
  const lastGeometryRef = useRef<ScrollViewGeometrySnapshot>({ viewport: { width: 0, height: 0 }, content: { width: 0, height: 0 }, position: { left: 0, top: 0 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } });
  callbacks.current = { onScrollSnapshot, onGeometryChange };
  const insets = automaticallyAdjustsContentInsets ? safeArea.value.safeAreaInsets : contentInsets;
  const trackInsets = {
    top: insets.top + scrollerInsets.top, left: insets.left + scrollerInsets.left,
    bottom: insets.bottom + scrollerInsets.bottom, right: insets.right + scrollerInsets.right,
  };
  const insetsRef = useRef(insets);
  insetsRef.current = insets;
  const publishGeometry = () => {
    const host = scrollRef.current;
    if (!host) return;
    const prev = lastGeometryRef.current;
    const currentInsets = insetsRef.current;
    if (
      prev.viewport.width === host.clientWidth
      && prev.viewport.height === host.clientHeight
      && prev.content.width === host.scrollWidth
      && prev.content.height === host.scrollHeight
      && prev.position.left === host.scrollLeft
      && prev.position.top === host.scrollTop
      && nseEqualInsets(prev.insets, currentInsets)
    ) {
      return;
    }
    const next: ScrollViewGeometrySnapshot = {
      viewport: { width: host.clientWidth, height: host.clientHeight },
      content: { width: host.scrollWidth, height: host.scrollHeight },
      position: { left: host.scrollLeft, top: host.scrollTop },
      insets: currentInsets,
    };
    lastGeometryRef.current = next;
    // Drive scroller tracks imperatively: 0 React re-renders per scroll frame!
    horizontalScrollerRef.current?.update(next.position.left, Math.max(0, next.content.width - next.viewport.width));
    verticalScrollerRef.current?.update(next.position.top, Math.max(0, next.content.height - next.viewport.height));
    callbacks.current.onGeometryChange?.(next);
  };
  useNSERubberBandScroll(scrollRef, contentRef, { enabled: rubberBand, alwaysBounce, coeff: rubberBandCoeff, axis });
  useLayoutEffect(() => {
    const host = scrollRef.current;
    if (!host) return;
    const liveInsets = Object.freeze({
      get top() { return insetsRef.current.top; }, get left() { return insetsRef.current.left; },
      get bottom() { return insetsRef.current.bottom; }, get right() { return insetsRef.current.right; },
    });
    const instance = new NSEScrollViewController(host, liveInsets, { owner: nseUnowned });
    controller.current = instance;
    const disconnect = instance.connect(() => {
      callbacks.current.onScrollSnapshot?.();
      publishGeometry();
    });
    publishGeometry();
    return () => { disconnect(); instance.dispose(); controller.current = null; };
  }, []);
  useLayoutEffect(() => { publishGeometry(); }, [insets.top, insets.left, insets.bottom, insets.right]);
  useImperativeHandle(ref, () => controller.current!, []);
  useLayoutEffect(() => {
    controllerRef?.(controller.current);
    return () => controllerRef?.(null);
  }, [controllerRef]);
  const overflow = (policy: ScrollerPolicy, enabled: boolean): CSSProperties["overflowX"] => !enabled || policy === "hidden" ? "hidden" : policy === "always" ? "scroll" : "auto";
  const hostStyle: CSSProperties = { ...safeArea.properties, ...style, overflowX: overflow(horizontalScrollerPolicy, axis !== "y"), overflowY: overflow(verticalScrollerPolicy, axis !== "x") };
  const contentStyle: CSSProperties = { padding: `${insets.top}px ${insets.right}px ${insets.bottom}px ${insets.left}px` };

  const initialGeometry = lastGeometryRef.current;
  const maximumLeft = Math.max(0, initialGeometry.content.width - initialGeometry.viewport.width);
  const maximumTop = Math.max(0, initialGeometry.content.height - initialGeometry.viewport.height);
  return <ViewSafeAreaContext.Provider value={safeArea.value}><div className="nse-scroll-view-frame" data-nse-control="scroll-view" data-nse-part="background">
  <NSEClipView mode="scroll" {...props} ref={scrollRef} className={["nse-scroll-view", className].filter(Boolean).join(" ")} data-axis={axis} data-horizontal-scroller-policy={horizontalScrollerPolicy} data-vertical-scroller-policy={verticalScrollerPolicy} style={hostStyle} tabIndex={tabIndex ?? 0} onKeyDown={(event) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    const host = event.currentTarget;
    const maximumLeft = Math.max(0, host.scrollWidth - host.clientWidth);
    const maximumTop = Math.max(0, host.scrollHeight - host.clientHeight);
    if (event.key === "Home") { event.preventDefault(); host.scrollTo({ left: 0, top: 0, behavior: "auto" }); }
    else if (event.key === "End") { event.preventDefault(); host.scrollTo({ left: axis === "y" ? host.scrollLeft : maximumLeft, top: axis === "x" ? host.scrollTop : maximumTop, behavior: "auto" }); }
    else if (event.key === "PageDown" || event.key === "PageUp") {
      event.preventDefault(); const direction = event.key === "PageDown" ? 1 : -1;
      const horizontal = axis === "x" || (axis === "both" && event.shiftKey);
      host.scrollTo(horizontal ? { left: Math.max(0, Math.min(maximumLeft, host.scrollLeft + direction * host.clientWidth)), top: host.scrollTop, behavior: "auto" } : { left: host.scrollLeft, top: Math.max(0, Math.min(maximumTop, host.scrollTop + direction * host.clientHeight)), behavior: "auto" });
    }
  }}>
    <div ref={contentRef} data-nse-part="content" className="nse-scroll-view-content" style={contentStyle}>{children}</div>
  </NSEClipView>
  {axis !== "y" ? <NSEScroller ref={horizontalScrollerRef} orientation="horizontal" style={trackInsets.left || trackInsets.right ? { marginLeft: trackInsets.left, marginRight: trackInsets.right, width: `calc(100% - ${trackInsets.left + trackInsets.right}px)` } : undefined} policy={horizontalScrollerPolicy} value={initialGeometry.position.left} maximum={maximumLeft} onValueChange={(left) => scrollRef.current?.scrollTo({ left, top: scrollRef.current.scrollTop, behavior: "auto" })} /> : null}
  {axis !== "x" ? <NSEScroller ref={verticalScrollerRef} orientation="vertical" style={trackInsets.top || trackInsets.bottom ? { marginTop: trackInsets.top, marginBottom: trackInsets.bottom, height: `calc(100% - ${trackInsets.top + trackInsets.bottom}px)` } : undefined} policy={verticalScrollerPolicy} value={initialGeometry.position.top} maximum={maximumTop} onValueChange={(top) => scrollRef.current?.scrollTo({ left: scrollRef.current.scrollLeft, top, behavior: "auto" })} /> : null}
  {axis === "both" && horizontalScrollerPolicy !== "hidden" && verticalScrollerPolicy !== "hidden" ? <span aria-hidden="true" data-nse-part="scroller-corner" /> : null}
  </div></ViewSafeAreaContext.Provider>;
});
