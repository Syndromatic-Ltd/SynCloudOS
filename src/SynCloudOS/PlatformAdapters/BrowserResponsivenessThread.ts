/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { DFXQoS } from "../../FX/DispatchFX/DFXQoS";
import type { DFXQueue } from "../../FX/DispatchFX/DFXQueue";
import { dedicatedThread, submitDedicatedThreadJob } from "../../FX/DispatchFX/internal/pool/dedicatedThread";
import { responsivenessHeartbeatClosureId } from "./responsivenessHeartbeat";
import responsivenessChunkURL from "./responsiveness.dispatch.ts?worker&url";

/** The heartbeat's end of the channel, shaped like the worker the recovery watchdog talks to. */
export interface ResponsivenessHeartbeat {
  postMessage(message: unknown): void;
  addEventListener(type: string, listener: (event: any) => void): void;
  removeEventListener(type: string, listener: (event: any) => void): void;
  terminate(): void;
}

let heartbeatThread: DFXQueue | null = null;

/** Starts the responsiveness heartbeat on its DispatchFX dedicated thread, or returns null without workers. */
export function startResponsivenessHeartbeat(): ResponsivenessHeartbeat | null {
  if (typeof Worker === "undefined" || typeof MessageChannel === "undefined") return null;
  heartbeatThread ??= dedicatedThread("com.syndromatic.watchdog.heartbeat", responsivenessChunkURL);
  const { port1, port2 } = new MessageChannel();
  const errorListeners = new Set<(event: any) => void>();
  let stopped = false;
  const fail = (error: Error) => {
    if (stopped) return;
    stopped = true;
    port1.close();
    const event = new ErrorEvent("error", { error, message: error.message, cancelable: true });
    for (const listener of errorListeners) listener(event);
  };
  submitDedicatedThreadJob(heartbeatThread, {
    appId: null,
    closureId: responsivenessHeartbeatClosureId,
    captures: [port2],
    transfer: [port2],
    qos: DFXQoS.default,
    queueKey: heartbeatThread,
    onResult: () => {},
    onError: fail,
  });
  port1.start();
  return {
    postMessage: message => { if (!stopped) port1.postMessage(message); },
    addEventListener(type, listener) {
      if (type === "error") errorListeners.add(listener);
      else port1.addEventListener(type, listener);
    },
    removeEventListener(type, listener) {
      if (type === "error") errorListeners.delete(listener);
      else port1.removeEventListener(type, listener);
    },
    terminate() {
      if (stopped) return;
      stopped = true;
      port1.postMessage({ kind: "stop" });
      port1.close();
    },
  };
}
