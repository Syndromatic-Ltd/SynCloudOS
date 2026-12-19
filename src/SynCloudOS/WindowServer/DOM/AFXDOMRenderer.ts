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

import type { AFXLayerHandle, AFXRenderCommand, AFXTransaction } from "../AFXLayerHandleAllocator";
import { AFXDOMLayerPool, type AFXDOMLayerPoolStats } from "./AFXDOMLayerPool";
import { applyAFXDOMEffect, type AFXDOMEffectState } from "./AFXDOMFallbackEffects";

interface LayerRecord {
  readonly handle: AFXLayerHandle;
  readonly element: HTMLElement;
  readonly layoutMode: "flow" | "positioned";
  parent: AFXLayerHandle | null;
  // Dirty-bit shadow state: never touch CSSOM when a value has not changed.
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number | undefined;
  transform: string;
  transformOrigin: string;
  willChangeActive: boolean;
  opacity: number;
  hidden: boolean;
  backgroundColour: string;
  borderWidth: number;
  borderColour: string;
  cornerRadius: number;
  cornerCurve: "circular" | "continuous";
  boxShadow: string;
  clipsToBounds: boolean;
  pointerEvents: "auto" | "none" | "";
  text: string | null;
  readonly effect: AFXDOMEffectState;
}

export interface AFXDOMRendererMetrics {
  readonly committedTransactions: number;
  readonly appliedCommands: number;
  readonly styleWrites: number;
  readonly skippedStyleWrites: number;
  readonly liveLayers: number;
  readonly pool: AFXDOMLayerPoolStats;
}

/**
 * High-speed DOM implementation of the WindowServer AFXRenderServer protocol.
 *
 * Architectural guarantees:
 * 1. Zero-copy local command path (no structured clone / postMessage serialization).
 * 2. Dirty-bit shadow state per layer: unchanged CSS properties produce 0 CSSOM writes.
 * 3. Direct `Text.nodeValue` updates on pooled elements (`contain: layout style paint`).
 * 4. Strict 2-phase `measureQueue -> mutateQueue` frame batching (<= 1 Layout per frame).
 * 5. Zero resting `will-change` (promoted only during active motion, cleared on settle).
 */
export class AFXDOMRenderer {
  readonly backendKind = "dom" as const;
  readonly #root: HTMLElement;
  readonly #pool: AFXDOMLayerPool;
  readonly #layers = new Map<AFXLayerHandle, LayerRecord>();
  readonly #elementToHandle = new WeakMap<Element, AFXLayerHandle>();
  readonly #measureQueue: Array<() => void> = [];
  readonly #mutateQueue: Array<() => void> = [];
  #lastTxSeq = 0;
  #committedTransactions = 0;
  #appliedCommands = 0;
  #styleWrites = 0;
  #skippedStyleWrites = 0;
  #disposed = false;

  constructor(root: HTMLElement, pool?: AFXDOMLayerPool) {
    this.#root = root;
    this.#pool = pool ?? new AFXDOMLayerPool(root.ownerDocument);
  }

  get rootElement(): HTMLElement {
    return this.#root;
  }

  getElement(handle: AFXLayerHandle): HTMLElement | null {
    return this.#layers.get(handle)?.element ?? null;
  }

  handleForElement(element: Element | null): AFXLayerHandle | null {
    let cursor = element;
    while (cursor && cursor !== this.#root) {
      const handle = this.#elementToHandle.get(cursor);
      if (handle !== undefined) return handle;
      cursor = cursor.parentElement;
    }
    return null;
  }

  /** Enqueue a read-phase layout measurement (executed strictly before mutations). */
  enqueueMeasure(read: () => void): void {
    this.#measureQueue.push(read);
  }

  /** Enqueue a write-phase DOM mutation (executed strictly after all measures). */
  enqueueMutate(write: () => void): void {
    this.#mutateQueue.push(write);
  }

  /** Flush all queued reads first, then all queued writes (<= 1 Layout per frame). */
  flushFrame(): void {
    if (this.#disposed) return;
    if (this.#measureQueue.length > 0) {
      const reads = this.#measureQueue.splice(0);
      for (let i = 0; i < reads.length; i += 1) reads[i]!();
    }
    if (this.#mutateQueue.length > 0) {
      const writes = this.#mutateQueue.splice(0);
      for (let i = 0; i < writes.length; i += 1) writes[i]!();
    }
  }

  /** Apply an ordered monotonic AFXTransaction synchronously in the mutate phase. */
  submit(transaction: AFXTransaction): void {
    if (this.#disposed) return;
    if (transaction.txSeq <= this.#lastTxSeq) return;
    this.#lastTxSeq = transaction.txSeq;
    this.#committedTransactions += 1;
    const cmds = transaction.commands;
    for (let i = 0; i < cmds.length; i += 1) {
      this.#applyCommand(cmds[i]!);
    }
  }

  #applyCommand(cmd: AFXRenderCommand): void {
    this.#appliedCommands += 1;
    switch (cmd.kind) {
      case "create-layer": {
        if (this.#layers.has(cmd.handle)) return;
        const layoutMode = cmd.layoutMode ?? "positioned";
        const element = this.#pool.acquire(cmd.tag ?? "div", layoutMode);
        if (cmd.className) element.className = cmd.className;
        if (cmd.role) element.setAttribute("role", cmd.role);
        this.#elementToHandle.set(element, cmd.handle);
        this.#layers.set(cmd.handle, {
          handle: cmd.handle,
          element,
          layoutMode,
          parent: null,
          x: 0,
          y: 0,
          width: -1,
          height: -1,
          zIndex: undefined,
          transform: "",
          transformOrigin: "",
          willChangeActive: false,
          opacity: 1,
          hidden: false,
          backgroundColour: "",
          borderWidth: 0,
          borderColour: "",
          cornerRadius: 0,
          cornerCurve: "circular",
          boxShadow: "",
          clipsToBounds: false,
          pointerEvents: "",
          text: null,
          effect: { backdropFilter: "", filter: "", pausedBackdrop: false },
        });
        return;
      }
      case "destroy-layer": {
        const record = this.#layers.get(cmd.handle);
        if (!record) return;
        this.#layers.delete(cmd.handle);
        this.#elementToHandle.delete(record.element);
        this.#pool.release(record.element);
        return;
      }
      case "reparent-layer": {
        const record = this.#layers.get(cmd.handle);
        if (!record) return;
        const targetParent = cmd.parent === null ? this.#root : this.#layers.get(cmd.parent)?.element;
        if (!targetParent) return;
        record.parent = cmd.parent;
        if (cmd.index !== undefined && cmd.index >= 0 && cmd.index < targetParent.children.length) {
          const refNode = targetParent.children[cmd.index] ?? null;
          if (refNode !== record.element) targetParent.insertBefore(record.element, refNode);
        } else if (record.element.parentNode !== targetParent || cmd.index !== undefined) {
          targetParent.appendChild(record.element);
        }
        return;
      }
      case "update-geometry": {
        const record = this.#layers.get(cmd.handle);
        if (!record) return;
        const style = record.element.style;
        let moved = false;
        if (cmd.x !== undefined && cmd.x !== record.x) { record.x = cmd.x; moved = true; }
        if (cmd.y !== undefined && cmd.y !== record.y) { record.y = cmd.y; moved = true; }
        if (moved && record.layoutMode === "positioned" && !record.transform) {
          const t = `translate3d(${record.x}px, ${record.y}px, 0px)`;
          style.transform = t;
          this.#styleWrites += 1;
        }
        if (cmd.width !== undefined) {
          if (cmd.width !== record.width) { record.width = cmd.width; style.width = `${cmd.width}px`; this.#styleWrites += 1; }
          else this.#skippedStyleWrites += 1;
        }
        if (cmd.height !== undefined) {
          if (cmd.height !== record.height) { record.height = cmd.height; style.height = `${cmd.height}px`; this.#styleWrites += 1; }
          else this.#skippedStyleWrites += 1;
        }
        if (cmd.zIndex !== undefined) {
          if (cmd.zIndex !== record.zIndex) { record.zIndex = cmd.zIndex; style.zIndex = String(cmd.zIndex); this.#styleWrites += 1; }
          else this.#skippedStyleWrites += 1;
        }
        return;
      }
      case "update-transform": {
        const record = this.#layers.get(cmd.handle);
        if (!record) return;
        const style = record.element.style;
        const nextTransform = typeof cmd.transform === "string"
          ? cmd.transform
          : `translate3d(${cmd.transform[0]}px, ${cmd.transform[1]}px, ${cmd.transform[2]}px)`;
        if (nextTransform !== record.transform) {
          record.transform = nextTransform;
          style.transform = nextTransform;
          this.#styleWrites += 1;
        } else {
          this.#skippedStyleWrites += 1;
        }
        if (cmd.transformOrigin !== undefined && cmd.transformOrigin !== record.transformOrigin) {
          record.transformOrigin = cmd.transformOrigin;
          style.transformOrigin = cmd.transformOrigin;
          this.#styleWrites += 1;
        }
        // Zero resting will-change: only promote while actively animating.
        if (cmd.animating !== undefined && cmd.animating !== record.willChangeActive) {
          record.willChangeActive = cmd.animating;
          style.willChange = cmd.animating ? "transform, opacity" : "";
          this.#styleWrites += 1;
        }
        return;
      }
      case "update-appearance": {
        const record = this.#layers.get(cmd.handle);
        if (!record) return;
        const style = record.element.style;
        if (cmd.opacity !== undefined) {
          if (cmd.opacity !== record.opacity) { record.opacity = cmd.opacity; style.opacity = String(cmd.opacity); this.#styleWrites += 1; }
          else this.#skippedStyleWrites += 1;
        }
        if (cmd.hidden !== undefined) {
          if (cmd.hidden !== record.hidden) { record.hidden = cmd.hidden; style.visibility = cmd.hidden ? "hidden" : "visible"; this.#styleWrites += 1; }
          else this.#skippedStyleWrites += 1;
        }
        if (cmd.backgroundColour !== undefined) {
          if (cmd.backgroundColour !== record.backgroundColour) { record.backgroundColour = cmd.backgroundColour; style.backgroundColor = cmd.backgroundColour; this.#styleWrites += 1; }
          else this.#skippedStyleWrites += 1;
        }
        if (cmd.borderWidth !== undefined) {
          if (cmd.borderWidth !== record.borderWidth) {
            record.borderWidth = cmd.borderWidth;
            style.borderStyle = cmd.borderWidth > 0 ? "solid" : "none";
            style.borderWidth = `${cmd.borderWidth}px`;
            this.#styleWrites += 1;
          } else this.#skippedStyleWrites += 1;
        }
        if (cmd.borderColour !== undefined) {
          if (cmd.borderColour !== record.borderColour) { record.borderColour = cmd.borderColour; style.borderColor = cmd.borderColour; this.#styleWrites += 1; }
          else this.#skippedStyleWrites += 1;
        }
        if (cmd.cornerRadius !== undefined) {
          if (cmd.cornerRadius !== record.cornerRadius) { record.cornerRadius = cmd.cornerRadius; style.borderRadius = `${cmd.cornerRadius}px`; this.#styleWrites += 1; }
          else this.#skippedStyleWrites += 1;
        }
        if (cmd.cornerCurve !== undefined) {
          if (cmd.cornerCurve !== record.cornerCurve) {
            record.cornerCurve = cmd.cornerCurve;
            style.setProperty("corner-shape", cmd.cornerCurve === "continuous" ? "squircle" : "round");
            this.#styleWrites += 1;
          } else this.#skippedStyleWrites += 1;
        }
        if (cmd.boxShadow !== undefined) {
          if (cmd.boxShadow !== record.boxShadow) { record.boxShadow = cmd.boxShadow; style.boxShadow = cmd.boxShadow; this.#styleWrites += 1; }
          else this.#skippedStyleWrites += 1;
        }
        if (cmd.clipsToBounds !== undefined) {
          if (cmd.clipsToBounds !== record.clipsToBounds) { record.clipsToBounds = cmd.clipsToBounds; style.overflow = cmd.clipsToBounds ? "hidden" : "visible"; this.#styleWrites += 1; }
          else this.#skippedStyleWrites += 1;
        }
        if (cmd.pointerEvents !== undefined) {
          if (cmd.pointerEvents !== record.pointerEvents) { record.pointerEvents = cmd.pointerEvents; style.pointerEvents = cmd.pointerEvents; this.#styleWrites += 1; }
          else this.#skippedStyleWrites += 1;
        }
        return;
      }
      case "update-text": {
        const record = this.#layers.get(cmd.handle);
        if (!record) return;
        if (cmd.text !== record.text) {
          record.text = cmd.text;
          this.#pool.setText(record.element, cmd.text);
          this.#styleWrites += 1;
        } else {
          this.#skippedStyleWrites += 1;
        }
        return;
      }
      case "update-attributes": {
        const record = this.#layers.get(cmd.handle);
        if (!record) return;
        for (const [name, value] of Object.entries(cmd.attributes)) {
          if (value === null) record.element.removeAttribute(name);
          else if (record.element.getAttribute(name) !== value) record.element.setAttribute(name, value);
        }
        return;
      }
      case "update-effect": {
        const record = this.#layers.get(cmd.handle);
        if (!record) return;
        applyAFXDOMEffect(record.element.style, record.effect, cmd.backdropFilter, cmd.filter, cmd.inTransition);
        return;
      }
      case "set-mask":
        return;
    }
  }

  metrics(): AFXDOMRendererMetrics {
    return Object.freeze({
      committedTransactions: this.#committedTransactions,
      appliedCommands: this.#appliedCommands,
      styleWrites: this.#styleWrites,
      skippedStyleWrites: this.#skippedStyleWrites,
      liveLayers: this.#layers.size,
      pool: this.#pool.stats(),
    });
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#measureQueue.length = 0;
    this.#mutateQueue.length = 0;
    for (const record of this.#layers.values()) {
      this.#elementToHandle.delete(record.element);
      this.#pool.release(record.element);
    }
    this.#layers.clear();
    this.#pool.clear();
  }
}
