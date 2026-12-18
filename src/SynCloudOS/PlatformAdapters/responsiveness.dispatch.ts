/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { registerPlatformDispatchClosures } from "../../FX/DispatchFX/internal/pool/platformClosures";
import { createResponsivenessProbe } from "./responsivenessProbe";
import { responsivenessHeartbeatClosureId } from "./responsivenessHeartbeat";

registerPlatformDispatchClosures({
  /**
   * Pings the main thread once a second over the port and reports a stall when the replies stop. It runs off
   * the main thread, so it measures a hung main thread however its time is divided into tasks. The job lasts
   * until the main thread sends "stop", on its own dedicated thread.
   */
  [responsivenessHeartbeatClosureId]: (port: MessagePort) => new Promise<void>(resolve => {
    const probe = createResponsivenessProbe();
    const timer = setInterval(() => { for (const message of probe.tick(performance.now())) port.postMessage(message); }, 1000);
    port.onmessage = ({ data }) => {
      if (!data || typeof data !== "object") return;
      if (data.kind === "stop") { clearInterval(timer); port.close(); resolve(); return; }
      if (!Number.isInteger(data.epoch)) return;
      if (data.kind === "state" && typeof data.visible === "boolean") probe.reset(data.visible, data.epoch, performance.now());
      else if (data.kind === "pong" && Number.isInteger(data.id)) probe.acknowledge(data.epoch, data.id, performance.now());
    };
    port.postMessage({ kind: "ready" });
  }),
});
