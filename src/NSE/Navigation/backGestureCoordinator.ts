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

import { useEffect, useRef } from "react";
import { isNSEHTMLElement } from "../Focus/domRealm";

/**
 * Mobile edge-swipe & system back coordinator:
 * - Bridges Android system back gestures and iOS Safari edge-swipes via History API
 *   (`pushState` keeping the exact same URL so SynCloudOS's route/manifest host is undisturbed).
 * - Adds a left-edge swipe-right recognizer for iOS Home Screen standalone PWAs (where
 *   Safari's built-in edge-back gesture is disabled).
 * - Dismisses open NSE menus (`[role="menu"]` / `[data-nse-control="menu"]`) first,
 *   then topmost modal/stack sheets, then active navigation chrome back actions.
 */

export interface NSEBackGestureEntryOptions {
  /** Optional predicate; inactive entries (e.g. a drill-in on a background stage) are skipped. */
  readonly isActive?: () => boolean;
}

interface BackEntry {
  readonly id: string;
  onBack: () => void;
  isActive?: () => boolean;
  historyToken: string | null;
}

const HISTORY_STATE_KEY = "__syncloudosBack";
const HISTORY_PUSHING_SYMBOL = Symbol.for("syncloudos.backGesture.pushing");
const EDGE_START_MAX_PX = 28;
const EDGE_COMMIT_DX_PX = 56;
const EDGE_MAX_DURATION_MS = 650;
const EDGE_RATIO = 1.5;

const IGNORED_EDGE_SELECTOR =
  '[data-nse-control="picker-view"], [data-nse-control="slider"], [data-nse-swipe-row], [data-swipe-row], canvas, input, textarea, select, [contenteditable="true"]';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Finds a currently open NSE menu/popover and closes it via Escape, returning true if one was open. */
export function dismissOpenNSEMenu(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  const menus = doc.querySelectorAll<HTMLElement>('[role="menu"], .nse-menu-popover, [data-nse-control="menu"]');
  for (let i = menus.length - 1; i >= 0; i -= 1) {
    const el = menus[i]!;
    if (el.hidden || el.getAttribute("aria-hidden") === "true") continue;
    const style = doc.defaultView?.getComputedStyle?.(el);
    if (style && (style.display === "none" || style.visibility === "hidden")) continue;
    const active = doc.activeElement;
    const target = isNSEHTMLElement(active) && el.contains(active) ? active : el;
    const EventCtor = doc.defaultView?.KeyboardEvent ?? KeyboardEvent;
    target.dispatchEvent(new EventCtor("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    return true;
  }
  return false;
}

export class NSEBackGestureCoordinator {
  #entries: BackEntry[] = [];
  #seq = 0;
  #programmaticBacks = 0;
  #attachedCount = 0;
  #attachedWindow: Window | null = null;
  #detachListeners: (() => void) | null = null;

  get size(): number {
    return this.#entries.length;
  }

  /** Attaches window `popstate` and left-edge swipe listeners. Reference-counted; returns a disposer. */
  attach(win: Window | null | undefined): () => void {
    if (!win) return () => {};
    if (this.#attachedWindow && this.#attachedWindow !== win && this.#attachedCount === 0) {
      this.#attachedWindow = null;
    }
    this.#attachedCount += 1;
    if (this.#attachedCount === 1) {
      this.#attachedWindow = win;
      this.#installListeners(win);
    }
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      this.#attachedCount = Math.max(0, this.#attachedCount - 1);
      if (this.#attachedCount === 0) {
        this.#detachListeners?.();
        this.#detachListeners = null;
        this.#attachedWindow = null;
      }
    };
  }

  /**
   * Registers (or updates) a back-dismissible layer. Pushing a new entry records a
   * synthetic same-URL history state so Android's system back swipe / iOS Safari fires `popstate`.
   */
  push(id: string, onBack: () => void, options?: NSEBackGestureEntryOptions, win?: Window | null): () => void {
    const hostWindow = win ?? this.#attachedWindow;
    const existing = this.#entries.find((entry) => entry.id === id);
    if (existing) {
      existing.onBack = onBack;
      existing.isActive = options?.isActive;
      return () => this.remove(id, hostWindow);
    }
    const token = `scos-back:${++this.#seq}:${id}`;
    const pushed = this.#pushHistoryToken(token, hostWindow);
    this.#entries.push({
      id,
      onBack,
      isActive: options?.isActive,
      historyToken: pushed ? token : null,
    });
    return () => this.remove(id, hostWindow);
  }

  /** Removes a layer closed via UI (Cancel / Done / Back button / drag) and unwinds its synthetic history state. */
  remove(id: string, win?: Window | null): void {
    const idx = this.#entries.findIndex((entry) => entry.id === id);
    if (idx < 0) return;
    const [removed] = this.#entries.splice(idx, 1);
    if (!removed?.historyToken) return;
    this.#unwindHistoryToken(removed.historyToken, win ?? this.#attachedWindow);
  }

  /** Triggers one back step from an edge swipe (closing menus first, then top active entry). */
  triggerBack(doc?: Document | null, win?: Window | null): boolean {
    const hostWindow = win ?? this.#attachedWindow;
    const targetDoc = doc ?? hostWindow?.document ?? null;
    if (dismissOpenNSEMenu(targetDoc)) return true;
    const entry = this.#popTopActive();
    if (!entry) return false;
    if (entry.historyToken) {
      this.#unwindHistoryToken(entry.historyToken, hostWindow);
    }
    entry.onBack();
    return true;
  }

  /** Handles browser `popstate` (Android system back swipe / hardware back / iOS Safari edge-back). */
  handlePopState(doc?: Document | null, win?: Window | null): boolean {
    const hostWindow = win ?? this.#attachedWindow;
    const targetDoc = doc ?? hostWindow?.document ?? null;
    if (this.#programmaticBacks > 0) {
      this.#programmaticBacks -= 1;
      return true;
    }
    if (dismissOpenNSEMenu(targetDoc)) {
      // Keep the underlying sheet/page registered if a menu absorbed this back gesture.
      const top = this.#entries[this.#entries.length - 1];
      if (top?.historyToken) this.#pushHistoryToken(top.historyToken, hostWindow);
      return true;
    }
    const entry = this.#popTopActive();
    if (!entry) return false;
    entry.onBack();
    return true;
  }

  reset(): void {
    this.#entries = [];
    this.#programmaticBacks = 0;
  }

  #popTopActive(): BackEntry | null {
    for (let i = this.#entries.length - 1; i >= 0; i -= 1) {
      const entry = this.#entries[i]!;
      if (entry.isActive && !entry.isActive()) continue;
      this.#entries.splice(i, 1);
      return entry;
    }
    return null;
  }

  #hasActiveTarget(doc: Document): boolean {
    for (let i = this.#entries.length - 1; i >= 0; i -= 1) {
      const entry = this.#entries[i]!;
      if (!entry.isActive || entry.isActive()) return true;
    }
    const menu = doc.querySelector<HTMLElement>('[role="menu"], .nse-menu-popover, [data-nse-control="menu"]');
    return Boolean(menu && !menu.hidden && menu.getAttribute("aria-hidden") !== "true");
  }

  #pushHistoryToken(token: string, win: Window | null): boolean {
    if (!win?.history?.pushState) return false;
    Reflect.set(win.history, HISTORY_PUSHING_SYMBOL, true);
    try {
      const base = isPlainObject(win.history.state) ? win.history.state : {};
      win.history.pushState({ ...base, [HISTORY_STATE_KEY]: token }, "", win.location.href);
      return true;
    } catch {
      return false;
    } finally {
      Reflect.deleteProperty(win.history, HISTORY_PUSHING_SYMBOL);
    }
  }

  #unwindHistoryToken(token: string, win: Window | null): void {
    if (!win?.history) return;
    const state = win.history.state;
    if (isPlainObject(state) && state[HISTORY_STATE_KEY] === token) {
      this.#programmaticBacks += 1;
      try {
        win.history.back();
      } catch {
        this.#programmaticBacks = Math.max(0, this.#programmaticBacks - 1);
      }
    }
  }

  #installListeners(win: Window): void {
    const onPopState = () => {
      this.handlePopState(win.document, win);
    };

    let gesture: { startX: number; startY: number; startTime: number; active: boolean } | null = null;

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        gesture = null;
        return;
      }
      const touch = event.touches[0]!;
      if (touch.clientX > EDGE_START_MAX_PX) {
        gesture = null;
        return;
      }
      const target = event.target;
      if (target && typeof (target as Element).closest === "function" && (target as Element).closest(IGNORED_EDGE_SELECTOR)) {
        gesture = null;
        return;
      }
      if (!this.#hasActiveTarget(win.document)) {
        gesture = null;
        return;
      }
      gesture = {
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: Date.now(),
        active: true,
      };
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!gesture?.active || event.touches.length !== 1) return;
      const touch = event.touches[0]!;
      const dx = touch.clientX - gesture.startX;
      const dy = Math.abs(touch.clientY - gesture.startY);
      if (dx < -10 || (dy > 12 && dy > Math.abs(dx) * 1.15)) {
        gesture.active = false;
      }
    };

    const onTouchEnd = (event: TouchEvent) => {
      const current = gesture;
      gesture = null;
      if (!current?.active) return;
      const touch = event.changedTouches[0];
      if (!touch) return;
      const dx = touch.clientX - current.startX;
      const dy = Math.abs(touch.clientY - current.startY);
      const elapsed = Date.now() - current.startTime;
      if (dx >= EDGE_COMMIT_DX_PX && dx >= dy * EDGE_RATIO && elapsed <= EDGE_MAX_DURATION_MS) {
        this.triggerBack(win.document, win);
      }
    };

    const onTouchCancel = () => {
      gesture = null;
    };

    win.addEventListener("popstate", onPopState);
    win.addEventListener("touchstart", onTouchStart, { passive: true });
    win.addEventListener("touchmove", onTouchMove, { passive: true });
    win.addEventListener("touchend", onTouchEnd, { passive: true });
    win.addEventListener("touchcancel", onTouchCancel, { passive: true });

    this.#detachListeners = () => {
      win.removeEventListener("popstate", onPopState);
      win.removeEventListener("touchstart", onTouchStart);
      win.removeEventListener("touchmove", onTouchMove);
      win.removeEventListener("touchend", onTouchEnd);
      win.removeEventListener("touchcancel", onTouchCancel);
    };
  }
}

/** Shared back-gesture stack for the browser runtime. */
export const nseBackGestureCoordinator = new NSEBackGestureCoordinator();

/**
 * Registers a back-dismissible layer with the shared mobile back/edge-swipe coordinator
 * for as long as `id` and `onBack` are non-null.
 */
export function useNSEBackGesture(
  id: string | null,
  onBack: (() => void) | null,
  options?: { readonly win?: Window | null; readonly isActive?: () => boolean },
): void {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const isActiveRef = useRef(options?.isActive);
  isActiveRef.current = options?.isActive;
  const win = options?.win ?? null;

  useEffect(() => {
    if (!id || !onBackRef.current || !win) return undefined;
    const detach = nseBackGestureCoordinator.attach(win);
    const remove = nseBackGestureCoordinator.push(
      id,
      () => { onBackRef.current?.(); },
      { isActive: () => (isActiveRef.current ? isActiveRef.current() : true) },
      win,
    );
    return () => {
      remove();
      detach();
    };
  }, [id, Boolean(onBack), win]);
}
