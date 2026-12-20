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
import { NSECoreControl, NSECoreView, type NSECoreViewOptions } from "./NSECoreView";

/**
 * Pure TypeScript, zero-React AppKit controls backed directly by `AFXRenderServer`
 * and `AFXDOMRenderer`. Each control emits the exact theme-neutral `data-nse-control`
 * and `data-nse-part` contract so Atmo renders them identically without React.
 */

export interface NSECoreButtonOptions extends NSECoreViewOptions {
  readonly title?: string;
  readonly role?: string;
  readonly enabled?: boolean;
  readonly onAction?: () => void;
}

/** React-free AppKit `NSButton` counterpart. */
export class NSECoreButton extends NSECoreControl {
  #title: string;
  #onAction?: () => void;
  #detachInput: (() => void) | null = null;

  constructor(options: NSECoreButtonOptions = {}) {
    super({
      ...options,
      tag: options.tag ?? "button",
      className: options.className ? `nse-button ${options.className}` : "nse-button",
      role: options.role ?? "button",
      text: options.title ?? options.text ?? "",
    });
    this.#title = options.title ?? options.text ?? "";
    this.#onAction = options.onAction;
    if (options.enabled === false) this.enabled = false;
  }

  get title(): string {
    return this.#title;
  }

  setTitle(title: string): void {
    if (this.#title === title) return;
    this.#title = title;
    this.setText(title);
  }

  override mount(server: AFXRenderServer, parentHandle: AFXLayerHandle | null = null): AFXLayerHandle {
    const handle = super.mount(server, parentHandle);
    server.afterCommit(() => {
      const el = server.dom?.getElement(handle);
      if (el) {
        el.dataset.nseControl = "button";
        el.dataset.nsePart = "control";
        if (el instanceof HTMLButtonElement) el.type = "button";
        if (!this.enabled) el.dataset.nseEnabled = "false";
        const onClick = () => {
          if (!this.enabled) return;
          this.#onAction?.();
          this.sendAction();
        };
        el.addEventListener("click", onClick);
        this.#detachInput = () => el.removeEventListener("click", onClick);
      }
    });
    return handle;
  }

  override unmount(): void {
    this.#detachInput?.();
    this.#detachInput = null;
    super.unmount();
  }
}

export interface NSECoreSwitchOptions extends NSECoreViewOptions {
  readonly checked?: boolean;
  readonly enabled?: boolean;
  readonly label?: string;
  readonly onChange?: (checked: boolean) => void;
}

/** React-free AppKit `NSSwitch` counterpart (zero ResizeObservers, zero React state). */
export class NSECoreSwitch extends NSECoreControl {
  #checked: boolean;
  #label: string;
  #onChange?: (checked: boolean) => void;
  #detach: (() => void) | null = null;
  #server: AFXRenderServer | null = null;

  constructor(options: NSECoreSwitchOptions = {}) {
    super({
      ...options,
      tag: "button",
      className: options.className ? `nse-switch ${options.className}` : "nse-switch",
      role: "switch",
    });
    this.#checked = Boolean(options.checked);
    this.#label = options.label ?? "";
    this.#onChange = options.onChange;
    if (options.enabled === false) this.enabled = false;
  }

  get checked(): boolean {
    return this.#checked;
  }

  setChecked(next: boolean): void {
    if (this.#checked === next) return;
    this.#checked = next;
    this.#syncElement();
  }

  #syncElement(): void {
    const handle = this.layerHandle;
    const el = handle !== null ? this.#server?.dom?.getElement(handle) : null;
    if (!el) return;
    el.setAttribute("aria-checked", this.#checked ? "true" : "false");
    if (this.#checked) el.dataset.nseSelected = "";
    else delete el.dataset.nseSelected;
  }

  override mount(server: AFXRenderServer, parentHandle: AFXLayerHandle | null = null): AFXLayerHandle {
    this.#server = server;
    const handle = super.mount(server, parentHandle);
    server.afterCommit(() => {
      const el = server.dom?.getElement(handle);
      if (!el) return;
      el.dataset.nseControl = "switch";
      el.dataset.nsePart = "track";
      if (this.#label) el.setAttribute("aria-label", this.#label);
      if (el instanceof HTMLButtonElement) el.type = "button";
      this.#syncElement();
      const toggle = () => {
        if (!this.enabled) return;
        this.setChecked(!this.#checked);
        this.#onChange?.(this.#checked);
        this.sendAction();
      };
      el.addEventListener("click", toggle);
      this.#detach = () => el.removeEventListener("click", toggle);
    });
    return handle;
  }

  override unmount(): void {
    this.#detach?.();
    this.#detach = null;
    this.#server = null;
    super.unmount();
  }
}

export interface NSECoreSliderOptions extends NSECoreViewOptions {
  readonly minimum?: number;
  readonly maximum?: number;
  readonly value?: number;
  readonly orientation?: "horizontal" | "vertical";
  readonly onValueChange?: (value: number) => void;
}

/** React-free AppKit `NSSlider` counterpart (imperative --nse-slider-progress writes, 0 React commits/drag). */
export class NSECoreSlider extends NSECoreControl {
  #min: number;
  #max: number;
  #value: number;
  #orientation: "horizontal" | "vertical";
  #onValueChange?: (value: number) => void;
  #server: AFXRenderServer | null = null;

  constructor(options: NSECoreSliderOptions = {}) {
    super({
      ...options,
      tag: "div",
      className: options.className ? `nse-slider ${options.className}` : "nse-slider",
      role: "slider",
    });
    this.#min = options.minimum ?? 0;
    this.#max = options.maximum ?? 100;
    this.#value = options.value ?? this.#min;
    this.#orientation = options.orientation ?? "horizontal";
    this.#onValueChange = options.onValueChange;
  }

  get value(): number {
    return this.#value;
  }

  setValue(next: number): void {
    const clamped = Math.min(this.#max, Math.max(this.#min, next));
    if (clamped === this.#value) return;
    this.#value = clamped;
    this.#syncElement();
    this.#onValueChange?.(clamped);
  }

  #syncElement(): void {
    const handle = this.layerHandle;
    const el = handle !== null ? this.#server?.dom?.getElement(handle) : null;
    if (!el) return;
    const span = this.#max - this.#min;
    const ratio = span > 0 ? (this.#value - this.#min) / span : 0;
    el.style.setProperty("--nse-slider-progress", String(ratio));
    el.setAttribute("aria-valuemin", String(this.#min));
    el.setAttribute("aria-valuemax", String(this.#max));
    el.setAttribute("aria-valuenow", String(this.#value));
  }

  override mount(server: AFXRenderServer, parentHandle: AFXLayerHandle | null = null): AFXLayerHandle {
    this.#server = server;
    const handle = super.mount(server, parentHandle);
    server.afterCommit(() => {
      const el = server.dom?.getElement(handle);
      if (!el) return;
      el.dataset.nseControl = "slider";
      el.dataset.nsePart = "track";
      el.dataset.nseOrientation = this.#orientation;
      this.#syncElement();
    });
    return handle;
  }

  override unmount(): void {
    this.#server = null;
    super.unmount();
  }
}

export interface NSECoreScrollViewOptions extends NSECoreViewOptions {
  readonly axis?: "x" | "y" | "both";
}

/** React-free AppKit `NSScrollView` counterpart (passive scroll listener, zero React commits per scroll frame). */
export class NSECoreScrollView extends NSECoreView {
  readonly #axis: "x" | "y" | "both";
  #scrollLeft = 0;
  #scrollTop = 0;
  #detach: (() => void) | null = null;

  constructor(options: NSECoreScrollViewOptions = {}) {
    super({
      ...options,
      tag: "div",
      className: options.className ? `nse-scroll-view ${options.className}` : "nse-scroll-view",
    });
    this.#axis = options.axis ?? "y";
  }

  get scrollLeft(): number {
    return this.#scrollLeft;
  }

  get scrollTop(): number {
    return this.#scrollTop;
  }

  override mount(server: AFXRenderServer, parentHandle: AFXLayerHandle | null = null): AFXLayerHandle {
    const handle = super.mount(server, parentHandle);
    server.afterCommit(() => {
      const el = server.dom?.getElement(handle);
      if (!el) return;
      el.dataset.nseControl = "scroll-view";
      el.dataset.nsePart = "background";
      el.dataset.axis = this.#axis;
      el.style.overflowX = this.#axis === "y" ? "hidden" : "auto";
      el.style.overflowY = this.#axis === "x" ? "hidden" : "auto";
      const onScroll = () => {
        this.#scrollLeft = el.scrollLeft;
        this.#scrollTop = el.scrollTop;
      };
      el.addEventListener("scroll", onScroll, { passive: true });
      this.#detach = () => el.removeEventListener("scroll", onScroll);
    });
    return handle;
  }

  override unmount(): void {
    this.#detach?.();
    this.#detach = null;
    super.unmount();
  }
}

export interface NSECoreTabItem {
  readonly id: string;
  readonly title: string;
}

/** React-free AppKit `NSTabView` / `NSSegmentedControl` tab-strip counterpart. */
export class NSECoreTabView extends NSECoreView {
  #items: readonly NSECoreTabItem[];
  #selectedId: string | null;
  #onSelect?: (id: string) => void;
  readonly #buttons = new Map<string, NSECoreButton>();

  constructor(options: NSECoreViewOptions & {
    readonly items: readonly NSECoreTabItem[];
    readonly selectedId?: string | null;
    readonly onSelect?: (id: string) => void;
  }) {
    super({
      ...options,
      tag: "div",
      className: options.className ? `nse-tab-view ${options.className}` : "nse-tab-view",
      role: "tablist",
    });
    this.#items = options.items;
    this.#selectedId = options.selectedId ?? options.items[0]?.id ?? null;
    this.#onSelect = options.onSelect;
    for (const item of this.#items) {
      const btn = new NSECoreButton({
        title: item.title,
        role: "tab",
        onAction: () => this.select(item.id),
      });
      this.#buttons.set(item.id, btn);
      this.addSubview(btn);
    }
  }

  get selectedId(): string | null {
    return this.#selectedId;
  }

  select(id: string): void {
    if (this.#selectedId === id || !this.#buttons.has(id)) return;
    this.#selectedId = id;
    this.#onSelect?.(id);
  }
}
