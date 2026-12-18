/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { DFXQueue } from "../../FX/DispatchFX/DFXQueue";
import { DFXQoS } from "../../FX/DispatchFX/DFXQoS";
import { dedicatedThread, submitDedicatedThreadJob } from "../../FX/DispatchFX/internal/pool/dedicatedThread";
import type { VFXContainerReadLimits, VFXContainerReadResult } from "../../FX/VideoFX/VFXContainerReader";
import { setWebMWorkerDemuxer } from "../../FX/VideoFX/backends/VFXWebMContainerBackend";
import { unpackWebMDemuxResult, type PackedWebMDemuxResult } from "../../FX/VideoFX/backends/webmDemuxTransfer";
import { webmDemuxClosureId } from "./webmDemuxClosure";
import webmDemuxChunkURL from "./webm-demux.dispatch.ts?worker&url";

let demuxThread: DFXQueue | null = null;

function aborted(signal?: AbortSignal): unknown {
  return signal?.reason ?? new DOMException("Video container import aborted.", "AbortError");
}

function demuxOnThread(queue: DFXQueue, bytes: Uint8Array, limits: VFXContainerReadLimits, signal?: AbortSignal): Promise<VFXContainerReadResult> {
  if (signal?.aborted) return Promise.reject(aborted(signal));
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => { if (!settled) { settled = true; reject(aborted(signal)); } };
    signal?.addEventListener("abort", onAbort, { once: true });
    const settle = (finish: () => void) => {
      signal?.removeEventListener("abort", onAbort);
      if (settled) return;
      settled = true;
      finish();
    };
    submitDedicatedThreadJob(queue, {
      appId: null,
      closureId: webmDemuxClosureId,
      // Captures are copied to the thread, so the caller's cached segment
      // stays intact; the packed result comes back transferred.
      captures: [bytes, limits],
      qos: DFXQoS.userInitiated,
      queueKey: queue,
      onResult: ([packed]) => settle(() => {
        try { resolve(unpackWebMDemuxResult(packed as PackedWebMDemuxResult)); }
        catch (error) { reject(error); }
      }),
      onError: error => settle(() => reject(error)),
    });
  });
}

/**
 * Demuxes large WebM segments on a DispatchFX dedicated thread, so parsing a
 * multi-megabyte atlas segment never lands on the main thread. Decoding stays
 * with WebCodecs, which already runs off the main thread.
 */
export function registerBrowserWebMDemuxThread(): void {
  if (demuxThread || typeof Worker === "undefined") return;
  demuxThread = dedicatedThread("com.syndromatic.videofx.webm-demux", webmDemuxChunkURL);
  const queue = demuxThread;
  setWebMWorkerDemuxer((bytes, limits, signal) => demuxOnThread(queue, bytes, limits, signal));
}
