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
import { AFXRenderer, AFXTransform3D } from "../../../src/FX/AnimationFX/public";
import { afxRendererQuadTransform, type AFXRendererScene } from "../../../src/FX/AnimationFX/AFXRenderer";
import { GFXImage } from "../../../src/FX/GraphicsFX/GFXImage";
import { packQuadVertices, ordinaryVertexStride } from "../../../src/SynCloudOS/PlatformAdapters/BrowserAFXCanvasRenderer";
import { BrowserAFXWebGPURenderer, writeClipSpaceMatrix } from "../../../src/SynCloudOS/PlatformAdapters/BrowserAFXWebGPURenderer";

const image = new GFXImage({ width: 2, height: 2, alpha: "straight", colourSpace: "srgb", data: new Uint8Array(16).fill(255) });

function scene(supportsTransformSpaces: boolean) {
  const scenes: AFXRendererScene[] = [];
  const renderer = new AFXRenderer({ width: 640, height: 360,
    scheduler: { now: () => 0, reducedMotion: false, suspended: false, requestFrame: () => () => {} },
    target: { supportsTransformSpaces, render(next) { scenes.push(next); }, dispose() {} } });
  renderer.layer.transform = AFXTransform3D.perspective?.(800) ?? AFXTransform3D.translation(320, 180, 0);
  const camera = renderer.makeTransformLayer();
  const wall = renderer.makeLayer(camera);
  const tiles = [0, 1, 2].map(index => {
    const tile = renderer.makeLayer(wall);
    tile.contents = image; tile.frame = { x: index * 40, y: 10, width: 32, height: 18 };
    tile.transform = AFXTransform3D.rotation(.3 * index, 0, 1, 0);
    return tile;
  });
  return { renderer, camera, tiles, scenes };
}

const close = (a: AFXTransform3D, b: AFXTransform3D) =>
  a.values.forEach((value, index) => expect(value).toBeCloseTo(b.values[index]!, 6));

it("publishes camera-relative quads that resolve to the same transforms, and reuses them as the camera moves", () => {
  const spaced = scene(true), plain = scene(false);
  for (const { renderer } of [spaced, plain]) renderer.render();
  const first = spaced.scenes.at(-1)!, reference = plain.scenes.at(-1)!;
  expect(first.spaces).toHaveLength(1);
  expect(reference.spaces).toBeUndefined();
  expect(first.quads.every(quad => quad.space === first.spaces![0]!.id)).toBe(true);
  first.quads.forEach((quad, index) => close(afxRendererQuadTransform(first, quad), reference.quads[index]!.transform));

  for (const { camera, renderer } of [spaced, plain]) {
    camera.transform = AFXTransform3D.rotation(.4, 0, 1, 0).multiply(AFXTransform3D.translation(-30, 5, -200));
    renderer.render();
  }
  const second = spaced.scenes.at(-1)!, moved = plain.scenes.at(-1)!;
  // Only the space's transform changed: every quad is the same object as before.
  second.quads.forEach((quad, index) => expect(quad).toBe(first.quads[index]));
  expect(second.spaces![0]!.id).toBe(first.spaces![0]!.id);
  expect(second.spaces![0]!.transform).not.toBe(first.spaces![0]!.transform);
  second.quads.forEach((quad, index) => close(afxRendererQuadTransform(second, quad), moved.quads[index]!.transform));

  // Picking resolves spaces: the centre of a tile, as the complete transform places it, picks that tile.
  spaced.renderer.setPickable(spaced.tiles[1]!, true);
  spaced.renderer.render();
  const tile = moved.quads[1]!, centre = tile.transform.transformPoint({
    x: tile.bounds.x + tile.bounds.width / 2, y: tile.bounds.y + tile.bounds.height / 2, z: 0 });
  expect(spaced.renderer.hitTest({ x: centre.x, y: centre.y })).toBe(spaced.tiles[1]);
  for (const { renderer } of [spaced, plain]) renderer.dispose();
});

it("maps camera-relative packing to the same clip coordinates as packing the complete transform", () => {
  const space = AFXTransform3D.translation(320, 180, 0).multiply(new AFXTransform3D([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -1 / 800, 0, 0, 0, 1]))
    .multiply(AFXTransform3D.rotation(.5, 0, 1, 0)).multiply(AFXTransform3D.translation(-40, 12, -120));
  const local = AFXTransform3D.rotation(.2, 1, 0, 0).multiply(AFXTransform3D.translation(5, 6, 7));
  const base = { content: image, bounds: { x: 0, y: 0, width: 32, height: 18 }, uv: { x: 0, y: 0, width: 1, height: 1 }, opacity: 1 };
  const frame = { width: 640, height: 360, quads: [] };
  const relative = packQuadVertices([{ ...base, transform: local }], frame);
  const complete = packQuadVertices([{ ...base, transform: space.multiply(local) }], frame);
  const matrix = new Float32Array(16);
  writeClipSpaceMatrix(matrix, 0, space.values, 640, 360);
  for (let vertex = 0; vertex < 6; vertex++) {
    const at = vertex * ordinaryVertexStride, p = relative.subarray(at, at + 4);
    for (let row = 0; row < 4; row++) {
      const value = matrix[row]! * p[0]! + matrix[4 + row]! * p[1]! + matrix[8 + row]! * p[2]! + matrix[12 + row]! * p[3]!;
      expect(value).toBeCloseTo(complete[at + row]!, 3);
    }
  }
});

it("binds each quad run's space slot in the WebGPU renderer", () => {
  const bound: Array<{ group: number; offsets?: number[] }> = [];
  const written: Float32Array[] = [];
  const object = () => ({ createView: () => ({}), destroy() {}, size: 4096 });
  const device = {
    createShaderModule: () => ({}), createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}),
    createSampler: () => ({}), createTexture: object, createBuffer: (d: { size: number }) => ({ ...object(), size: d.size }),
    createBindGroup: () => ({}), createRenderPipeline: () => ({}), importExternalTexture: () => ({}),
    queue: { writeTexture() {}, writeBuffer(_b: unknown, _o: number, data: Float32Array) { written.push(data.slice()); }, submit() {} },
    lost: new Promise(() => {}),
    createCommandEncoder: () => ({
      beginRenderPass: () => ({ setVertexBuffer() {}, setPipeline() {}, draw() {}, end() {},
        setBindGroup(group: number, _g: unknown, offsets?: number[]) { bound.push({ group, offsets }); } }),
      finish: () => ({}),
    }),
  };
  const canvas = { width: 0, height: 0, style: {}, getContext: () => ({ configure() {}, getCurrentTexture: object }) };
  const renderer = new BrowserAFXWebGPURenderer(canvas as never, { device: device as never, format: "bgra8unorm" });
  expect(renderer.supportsTransformSpaces).toBe(true);
  const quad = { content: image, bounds: { x: 0, y: 0, width: 4, height: 4 }, uv: { x: 0, y: 0, width: 1, height: 1 }, opacity: 1 };
  renderer.render({ width: 100, height: 100, spaces: [{ id: 7, transform: AFXTransform3D.translation(10, 0, 0) }],
    quads: [{ ...quad, transform: AFXTransform3D.translation(0, 0, 0) },
      { ...quad, transform: AFXTransform3D.translation(0, 0, 0), space: 7 }] } as never);
  const spaceBinds = bound.filter(entry => entry.group === 2).map(entry => entry.offsets?.[0]);
  expect(spaceBinds).toEqual([0, 256]);
  const slots = written.find(data => data.length >= 32 && data[0] === 1 && data[5] === 1)!;
  expect(slots[0]).toBe(1); expect(slots[15]).toBe(1);
  // Slot 1 translates by 10 px in a 100 px viewport: 0.2 clip units per w.
  expect(slots[64 + 12]).toBeCloseTo(.2, 5);
  renderer.dispose();
});
