/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { AFXRendererScene, AFXRendererTarget, AFXRendererViewport } from "../../FX/AnimationFX/AFXRenderer";
import { DFXQoS } from "../../FX/DispatchFX/DFXQoS";
import type { DFXQueue } from "../../FX/DispatchFX/DFXQueue";
import { dedicatedThread, submitDedicatedThreadJob } from "../../FX/DispatchFX/internal/pool/dedicatedThread";
import { prewarmBrowserAFXWebGPU } from "./BrowserAFXWebGPURenderer";
import { afxRenderServerAttachClosureId, afxRenderServerStartClosureId } from "./afxRenderServerClosures";
import { AFXRenderServerEncoder, type AFXRenderServerFrame } from "./afxRenderServerScene";
import renderServerChunkURL from "./afx-render-server.dispatch.ts?worker&url";

/*
 * The AnimationFX render server: WebGPU drawing on a DispatchFX dedicated thread, as Core Animation draws in
 * its render server rather than in the app. The main thread builds each scene and sends what changed; the
 * thread uploads, encodes and presents. A canvas moves to it once its device is starting: the canvas's
 * attach job runs on the same thread after the device start, so the first frames wait for the device there.
 * Should the thread find no device, those canvases report a lost adapter and later ones stay here.
 */

let thread: DFXQueue | null = null;
let state: "idle" | "starting" | "ready" | "failed" = "idle";
const startingRenderers = new Set<BrowserAFXRemoteWebGPURenderer>();

function supported(): boolean {
  const scope = globalThis as typeof globalThis & { navigator?: { gpu?: unknown } };
  return typeof Worker !== "undefined" && typeof MessageChannel !== "undefined" && typeof OffscreenCanvas !== "undefined" &&
    typeof VideoFrame !== "undefined" && !!scope.navigator?.gpu &&
    typeof HTMLCanvasElement !== "undefined" && typeof HTMLCanvasElement.prototype.transferControlToOffscreen === "function";
}

function renderServer(): DFXQueue {
  return thread ??= dedicatedThread("org.syncloudos.animationfx.render-server", renderServerChunkURL);
}

/** Starts the render server's device. Where it cannot draw, warms the main thread's WebGPU device instead. */
export function prewarmAFXRenderServer(): void {
  if (state !== "idle") return;
  if (!supported()) { state = "failed"; void prewarmBrowserAFXWebGPU(); return; }
  state = "starting";
  const failed = () => {
    state = "failed";
    void prewarmBrowserAFXWebGPU();
    for (const renderer of startingRenderers) renderer.renderServerFailed();
    startingRenderers.clear();
  };
  submitDedicatedThreadJob(renderServer(), {
    appId: null, closureId: afxRenderServerStartClosureId, captures: [], qos: DFXQoS.userInteractive, queueKey: thread,
    onResult: ([drawable]) => {
      if (drawable !== true) { failed(); return; }
      state = "ready";
      startingRenderers.clear();
    },
    onError: failed,
  });
}

/** True while the render server's device is starting or ready, so a canvas created now can move to it. */
export function afxRenderServerReady(): boolean {
  return thread !== null && (state === "starting" || state === "ready");
}

/** At most this many frames travel to the thread at once; a later one is skipped and redrawn when one lands. */
const framesInFlight = 2;

/** Main-thread stand-in for a canvas the render server draws. */
export class BrowserAFXRemoteWebGPURenderer implements AFXRendererTarget {
  readonly supportsParticleBatches = true;
  readonly supportsTransformSpaces = true;
  readonly #canvas: HTMLCanvasElement;
  readonly #cssLayout: boolean;
  readonly #port: MessagePort;
  readonly #encoder = new AFXRenderServerEncoder();
  readonly #invalidationListeners = new Set<() => void>();
  #inFlight = 0;
  #skipped = false;
  #lost = false;
  #disposed = false;

  constructor(canvas: HTMLCanvasElement, options: Readonly<{ layout?: "css" | "layer" }> = {}) {
    if (!afxRenderServerReady()) throw new DOMException("The AnimationFX render server is not ready.", "InvalidStateError");
    this.#canvas = canvas;
    this.#cssLayout = options.layout === "css";
    const offscreen = canvas.transferControlToOffscreen();
    if (state === "starting") startingRenderers.add(this);
    const { port1, port2 } = new MessageChannel();
    this.#port = port1;
    port1.onmessage = ({ data }) => this.#received(data);
    submitDedicatedThreadJob(thread!, {
      appId: null, closureId: afxRenderServerAttachClosureId, captures: [offscreen, port2], transfer: [offscreen, port2],
      qos: DFXQoS.userInteractive, queueKey: thread,
      onResult: () => {},
      onError: () => this.#markLost(),
    });
  }

  get available(): boolean {
    return !this.#disposed && !this.#lost;
  }

  subscribeInvalidation(listener: () => void): () => void {
    this.#invalidationListeners.add(listener);
    return () => { this.#invalidationListeners.delete(listener); };
  }

  setViewport(viewport: AFXRendererViewport): void {
    // The drawing buffer belongs to the thread, which sizes it from each scene; the element keeps its CSS size.
    if (this.#disposed || this.#cssLayout) return;
    this.#canvas.style.width = `${viewport.width}px`;
    this.#canvas.style.height = `${viewport.height}px`;
  }

  render(scene: AFXRendererScene): boolean {
    if (this.#disposed || this.#lost) return false;
    if (this.#inFlight >= framesInFlight) { this.#skipped = true; return true; }
    let message: AFXRenderServerFrame | null = null;
    try {
      const encoded = this.#encoder.encode(scene);
      message = encoded.message;
      this.#port.postMessage(message, encoded.transfer);
      this.#inFlight++;
      return true;
    } catch (error) {
      if (message) AFXRenderServerEncoder.discard(message);
      throw error;
    }
  }

  *measureResidency(): Iterable<{ readonly key: unknown; readonly bytes: number; readonly state: "active" | "idle" }> {
    // The thread holds the canvas's GPU memory.
  }

  releaseIdle(_targetBytes: number): number {
    return 0;
  }

  /** The thread found no device after this canvas moved to it. */
  renderServerFailed(): void {
    this.#markLost();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    startingRenderers.delete(this);
    this.#invalidationListeners.clear();
    this.#port.postMessage({ kind: "dispose" });
    this.#port.close();
  }

  #received(data: unknown): void {
    if (this.#disposed || !data || typeof data !== "object") return;
    const kind = (data as { kind?: string }).kind;
    if (kind === "presented") {
      this.#inFlight = Math.max(0, this.#inFlight - 1);
      if (this.#skipped) { this.#skipped = false; this.#invalidate(); }
    } else if (kind === "lost" || kind === "error") {
      if (kind === "error") console.warn("AnimationFX render server:", (data as { message?: string }).message);
      this.#markLost();
    }
  }

  #markLost(): void {
    if (this.#lost) return;
    this.#lost = true;
    this.#invalidate();
  }

  #invalidate(): void {
    for (const listener of [...this.#invalidationListeners]) listener();
  }
}
