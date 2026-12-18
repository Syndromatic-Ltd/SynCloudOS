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
import { AFXRenderer } from "../../../src/FX/AnimationFX/public";
import { GFXColour, GFXImage } from "../../../src/FX/GraphicsFX/public";

it("republishes an unchanged replicator's replica quads instead of rebuilding them each frame", () => {
  const scenes: any[] = [];
  const renderer = new AFXRenderer({
    scheduler: { now: () => 0, requestFrame: () => () => {}, reducedMotion: false, suspended: false },
    target: { render(scene) { scenes.push(scene); }, dispose() {} }, width: 100, height: 100,
  });
  // The AnimationFX wall's reflection: a one-instance replicator, tinted, over its own mirrored tiles.
  // (With several instances one layer is visited once per replica; its per-layer caches would alternate.)
  const reflection = renderer.makeReplicatorLayer();
  reflection.instanceCount = 1;
  reflection.instanceColour = GFXColour.rgba(.5, .5, .5, 1);
  const tile = renderer.makeLayer(reflection);
  tile.frame = { x: 10, y: 10, width: 20, height: 20 };
  tile.contents = new GFXImage({ width: 1, height: 1, alpha: "straight", colourSpace: "srgb", data: new Uint8Array([255, 0, 0, 255]) });
  renderer.render();
  renderer.render();
  const [first, second] = scenes.slice(-2);
  expect(second.quads).toHaveLength(1);
  expect(second.quads[0]).toBe(first.quads[0]);

  // A change to the replication still reaches the replicas.
  reflection.instanceColour = GFXColour.rgba(.25, .25, .25, 1);
  renderer.render();
  expect(scenes.at(-1).quads[0]).not.toBe(second.quads[0]);
  expect(scenes.at(-1).quads[0].colourModulation.scale.r).toBeCloseTo(.25);
  renderer.dispose();
});
