/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * DispatchFX platform chunk: the AnimationFX render server. Loaded into its dedicated DispatchFX thread, it
 * owns a WebGPU device and draws each attached canvas from the scene changes the main thread sends.
 */

import { registerPlatformDispatchClosures } from "../../FX/DispatchFX/internal/pool/platformClosures";
import { BrowserAFXWebGPURenderer, prewarmBrowserAFXWebGPU } from "./BrowserAFXWebGPURenderer";
import { AFXRenderServerDecoder, AFXRenderServerEncoder, type AFXRenderServerFrame } from "./afxRenderServerScene";
import { afxRenderServerAttachClosureId, afxRenderServerStartClosureId } from "./afxRenderServerClosures";

registerPlatformDispatchClosures({
  /** Brings up the thread's WebGPU device; true when the thread can draw. */
  [afxRenderServerStartClosureId]: async () => (await prewarmBrowserAFXWebGPU()) !== null,

  /** Draws one canvas, moved here from the main thread, for as long as its port is open. Returns at once. */
  [afxRenderServerAttachClosureId]: async (canvas: OffscreenCanvas, port: MessagePort) => {
    const state = await prewarmBrowserAFXWebGPU();
    if (!state) throw new DOMException("The render server has no WebGPU device.", "NotSupportedError");
    // The canvas element stays with the main thread, which sizes it with CSS.
    const renderer = new BrowserAFXWebGPURenderer(canvas as unknown as HTMLCanvasElement, state, { layout: "css" });
    const decoder = new AFXRenderServerDecoder();
    let open = true;
    void state.device.lost.then(() => { if (open) port.postMessage({ kind: "lost" }); });
    port.onmessage = ({ data }: MessageEvent<AFXRenderServerFrame | { kind: "dispose" }>) => {
      if (!data || typeof data !== "object") return;
      if (!open) {
        if (data.kind === "frame") AFXRenderServerEncoder.discard(data);
        return;
      }
      if (data.kind === "dispose") {
        open = false;
        renderer.dispose();
        decoder.dispose();
        port.close();
        return;
      }
      if (data.kind !== "frame") return;
      try {
        const presented = renderer.render(decoder.decode(data));
        port.postMessage({ kind: presented ? "presented" : "lost" });
      } catch (error) {
        AFXRenderServerEncoder.discard(data);
        port.postMessage({ kind: "error", message: error instanceof Error ? error.message : String(error) });
      }
    };
  },
});
