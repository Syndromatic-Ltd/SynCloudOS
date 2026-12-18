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
import { packQuadVertices } from "../../../src/SynCloudOS/PlatformAdapters/BrowserAFXCanvasRenderer";

/** A device whose vertex buffer is a real Float32Array, so the test reads what the GPU would draw. */
function mirroringDevice() {
  const writes: number[] = [];
  const buffers: { size: number; usage: number; data: Float32Array }[] = [];
  const object = () => ({ createView: () => ({}), destroy() {} });
  const device = {
    createShaderModule: () => ({}), createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}),
    createSampler: () => ({}), createTexture: object, createBindGroup: () => ({}),
    createBuffer: ({ size, usage }: { size: number; usage: number }) => { const b = { size, usage, data: new Float32Array(size / 4), destroy() {} }; buffers.push(b); return b; },
    createRenderPipeline: () => ({}), importExternalTexture: () => ({}),
    queue: {
      writeTexture() {}, submit() {},
      writeBuffer(buffer: { data: Float32Array }, offset: number, data: Float32Array, dataOffset = 0, size?: number) {
        if (!(data instanceof Float32Array)) return;
        const count = size ?? data.length - dataOffset;
        buffer.data.set(data.subarray(dataOffset, dataOffset + count), offset / 4);
        writes.push(count);
      },
    },
    lost: new Promise(() => {}),
    createCommandEncoder: () => ({
      beginRenderPass: () => ({ setVertexBuffer() {}, setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }),
      finish: () => ({}),
    }),
  };
  const canvas = { width: 0, height: 0, style: {}, getContext: () => ({ configure() {}, getCurrentTexture: object }) };
  return { device, canvas, writes, buffers };
}

const frame = (shade: number) => new GFXImage({ width: 1, height: 1, alpha: "straight", colourSpace: "srgb",
  data: new Uint8Array([shade, shade, shade, 255]) });
const bounds = { x: 0, y: 0, width: 20, height: 20 }, uv = { x: 0, y: 0, width: 1, height: 1 };
const transforms = [AFXTransform3D.translation(10, 10, 0), AFXTransform3D.translation(40, 10, 0)];
const scene = (contents: GFXImage[], moved = transforms) => ({ width: 100, height: 100, quads: contents.map((content, i) => ({
  content, transform: moved[i]!, bounds, uv, opacity: 1, edgeAntialiasingMask: 0 })) });

it("draws the same vertices as a fresh pack and uploads only what changed", () => {
  const { device, canvas, writes, buffers } = mirroringDevice();
  const renderer = new BrowserAFXWebGPURenderer(canvas as never, { device: device as never, format: "bgra8unorm" });
  // GPUBufferUsage.VERTEX: the quad vertex buffer is the largest vertex buffer.
  const vertexBuffer = () => buffers.filter(b => b.usage & 0x20).sort((a, b) => b.size - a.size)[0]!;
  const expectMirrors = (s: ReturnType<typeof scene>) => {
    const fresh = packQuadVertices(s.quads as never, s as never);
    expect(Array.from(vertexBuffer().data.subarray(0, fresh.length))).toEqual(Array.from(fresh));
  };

  const first = scene([frame(1), frame(2)]);
  renderer.render(first as never);
  expectMirrors(first);

  // New video frames on the same geometry: nothing to repack or upload.
  writes.length = 0;
  renderer.render(scene([frame(3), frame(4)]) as never);
  expect(writes.filter(count => count >= 6 * 17)).toEqual([]);

  // One tile moves: only its vertices are uploaded, and the buffer still matches a fresh pack.
  writes.length = 0;
  const moved = scene([frame(5), frame(6)], [transforms[0]!, AFXTransform3D.translation(60, 30, 0)]);
  renderer.render(moved as never);
  expect(writes.filter(count => count >= 6 * 17)).toEqual([6 * 17]);
  expectMirrors(moved);
});
