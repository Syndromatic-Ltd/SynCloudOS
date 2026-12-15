/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { AFXRendererParticleBatch } from '../../FX/AnimationFX/AFXRenderer';
import type { GFXImage } from '../../FX/GraphicsFX/GFXImage';

/** The particle shader of the WebGL renderer, in WGSL: same geometry, colour and mask rules. */
export const WGSL_PARTICLE_SHADER = /* wgsl */ `
struct Run {
  world: mat4x4f,
  viewport: vec2f,
  size: vec2f,
  scale: vec4f,
  offset: vec4f,
  mask_rect: vec4f,
  opacity: f32,
  has_mask: f32,
};
@group(0) @binding(0) var<uniform> run: Run;
@group(0) @binding(1) var u_sampler: sampler;
@group(0) @binding(2) var u_mask: texture_2d<f32>;
@group(1) @binding(0) var u_image: texture_2d<f32>;

struct Particle {
  @location(0) position: vec3f,
  @location(1) shape: vec2f,
  @location(2) colour: vec4f,
};
struct Varyings {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) mask_uv: vec2f,
  @location(2) scale: vec4f,
  @location(3) offset: vec4f,
  @location(4) opacity: f32,
};

const corners = array<vec2f, 6>(vec2f(-1,-1), vec2f(1,-1), vec2f(1,1), vec2f(-1,-1), vec2f(1,1), vec2f(-1,1));

@vertex
fn vs_particle(@builtin(vertex_index) vertex: u32, particle: Particle) -> Varyings {
  var out: Varyings;
  let corner = corners[vertex];
  let local = corner * run.size * 0.5;
  let rotated = vec2f(particle.shape.x * local.x - particle.shape.y * local.y,
                      particle.shape.y * local.x + particle.shape.x * local.y);
  let world = run.world * vec4f(particle.position.xy + rotated, particle.position.z, 1.0);
  let z = -world.z / 16384.0;
  // WebGL clip depth [-w, w] becomes WebGPU [0, w].
  out.position = vec4f(2.0 * world.x / run.viewport.x - world.w, world.w - 2.0 * world.y / run.viewport.y,
                       (z + world.w) * 0.5, world.w);
  let uv = corner * 0.5 + 0.5;
  // Images are stored bottom-up, as in the WebGL renderer.
  out.uv = vec2f(uv.x, 1.0 - uv.y);
  out.mask_uv = vec2f(run.mask_rect.x + uv.x * run.mask_rect.z, 1.0 - run.mask_rect.y - uv.y * run.mask_rect.w);
  out.scale = run.scale * vec4f(particle.colour.rgb, 1.0);
  out.offset = run.offset * vec4f(particle.colour.rgb, 1.0);
  out.opacity = run.opacity * particle.colour.a;
  return out;
}

@fragment
fn fs_particle(in: Varyings) -> @location(0) vec4f {
  let colour = clamp(textureSample(u_image, u_sampler, in.uv) * in.scale + in.offset, vec4f(0.0), vec4f(1.0));
  let mask = select(1.0, textureSample(u_mask, u_sampler, in.mask_uv).a, run.has_mask > 0.5);
  return vec4f(colour.rgb, colour.a * in.opacity * mask);
}
`;

export const particleInstanceStride = 9;
/** Uniform blocks are bound at dynamic offsets, which WebGPU aligns to 256 bytes. */
export const particleRunStride = 256;
const runFloats = particleRunStride / 4;

/** One instanced draw: a contiguous run of a batch's particles sharing an image and depth mode. */
export interface ParticleRun {
  readonly batch: AFXRendererParticleBatch;
  readonly image: GFXImage;
  readonly opaque: boolean;
  readonly addition: boolean;
  readonly firstInstance: number;
  readonly instanceCount: number;
  readonly uniformOffset: number;
}

/**
 * Packs every batch of a frame into one instance array and one uniform array,
 * so the frame uploads each once. Runs keep the producer's order: only
 * consecutive particles with the same image and depth mode share a draw.
 */
export class WebGPUParticlePacker {
  instances = new Float32Array(0);
  uniforms = new Float32Array(0);
  readonly runs: ParticleRun[] = [];
  instanceLength = 0;
  uniformLength = 0;

  pack(batches: readonly AFXRendererParticleBatch[], width: number, height: number): void {
    this.runs.length = 0; this.instanceLength = 0; this.uniformLength = 0;
    let particles = 0;
    for (const batch of batches) particles += batch.particles.length;
    if (this.instances.length < particles * particleInstanceStride)
      this.instances = new Float32Array(particles * particleInstanceStride);
    for (const batch of batches) {
      const addition = batch.compositingFilter?.parameters.mode === 'addition';
      const list = batch.particles;
      for (let start = 0; start < list.length;) {
        const image = list[start]!.contents;
        const opaque = !addition && list[start]!.colour.components.a * batch.opacity === 1;
        let end = start + 1;
        while (end < list.length && list[end]!.contents === image
          && (!addition && list[end]!.colour.components.a * batch.opacity === 1) === opaque) end++;
        const firstInstance = this.instanceLength / particleInstanceStride;
        const storage = this.instances;
        let cursor = this.instanceLength;
        for (let i = start; i < end; i++) {
          const p = list[i]!, colour = p.colour.converting('srgb').components;
          storage[cursor++] = p.position.x; storage[cursor++] = p.position.y; storage[cursor++] = p.zPosition;
          storage[cursor++] = Math.cos(p.rotation) * p.scale; storage[cursor++] = Math.sin(p.rotation) * p.scale;
          storage[cursor++] = colour.r; storage[cursor++] = colour.g; storage[cursor++] = colour.b; storage[cursor++] = colour.a;
        }
        this.instanceLength = cursor;
        const uniformOffset = this.#writeRun(batch, image, width, height);
        this.runs.push({ batch, image, opaque, addition, firstInstance, instanceCount: end - start, uniformOffset });
        start = end;
      }
    }
  }

  #writeRun(batch: AFXRendererParticleBatch, image: GFXImage, width: number, height: number): number {
    const at = this.uniformLength;
    if (this.uniforms.length < at + runFloats) {
      const grown = new Float32Array(Math.max(runFloats * 16, (at + runFloats) * 2));
      grown.set(this.uniforms.subarray(0, at)); this.uniforms = grown;
    }
    const u = this.uniforms;
    u.set(batch.transform.values, at);
    u[at + 16] = width; u[at + 17] = height; u[at + 18] = image.width; u[at + 19] = image.height;
    const { scale, offset } = batch.colourModulation;
    u[at + 20] = scale.r; u[at + 21] = scale.g; u[at + 22] = scale.b; u[at + 23] = scale.a;
    u[at + 24] = offset.r; u[at + 25] = offset.g; u[at + 26] = offset.b; u[at + 27] = offset.a;
    const rect = batch.mask?.uv ?? { x: 0, y: 0, width: 1, height: 1 };
    u[at + 28] = rect.x; u[at + 29] = rect.y; u[at + 30] = rect.width; u[at + 31] = rect.height;
    u[at + 32] = batch.opacity; u[at + 33] = batch.mask ? 1 : 0;
    this.uniformLength = at + runFloats;
    return at * 4;
  }
}
