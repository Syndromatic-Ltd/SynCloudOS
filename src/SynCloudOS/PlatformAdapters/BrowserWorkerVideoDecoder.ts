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

import { MEFXSampleTimingInfo } from "../../FX/MediaFX/MEFXSampleTimingInfo";
import { MEFXTime } from "../../FX/MediaFX/MEFXTime";
import type {
  VFXCodecCapabilityProbe,
  VFXDecoderConfig,
} from "../../FX/VideoFX/VFXCodecCapabilities";
import type { VFXContainerReadLimits, VFXContainerReadResult } from "../../FX/VideoFX/VFXContainerReader";
import type { VFXDecoderBackend, VFXDecoderBackendCallbacks } from "../../FX/VideoFX/VFXDecoder";
import { VFXEncodedChunk, encodedVFXChunkData, ownedVFXEncodedChunk } from "../../FX/VideoFX/VFXEncodedChunk";
import { VFXFrame } from "../../FX/VideoFX/VFXFrame";
import { VFXPixelBuffer } from "../../FX/VideoFX/VFXPixelBuffer";
import { VFXVideoFormat } from "../../FX/VideoFX/VFXVideoFormat";
import { setWebMWorkerDemuxer } from "../../FX/VideoFX/backends/VFXWebMContainerBackend";
import { BrowserVideoDecoder } from "./BrowserVideoDecoder";
import type { VideoDecodeWorkerRequest, VideoDecodeWorkerResponse } from "./video-decode.worker";
import videoDecodeWorkerURL from "./video-decode.worker.ts?worker&url";

interface ActiveDecoderListener {
  readonly generation: () => number;
  readonly outputStorage: "pixels" | "video-surface";
  readonly onFrame: (frame: VideoFrame, timestamp: number, duration: number | null) => void;
  readonly onPixels: (width: number, height: number, pixels: ArrayBuffer, timestamp: number, duration: number | null) => void;
  readonly onError: (error: Error) => void;
}

interface PendingRpc<T> {
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

function reconstructError(payload: Readonly<{ name: string; message: string }>): Error {
  if (payload.name === "RangeError") return new RangeError(payload.message);
  if (payload.name === "TypeError") return new TypeError(payload.message);
  if (payload.name !== "Error") return new DOMException(payload.message, payload.name);
  return new Error(payload.message);
}

class SharedVideoDecodeWorkerHost {
  #worker: Worker | null = null;
  #failed = false;
  #nextDecoderId = 1;
  #nextRequestId = 1;
  readonly #decoders = new Map<number, ActiveDecoderListener>();
  readonly #flushRequests = new Map<number, PendingRpc<void>>();
  readonly #demuxRequests = new Map<number, PendingRpc<VFXContainerReadResult>>();

  get available(): boolean {
    if (this.#failed) return false;
    return typeof Worker === "function" && typeof globalThis.VideoDecoder === "function" && typeof videoDecodeWorkerURL === "string" && videoDecodeWorkerURL.length > 0;
  }

  ensureWorker(): Worker | null {
    if (this.#worker) return this.#worker;
    if (!this.available) return null;
    try {
      const worker = new Worker(videoDecodeWorkerURL, { type: "module", name: "syncloudos-video-decode" });
      worker.onmessage = (event: MessageEvent<VideoDecodeWorkerResponse>) => this.#onMessage(event.data);
      worker.onerror = (event) => {
        const message = event instanceof ErrorEvent && event.message ? event.message : "Video decode worker failed.";
        this.#failWorker(new DOMException(message, "InvalidStateError"));
      };
      this.#worker = worker;
      return worker;
    } catch {
      this.#failed = true;
      return null;
    }
  }

  allocateDecoderId(): number {
    return this.#nextDecoderId++;
  }

  registerDecoder(decoderId: number, listener: ActiveDecoderListener): void {
    this.#decoders.set(decoderId, listener);
  }

  unregisterDecoder(decoderId: number): void {
    this.#decoders.delete(decoderId);
  }

  post(request: VideoDecodeWorkerRequest, transfer?: Transferable[]): boolean {
    const worker = this.ensureWorker();
    if (!worker) return false;
    if (transfer && transfer.length > 0) worker.postMessage(request, transfer);
    else worker.postMessage(request);
    return true;
  }

  flush(decoderId: number, generation: number): Promise<void> {
    const worker = this.ensureWorker();
    if (!worker) return Promise.reject(new DOMException("Video decode worker is unavailable.", "InvalidStateError"));
    const requestId = this.#nextRequestId++;
    return new Promise<void>((resolve, reject) => {
      this.#flushRequests.set(requestId, { resolve, reject });
      worker.postMessage({ op: "flush", decoderId, generation, requestId } satisfies VideoDecodeWorkerRequest);
    });
  }

  demuxWebM(bytes: Uint8Array, limits: VFXContainerReadLimits, signal?: AbortSignal): Promise<VFXContainerReadResult> {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException("Video container import aborted.", "AbortError"));
    const worker = this.ensureWorker();
    if (!worker) return Promise.reject(new DOMException("Video decode worker is unavailable.", "NotSupportedError"));
    const requestId = this.#nextRequestId++;
    return new Promise<VFXContainerReadResult>((resolve, reject) => {
      const onAbort = () => {
        this.#demuxRequests.delete(requestId);
        reject(signal?.reason ?? new DOMException("Video container import aborted.", "AbortError"));
      };
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      this.#demuxRequests.set(requestId, {
        resolve: (value) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(value);
        },
        reject: (error) => {
          signal?.removeEventListener("abort", onAbort);
          reject(error);
        },
      });
      // Structured-clone keeps caller-owned segment cache bytes intact while
      // running all EBML parsing and chunk extraction off the main thread.
      worker.postMessage({ op: "demux-webm", requestId, bytes, limits } satisfies VideoDecodeWorkerRequest);
    });
  }

  #onMessage(msg: VideoDecodeWorkerResponse): void {
    if (!msg || typeof msg !== "object") return;
    switch (msg.op) {
      case "frame": {
        const listener = this.#decoders.get(msg.decoderId);
        if (!listener || listener.generation() !== msg.generation) {
          msg.frame.close();
          return;
        }
        listener.onFrame(msg.frame, msg.timestamp, msg.duration);
        break;
      }
      case "pixels": {
        const listener = this.#decoders.get(msg.decoderId);
        if (!listener || listener.generation() !== msg.generation) return;
        listener.onPixels(msg.width, msg.height, msg.pixels, msg.timestamp, msg.duration);
        break;
      }
      case "decoder-error": {
        const listener = this.#decoders.get(msg.decoderId);
        if (!listener || listener.generation() !== msg.generation) return;
        listener.onError(reconstructError(msg.error));
        break;
      }
      case "flushed": {
        const pending = this.#flushRequests.get(msg.requestId);
        if (!pending) return;
        this.#flushRequests.delete(msg.requestId);
        if (msg.ok) pending.resolve();
        else pending.reject(reconstructError(msg.error));
        break;
      }
      case "demuxed-webm": {
        const pending = this.#demuxRequests.get(msg.requestId);
        if (!pending) return;
        this.#demuxRequests.delete(msg.requestId);
        if (!msg.ok) {
          pending.reject(reconstructError(msg.error));
          return;
        }
        try {
          const packed = new Uint8Array(msg.packedData);
          const chunks: VFXEncodedChunk[] = new Array(msg.chunks.length);
          for (let i = 0; i < msg.chunks.length; i++) {
            const meta = msg.chunks[i]!;
            const timing = new MEFXSampleTimingInfo({
              presentationTime: MEFXTime.finite(BigInt(meta.timestampUs), 1_000_000),
              duration: meta.durationUs === null ? null : MEFXTime.finite(BigInt(meta.durationUs), 1_000_000),
            });
            chunks[i] = ownedVFXEncodedChunk({
              type: meta.type,
              timing,
              data: packed.subarray(meta.offset, meta.offset + meta.byteLength),
              discardPaddingNanoseconds: meta.discardPaddingNs,
            });
          }
          pending.resolve(Object.freeze({
            container: msg.container,
            track: Object.freeze({ ...msg.track }),
            chunks: Object.freeze(chunks),
            seekIndex: Object.freeze(msg.seekIndex.map(point => Object.freeze({ ...point }))),
          }));
        } catch (error) {
          pending.reject(error);
        }
        break;
      }
    }
  }

  #failWorker(error: Error): void {
    this.#failed = true;
    const worker = this.#worker;
    this.#worker = null;
    try { worker?.terminate(); } catch { /* best-effort */ }
    for (const pending of this.#flushRequests.values()) pending.reject(error);
    this.#flushRequests.clear();
    for (const pending of this.#demuxRequests.values()) pending.reject(error);
    this.#demuxRequests.clear();
    for (const listener of this.#decoders.values()) listener.onError(error);
    this.#decoders.clear();
  }
}

const sharedWorkerHost = new SharedVideoDecodeWorkerHost();

/** Registers the shared browser video decode worker for off-thread WebM EBML demuxing. */
export function registerBrowserWebMWorkerDemuxer(): void {
  if (!sharedWorkerHost.available) return;
  setWebMWorkerDemuxer((bytes, limits, signal) => sharedWorkerHost.demuxWebM(bytes, limits, signal));
}

/**
 * WebCodecs VideoDecoder backend that runs native decode on a dedicated module
 * worker and transfers decoded VideoFrames back zero-copy. Falls back cleanly
 * to the in-thread BrowserVideoDecoder when Workers are unavailable.
 */
export class BrowserWorkerVideoDecoder implements VFXDecoderBackend, VFXCodecCapabilityProbe {
  readonly #options: Readonly<{ outputStorage?: "pixels" | "video-surface" }>;
  #fallback: BrowserVideoDecoder | null = null;
  #decoderId: number | null = null;
  #generation = 0;
  #configured = false;
  #disposed = false;
  #queueSize = 0;

  constructor(options: Readonly<{ outputStorage?: "pixels" | "video-surface" }> = {}) {
    this.#options = options;
    if (!sharedWorkerHost.available) {
      this.#fallback = new BrowserVideoDecoder(options);
    }
  }

  get decodeQueueSize(): number {
    return this.#fallback ? this.#fallback.decodeQueueSize : this.#queueSize;
  }

  async queryDecoder(config: VFXDecoderConfig): Promise<Readonly<{
    supported: boolean;
    config?: Partial<VFXDecoderConfig>;
    reason?: string;
  }>> {
    const probe = this.#fallback ?? new BrowserVideoDecoder(this.#options);
    return probe.queryDecoder(config);
  }

  configure(config: VFXDecoderConfig, callbacks: VFXDecoderBackendCallbacks): void {
    if (this.#disposed) throw new DOMException("Video decoder backend is disposed.", "InvalidStateError");
    if (this.#fallback) {
      this.#fallback.configure(config, callbacks);
      return;
    }
    if (!sharedWorkerHost.ensureWorker()) {
      this.#fallback = new BrowserVideoDecoder(this.#options);
      this.#fallback.configure(config, callbacks);
      return;
    }

    const outputStorage = this.#options.outputStorage ?? "pixels";
    if (this.#decoderId === null) this.#decoderId = sharedWorkerHost.allocateDecoderId();
    const decoderId = this.#decoderId;
    const generation = ++this.#generation;
    this.#queueSize = 0;

    sharedWorkerHost.registerDecoder(decoderId, {
      generation: () => this.#generation,
      outputStorage,
      onFrame: (nativeFrame, timestamp, duration) => {
        if (this.#disposed || generation !== this.#generation) {
          nativeFrame.close();
          return;
        }
        this.#queueSize = Math.max(0, this.#queueSize - 1);
        let frame: VFXFrame;
        try {
          frame = VFXFrame.fromVideoFrame(nativeFrame, new MEFXSampleTimingInfo({
            presentationTime: MEFXTime.finite(BigInt(timestamp), 1_000_000),
            duration: duration == null ? null : MEFXTime.finite(BigInt(duration), 1_000_000),
          }));
        } catch (error) {
          nativeFrame.close();
          callbacks.error(error);
          return;
        }
        nativeFrame.close();
        try { callbacks.output(frame); } catch (error) { frame.close(); callbacks.error(error); }
      },
      onPixels: (width, height, pixelsBuffer, timestamp, duration) => {
        if (this.#disposed || generation !== this.#generation) return;
        this.#queueSize = Math.max(0, this.#queueSize - 1);
        const format = new VFXVideoFormat({ codedWidth: width, codedHeight: height, pixelFormat: "rgba8", colourSpace: "srgb" });
        const pixelBuffer = new VFXPixelBuffer(format, new Uint8Array(pixelsBuffer));
        let frame: VFXFrame;
        try {
          frame = new VFXFrame({
            pixels: pixelBuffer,
            timing: new MEFXSampleTimingInfo({
              presentationTime: MEFXTime.finite(BigInt(timestamp), 1_000_000),
              duration: duration == null ? null : MEFXTime.finite(BigInt(duration), 1_000_000),
            }),
          });
        } finally {
          pixelBuffer.close();
        }
        try { callbacks.output(frame); } catch (error) { frame.close(); callbacks.error(error); }
      },
      onError: (error) => {
        if (this.#disposed || generation !== this.#generation) return;
        this.#configured = false;
        this.#queueSize = 0;
        callbacks.error(error);
      },
    });

    sharedWorkerHost.post({ op: "configure", decoderId, generation, config, outputStorage });
    this.#configured = true;
  }

  decode(chunk: VFXEncodedChunk): void {
    if (this.#disposed) throw new DOMException("Video decoder backend is disposed.", "InvalidStateError");
    if (this.#fallback) {
      this.#fallback.decode(chunk);
      return;
    }
    if (!this.#configured || this.#decoderId === null)
      throw new DOMException("Video decoder backend is not configured.", "InvalidStateError");
    if (!(chunk instanceof VFXEncodedChunk)) throw new TypeError("Browser video decode requires a VFXEncodedChunk.");
    const timing = chunk.webCodecsTiming();
    this.#queueSize += 1;
    sharedWorkerHost.post({
      op: "decode",
      decoderId: this.#decoderId,
      generation: this.#generation,
      type: chunk.type,
      timestamp: timing.timestampMicroseconds,
      duration: timing.durationMicroseconds,
      data: encodedVFXChunkData(chunk),
    });
  }

  async flush(): Promise<void> {
    if (this.#disposed) throw new DOMException("Video decoder backend is disposed.", "InvalidStateError");
    if (this.#fallback) return this.#fallback.flush();
    if (!this.#configured || this.#decoderId === null)
      throw new DOMException("Video decoder backend is not configured.", "InvalidStateError");
    await sharedWorkerHost.flush(this.#decoderId, this.#generation);
  }

  reset(): void {
    if (this.#disposed) throw new DOMException("Video decoder backend is disposed.", "InvalidStateError");
    if (this.#fallback) {
      this.#fallback.reset();
      return;
    }
    this.#generation += 1;
    this.#configured = false;
    this.#queueSize = 0;
    if (this.#decoderId !== null) {
      sharedWorkerHost.post({ op: "reset", decoderId: this.#decoderId, generation: this.#generation });
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#generation += 1;
    this.#configured = false;
    this.#queueSize = 0;
    if (this.#fallback) {
      this.#fallback.dispose();
      return;
    }
    if (this.#decoderId !== null) {
      const id = this.#decoderId;
      this.#decoderId = null;
      sharedWorkerHost.unregisterDecoder(id);
      sharedWorkerHost.post({ op: "dispose", decoderId: id });
    }
  }
}
