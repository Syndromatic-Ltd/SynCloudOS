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
 * thread uploads, encodes and presents.
 *
 * A canvas created while the thread's device is starting waits for it, drawing nothing, and then either moves
 * to the thread or, if the thread has no device, is drawn here as before. A canvas cannot return once moved,
 * so it moves only to a thread known to draw.
 */

let thread: DFXQueue | null = null;
let state: "idle" | "starting" | "ready" | "failed" = "idle";
const waiting = new Set<BrowserAFXRenderServerTarget>();

function supported(): boolean {
  const scope = globalThis as typeof globalThis & { navigator?: { gpu?: unknown } };
  return typeof Worker !== "undefined" && typeof MessageChannel !== "undefined" && typeof OffscreenCanvas !== "undefined" &&
    typeof VideoFrame !== "undefined" && !!scope.navigator?.gpu &&
    typeof HTMLCanvasElement !== "undefined" && typeof HTMLCanvasElement.prototype.transferControlToOffscreen === "function";
}

function renderServer(): DFXQueue {
  return thread ??= dedicatedThread("com.syndromatic.animationfx.render-server", renderServerChunkURL);
}

function settle(next: "ready" | "failed"): void {
  state = next;
  if (next === "failed") void prewarmBrowserAFXWebGPU();
  const targets = [...waiting];
  waiting.clear();
  for (const target of targets) target.renderServerSettled();
}

/** Starts the render server's device. Where it cannot draw, warms the main thread's WebGPU device instead. */
export function prewarmAFXRenderServer(): void {
  if (state !== "idle") return;
  if (!supported()) { state = "failed"; void prewarmBrowserAFXWebGPU(); return; }
  state = "starting";
  submitDedicatedThreadJob(renderServer(), {
    appId: null, closureId: afxRenderServerStartClosureId, captures: [], qos: DFXQoS.userInteractive, queueKey: thread,
    onResult: ([drawable]) => settle(drawable === true ? "ready" : "failed"),
    onError: () => settle("failed"),
  });
}

/** True while the render server's device is starting or ready, so a canvas created now may move to it. */
export function afxRenderServerAvailable(): boolean {
  return thread !== null && (state === "starting" || state === "ready");
}

/** A renderer drawing on this thread, for a canvas the render server cannot take. */
export type AFXLocalCanvasTarget = AFXRendererTarget & {
  measureResidency(): Iterable<{ readonly key: unknown; readonly bytes: number; readonly state: "active" | "idle" }>;
  releaseIdle(targetBytes: number): number;
};

/** At most this many frames travel to the thread at once; a later one is skipped and redrawn when one lands. */
const framesInFlight = 2;

/** A canvas drawn by the render server, or here if the server has no device. */
export class BrowserAFXRenderServerTarget implements AFXRendererTarget {
  readonly #canvas: HTMLCanvasElement;
  readonly #cssLayout: boolean;
  readonly #makeLocal: () => Promise<AFXLocalCanvasTarget>;
  readonly #encoder = new AFXRenderServerEncoder();
  readonly #invalidationListeners = new Set<() => void>();
  #mode: "waiting" | "remote" | "local" = "waiting";
  #port: MessagePort | null = null;
  #local: AFXLocalCanvasTarget | null = null;
  #releaseLocal: (() => void) | null = null;
  #inFlight = 0;
  #skipped = false;
  #lost = false;
  #disposed = false;

  constructor(canvas: HTMLCanvasElement, options: Readonly<{ layout?: "css" | "layer" }>, makeLocal: () => Promise<AFXLocalCanvasTarget>) {
    if (!afxRenderServerAvailable()) throw new DOMException("The AnimationFX render server is unavailable.", "InvalidStateError");
    this.#canvas = canvas;
    this.#cssLayout = options.layout === "css";
    this.#makeLocal = makeLocal;
    if (state === "ready") this.#attach();
    else waiting.add(this);
  }

  /** Whether the canvas is drawn on another thread, so this one has no drawing to capture. */
  get drawsOffMainThread(): boolean {
    return this.#mode === "remote";
  }

  get supportsParticleBatches(): boolean {
    return this.#local ? this.#local.supportsParticleBatches === true : true;
  }

  get supportsTransformSpaces(): boolean {
    return this.#local ? this.#local.supportsTransformSpaces === true : true;
  }

  get available(): boolean {
    if (this.#disposed || this.#lost) return false;
    return this.#local ? this.#local.available !== false : true;
  }

  subscribeInvalidation(listener: () => void): () => void {
    this.#invalidationListeners.add(listener);
    return () => { this.#invalidationListeners.delete(listener); };
  }

  setViewport(viewport: AFXRendererViewport): void {
    if (this.#disposed) return;
    if (this.#local) { this.#local.setViewport?.(viewport); return; }
    // The drawing buffer belongs to the thread, which sizes it from each scene; the element keeps its CSS size.
    if (this.#cssLayout) return;
    this.#canvas.style.width = `${viewport.width}px`;
    this.#canvas.style.height = `${viewport.height}px`;
  }

  render(scene: AFXRendererScene): boolean {
    if (this.#disposed || this.#lost) return false;
    if (this.#local) return this.#local.render(scene) !== false;
    // Nothing draws yet; the renderer is asked again once the canvas has a home.
    if (this.#mode === "waiting") return false;
    if (this.#inFlight >= framesInFlight) { this.#skipped = true; return true; }
    let message: AFXRenderServerFrame | null = null;
    try {
      const encoded = this.#encoder.encode(scene);
      message = encoded.message;
      this.#port!.postMessage(message, encoded.transfer);
      this.#inFlight++;
      return true;
    } catch (error) {
      if (message) AFXRenderServerEncoder.discard(message);
      throw error;
    }
  }

  *measureResidency(): Iterable<{ readonly key: unknown; readonly bytes: number; readonly state: "active" | "idle" }> {
    // Once moved, the thread holds the canvas's GPU memory.
    if (this.#local) yield* this.#local.measureResidency();
  }

  releaseIdle(targetBytes: number): number {
    return this.#local ? this.#local.releaseIdle(targetBytes) : 0;
  }

  /** The render server's device has started or failed. */
  renderServerSettled(): void {
    if (this.#disposed || this.#mode !== "waiting") return;
    if (state === "ready") { this.#attach(); this.#invalidate(); return; }
    this.#mode = "local";
    void this.#makeLocal().then(local => {
      if (this.#disposed) { local.dispose(); return; }
      this.#local = local;
      this.#releaseLocal = local.subscribeInvalidation?.(() => this.#invalidate()) ?? null;
      this.#invalidate();
    }, () => this.#markLost());
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    waiting.delete(this);
    this.#invalidationListeners.clear();
    this.#releaseLocal?.();
    this.#local?.dispose();
    if (this.#port) {
      this.#port.postMessage({ kind: "dispose" });
      this.#port.close();
    }
  }

  #attach(): void {
    this.#mode = "remote";
    const offscreen = this.#canvas.transferControlToOffscreen();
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
