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

import { AFXLayer } from './AFXLayer';
import { afxPackedParticleStride, type AFXEmitterParticle, type AFXPackedParticles } from './AFXLayerContent';
import { GFXImage } from '../GraphicsFX/GFXImage';
import { GFXColour } from '../GraphicsFX/GFXColour';

/** A bounded particle presentation supplied by an owner's simulation or timeline.
 * Publishes one layer snapshot per frame; it does not create a clock per sprite.
 * Particle images are borrowed. Position, colour, rotation and scale are local
 * to this layer, with scale applied to the image's natural pixel dimensions.
 */
export class AFXParticleLayer extends AFXLayer {
  setParticles(particles: readonly AFXEmitterParticle[]): void {
    if (!Array.isArray(particles) || particles.length > 8192)
      throw new RangeError('Particle batches must contain at most 8192 particles.');
    const ids = new Set<number>();
    const owned = particles.map(p => {
      if (!Number.isSafeInteger(p.id) || ids.has(p.id)) throw new RangeError('Particle IDs must be unique integers.');
      ids.add(p.id);
      if (!(p.contents instanceof GFXImage) || !(p.colour instanceof GFXColour))
        throw new TypeError('Particles require GFX image and colour values.');
      if (![p.position.x, p.position.y, p.zPosition, p.renderOrder, p.scale, p.rotation].every(Number.isFinite) || p.scale < 0)
        throw new RangeError('Particle geometry must be finite with nonnegative scale.');
      return Object.freeze({ ...p, position: Object.freeze({ ...p.position }) });
    });
    this.setLayerContent("setParticles", Object.freeze({ kind: 'emitter', particles: Object.freeze(owned) }));
  }

  /**
   * Publishes particles already packed in the GPU's layout (see
   * AFXPackedParticles), as CAEmitterLayer keeps its particles out of the
   * client's object graph. A frame of thousands of particles is then one copy
   * of one array rather than thousands of objects. `values` and
   * `imageIndices` are copied; the caller may reuse them for the next frame.
   */
  setPackedParticles(images: readonly GFXImage[], values: Float32Array, imageIndices: Uint8Array, count: number): void {
    if (!Number.isSafeInteger(count) || count < 0 || count > 8192)
      throw new RangeError('Particle batches must contain at most 8192 particles.');
    if (!Array.isArray(images) || images.length < 1 || images.length > 256 || !images.every(image => image instanceof GFXImage))
      throw new TypeError('Packed particles require one to 256 GFX images.');
    const stride = afxPackedParticleStride;
    if (!(values instanceof Float32Array) || values.length < count * stride || !(imageIndices instanceof Uint8Array) || imageIndices.length < count)
      throw new RangeError('Packed particle arrays are shorter than their count.');
    const ownedValues = values.slice(0, count * stride), ownedIndices = imageIndices.slice(0, count);
    // One pass a frame over every value: x − x is 0 exactly when x is finite.
    const imageCount = images.length;
    for (let i = 0, at = 0; i < count; i++, at += stride) {
      if (ownedIndices[i]! >= imageCount) throw new RangeError('Particle image index is out of range.');
      for (let channel = 0; channel < stride; channel++) {
        const value = ownedValues[at + channel]!;
        if (value - value !== 0) throw new RangeError('Particle geometry and colour must be finite.');
        if (channel >= 5 && channel < 9 && (value < 0 || value > 1))
          throw new RangeError('Particle colour components must be within 0–1.');
      }
    }
    const packed: AFXPackedParticles = Object.freeze({ images: Object.freeze([...images]), count, values: ownedValues, imageIndices: ownedIndices });
    let particles: readonly AFXEmitterParticle[] | null = null;
    this.setLayerContent("setParticles", Object.freeze({
      kind: 'emitter' as const, packed,
      get particles() { return particles ??= unpackParticles(packed); },
    }));
  }
}

function unpackParticles(packed: AFXPackedParticles): readonly AFXEmitterParticle[] {
  const { values, imageIndices, images } = packed, stride = afxPackedParticleStride;
  return Object.freeze(Array.from({ length: packed.count }, (_, i) => {
    const at = i * stride, c = values[at + 3]!, s = values[at + 4]!;
    return Object.freeze({ id: i, contents: images[imageIndices[i]!]!,
      position: Object.freeze({ x: values[at]!, y: values[at + 1]! }), zPosition: values[at + 2]!, renderOrder: i,
      scale: Math.hypot(c, s), rotation: Math.atan2(s, c),
      colour: GFXColour.rgba(values[at + 5]!, values[at + 6]!, values[at + 7]!, values[at + 8]!) });
  }));
}
