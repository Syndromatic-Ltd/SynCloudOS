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

import { VFXFrame } from "../VideoFX/VFXFrame";

/**
 * A video surface whose frame is replaced in place, as an IOSurface behind
 * AVPlayerLayer is: layers show it through `contents` once, and each decoded
 * frame is one `present` rather than a contents change on every layer that
 * shows it. A renderer drawing the surface redraws when it presents.
 */
export class AFXVideoSurface {
  #frame: VFXFrame | null = null;
  readonly #observers = new Set<() => void>();

  /** The frame layers currently show; null before the first, or once it has closed. */
  get frame(): VFXFrame | null {
    const frame = this.#frame;
    return frame && !frame.closed ? frame : null;
  }

  /** Shows a new frame on every layer whose contents is this surface. The caller keeps the frame alive until it presents the next. */
  present(frame: VFXFrame | null): void {
    if (frame !== null && !(frame instanceof VFXFrame))
      throw new TypeError("A video surface presents a VFXFrame or null.");
    if (frame?.closed) throw new DOMException("A video surface requires a live VFXFrame.", "InvalidStateError");
    if (frame === this.#frame) return;
    this.#frame = frame;
    for (const observer of [...this.#observers]) observer();
  }

  /** @internal Renderers observe presentation to schedule a frame. */
  observe(observer: () => void): () => void {
    this.#observers.add(observer);
    return () => { this.#observers.delete(observer); };
  }
}
