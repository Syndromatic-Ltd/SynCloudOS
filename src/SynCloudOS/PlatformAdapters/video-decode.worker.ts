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

import type { VFXDecoderConfig } from "../../FX/VideoFX/VFXCodecCapabilities";
import type { VFXContainerReadLimits, VFXContainerSeekPoint } from "../../FX/VideoFX/VFXContainerReader";
import type { VFXContainerTrack } from "../../FX/VideoFX/VFXContainerWriter";
import { encodedVFXChunkData, type VFXEncodedChunkType } from "../../FX/VideoFX/VFXEncodedChunk";
import { VFXWebMContainerBackend } from "../../FX/VideoFX/backends/VFXWebMContainerBackend";

export type VideoDecodeWorkerRequest =
  | Readonly<{
      op: "configure";
      decoderId: number;
      generation: number;
      config: VFXDecoderConfig;
      outputStorage: "pixels" | "video-surface";
    }>
  | Readonly<{
      op: "decode";
      decoderId: number;
      generation: number;
      type: VFXEncodedChunkType;
      timestamp: number;
      duration: number | null;
      data: Uint8Array;
    }>
  | Readonly<{
      op: "flush";
      decoderId: number;
      generation: number;
      requestId: number;
    }>
  | Readonly<{
      op: "reset";
      decoderId: number;
      generation: number;
    }>
  | Readonly<{
      op: "dispose";
      decoderId: number;
    }>
  | Readonly<{
      op: "demux-webm";
      requestId: number;
      bytes: Uint8Array;
      limits: VFXContainerReadLimits;
    }>;

export interface SerializedChunkMeta {
  readonly offset: number;
  readonly byteLength: number;
  readonly type: VFXEncodedChunkType;
  readonly timestampUs: number;
  readonly durationUs: number | null;
  readonly discardPaddingNs: number;
}

export type VideoDecodeWorkerResponse =
  | Readonly<{
      op: "frame";
      decoderId: number;
      generation: number;
      frame: VideoFrame;
      timestamp: number;
      duration: number | null;
    }>
  | Readonly<{
      op: "pixels";
      decoderId: number;
      generation: number;
      width: number;
      height: number;
      timestamp: number;
      duration: number | null;
      pixels: ArrayBuffer;
    }>
  | Readonly<{
      op: "decoder-error";
      decoderId: number;
      generation: number;
      error: Readonly<{ name: string; message: string }>;
    }>
  | Readonly<{
      op: "flushed";
      requestId: number;
      ok: true;
    }>
  | Readonly<{
      op: "flushed";
      requestId: number;
      ok: false;
      error: Readonly<{ name: string; message: string }>;
    }>
  | Readonly<{
      op: "demuxed-webm";
      requestId: number;
      ok: true;
      container: string;
      track: VFXContainerTrack;
      seekIndex: readonly VFXContainerSeekPoint[];
      packedData: ArrayBuffer;
      chunks: readonly SerializedChunkMeta[];
    }>
  | Readonly<{
      op: "demuxed-webm";
      requestId: number;
      ok: false;
      error: Readonly<{ name: string; message: string }>;
    }>;

interface DecoderEntry {
  decoder: VideoDecoder | null;
  generation: number;
  outputStorage: "pixels" | "video-surface";
  readonly pendingConversions: Set<Promise<void>>;
}

const scope = globalThis as unknown as {
  postMessage(message: VideoDecodeWorkerResponse, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<VideoDecodeWorkerRequest>) => void) | null;
};

const decoders = new Map<number, DecoderEntry>();
const webmBackend = new VFXWebMContainerBackend();

function serializeError(error: unknown): Readonly<{ name: string; message: string }> {
  if (error instanceof DOMException) return { name: error.name || "Error", message: error.message };
  if (error instanceof Error) return { name: error.name || "Error", message: error.message };
  return { name: "Error", message: String(error) };
}

async function copyFrameToRGBA(frame: VideoFrame): Promise<{ width: number; height: number; pixels: ArrayBuffer }> {
  const width = frame.codedWidth;
  const height = frame.codedHeight;
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0)
    throw new RangeError("Decoded video frame dimensions are invalid.");

  let dense: Uint8Array<ArrayBuffer>;
  if (frame.format === "RGBA") {
    const options: VideoFrameCopyToOptions = { format: "RGBA" };
    const allocationSize = frame.allocationSize(options);
    const copied = new Uint8Array(allocationSize);
    const layout = await frame.copyTo(copied, options);
    const plane = layout[0];
    const rowBytes = width * 4;
    if (!plane || plane.stride < rowBytes || plane.offset < 0 || plane.offset + (height - 1) * plane.stride + rowBytes > copied.byteLength)
      throw new RangeError("Decoded video frame returned an invalid RGBA plane layout.");
    dense = new Uint8Array(rowBytes * height);
    for (let y = 0; y < height; y += 1) {
      const source = plane.offset + y * plane.stride;
      dense.set(copied.subarray(source, source + rowBytes), y * rowBytes);
    }
  } else {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { colorSpace: "srgb", willReadFrequently: true });
    if (!context) throw new DOMException("Decoded video frame colour conversion is unavailable.", "NotSupportedError");
    context.drawImage(frame, 0, 0, width, height);
    const data = context.getImageData(0, 0, width, height).data;
    dense = new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
  }
  return { width, height, pixels: dense.buffer };
}

function closeEntryDecoder(entry: DecoderEntry): void {
  const decoder = entry.decoder;
  entry.decoder = null;
  if (!decoder || decoder.state === "closed") return;
  try { decoder.close(); } catch { /* best-effort */ }
}

function handleConfigure(req: Extract<VideoDecodeWorkerRequest, { op: "configure" }>): void {
  let entry = decoders.get(req.decoderId);
  if (!entry) {
    entry = { decoder: null, generation: req.generation, outputStorage: req.outputStorage, pendingConversions: new Set() };
    decoders.set(req.decoderId, entry);
  }
  closeEntryDecoder(entry);
  entry.generation = req.generation;
  entry.outputStorage = req.outputStorage;

  const Constructor = typeof globalThis.VideoDecoder === "function" ? globalThis.VideoDecoder : null;
  if (!Constructor) {
    scope.postMessage({
      op: "decoder-error",
      decoderId: req.decoderId,
      generation: req.generation,
      error: { name: "NotSupportedError", message: "WebCodecs VideoDecoder is unavailable in worker scope." },
    });
    return;
  }

  const generation = req.generation;
  const outputStorage = req.outputStorage;
  const decoderId = req.decoderId;
  const currentEntry = entry;

  const decoder = new Constructor({
    output: (nativeFrame) => {
      if (currentEntry.generation !== generation || !decoders.has(decoderId)) {
        nativeFrame.close();
        return;
      }
      if (outputStorage === "video-surface") {
        // Zero-copy VideoFrame transfer straight back to the render/main thread.
        scope.postMessage({
          op: "frame",
          decoderId,
          generation,
          frame: nativeFrame,
          timestamp: nativeFrame.timestamp,
          duration: nativeFrame.duration,
        }, [nativeFrame as unknown as Transferable]);
        return;
      }
      const conversion = copyFrameToRGBA(nativeFrame).then(
        ({ width, height, pixels }) => {
          if (currentEntry.generation !== generation || !decoders.has(decoderId)) return;
          scope.postMessage({
            op: "pixels",
            decoderId,
            generation,
            width,
            height,
            timestamp: nativeFrame.timestamp,
            duration: nativeFrame.duration,
            pixels,
          }, [pixels]);
        },
        (error) => {
          if (currentEntry.generation === generation && decoders.has(decoderId)) {
            scope.postMessage({ op: "decoder-error", decoderId, generation, error: serializeError(error) });
          }
        },
      ).finally(() => {
        nativeFrame.close();
        currentEntry.pendingConversions.delete(conversion);
      });
      currentEntry.pendingConversions.add(conversion);
    },
    error: (error) => {
      if (currentEntry.generation !== generation || !decoders.has(decoderId)) return;
      scope.postMessage({ op: "decoder-error", decoderId, generation, error: serializeError(error) });
    },
  });

  try {
    decoder.configure({
      codec: req.config.codec,
      codedWidth: req.config.codedWidth,
      codedHeight: req.config.codedHeight,
      hardwareAcceleration: req.config.hardwareAcceleration,
      optimizeForLatency: req.config.optimizeForLatency,
    });
    currentEntry.decoder = decoder;
  } catch (error) {
    try { decoder.close(); } catch { /* best-effort */ }
    scope.postMessage({ op: "decoder-error", decoderId, generation, error: serializeError(error) });
  }
}

function handleDecode(req: Extract<VideoDecodeWorkerRequest, { op: "decode" }>): void {
  const entry = decoders.get(req.decoderId);
  if (!entry || entry.generation !== req.generation || !entry.decoder || entry.decoder.state !== "configured") return;
  try {
    entry.decoder.decode(new EncodedVideoChunk({
      type: req.type,
      timestamp: req.timestamp,
      ...(req.duration === null ? {} : { duration: req.duration }),
      data: req.data,
    }));
  } catch (error) {
    scope.postMessage({ op: "decoder-error", decoderId: req.decoderId, generation: req.generation, error: serializeError(error) });
  }
}

async function handleFlush(req: Extract<VideoDecodeWorkerRequest, { op: "flush" }>): Promise<void> {
  const entry = decoders.get(req.decoderId);
  if (!entry || entry.generation !== req.generation || !entry.decoder || entry.decoder.state !== "configured") {
    scope.postMessage({
      op: "flushed",
      requestId: req.requestId,
      ok: false,
      error: { name: "InvalidStateError", message: "Video decoder backend is not configured." },
    });
    return;
  }
  try {
    await entry.decoder.flush();
    if (entry.pendingConversions.size > 0) await Promise.all([...entry.pendingConversions]);
    scope.postMessage({ op: "flushed", requestId: req.requestId, ok: true });
  } catch (error) {
    scope.postMessage({ op: "flushed", requestId: req.requestId, ok: false, error: serializeError(error) });
  }
}

function handleDemuxWebM(req: Extract<VideoDecodeWorkerRequest, { op: "demux-webm" }>): void {
  try {
    const reader = webmBackend.createReader(req.limits);
    reader.push(req.bytes);
    const result = reader.finish();

    let totalBytes = 0;
    const rawChunks: Uint8Array[] = new Array(result.chunks.length);
    for (let i = 0; i < result.chunks.length; i++) {
      const data = encodedVFXChunkData(result.chunks[i]!);
      rawChunks[i] = data;
      totalBytes += data.byteLength;
    }

    const packed = new Uint8Array(totalBytes);
    const chunksMeta: SerializedChunkMeta[] = new Array(result.chunks.length);
    let offset = 0;
    for (let i = 0; i < result.chunks.length; i++) {
      const chunk = result.chunks[i]!;
      const data = rawChunks[i]!;
      packed.set(data, offset);
      const timing = chunk.webCodecsTiming();
      chunksMeta[i] = {
        offset,
        byteLength: data.byteLength,
        type: chunk.type,
        timestampUs: timing.timestampMicroseconds,
        durationUs: timing.durationMicroseconds,
        discardPaddingNs: chunk.discardPaddingNanoseconds,
      };
      offset += data.byteLength;
    }

    scope.postMessage({
      op: "demuxed-webm",
      requestId: req.requestId,
      ok: true,
      container: result.container,
      track: result.track,
      seekIndex: result.seekIndex,
      packedData: packed.buffer,
      chunks: chunksMeta,
    }, [packed.buffer]);
  } catch (error) {
    scope.postMessage({
      op: "demuxed-webm",
      requestId: req.requestId,
      ok: false,
      error: serializeError(error),
    });
  }
}

scope.onmessage = (event) => {
  const req = event.data;
  if (!req || typeof req !== "object") return;
  switch (req.op) {
    case "configure":
      handleConfigure(req);
      break;
    case "decode":
      handleDecode(req);
      break;
    case "flush":
      void handleFlush(req);
      break;
    case "reset": {
      const entry = decoders.get(req.decoderId);
      if (entry) {
        entry.generation = req.generation;
        if (entry.decoder && entry.decoder.state !== "closed") {
          try { entry.decoder.reset(); } catch { /* best-effort */ }
        }
      }
      break;
    }
    case "dispose": {
      const entry = decoders.get(req.decoderId);
      if (entry) {
        decoders.delete(req.decoderId);
        closeEntryDecoder(entry);
      }
      break;
    }
    case "demux-webm":
      handleDemuxWebM(req);
      break;
  }
};
