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

import { expect, it } from 'vitest';
import { AFXRenderer, AFXTransform3D } from '../../../src/FX/AnimationFX/public';
import { GFXColour, GFXImage } from '../../../src/FX/GraphicsFX/public';
import type { AFXRendererScene } from '../../../src/FX/AnimationFX/AFXRenderer';

function fixture(maximumQuads = 4096, supportsParticleBatches = false) {
  const scenes: AFXRendererScene[] = [];
  const renderer = new AFXRenderer({ width: 1280, height: 720, maximumQuads,
    scheduler: { now: () => 0, reducedMotion: false, suspended: false, requestFrame: () => () => {} },
    target: { supportsParticleBatches, render(scene) { scenes.push(scene); }, dispose() {} } });
  const image = new GFXImage({ width: 4, height: 2, data: new Uint8Array(32).fill(255),
    alpha: 'straight', colourSpace: 'srgb' });
  return { renderer, scenes, image };
}

it('submits independent particles through one AFX layer with inherited transforms and opacity', () => {
  const { renderer, scenes, image } = fixture();
  const parent = renderer.makeLayer(); parent.transform = AFXTransform3D.translation(100, 50); parent.opacity = .5;
  const layer = renderer.makeParticleLayer(parent);
  const particles = [{ id: 1, contents: image, position: { x: 20, y: 30 }, zPosition: 7,
    renderOrder: 0, colour: GFXColour.rgba(.2, .4, .6, .8), scale: 2, rotation: Math.PI / 2 }];
  layer.setParticles(particles);
  particles[0].position.x = 900; // Publication owns its geometry, borrows only the image.
  renderer.render();
  const q = scenes.at(-1)!.quads[0];
  expect(q.content).toBe(image);
  expect(q.transform.transformPoint({ x: 0, y: 0, z: 0 })).toEqual({ x: 120, y: 80, z: 7 });
  expect(q.opacity).toBe(.4);
  expect(q.bounds).toEqual({ x: -2, y: -1, width: 4, height: 2 });
  expect(q.colourModulation?.scale.r).toBeCloseTo(.2);
  layer.setParticles([]); renderer.render(); expect(scenes.at(-1)!.quads).toHaveLength(0);
  renderer.dispose(); expect(() => layer.setParticles([])).toThrow(expect.objectContaining({ code: "AFX_LAYER_DISPOSED" }));
});

it('preserves interleaved layer order, transforms, masks and the shared budget in compact submissions', () => {
  const { renderer, scenes, image } = fixture(3, true);
  const before = renderer.makeLayer(); before.contents = image; before.frame = { x: 0, y: 0, width: 4, height: 2 };
  const layer = renderer.makeParticleLayer(); layer.opacity = .4; layer.transform = AFXTransform3D.translation(20, 30);
  const mask = renderer.makeLayer(null); mask.contents = image; mask.frame = before.frame; layer.setMask(mask);
  const particle = { id: 1, contents: image, position: { x: 3, y: 5 }, zPosition: 0, renderOrder: 0,
    colour: GFXColour.rgba(.5, .6, .7, .8), scale: 2, rotation: .2 };
  layer.setParticles([particle]);
  const after = renderer.makeLayer(); after.contents = image; after.frame = before.frame;
  renderer.render();
  const scene = scenes.at(-1)!;
  expect(scene.quads.map(q => q.layer)).toEqual([before, after]);
  expect(scene.particleBatches).toHaveLength(1);
  const batch = scene.particleBatches![0];
  expect(batch.beforeQuad).toBe(1); expect(batch.opacity).toBe(.4);
  expect(batch.transform.transformPoint({ x: 0, y: 0, z: 0 })).toEqual({ x: 20, y: 30, z: 0 });
  expect(batch.mask?.content).toBe(image); expect(batch.particles[0]).toEqual(particle);
  layer.setParticles([particle, { ...particle, id: 2 }]); expect(() => renderer.render()).toThrow(/budget/);
  renderer.dispose();
});

it('rejects invalid particle batches atomically and respects the renderer quad budget', () => {
  const { renderer, scenes, image } = fixture(1);
  const layer = renderer.makeParticleLayer();
  const p = { id: 1, contents: image, position: { x: 0, y: 0 }, zPosition: 0, renderOrder: 0,
    colour: GFXColour.rgba(1,1,1,1), scale: 1, rotation: 0 };
  layer.setParticles([p]);
  expect(() => layer.setParticles([{ ...p, scale: NaN }])).toThrow();
  expect(() => layer.setParticles([p, p])).toThrow(/unique/);
  renderer.render(); expect(scenes.at(-1)!.quads).toHaveLength(1);
  layer.setParticles([p, { ...p, id: 2 }]); expect(() => renderer.render()).toThrow(/budget/);
  renderer.dispose();
});

it('publishes packed particles to batching renderers without particle objects', async () => {
  const { forEachAFXParticleRun } = await import('../../../src/FX/AnimationFX/AFXParticleRuns');
  const { renderer, scenes, image } = fixture(4096, true);
  const other = new GFXImage({ width: 2, height: 2, data: new Uint8Array(16).fill(255), alpha: 'straight', colourSpace: 'srgb' });
  const layer = renderer.makeParticleLayer();
  const values = new Float32Array([
    1, 2, 0, 1, 0, 1, 1, 1, .5,
    3, 4, 0, 0, 2, 1, 1, 1, .5,
    5, 6, 0, 1, 0, 1, 1, 1, .25,
  ]);
  const indices = new Uint8Array([0, 0, 1]);
  layer.setPackedParticles([image, other], values, indices, 3);
  values[0] = 999; // The layer owns its copy; the caller reuses its arrays.
  renderer.render();
  const batch = scenes.at(-1)!.particleBatches![0];
  expect(batch.particles).toHaveLength(0);
  expect(batch.packed?.count).toBe(3);
  const runs: Array<[GFXImage, number, number]> = [];
  forEachAFXParticleRun(batch, { storage: new Float32Array(0) }, (img, _opaque, instances, count) => runs.push([img, count, instances[0]!]));
  expect(runs).toEqual([[image, 2, 1], [other, 1, 5]]);
  renderer.dispose();
  // A renderer without batches still draws them, from objects built on demand.
  const plain = fixture(4096, false);
  const plainLayer = plain.renderer.makeParticleLayer();
  plainLayer.setPackedParticles([plain.image, other], values, indices, 3);
  plain.renderer.render();
  const quads = plain.scenes.at(-1)!.quads;
  expect(quads.map(q => q.content)).toEqual([plain.image, plain.image, other]);
  expect(quads[1]!.transform.transformPoint({ x: 0, y: 0, z: 0 })).toEqual({ x: 3, y: 4, z: 0 });
  expect(quads[1]!.opacity).toBeCloseTo(.5);
  plain.renderer.dispose();
});

it('rejects packed particles that are malformed', () => {
  const { renderer, image } = fixture(4096, true);
  const layer = renderer.makeParticleLayer();
  const ok = new Float32Array(9).fill(.5);
  expect(() => layer.setPackedParticles([image], ok, new Uint8Array([1]), 1)).toThrow(/index/);
  expect(() => layer.setPackedParticles([image], ok, new Uint8Array([0]), 2)).toThrow(/shorter/);
  expect(() => layer.setPackedParticles([image], new Float32Array(9).fill(NaN), new Uint8Array([0]), 1)).toThrow(/finite/);
  expect(() => layer.setPackedParticles([image], new Float32Array([0, 0, 0, 1, 0, 1, 1, 1, 2]), new Uint8Array([0]), 1)).toThrow(/0–1/);
  renderer.dispose();
});

it('keeps sibling draw order until a zPosition or the sublayer list changes', () => {
  const { renderer, scenes, image } = fixture();
  const make = (z: number) => { const layer = renderer.makeLayer(); layer.contents = image;
    layer.frame = { x: 0, y: 0, width: 4, height: 2 }; layer.zPosition = z; return layer; };
  const a = make(3), b = make(1), c = make(2);
  const order = () => { renderer.render(); return scenes.at(-1)!.quads.map(q => q.layer); };
  expect(order()).toEqual([b, c, a]);
  expect(order()).toEqual([b, c, a]);
  a.zPosition = 0;
  expect(order()).toEqual([a, b, c]);
  const d = make(.5);
  expect(order()).toEqual([a, d, b, c]);
  d.removeFromSuperlayer();
  expect(order()).toEqual([a, b, c]);
  renderer.dispose();
});
