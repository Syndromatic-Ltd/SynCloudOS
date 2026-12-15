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
import type { VFXDecoderBackend, VFXDecoderBackendCallbacks } from "../../FX/VideoFX/VFXDecoder";
import { VFXEncodedChunk, encodedVFXChunkData } from "../../FX/VideoFX/VFXEncodedChunk";
import { VFXFrame } from "../../FX/VideoFX/VFXFrame";
import { VFXPixelBuffer } from "../../FX/VideoFX/VFXPixelBuffer";
import { VFXVideoFormat } from "../../FX/VideoFX/VFXVideoFormat";

function webCodecsConfig(config: VFXDecoderConfig): VideoDecoderConfig {
  return {
    codec: config.codec,
    codedWidth: config.codedWidth,
    codedHeight: config.codedHeight,
    hardwareAcceleration: config.hardwareAcceleration,
    optimizeForLatency: config.optimizeForLatency,
  };
}

/**
 * Hardware decoders are a shared, finite device resource. Phones expose only a
 * few (an S23 Ultra runs five 1080p VP9 sessions beside a 4K stream), and a
 * session past the limit fails with an ordinary decoding error rather than
 * falling back. The ledger learns the limit from the first such failure, in
 * decoded pixels, and starts later sessions past it in software.
 */
const hardwareLedger = {
  live: new Set<BrowserVideoDecoder>(),
  pixels(): number { let total = 0; for (const decoder of this.live) total += decoder.hardwarePixels; return total; },
  learnedLimitPixels: null as number | null,
};

const hardwareLimitListeners = new Set<() => void>();

/** Called when the page learns, or lowers, its hardware decoder limit. */
export function subscribeBrowserHardwareDecoderLimit(listener: () => void): () => void {
  hardwareLimitListeners.add(listener);
  return () => hardwareLimitListeners.delete(listener);
}

/** Test hook: forget what the page learned about its hardware decoders. */
export function resetBrowserHardwareDecoderLedger(): void {
  hardwareLedger.live.clear();
  hardwareLedger.learnedLimitPixels = null;
}

/** Inputs since the last keyframe, kept to replay into a software decoder. */
const MAXIMUM_REPLAY_CHUNKS = 120;

function unavailableError(): DOMException {
  return new DOMException("WebCodecs VideoDecoder is unavailable in this browser.", "NotSupportedError");
}

function decoderConstructor(): typeof VideoDecoder | null {
  return typeof globalThis.VideoDecoder === "function" ? globalThis.VideoDecoder : null;
}

async function copyFrame(frame: VideoFrame): Promise<VFXFrame> {
  const width = frame.codedWidth;
  const height = frame.codedHeight;
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0)
    throw new RangeError("Decoded video frame dimensions are invalid.");

  let dense: Uint8Array;
  if (frame.format === "RGBA") {
    const options: VideoFrameCopyToOptions = { format: "RGBA" };
    const allocationSize = frame.allocationSize(options);
    if (!Number.isSafeInteger(allocationSize) || allocationSize <= 0)
      throw new RangeError("Decoded video frame allocation size is invalid.");
    const copied = new Uint8Array(allocationSize);
    const layout = await frame.copyTo(copied, options);
    const plane = layout[0];
    if (!plane) throw new RangeError("Decoded video frame did not return an RGBA plane layout.");
    const rowBytes = width * 4;
    if (plane.stride < rowBytes || plane.offset < 0 || plane.offset + (height - 1) * plane.stride + rowBytes > copied.byteLength)
      throw new RangeError("Decoded video frame returned an invalid RGBA plane layout.");
    dense = new Uint8Array(rowBytes * height);
    for (let y = 0; y < height; y += 1) {
      const source = plane.offset + y * plane.stride;
      dense.set(copied.subarray(source, source + rowBytes), y * rowBytes);
    }
  } else {
    // Canvas performs the native frame's colour conversion. copyTo's optional
    // format conversion is not implemented by every WebCodecs host; a YUV
    // plane layout must never be interpreted as packed RGBA pixels.
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { colorSpace: "srgb", willReadFrequently: true });
    if (!context) throw new DOMException("Decoded video frame colour conversion is unavailable.", "NotSupportedError");
    context.drawImage(frame, 0, 0, width, height);
    const data = context.getImageData(0, 0, width, height).data;
    dense = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  const format = new VFXVideoFormat({ codedWidth: width, codedHeight: height, pixelFormat: "rgba8", colourSpace: "srgb" });
  const pixels = new VFXPixelBuffer(format, dense);
  try {
    const duration = frame.duration == null ? null : MEFXTime.finite(BigInt(frame.duration), 1_000_000);
    const timing = new MEFXSampleTimingInfo({
      presentationTime: MEFXTime.finite(BigInt(frame.timestamp), 1_000_000),
      duration,
    });
    return new VFXFrame({ pixels, timing });
  } finally {
    pixels.close();
  }
}

export class BrowserVideoDecoder implements VFXDecoderBackend, VFXCodecCapabilityProbe {
  #decoder: VideoDecoder | null = null;
  #generation = 0;
  #disposed = false;
  #config: VFXDecoderConfig | null = null;
  #callbacks: VFXDecoderBackendCallbacks | null = null;
  #software = false;
  #replay: EncodedVideoChunk[] | null = null;
  /** Timestamps delivered since the last keyframe; a replay does not repeat them. */
  readonly #delivered = new Set<number>();
  #suppress: Set<number> | null = null;
  /** Pixels per frame this session holds of the device's hardware decoders. */
  hardwarePixels = 0;
  readonly #pendingConversions = new Set<Promise<void>>();

  constructor(private readonly options: Readonly<{
    outputStorage?: "pixels" | "video-surface";
    /**
     * Streams at or below this many pixels a frame decode in software when the
     * caller left the choice open, keeping the device's few hardware decoders
     * for the streams that need them. Phones set it; a small VP9 stream costs
     * their CPU little.
     */
    softwareAtOrBelowPixels?: number;
  }> = {}) {}

  get decodeQueueSize(): number {
    return this.#decoder?.decodeQueueSize ?? 0;
  }

  async queryDecoder(config: VFXDecoderConfig): Promise<Readonly<{
    supported: boolean;
    config?: Partial<VFXDecoderConfig>;
    reason?: string;
  }>> {
    const Constructor = decoderConstructor();
    if (!Constructor || typeof Constructor.isConfigSupported !== "function")
      return Object.freeze({ supported: false, reason: "webcodecs-video-unavailable" });
    try {
      const result = await Constructor.isConfigSupported(webCodecsConfig(config));
      return Object.freeze({
        supported: result.supported === true,
        config: result.config ? Object.freeze({
          codec: result.config.codec,
          codedWidth: result.config.codedWidth ?? config.codedWidth,
          codedHeight: result.config.codedHeight ?? config.codedHeight,
          hardwareAcceleration: result.config.hardwareAcceleration ?? config.hardwareAcceleration,
          optimizeForLatency: result.config.optimizeForLatency ?? config.optimizeForLatency,
        }) : config,
        ...(result.supported === true ? {} : { reason: "unsupported-configuration" }),
      });
    } catch (error) {
      return Object.freeze({
        supported: false,
        reason: error instanceof Error && error.message ? error.message : "unsupported-configuration",
      });
    }
  }

  configure(config: VFXDecoderConfig, callbacks: VFXDecoderBackendCallbacks): void {
    if (this.#disposed) throw new DOMException("Video decoder backend is disposed.", "InvalidStateError");
    const Constructor = decoderConstructor();
    if (!Constructor) throw unavailableError();
    this.#closeNativeDecoder();
    this.#config = config;
    this.#callbacks = callbacks;
    this.#replay = [];
    this.#delivered.clear();
    this.#suppress = null;
    const pixels = config.codedWidth * config.codedHeight;
    const limit = hardwareLedger.learnedLimitPixels;
    // Only a caller that left the choice open is moved to software.
    const open = config.hardwareAcceleration !== "prefer-hardware";
    this.#software = config.hardwareAcceleration === "prefer-software" ||
      (open && pixels <= (this.options.softwareAtOrBelowPixels ?? 0)) ||
      (open && limit !== null && hardwareLedger.pixels() + pixels > limit);
    this.#open(Constructor);
  }

  #open(Constructor: typeof VideoDecoder): void {
    const config = this.#config!, callbacks = this.#callbacks!;
    const generation = ++this.#generation;
    this.hardwarePixels = this.#software ? 0 : config.codedWidth * config.codedHeight;
    const decoder = new Constructor({
      output: (nativeFrame) => {
        if (generation === this.#generation) {
          if (this.#suppress?.has(nativeFrame.timestamp)) { nativeFrame.close(); return; }
          this.#delivered.add(nativeFrame.timestamp);
        }
        this.#receiveNativeFrame(nativeFrame, callbacks, generation);
      },
      error: (error) => {
        if (generation !== this.#generation || this.#disposed) return;
        if (this.#recoverInSoftware(error)) return;
        hardwareLedger.live.delete(this);
        callbacks.error(error);
      },
    });
    try {
      decoder.configure(webCodecsConfig(this.#software ? { ...config, hardwareAcceleration: "prefer-software" } : config));
      this.#decoder = decoder;
      if (this.hardwarePixels > 0) hardwareLedger.live.add(this);
    } catch (error) {
      try { decoder.close(); } catch { /* no-op */ }
      throw error;
    }
  }

  /**
   * A hardware session that fails ran out of device decoders, at start or
   * when the system reclaimed one: learn the limit and replay its inputs since
   * the last keyframe into a software session, without repeating frames.
   */
  #recoverInSoftware(error: unknown): boolean {
    const replay = this.#replay;
    if (this.#software || !replay || replay.length === 0 || this.#config?.hardwareAcceleration === "prefer-hardware") return false;
    if (!(error instanceof DOMException) || (error.name !== "EncodingError" && error.name !== "OperationError")) return false;
    const Constructor = decoderConstructor();
    if (!Constructor) return false;
    hardwareLedger.live.delete(this);
    const others = hardwareLedger.pixels();
    hardwareLedger.learnedLimitPixels = Math.min(hardwareLedger.learnedLimitPixels ?? Infinity, Math.max(others, 1));
    // Software keeps this stream; capacity tells apps to ask for fewer.
    for (const listener of [...hardwareLimitListeners]) { try { listener(); } catch { /* listeners are advisory */ } }
    this.#closeNativeDecoder();
    this.#software = true;
    this.#replay = [];
    this.#suppress = new Set(this.#delivered);
    try {
      this.#open(Constructor);
      for (const chunk of replay) this.#submit(chunk);
    } catch {
      return false;
    }
    return true;
  }

  #submit(chunk: EncodedVideoChunk): void {
    if (chunk.type === "key") { this.#replay = []; this.#delivered.clear(); }
    const replay = this.#replay;
    if (replay) {
      if (replay.length >= MAXIMUM_REPLAY_CHUNKS) this.#replay = null;
      else replay.push(chunk);
    }
    this.#decoder!.decode(chunk);
  }

  decode(chunk: VFXEncodedChunk): void {
    if (this.#disposed) throw new DOMException("Video decoder backend is disposed.", "InvalidStateError");
    const decoder = this.#decoder;
    if (!decoder || decoder.state !== "configured") throw new DOMException("Video decoder backend is not configured.", "InvalidStateError");
    if (!(chunk instanceof VFXEncodedChunk)) throw new TypeError("Browser video decode requires a VFXEncodedChunk.");
    const timing = chunk.webCodecsTiming();
    this.#submit(new EncodedVideoChunk({
      type: chunk.type,
      timestamp: timing.timestampMicroseconds,
      ...(timing.durationMicroseconds === null ? {} : { duration: timing.durationMicroseconds }),
      // EncodedVideoChunk snapshots synchronously at the host boundary. Its
      // input is already framework-owned immutable storage; an intermediate
      // public copyData() allocation only duplicates the same compressed bytes.
      data: encodedVFXChunkData(chunk),
    }));
  }

  async flush(): Promise<void> {
    if (this.#disposed) throw new DOMException("Video decoder backend is disposed.", "InvalidStateError");
    const decoder = this.#decoder;
    if (!decoder || decoder.state !== "configured") throw new DOMException("Video decoder backend is not configured.", "InvalidStateError");
    try {
      await decoder.flush();
    } catch (error) {
      // A session moved to software has replayed its inputs: flush that one.
      const replacement = this.#decoder;
      if (!replacement || replacement === decoder || replacement.state !== "configured") throw error;
      await replacement.flush();
    }
    const conversions = [...this.#pendingConversions];
    if (conversions.length > 0) await Promise.all(conversions);
  }

  reset(): void {
    if (this.#disposed) throw new DOMException("Video decoder backend is disposed.", "InvalidStateError");
    this.#generation += 1;
    const decoder = this.#decoder;
    if (decoder && decoder.state !== "closed") decoder.reset();
    // Inputs after a reset start again from a keyframe.
    this.#replay = [];
    this.#delivered.clear();
    this.#suppress = null;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#generation += 1;
    this.#closeNativeDecoder();
  }

  #receiveNativeFrame(nativeFrame: VideoFrame, callbacks: VFXDecoderBackendCallbacks, generation: number): void {
    if (generation !== this.#generation || this.#disposed) {
      nativeFrame.close();
      return;
    }
    if (this.options.outputStorage === "video-surface") {
      let frame: VFXFrame;
      try {
        const duration = nativeFrame.duration == null ? null : MEFXTime.finite(BigInt(nativeFrame.duration), 1_000_000);
        frame = VFXFrame.fromVideoFrame(nativeFrame, new MEFXSampleTimingInfo({
          presentationTime: MEFXTime.finite(BigInt(nativeFrame.timestamp), 1_000_000),
          duration,
        }));
      } catch (error) {
        nativeFrame.close();
        callbacks.error(error);
        return;
      }
      nativeFrame.close();
      try { callbacks.output(frame); } catch (error) { frame.close(); callbacks.error(error); }
      return;
    }
    const conversion = copyFrame(nativeFrame).then(
      (frame) => {
        if (generation !== this.#generation || this.#disposed) {
          frame.close();
          return;
        }
        callbacks.output(frame);
      },
      (error) => {
        if (generation === this.#generation && !this.#disposed) callbacks.error(error);
      },
    ).finally(() => {
      nativeFrame.close();
      this.#pendingConversions.delete(conversion);
    });
    this.#pendingConversions.add(conversion);
  }

  #closeNativeDecoder(): void {
    hardwareLedger.live.delete(this);
    const decoder = this.#decoder;
    this.#decoder = null;
    if (!decoder || decoder.state === "closed") return;
    try { decoder.close(); } catch { /* close is best-effort during replacement/disposal */ }
  }
}
