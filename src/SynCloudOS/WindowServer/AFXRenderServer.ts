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

import {
  AFXLayerHandleAllocator,
  type AFXLayerHandle,
  type AFXRenderCommand,
  type AFXTransaction,
} from "./AFXLayerHandleAllocator";
import { AFXDOMRenderer, type AFXDOMRendererMetrics } from "./DOM/AFXDOMRenderer";
import { AFXWebGPURenderer } from "./WebGPU/AFXWebGPURenderer";
import { BrowserEventRouter } from "./Input/BrowserEventRouter";
import { NSEAccessibilityHost } from "./Accessibility/NSEAccessibilityHost";

export type AFXRenderServerBackendKind = "dom" | "webgpu";

export interface AFXRenderServerOptions {
  readonly backend: AFXRenderServerBackendKind;
  readonly rootElement?: HTMLElement;
}

/**
 * SkyLight-style WindowServer / RenderServer coordinator.
 * Decouples NSE views and AFXLayer trees from any concrete rendering backend:
 * every mutation is batched into a monotonic `AFXTransaction` and executed by
 * either the zero-copy `AFXDOMRenderer` or the `AFXWebGPURenderer`.
 */
export class AFXRenderServer {
  readonly backendKind: AFXRenderServerBackendKind;
  readonly allocator = new AFXLayerHandleAllocator();
  readonly dom: AFXDOMRenderer | null;
  readonly webgpu: AFXWebGPURenderer | null;
  readonly input: BrowserEventRouter | null;
  readonly accessibility: NSEAccessibilityHost;
  #pendingCommands: AFXRenderCommand[] = [];
  #afterCommitCallbacks: Array<() => void> = [];
  #transactionDepth = 0;
  #disposed = false;

  constructor(options: AFXRenderServerOptions) {
    this.backendKind = options.backend;
    if (options.backend === "dom") {
      if (!options.rootElement) {
        throw new TypeError("AFXRenderServer with DOM backend requires a rootElement.");
      }
      this.dom = new AFXDOMRenderer(options.rootElement);
      this.webgpu = null;
      this.input = new BrowserEventRouter(options.rootElement, (el) => this.dom!.handleForElement(el));
      this.accessibility = new NSEAccessibilityHost((handle) => this.dom!.getElement(handle));
    } else {
      this.dom = null;
      this.webgpu = new AFXWebGPURenderer();
      this.input = options.rootElement
        ? new BrowserEventRouter(options.rootElement, () => null)
        : null;
      this.accessibility = new NSEAccessibilityHost(() => null);
    }
  }

  allocateLayer(): AFXLayerHandle {
    return this.allocator.allocate();
  }

  releaseLayer(handle: AFXLayerHandle): void {
    this.allocator.release(handle);
    this.accessibility.remove(handle);
  }

  /** Begin a nested transaction batch; nested commits coalesce into one atomic AFXTransaction. */
  beginTransaction(): void {
    this.#transactionDepth += 1;
  }

  /** Enqueue a render command into the active transaction (or submit immediately if outside a batch). */
  enqueue(command: AFXRenderCommand): void {
    if (this.#disposed) return;
    this.#pendingCommands.push(command);
    if (this.#transactionDepth === 0) {
      this.commitTransaction();
    }
  }

  /** Run `callback` immediately if no transaction is open, or right after the outermost transaction submits. */
  afterCommit(callback: () => void): void {
    if (this.#disposed) return;
    if (this.#transactionDepth === 0 && this.#pendingCommands.length === 0) {
      callback();
      return;
    }
    this.#afterCommitCallbacks.push(callback);
  }

  /** Commit the current batch; when outermost depth reaches 0, dispatches one monotonic AFXTransaction. */
  commitTransaction(timestampMs = 0): AFXTransaction | null {
    if (this.#transactionDepth > 0) this.#transactionDepth -= 1;
    if (this.#transactionDepth > 0) return null;
    let tx: AFXTransaction | null = null;
    if (this.#pendingCommands.length > 0) {
      const commands = this.#pendingCommands;
      this.#pendingCommands = [];
      tx = this.allocator.createTransaction(commands, timestampMs);
      this.submit(tx);
    }
    if (this.#afterCommitCallbacks.length > 0) {
      const callbacks = this.#afterCommitCallbacks.splice(0);
      for (let i = 0; i < callbacks.length; i += 1) callbacks[i]!();
    }
    return tx;
  }

  submit(transaction: AFXTransaction): void {
    if (this.#disposed) return;
    if (this.dom) this.dom.submit(transaction);
    else this.webgpu?.submit(transaction);
  }

  flushFrame(): void {
    if (this.#disposed) return;
    if (this.#pendingCommands.length > 0 && this.#transactionDepth === 0) {
      this.commitTransaction();
    }
    this.dom?.flushFrame();
    this.webgpu?.flushFrame();
  }

  metrics(): AFXDOMRendererMetrics | ReturnType<AFXWebGPURenderer["metrics"]> {
    return this.dom ? this.dom.metrics() : this.webgpu!.metrics();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#pendingCommands.length = 0;
    this.input?.dispose();
    this.accessibility.dispose();
    this.dom?.dispose();
    this.webgpu?.dispose();
  }
}

export function createAFXRenderServer(options: AFXRenderServerOptions): AFXRenderServer {
  return new AFXRenderServer(options);
}
