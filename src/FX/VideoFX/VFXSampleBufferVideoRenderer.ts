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

import { VFXFrame } from "./VFXFrame";

/**
 * Receives decoded frames for display, after AVSampleBufferVideoRenderer: a
 * layer shows it by setting `contents` once, and each frame is one `enqueue`
 * rather than a contents change on every layer that shows it. Unlike AVFoundation's,
 * one renderer may be shown by many layers, each through its own `contentsRect`,
 * which is how a wall of tiles shares one atlas stream.
 */
export class VFXSampleBufferVideoRenderer {
  #frame: VFXFrame | null = null;
  readonly #observers = new Set<() => void>();

  /** The frame layers currently show; null before the first, or once it has closed. */
  get frame(): VFXFrame | null {
    const frame = this.#frame;
    return frame && !frame.closed ? frame : null;
  }

  /** Shows a frame on every layer whose contents is this renderer. The caller keeps the frame alive until it enqueues the next. */
  enqueue(frame: VFXFrame): void {
    if (!(frame instanceof VFXFrame)) throw new TypeError("A video renderer enqueues a VFXFrame.");
    if (frame.closed) throw new DOMException("A video renderer requires a live VFXFrame.", "InvalidStateError");
    if (frame === this.#frame) return;
    this.#frame = frame;
    for (const observer of [...this.#observers]) observer();
  }

  /** Removes the displayed frame: layers showing the renderer draw nothing until the next enqueue. */
  flush(): void {
    if (this.#frame === null) return;
    this.#frame = null;
    for (const observer of [...this.#observers]) observer();
  }

  /** @internal A layer renderer observes enqueued frames to schedule a frame. */
  observe(observer: () => void): () => void {
    this.#observers.add(observer);
    return () => { this.#observers.delete(observer); };
  }
}
