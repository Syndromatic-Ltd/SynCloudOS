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

import { describe, expect, it } from "vitest";
import { MEFXSampleTimingInfo } from "../../../src/FX/MediaFX/MEFXSampleTimingInfo";
import { MEFXTime } from "../../../src/FX/MediaFX/MEFXTime";
import { VFXEncodedChunk } from "../../../src/FX/VideoFX/VFXEncodedChunk";
import { VFXWebMContainerBackend } from "../../../src/FX/VideoFX/backends/VFXWebMContainerBackend";
import { packWebMDemuxResult, unpackWebMDemuxResult } from "../../../src/FX/VideoFX/backends/webmDemuxTransfer";
import { createPoolWorkerHandler } from "../../../src/FX/DispatchFX/internal/pool/poolWorker";
import { registerPlatformDispatchClosures } from "../../../src/FX/DispatchFX/internal/pool/platformClosures";
import type { PoolRequestMessage, PoolResponseMessage } from "../../../src/FX/DispatchFX/internal/pool/protocol";

const limits = { maximumBufferedBytes: 1 << 20, maximumElementBytes: 1 << 20, maximumChunks: 16 };

function webm(): Uint8Array {
  const backend = new VFXWebMContainerBackend();
  const writer = backend.createWriter({ id: 1, kind: "video", codec: "vp8", codedWidth: 16, codedHeight: 16, timescale: 1_000_000 });
  const parts = [...writer.start()];
  for (let frame = 0; frame < 3; frame++) {
    const at = frame * 41_667;
    parts.push(...writer.write(new VFXEncodedChunk({
      type: frame === 0 ? "key" : "delta",
      data: Uint8Array.of(frame, 1, 2, 3),
      timing: new MEFXSampleTimingInfo({ presentationTime: MEFXTime.finite(BigInt(at), 1_000_000), duration: MEFXTime.finite(41_667n, 1_000_000) }),
    })));
  }
  const bytes = parts.map(part => new Uint8Array(part.bytes));
  const out = new Uint8Array(bytes.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of bytes) { out.set(part, offset); offset += part.byteLength; }
  return out;
}

function demux(bytes: Uint8Array) {
  const reader = new VFXWebMContainerBackend().createReader(limits);
  reader.push(bytes);
  return reader.finish();
}

describe("WebM demuxing on a DispatchFX thread", () => {
  it("survives the thread boundary as plain data in one transferable buffer", () => {
    const direct = demux(webm());
    const packed = structuredClone(packWebMDemuxResult(direct));
    const result = unpackWebMDemuxResult(packed);
    expect(result.track).toEqual(direct.track);
    expect(result.chunks.map(chunk => [chunk.type, chunk.webCodecsTiming().timestampMicroseconds, [...new Uint8Array(chunk.copyData().bytes)]]))
      .toEqual(direct.chunks.map(chunk => [chunk.type, chunk.webCodecsTiming().timestampMicroseconds, [...new Uint8Array(chunk.copyData().bytes)]]));
  });

  it("runs a platform chunk's registered closure in a pool worker", async () => {
    registerPlatformDispatchClosures({ "com.syndromatic.test.demux": (bytes: Uint8Array) => packWebMDemuxResult(demux(bytes)) });
    const responses: Array<{ message: PoolResponseMessage; transfer?: Transferable[] }> = [];
    // A platform chunk is a worker bundle: it exports nothing.
    const handler = createPoolWorkerHandler((message, transfer) => { responses.push({ message, transfer }); }, async () => ({}));
    await handler({ data: { type: "run-batch", jobs: [{ jobId: 1, closureId: "com.syndromatic.test.demux", chunkURL: "/demux.js", captures: [webm()] }] } } as MessageEvent<PoolRequestMessage>);
    const [{ message, transfer }] = responses as [{ message: PoolResponseMessage; transfer?: Transferable[] }];
    expect(message.type).toBe("result");
    expect(transfer).toHaveLength(1);
    const result = unpackWebMDemuxResult((message as Extract<PoolResponseMessage, { type: "result" }>).workerValues[0] as never);
    expect(result.chunks).toHaveLength(3);
  });

  it("keeps platform closures in the platform namespace", () => {
    expect(() => registerPlatformDispatchClosures({ "com.example.app": () => 0 })).toThrow(TypeError);
  });
});
