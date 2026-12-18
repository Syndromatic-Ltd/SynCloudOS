/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { MEFXSampleTimingInfo } from "../../MediaFX/MEFXSampleTimingInfo";
import { MEFXTime } from "../../MediaFX/MEFXTime";
import type { VFXContainerReadResult, VFXContainerSeekPoint } from "../VFXContainerReader";
import type { VFXContainerTrack } from "../VFXContainerWriter";
import { encodedVFXChunkData, ownedVFXEncodedChunk, type VFXEncodedChunk, type VFXEncodedChunkType } from "../VFXEncodedChunk";

interface PackedChunk {
  readonly offset: number;
  readonly byteLength: number;
  readonly type: VFXEncodedChunkType;
  readonly timestampUs: number;
  readonly durationUs: number | null;
  readonly discardPaddingNs: number;
}

/**
 * A demuxed container in a form that crosses a thread boundary: plain data,
 * with every packet in one buffer so the result transfers instead of copying.
 */
export interface PackedWebMDemuxResult {
  readonly container: string;
  readonly track: VFXContainerTrack;
  readonly seekIndex: readonly VFXContainerSeekPoint[];
  readonly packedData: ArrayBuffer;
  readonly chunks: readonly PackedChunk[];
}

export function packWebMDemuxResult(result: VFXContainerReadResult): PackedWebMDemuxResult {
  const data = result.chunks.map(chunk => encodedVFXChunkData(chunk));
  const packed = new Uint8Array(data.reduce((sum, bytes) => sum + bytes.byteLength, 0));
  let offset = 0;
  const chunks = result.chunks.map((chunk, index): PackedChunk => {
    const bytes = data[index]!;
    packed.set(bytes, offset);
    const timing = chunk.webCodecsTiming();
    const entry = { offset, byteLength: bytes.byteLength, type: chunk.type, timestampUs: timing.timestampMicroseconds,
      durationUs: timing.durationMicroseconds, discardPaddingNs: chunk.discardPaddingNanoseconds };
    offset += bytes.byteLength;
    return entry;
  });
  return { container: result.container, track: { ...result.track }, seekIndex: result.seekIndex.map(point => ({ ...point })),
    packedData: packed.buffer, chunks };
}

export function unpackWebMDemuxResult(packed: PackedWebMDemuxResult): VFXContainerReadResult {
  const bytes = new Uint8Array(packed.packedData);
  const chunks: VFXEncodedChunk[] = packed.chunks.map(entry => ownedVFXEncodedChunk({
    type: entry.type,
    timing: new MEFXSampleTimingInfo({
      presentationTime: MEFXTime.finite(BigInt(entry.timestampUs), 1_000_000),
      duration: entry.durationUs === null ? null : MEFXTime.finite(BigInt(entry.durationUs), 1_000_000),
    }),
    data: bytes.subarray(entry.offset, entry.offset + entry.byteLength),
    discardPaddingNanoseconds: entry.discardPaddingNs,
  }));
  return Object.freeze({
    container: packed.container,
    track: Object.freeze({ ...packed.track }),
    chunks: Object.freeze(chunks),
    seekIndex: Object.freeze(packed.seekIndex.map(point => Object.freeze({ ...point }))),
  });
}
