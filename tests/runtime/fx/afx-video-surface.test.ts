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
import { AFXRenderer, AFXVideoSurface } from "../../../src/FX/AnimationFX/public";
import type { AFXRendererScene } from "../../../src/FX/AnimationFX/AFXRenderer";
import { MEFXSampleTimingInfo, MEFXTime } from "../../../src/FX/MediaFX/public";
import { VFXFrame, VFXPixelBuffer, VFXVideoFormat } from "../../../src/FX/VideoFX/public";

function frames(count: number) {
  const pixels = new VFXPixelBuffer(new VFXVideoFormat({ codedWidth: 4, codedHeight: 4,
    pixelFormat: 'rgba8', colourSpace: 'srgb' }), new Uint8Array(64));
  const made = Array.from({ length: count }, (_, index) =>
    new VFXFrame({ pixels, timing: new MEFXSampleTimingInfo({ presentationTime: MEFXTime.finite(BigInt(index), 24) }) }));
  pixels.close();
  return made;
}

function wall() {
  const scenes: AFXRendererScene[] = [];
  let pending: (() => void) | null = null;
  const renderer = new AFXRenderer({ width: 100, height: 100,
    scheduler: { now: () => 0, reducedMotion: false, suspended: false, requestFrame: (callback) => { pending = callback; return () => { pending = null; }; } },
    target: { render(next) { scenes.push(next); }, dispose() {} } });
  const surface = new AFXVideoSurface();
  const tiles = [0, 1, 2, 3].map(index => {
    const tile = renderer.makeLayer();
    tile.frame = { x: index * 20, y: 0, width: 16, height: 16 };
    tile.contents = surface;
    tile.contentsRect = { x: index / 4, y: 0, width: .25, height: 1 };
    return tile;
  });
  const flush = () => { const run = pending; pending = null; run?.(); };
  return { renderer, surface, tiles, scenes, flush, pending: () => pending !== null };
}

it("draws every layer showing a surface from the surface's current frame", () => {
  const { renderer, surface, tiles, scenes, flush } = wall();
  const [first, second] = frames(2);
  renderer.render();
  expect(scenes.at(-1)!.quads.length).toBe(0);
  expect(tiles[0]!.contents).toBe(surface);
  surface.present(first!);
  flush();
  expect(scenes.at(-1)!.quads.map(quad => quad.content)).toEqual([first, first, first, first]);
  expect(scenes.at(-1)!.quads.map(quad => quad.uv.x)).toEqual([0, .25, .5, .75]);
  surface.present(second!);
  flush();
  expect(scenes.at(-1)!.quads.every(quad => quad.content === second)).toBe(true);
});

it("presents a frame without changing any layer", () => {
  const { renderer, surface, tiles, flush, pending } = wall();
  const [first, second] = frames(2);
  surface.present(first!);
  renderer.render();
  const before = tiles.map(tile => tile.presentation);
  surface.present(second!);
  expect(pending()).toBe(true);
  flush();
  expect(tiles.map(tile => tile.presentation)).toEqual(before);
});

it("stops observing a surface no layer draws, and on dispose", () => {
  const { renderer, surface, tiles, flush, pending } = wall();
  const [first, second, third] = frames(3);
  surface.present(first!);
  renderer.render();
  for (const tile of tiles) tile.contents = null;
  flush();
  surface.present(second!);
  expect(pending()).toBe(false);
  renderer.dispose();
  surface.present(third!);
  expect(pending()).toBe(false);
});

it("rejects closed frames", () => {
  const surface = new AFXVideoSurface();
  const [frame] = frames(1);
  frame!.close();
  expect(() => surface.present(frame!)).toThrow(DOMException);
  expect(surface.frame).toBeNull();
});
