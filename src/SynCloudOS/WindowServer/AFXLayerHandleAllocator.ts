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

/** Opaque monotonic layer handle shared by all WindowServer render backends (WebGPU & DOM). */
export type AFXLayerHandle = number & { readonly __afxLayerHandleBrand: unique symbol };

export type AFXRenderCommand =
  | Readonly<{
      readonly kind: "create-layer";
      readonly handle: AFXLayerHandle;
      readonly tag?: string;
      readonly role?: string;
      readonly className?: string;
      readonly layoutMode?: "flow" | "positioned";
    }>
  | Readonly<{
      readonly kind: "destroy-layer";
      readonly handle: AFXLayerHandle;
    }>
  | Readonly<{
      readonly kind: "reparent-layer";
      readonly handle: AFXLayerHandle;
      readonly parent: AFXLayerHandle | null;
      readonly index?: number;
    }>
  | Readonly<{
      readonly kind: "update-geometry";
      readonly handle: AFXLayerHandle;
      readonly x?: number;
      readonly y?: number;
      readonly width?: number;
      readonly height?: number;
      readonly zIndex?: number;
    }>
  | Readonly<{
      readonly kind: "update-transform";
      readonly handle: AFXLayerHandle;
      /** 3D translation/scale/matrix3d CSS transform string or fast translate3d tuple. */
      readonly transform: string | readonly [number, number, number];
      readonly transformOrigin?: string;
      readonly animating?: boolean;
    }>
  | Readonly<{
      readonly kind: "update-appearance";
      readonly handle: AFXLayerHandle;
      readonly opacity?: number;
      readonly hidden?: boolean;
      readonly backgroundColour?: string;
      readonly borderWidth?: number;
      readonly borderColour?: string;
      readonly cornerRadius?: number;
      readonly cornerCurve?: "circular" | "continuous";
      readonly boxShadow?: string;
      readonly clipsToBounds?: boolean;
      readonly pointerEvents?: "auto" | "none";
    }>
  | Readonly<{
      readonly kind: "update-text";
      readonly handle: AFXLayerHandle;
      readonly text: string;
    }>
  | Readonly<{
      readonly kind: "update-attributes";
      readonly handle: AFXLayerHandle;
      readonly attributes: Readonly<Record<string, string | null>>;
    }>
  | Readonly<{
      readonly kind: "update-effect";
      readonly handle: AFXLayerHandle;
      readonly backdropFilter?: string | null;
      readonly filter?: string | null;
      readonly inTransition?: boolean;
    }>
  | Readonly<{
      readonly kind: "set-mask";
      readonly handle: AFXLayerHandle;
      readonly mask: AFXLayerHandle | null;
    }>;

/** Monotonic, ordered transaction of layer diffs emitted per commit to AFXRenderServer. */
export interface AFXTransaction {
  readonly txSeq: number;
  readonly timestampMs: number;
  readonly commands: readonly AFXRenderCommand[];
}

/** Monotonic handle and transaction sequence allocator for the WindowServer spine. */
export class AFXLayerHandleAllocator {
  #nextHandle = 1;
  #nextTxSeq = 1;
  readonly #live = new Set<AFXLayerHandle>();

  allocate(): AFXLayerHandle {
    const handle = this.#nextHandle++ as AFXLayerHandle;
    this.#live.add(handle);
    return handle;
  }

  release(handle: AFXLayerHandle): boolean {
    return this.#live.delete(handle);
  }

  isLive(handle: AFXLayerHandle): boolean {
    return this.#live.has(handle);
  }

  get liveCount(): number {
    return this.#live.size;
  }

  createTransaction(commands: readonly AFXRenderCommand[], timestampMs = 0): AFXTransaction {
    return Object.freeze({
      txSeq: this.#nextTxSeq++,
      timestampMs,
      commands,
    });
  }
}
