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

import { expect, it } from "vitest";
import { AFXTransform3D } from "../../../src/FX/AnimationFX/AFXTransform3D";
import { GFXImage } from "../../../src/FX/GraphicsFX/GFXImage";
import { BrowserAFXWebGPURenderer } from "../../../src/SynCloudOS/PlatformAdapters/BrowserAFXWebGPURenderer";

type Attachment = { loadOp: string; storeOp: string; resolveTarget?: unknown };

/** A device that records render passes and accepts everything else. */
function recordingDevice() {
  const passes: Attachment[] = [];
  const object = () => ({ createView: () => ({}), destroy() {} });
  const device = {
    createShaderModule: () => ({}), createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}),
    createSampler: () => ({}), createTexture: object, createBuffer: object, createBindGroup: () => ({}),
    createRenderPipeline: () => ({}), importExternalTexture: () => ({}),
    queue: { writeTexture() {}, writeBuffer() {}, submit() {} },
    lost: new Promise(() => {}),
    createCommandEncoder: () => ({
      beginRenderPass: (descriptor: { colorAttachments: Attachment[] }) => {
        passes.push(descriptor.colorAttachments[0]!);
        return { setVertexBuffer() {}, setPipeline() {}, setBindGroup() {}, draw() {}, end() {} };
      },
      finish: () => ({}),
    }),
  };
  const context = { configure() {}, getCurrentTexture: object };
  const canvas = { width: 0, height: 0, style: {}, getContext: () => context };
  return { device, canvas, passes };
}

const pixel = new GFXImage({ width: 1, height: 1, alpha: "straight", colourSpace: "srgb",
  data: new Uint8Array([255, 255, 255, 255]) });

const quad = (depthContext: number, edgeAntialiasingMask: number) => ({
  content: pixel, transform: AFXTransform3D.translation(10, 10, 0),
  bounds: { x: 0, y: 0, width: 20, height: 20 }, uv: { x: 0, y: 0, width: 1, height: 1 },
  opacity: 1, edgeAntialiasingMask, depthContext,
});

it("keeps multisampled colour between depth-context passes", () => {
  const { device, canvas, passes } = recordingDevice();
  const renderer = new BrowserAFXWebGPURenderer(canvas as never, { device: device as never, format: "bgra8unorm" });
  // The AnimationFX dismissal: the wall in its 3D context, then sprites with
  // antialiased edges in the overlay. Sprites switch the target to 4x MSAA.
  renderer.render({ width: 100, height: 100, quads: [quad(1, 0), quad(2, 15)] } as never);
  expect(passes).toHaveLength(2);
  expect(passes[0]!.resolveTarget).toBeDefined();
  expect(passes[0]!.loadOp).toBe("clear");
  expect(passes[1]!.loadOp).toBe("load");
  // A discarded multisample buffer on the first pass loses the wall before the second pass loads it;
  // the final pass resolves directly to swapchain and discards MSAA to save TBDR tile memory bandwidth.
  expect(passes[0]!.storeOp).toBe("store");
  expect(passes[1]!.storeOp).toBe("discard");
});
