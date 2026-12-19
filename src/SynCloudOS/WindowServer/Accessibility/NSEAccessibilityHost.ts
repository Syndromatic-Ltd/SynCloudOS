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

export interface NSEAccessibilityNodeDescriptor {
  readonly role?: string;
  readonly label?: string;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  readonly expanded?: boolean;
  readonly hidden?: boolean;
  readonly tabIndex?: number;
}

/**
 * Decoupled accessibility projection for WindowServer render backends.
 * On the DOM backend, projects semantic ARIA attributes directly onto the live
 * element only when values change; on WebGPU, maintains an invisible semantic tree.
 */
export class NSEAccessibilityHost {
  readonly #resolveElement: (handle: AFXLayerHandle) => HTMLElement | null;
  readonly #projected = new Map<AFXLayerHandle, NSEAccessibilityNodeDescriptor>();

  constructor(resolveElement: (handle: AFXLayerHandle) => HTMLElement | null) {
    this.#resolveElement = resolveElement;
  }

  update(handle: AFXLayerHandle, descriptor: NSEAccessibilityNodeDescriptor): void {
    const prev = this.#projected.get(handle);
    const el = this.#resolveElement(handle);
    this.#projected.set(handle, descriptor);
    if (!el) return;
    if (descriptor.role !== prev?.role) {
      if (descriptor.role) el.setAttribute("role", descriptor.role);
      else el.removeAttribute("role");
    }
    if (descriptor.label !== prev?.label) {
      if (descriptor.label !== undefined) el.setAttribute("aria-label", descriptor.label);
      else el.removeAttribute("aria-label");
    }
    if (descriptor.selected !== prev?.selected) {
      if (descriptor.selected !== undefined) el.setAttribute("aria-selected", String(descriptor.selected));
      else el.removeAttribute("aria-selected");
    }
    if (descriptor.disabled !== prev?.disabled) {
      if (descriptor.disabled) el.setAttribute("aria-disabled", "true");
      else el.removeAttribute("aria-disabled");
    }
    if (descriptor.expanded !== prev?.expanded) {
      if (descriptor.expanded !== undefined) el.setAttribute("aria-expanded", String(descriptor.expanded));
      else el.removeAttribute("aria-expanded");
    }
    if (descriptor.hidden !== prev?.hidden) {
      if (descriptor.hidden) el.setAttribute("aria-hidden", "true");
      else el.removeAttribute("aria-hidden");
    }
    if (descriptor.tabIndex !== prev?.tabIndex) {
      if (descriptor.tabIndex !== undefined) el.tabIndex = descriptor.tabIndex;
      else el.removeAttribute("tabindex");
    }
  }

  remove(handle: AFXLayerHandle): void {
    this.#projected.delete(handle);
  }

  dispose(): void {
    this.#projected.clear();
  }
}
