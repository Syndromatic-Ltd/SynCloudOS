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

import type { AFXLayerHandle } from "../AFXLayerHandleAllocator";

export type BrowserRoutedEventKind = "pointerdown" | "pointermove" | "pointerup" | "click" | "keydown" | "keyup" | "wheel";

export interface BrowserRoutedEvent {
  readonly kind: BrowserRoutedEventKind;
  readonly handle: AFXLayerHandle | null;
  readonly nativeEvent: Event;
}

export type BrowserRoutedEventListener = (event: BrowserRoutedEvent) => void;

/**
 * Single delegated, passive-by-default browser input router for WindowServer.
 * Avoids attaching per-view listeners or non-passive root wheel/touch listeners
 * so Chromium's compositor thread never blocks scrolling on JS.
 */
export class BrowserEventRouter {
  readonly #root: HTMLElement;
  readonly #resolveHandle: (target: Element | null) => AFXLayerHandle | null;
  readonly #listeners = new Map<AFXLayerHandle, Map<BrowserRoutedEventKind, Set<BrowserRoutedEventListener>>>();
  readonly #globalListeners = new Map<BrowserRoutedEventKind, Set<BrowserRoutedEventListener>>();
  readonly #boundHandlers: Array<{ type: BrowserRoutedEventKind; handler: EventListener }> = [];
  #disposed = false;

  constructor(root: HTMLElement, resolveHandle: (target: Element | null) => AFXLayerHandle | null) {
    this.#root = root;
    this.#resolveHandle = resolveHandle;
    const kinds: readonly BrowserRoutedEventKind[] = [
      "pointerdown",
      "pointermove",
      "pointerup",
      "click",
      "keydown",
      "keyup",
      "wheel",
    ];
    for (const kind of kinds) {
      const handler: EventListener = (nativeEvent) => this.#dispatch(kind, nativeEvent);
      // All root pointer and wheel listeners are strictly passive for zero scroll-blocking latency.
      const passive = kind === "wheel" || kind.startsWith("pointer");
      root.addEventListener(kind, handler, { passive });
      this.#boundHandlers.push({ type: kind, handler });
    }
  }

  on(handle: AFXLayerHandle, kind: BrowserRoutedEventKind, listener: BrowserRoutedEventListener): () => void {
    let byKind = this.#listeners.get(handle);
    if (!byKind) {
      byKind = new Map();
      this.#listeners.set(handle, byKind);
    }
    let set = byKind.get(kind);
    if (!set) {
      set = new Set();
      byKind.set(kind, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) byKind.delete(kind);
      if (byKind.size === 0) this.#listeners.delete(handle);
    };
  }

  onGlobal(kind: BrowserRoutedEventKind, listener: BrowserRoutedEventListener): () => void {
    let set = this.#globalListeners.get(kind);
    if (!set) {
      set = new Set();
      this.#globalListeners.set(kind, set);
    }
    set.add(listener);
    return () => { set.delete(listener); };
  }

  #dispatch(kind: BrowserRoutedEventKind, nativeEvent: Event): void {
    if (this.#disposed) return;
    const target = nativeEvent.target instanceof Element ? nativeEvent.target : null;
    const handle = this.#resolveHandle(target);
    const routed: BrowserRoutedEvent = { kind, handle, nativeEvent };
    if (handle !== null) {
      const listeners = this.#listeners.get(handle)?.get(kind);
      if (listeners) {
        for (const listener of listeners) listener(routed);
      }
    }
    const globals = this.#globalListeners.get(kind);
    if (globals) {
      for (const listener of globals) listener(routed);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const { type, handler } of this.#boundHandlers) {
      this.#root.removeEventListener(type, handler);
    }
    this.#boundHandlers.length = 0;
    this.#listeners.clear();
    this.#globalListeners.clear();
  }
}
