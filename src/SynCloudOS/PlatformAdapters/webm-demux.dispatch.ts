/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * DispatchFX platform chunk: WebM demuxing on the platform's demux thread.
 * Loaded into a DispatchFX pool worker, where it registers its closure.
 */

import type { VFXContainerReadLimits } from "../../FX/VideoFX/VFXContainerReader";
import { VFXWebMContainerBackend } from "../../FX/VideoFX/backends/VFXWebMContainerBackend";
import { packWebMDemuxResult } from "../../FX/VideoFX/backends/webmDemuxTransfer";
import { registerPlatformDispatchClosures } from "../../FX/DispatchFX/internal/pool/platformClosures";
import { webmDemuxClosureId } from "./webmDemuxClosure";

const backend = new VFXWebMContainerBackend();

registerPlatformDispatchClosures({
  [webmDemuxClosureId]: (bytes: Uint8Array, limits: VFXContainerReadLimits) => {
    const reader = backend.createReader(limits);
    reader.push(bytes);
    return packWebMDemuxResult(reader.finish());
  },
});
