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

import type { GFXImage } from '../GraphicsFX/GFXImage';
import { afxPackedParticleStride } from './AFXLayerContent';
import type { AFXRendererParticleBatch } from './AFXRenderer';

/**
 * Splits a particle batch into instanced draws: consecutive particles sharing
 * a sprite and depth mode. Painter order is never changed. `instances` holds
 * `count` particles in the packed layout; for packed batches it is a view of
 * the batch's own array, so nothing is copied or allocated per particle.
 */
export function forEachAFXParticleRun(batch: AFXRendererParticleBatch, scratch: { storage: Float32Array },
  visit: (image: GFXImage, opaque: boolean, instances: Float32Array, count: number) => void): void {
  const addition = batch.compositingFilter?.parameters.mode === 'addition';
  const stride = afxPackedParticleStride;
  const packed = batch.packed;
  if (packed) {
    const { values, imageIndices, images, count } = packed;
    const opaqueAt = (i: number) => !addition && values[i * stride + 8]! * batch.opacity === 1;
    for (let start = 0; start < count;) {
      const index = imageIndices[start]!, opaque = opaqueAt(start);
      let end = start + 1;
      while (end < count && imageIndices[end] === index && opaqueAt(end) === opaque) end++;
      visit(images[index]!, opaque, values.subarray(start * stride, end * stride), end - start);
      start = end;
    }
    return;
  }
  const particles = batch.particles;
  if (scratch.storage.length < particles.length * stride) scratch.storage = new Float32Array(particles.length * stride);
  for (let start = 0; start < particles.length;) {
    const first = particles[start]!, image = first.contents;
    const opaque = !addition && first.colour.components.a * batch.opacity === 1;
    let end = start + 1;
    while (end < particles.length && particles[end]!.contents === image
      && (!addition && particles[end]!.colour.components.a * batch.opacity === 1) === opaque) end++;
    const storage = scratch.storage;
    let cursor = 0;
    for (let i = start; i < end; i++) {
      const p = particles[i]!, colour = p.colour.space === 'srgb' ? p.colour.components : p.colour.converting('srgb').components;
      storage[cursor++] = p.position.x; storage[cursor++] = p.position.y; storage[cursor++] = p.zPosition;
      storage[cursor++] = Math.cos(p.rotation) * p.scale; storage[cursor++] = Math.sin(p.rotation) * p.scale;
      storage[cursor++] = colour.r; storage[cursor++] = colour.g; storage[cursor++] = colour.b; storage[cursor++] = colour.a;
    }
    visit(image, opaque, storage.subarray(0, cursor), end - start);
    start = end;
  }
}

/** Every sprite a batch draws, for texture residency. */
export function afxParticleBatchImages(batch: AFXRendererParticleBatch): Iterable<GFXImage> {
  return batch.packed ? batch.packed.images : batch.particles.map(particle => particle.contents);
}
