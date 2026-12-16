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
import { AFXRenderer, AFXTransform3D, type AFXRendererScene } from "../../../src/FX/AnimationFX/public";
import { GFXColour, GFXImage } from "../../../src/FX/GraphicsFX/public";
import { BrowserAFXWebGPURenderer } from "../../../src/SynCloudOS/PlatformAdapters/BrowserAFXWebGPURenderer";
import { AFXRenderServerDecoder, AFXRenderServerEncoder } from "../../../src/SynCloudOS/PlatformAdapters/afxRenderServerScene";

/** A device that mirrors buffer writes and records every draw, so two renderers can be compared exactly. */
function recordingDevice() {
  const draws: string[] = [];
  const buffers: { size: number; usage: number; data: Float32Array }[] = [];
  const object = () => ({ createView: () => ({}), destroy() {} });
  let bindGroups = 0;
  const device = {
    createShaderModule: () => ({}), createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}),
    createSampler: () => ({}), createTexture: object, createBindGroup: () => ({ n: ++bindGroups }),
    createBuffer: ({ size, usage }: { size: number; usage: number }) => { const b = { size, usage, data: new Float32Array(size / 4), destroy() {} }; buffers.push(b); return b; },
    createRenderPipeline: (d: unknown) => ({ d: JSON.stringify(d).length }), importExternalTexture: () => ({}),
    queue: {
      writeTexture() {}, submit() { draws.push("submit"); },
      writeBuffer(buffer: { data: Float32Array }, offset: number, data: ArrayBufferView, dataOffset = 0, size?: number) {
        if (!(data instanceof Float32Array)) return;
        buffer.data.set(data.subarray(dataOffset, dataOffset + (size ?? data.length - dataOffset)), offset / 4);
      },
    },
    lost: new Promise(() => {}),
    createCommandEncoder: () => ({
      beginRenderPass: (d: { colorAttachments: { loadOp: string }[] }) => {
        draws.push(`pass ${d.colorAttachments[0]!.loadOp}`);
        return { setVertexBuffer() {}, setPipeline(p: { d: number }) { draws.push(`pipeline ${p.d}`); }, setBindGroup(i: number, _g: unknown, o?: number[]) { if (i === 2) draws.push(`space ${o}`); },
          draw(count: number, _i: number, first: number) { draws.push(`draw ${first} ${count}`); }, end() {} };
      },
      finish: () => ({}),
    }),
  };
  const canvas = { width: 0, height: 0, style: {}, getContext: () => ({ configure() {}, getCurrentTexture: object }) };
  const vertices = () => { const b = buffers.filter(x => x.usage & 0x20).sort((a, c) => c.size - a.size)[0]; return b ? Array.from(b.data) : []; };
  return { renderer: new BrowserAFXWebGPURenderer(canvas as never, { device: device as never, format: "bgra8unorm" }), draws, vertices };
}

const image = (shade: number) => new GFXImage({ width: 2, height: 2, alpha: "straight", colourSpace: "srgb",
  data: new Uint8Array(16).fill(shade) });

it("draws a mirrored scene exactly as the scene itself", () => {
  const direct = recordingDevice(), mirrored = recordingDevice();
  const encoder = new AFXRenderServerEncoder(), decoder = new AFXRenderServerDecoder();
  let sent = 0;
  const renderer = new AFXRenderer({
    scheduler: { now: () => 0, requestFrame: () => () => {}, reducedMotion: false, suspended: false },
    width: 200, height: 120,
    target: {
      supportsTransformSpaces: true, supportsParticleBatches: true,
      render(scene: AFXRendererScene) {
        direct.renderer.render(scene);
        const { message } = encoder.encode(scene);
        sent += message.geometry.length;
        mirrored.renderer.render(decoder.decode(structuredClone(message)));
      },
      dispose() {},
    },
  });
  // The AnimationFX wall in miniature: a camera space holding tiles and their tinted reflection.
  const camera = renderer.makeTransformLayer();
  const wall = renderer.makeLayer(camera), reflection = renderer.makeReplicatorLayer(camera);
  reflection.instanceCount = 1; reflection.instanceColour = GFXColour.rgba(.4, .4, .4, 1);
  const atlas = image(200), other = image(90);
  const tiles = [0, 1, 2].flatMap(i => [wall, reflection].map(parent => {
    const tile = renderer.makeLayer(parent);
    tile.frame = { x: 20 + i * 50, y: parent === wall ? 10 : 70, width: 40, height: 40 };
    tile.contents = atlas;
    return tile;
  }));

  const frames: (() => void)[] = [
    () => {},
    () => {}, // nothing changed: nothing resent
    () => { camera.transform = AFXTransform3D.translation(5, 2, 0); },
    () => { tiles[2]!.opacity = .5; },
    () => { tiles[4]!.contents = other; },
    () => { tiles[0]!.removeFromSuperlayer(); },
    () => { wall.addSublayer(tiles[0]!); },
  ];
  const resent: number[] = [];
  for (const change of frames) {
    change();
    const before = sent;
    renderer.render();
    resent.push((sent - before) / 46);
    expect(mirrored.vertices()).toEqual(direct.vertices());
    expect(mirrored.draws).toEqual(direct.draws);
  }
  // Geometry crosses only when it changes: all six tiles first, none for an unchanged frame or a camera move.
  expect(resent.slice(0, 3)).toEqual([6, 0, 0]);
  expect(resent[3]).toBe(1);
  renderer.dispose();
});
