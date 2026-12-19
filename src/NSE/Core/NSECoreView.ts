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

import type { AFXLayerHandle, AFXRenderServer } from "../../SynCloudOS/WindowServer";
import { NSEResponder } from "./NSEObject";

export interface NSECoreRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface NSECoreViewOptions {
  readonly tag?: string;
  readonly className?: string;
  readonly role?: string;
  readonly layoutMode?: "flow" | "positioned";
  readonly frame?: Partial<NSECoreRect>;
  readonly text?: string;
}

/**
 * React-free, layer-backed AppKit `NSView` counterpart.
 * Every view owns a monotonic `AFXLayerHandle` on an `AFXRenderServer`,
 * rendering identically through either `AFXDOMRenderer` or `AFXWebGPURenderer`.
 */
export class NSECoreView extends NSEResponder {
  readonly #options: NSECoreViewOptions;
  #server: AFXRenderServer | null = null;
  #layerHandle: AFXLayerHandle | null = null;
  #superview: NSECoreView | null = null;
  readonly #subviews: NSECoreView[] = [];
  #frame: NSECoreRect;
  #opacity = 1;
  #hidden = false;
  #backgroundColour = "";
  #cornerRadius = 0;
  #cornerCurve: "circular" | "continuous" = "circular";
  #clipsToBounds = false;
  #text: string | null;
  #transform: string | readonly [number, number, number] = "";

  constructor(options: NSECoreViewOptions = {}) {
    super();
    this.#options = options;
    this.#frame = {
      x: options.frame?.x ?? 0,
      y: options.frame?.y ?? 0,
      width: options.frame?.width ?? 0,
      height: options.frame?.height ?? 0,
    };
    this.#text = options.text ?? null;
  }

  get superview(): NSECoreView | null {
    return this.#superview;
  }

  get subviews(): readonly NSECoreView[] {
    return this.#subviews;
  }

  get layerHandle(): AFXLayerHandle | null {
    return this.#layerHandle;
  }

  get frame(): NSECoreRect {
    return this.#frame;
  }

  /** Attach this view subtree to an `AFXRenderServer`, creating layer handles in one transaction. */
  mount(server: AFXRenderServer, parentHandle: AFXLayerHandle | null = null): AFXLayerHandle {
    if (this.#server === server && this.#layerHandle !== null) {
      return this.#layerHandle;
    }
    if (this.#server && this.#server !== server) {
      this.unmount();
    }
    this.#server = server;
    server.beginTransaction();
    try {
      const handle = server.allocateLayer();
      this.#layerHandle = handle;
      server.enqueue({
        kind: "create-layer",
        handle,
        tag: this.#options.tag,
        className: this.#options.className,
        role: this.#options.role,
        layoutMode: this.#options.layoutMode ?? "positioned",
      });
      server.enqueue({ kind: "reparent-layer", handle, parent: parentHandle });
      if (this.#frame.width > 0 || this.#frame.height > 0 || this.#frame.x !== 0 || this.#frame.y !== 0) {
        server.enqueue({
          kind: "update-geometry",
          handle,
          x: this.#frame.x,
          y: this.#frame.y,
          width: this.#frame.width > 0 ? this.#frame.width : undefined,
          height: this.#frame.height > 0 ? this.#frame.height : undefined,
        });
      }
      if (this.#opacity !== 1 || this.#hidden || this.#backgroundColour || this.#cornerRadius > 0 || this.#clipsToBounds) {
        server.enqueue({
          kind: "update-appearance",
          handle,
          opacity: this.#opacity,
          hidden: this.#hidden,
          backgroundColour: this.#backgroundColour || undefined,
          cornerRadius: this.#cornerRadius,
          cornerCurve: this.#cornerCurve,
          clipsToBounds: this.#clipsToBounds,
        });
      }
      if (this.#transform) {
        server.enqueue({ kind: "update-transform", handle, transform: this.#transform });
      }
      if (this.#text !== null) {
        server.enqueue({ kind: "update-text", handle, text: this.#text });
      }
      for (let i = 0; i < this.#subviews.length; i += 1) {
        this.#subviews[i]!.mount(server, handle);
      }
      return handle;
    } finally {
      server.commitTransaction();
    }
  }

  unmount(): void {
    const server = this.#server;
    const handle = this.#layerHandle;
    if (!server || handle === null) return;
    server.beginTransaction();
    try {
      for (let i = this.#subviews.length - 1; i >= 0; i -= 1) {
        this.#subviews[i]!.unmount();
      }
      server.enqueue({ kind: "destroy-layer", handle });
      server.releaseLayer(handle);
      this.#layerHandle = null;
      this.#server = null;
    } finally {
      server.commitTransaction();
    }
  }

  addSubview(child: NSECoreView, index?: number): void {
    if (child === this) throw new RangeError("A view cannot be added as its own subview.");
    if (child.#superview) child.removeFromSuperview();
    child.#superview = this;
    // Preserve an explicit view-controller nextResponder (AppKit chain: subview -> view -> viewController -> superview/window).
    if (!child.nextResponder) child.nextResponder = this;
    if (index !== undefined && index >= 0 && index < this.#subviews.length) {
      this.#subviews.splice(index, 0, child);
    } else {
      this.#subviews.push(child);
    }
    if (this.#server && this.#layerHandle !== null) {
      child.mount(this.#server, this.#layerHandle);
    }
  }

  removeFromSuperview(): void {
    const parent = this.#superview;
    if (!parent) return;
    const idx = parent.#subviews.indexOf(this);
    if (idx >= 0) parent.#subviews.splice(idx, 1);
    this.#superview = null;
    if (this.nextResponder === parent) this.nextResponder = null;
    this.unmount();
  }

  setFrame(frame: Partial<NSECoreRect>): void {
    this.#frame = {
      x: frame.x ?? this.#frame.x,
      y: frame.y ?? this.#frame.y,
      width: frame.width ?? this.#frame.width,
      height: frame.height ?? this.#frame.height,
    };
    if (this.#server && this.#layerHandle !== null) {
      this.#server.enqueue({
        kind: "update-geometry",
        handle: this.#layerHandle,
        x: this.#frame.x,
        y: this.#frame.y,
        width: this.#frame.width,
        height: this.#frame.height,
      });
    }
  }

  setTransform(transform: string | readonly [number, number, number], animating = false): void {
    this.#transform = transform;
    if (this.#server && this.#layerHandle !== null) {
      this.#server.enqueue({ kind: "update-transform", handle: this.#layerHandle, transform, animating });
    }
  }

  setOpacity(opacity: number): void {
    this.#opacity = opacity;
    if (this.#server && this.#layerHandle !== null) {
      this.#server.enqueue({ kind: "update-appearance", handle: this.#layerHandle, opacity });
    }
  }

  setHidden(hidden: boolean): void {
    this.#hidden = hidden;
    if (this.#server && this.#layerHandle !== null) {
      this.#server.enqueue({ kind: "update-appearance", handle: this.#layerHandle, hidden });
    }
  }

  setBackgroundColour(colour: string): void {
    this.#backgroundColour = colour;
    if (this.#server && this.#layerHandle !== null) {
      this.#server.enqueue({ kind: "update-appearance", handle: this.#layerHandle, backgroundColour: colour });
    }
  }

  setCornerRadius(radius: number, curve: "circular" | "continuous" = this.#cornerCurve): void {
    this.#cornerRadius = radius;
    this.#cornerCurve = curve;
    if (this.#server && this.#layerHandle !== null) {
      this.#server.enqueue({ kind: "update-appearance", handle: this.#layerHandle, cornerRadius: radius, cornerCurve: curve });
    }
  }

  setClipsToBounds(clipsToBounds: boolean): void {
    this.#clipsToBounds = clipsToBounds;
    if (this.#server && this.#layerHandle !== null) {
      this.#server.enqueue({ kind: "update-appearance", handle: this.#layerHandle, clipsToBounds });
    }
  }

  setText(text: string): void {
    this.#text = text;
    if (this.#server && this.#layerHandle !== null) {
      this.#server.enqueue({ kind: "update-text", handle: this.#layerHandle, text });
    }
  }

  /** Underlying DOM element when mounted on the DOM WindowServer backend (null on WebGPU). */
  get hostDOMElement(): HTMLElement | null {
    return this.#server?.dom && this.#layerHandle !== null
      ? this.#server.dom.getElement(this.#layerHandle)
      : null;
  }

  override dispose(): void {
    this.removeFromSuperview();
    this.unmount();
    for (let i = this.#subviews.length - 1; i >= 0; i -= 1) {
      this.#subviews[i]!.dispose();
    }
    this.#subviews.length = 0;
    super.dispose();
  }
}

/** React-free AppKit `NSControl` counterpart with target-action dispatch. */
export class NSECoreControl extends NSECoreView {
  enabled = true;
  actionSelector: string | null = null;
  target: NSEResponder | null = null;
  #unbindClick: (() => void) | null = null;

  override get acceptsFirstResponder(): boolean {
    return this.enabled;
  }

  sendAction(payload?: unknown): boolean {
    if (!this.enabled || !this.actionSelector) return false;
    const recipient = this.target ?? this;
    return recipient.tryToPerform(this.actionSelector, this, payload);
  }

  override mount(server: AFXRenderServer, parentHandle: AFXLayerHandle | null = null): AFXLayerHandle {
    const handle = super.mount(server, parentHandle);
    this.#unbindClick?.();
    this.#unbindClick = server.input
      ? server.input.on(handle, "click", () => { this.sendAction(); })
      : null;
    return handle;
  }

  override unmount(): void {
    this.#unbindClick?.();
    this.#unbindClick = null;
    super.unmount();
  }
}
