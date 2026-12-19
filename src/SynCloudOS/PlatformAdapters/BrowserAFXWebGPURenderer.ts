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

import { afxParticleBatchImages } from "../../FX/AnimationFX/AFXParticleRuns";
import { WGSL_PARTICLE_SHADER, WebGPUParticlePacker, particleInstanceStride, particleRunStride, type ParticleRun } from "./BrowserAFXWebGPUParticlePipeline";
import type { AFXRendererQuad, AFXRendererScene, AFXRendererTarget, AFXRendererViewport } from "../../FX/AnimationFX/AFXRenderer";
import { GFXImage } from "../../FX/GraphicsFX/GFXImage";
import { IFXShader } from "../../FX/ImageFX/IFXShader";
import type { VFXFrame } from "../../FX/VideoFX/VFXFrame";
import { afxImageTexturePixels } from "./BrowserAFXImagePixels";
import { ordinaryVertexStride, packQuadVertices } from "./BrowserAFXCanvasRenderer";

// Minimal structural WebGPU types so this adapter compiles cleanly without
// requiring @webgpu/types in downstream TypeScript configurations.
interface WGPUDevice {
  readonly queue: WGPUQueue;
  readonly lost: Promise<{ readonly reason?: string; readonly message?: string }>;
  createShaderModule(descriptor: { code: string }): unknown;
  createBindGroupLayout(descriptor: unknown): unknown;
  createPipelineLayout(descriptor: { bindGroupLayouts: readonly unknown[] }): unknown;
  createRenderPipeline(descriptor: unknown): unknown;
  createBindGroup(descriptor: unknown): unknown;
  createSampler(descriptor: unknown): unknown;
  createBuffer(descriptor: { size: number; usage: number }): WGPUBuffer;
  createTexture(descriptor: {
    size: readonly [number, number, number?];
    format: string;
    usage: number;
    sampleCount?: number;
  }): WGPUTexture;
  importExternalTexture(descriptor: { source: VideoFrame }): unknown;
  createCommandEncoder(): WGPUCommandEncoder;
}
interface WGPUQueue {
  writeBuffer(buffer: WGPUBuffer, bufferOffset: number, data: ArrayBufferView, dataOffset?: number, size?: number): void;
  writeTexture(
    destination: { texture: WGPUTexture },
    data: ArrayBufferView,
    dataLayout: { bytesPerRow: number; rowsPerImage?: number },
    size: readonly [number, number, number?],
  ): void;
  submit(commandBuffers: readonly unknown[]): void;
}
interface WGPUBuffer { readonly size: number; destroy(): void; }
interface WGPUTexture { createView(): unknown; destroy(): void; }
interface WGPUCommandEncoder {
  beginRenderPass(descriptor: unknown): WGPURenderPassEncoder;
  finish(): unknown;
}
interface WGPURenderPassEncoder {
  setPipeline(pipeline: unknown): void;
  setBindGroup(index: number, bindGroup: unknown, dynamicOffsets?: readonly number[]): void;
  setVertexBuffer(slot: number, buffer: WGPUBuffer): void;
  draw(vertexCount: number, instanceCount?: number, firstVertex?: number, firstInstance?: number): void;
  end(): void;
}
interface WGPUCanvasContext {
  configure(configuration: { device: WGPUDevice; format: string; alphaMode?: "premultiplied" | "opaque" }): void;
  getCurrentTexture(): WGPUTexture;
  unconfigure?(): void;
}
interface WGPUAdapter { requestDevice(): Promise<WGPUDevice>; }
interface WGPU {
  requestAdapter(options?: { powerPreference?: "high-performance" | "low-power" }): Promise<WGPUAdapter | null>;
  getPreferredCanvasFormat(): string;
}

const GPU_BUFFER_USAGE_VERTEX = 0x0020;
const GPU_BUFFER_USAGE_UNIFORM = 0x0040;
const GPU_SHADER_STAGE_VERTEX = 0x1;
const GPU_BUFFER_USAGE_COPY_DST = 0x0008;
const GPU_TEXTURE_USAGE_COPY_DST = 0x0002;
const GPU_TEXTURE_USAGE_TEXTURE_BINDING = 0x0004;
const GPU_TEXTURE_USAGE_RENDER_ATTACHMENT = 0x0010;
const GPU_SHADER_STAGE_FRAGMENT = 0x2;

const WGSL_COMMON_VERTEX = /* wgsl */ `
struct VertexInput {
  @location(0) clip: vec4f,
  @location(1) uv: vec2f,
  @location(2) opacity: f32,
  @location(3) colour_scale: vec4f,
  @location(4) colour_offset: vec4f,
  @location(5) mask_uv: vec2f,
};

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) opacity: f32,
  @location(2) colour_scale: vec4f,
  @location(3) colour_offset: vec4f,
  @location(4) mask_uv: vec2f,
};

// The quad's transform space, as clip-to-clip: identity outside a space. A
// moving camera changes this one matrix, not the vertices under it.
@group(2) @binding(0) var<uniform> u_space: mat4x4f;

@vertex
fn vs_main(in: VertexInput) -> VertexOutput {
  var out: VertexOutput;
  let clip = u_space * in.clip;
  // Convert WebGL NDC Z [-1, 1] to WebGPU clip Z [0, w].
  let z_webgpu = (clip.z + clip.w) * 0.5;
  out.position = vec4f(clip.x, clip.y, z_webgpu, clip.w);
  out.uv = in.uv;
  out.opacity = in.opacity;
  out.colour_scale = in.colour_scale;
  out.colour_offset = in.colour_offset;
  out.mask_uv = in.mask_uv;
  return out;
}

@group(0) @binding(0) var u_sampler: sampler;
@group(0) @binding(1) var u_mask_sampler: sampler;
@group(0) @binding(2) var u_mask: texture_2d<f32>;
`;

const WGSL_EXTERNAL_SHADER = WGSL_COMMON_VERTEX + /* wgsl */ `
@group(1) @binding(0) var u_video_ext: texture_external;

@fragment
fn fs_external(in: VertexOutput) -> @location(0) vec4f {
  // VideoFrame external textures use top-left (0, 0); packQuadVertices stores (u, 1 - v).
  let sample_uv = vec2f(in.uv.x, 1.0 - in.uv.y);
  let source = textureSampleBaseClampToEdge(u_video_ext, u_sampler, sample_uv);
  let mask_alpha = textureSample(u_mask, u_mask_sampler, in.mask_uv).a;
  let colour = clamp(source * in.colour_scale + in.colour_offset, vec4f(0.0), vec4f(1.0));
  return vec4f(colour.rgb, colour.a * in.opacity * mask_alpha);
}
`;

const WGSL_TEXTURE2D_SHADER = WGSL_COMMON_VERTEX + /* wgsl */ `
@group(1) @binding(0) var u_video_2d: texture_2d<f32>;

@fragment
fn fs_texture2d(in: VertexOutput) -> @location(0) vec4f {
  let source = textureSample(u_video_2d, u_sampler, in.uv);
  let mask_alpha = textureSample(u_mask, u_mask_sampler, in.mask_uv).a;
  let colour = clamp(source * in.colour_scale + in.colour_offset, vec4f(0.0), vec4f(1.0));
  return vec4f(colour.rgb, colour.a * in.opacity * mask_alpha);
}
`;

interface SharedWebGPUState {
  readonly device: WGPUDevice;
  readonly format: string;
}

let sharedWebGPU: SharedWebGPUState | null = null;
let prewarmPromise: Promise<SharedWebGPUState | null> | null = null;
let webgpuUnavailable = false;

function navigatorGPU(): WGPU | null {
  if (typeof navigator === "undefined") return null;
  const gpu = (navigator as unknown as { gpu?: WGPU }).gpu;
  if (!gpu || typeof gpu.requestAdapter !== "function" || typeof gpu.getPreferredCanvasFormat !== "function") return null;
  return gpu;
}

/** Eagerly requests a WebGPU adapter + device once per page so createRenderer stays synchronous. */
export function prewarmBrowserAFXWebGPU(): Promise<SharedWebGPUState | null> {
  if (sharedWebGPU) return Promise.resolve(sharedWebGPU);
  if (webgpuUnavailable) return Promise.resolve(null);
  if (prewarmPromise) return prewarmPromise;
  const gpu = navigatorGPU();
  if (!gpu) {
    webgpuUnavailable = true;
    return Promise.resolve(null);
  }
  prewarmPromise = (async () => {
    try {
      const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
      if (!adapter) { webgpuUnavailable = true; return null; }
      const device = await adapter.requestDevice();
      const format = gpu.getPreferredCanvasFormat();
      const state: SharedWebGPUState = { device, format };
      sharedWebGPU = state;
      void device.lost.then(() => {
        if (sharedWebGPU === state) sharedWebGPU = null;
        prewarmPromise = null;
      });
      return state;
    } catch {
      webgpuUnavailable = true;
      return null;
    }
  })();
  return prewarmPromise;
}

/** Returns the already-warmed WebGPU device state if ready synchronously, else kicks off prewarm. */
export function getReadyBrowserAFXWebGPU(): SharedWebGPUState | null {
  if (sharedWebGPU) return sharedWebGPU;
  void prewarmBrowserAFXWebGPU();
  return null;
}

interface TextureRecord {
  readonly texture: WGPUTexture;
  readonly view: unknown;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
  /** Bind groups that only reference this texture, kept with it as Metal
   * keeps argument buffers with their resources: rebuilding them for every
   * draw cost an S23 Ultra half a second across one escape. */
  content?: unknown;
  particleImage?: unknown;
  maskGroups?: Map<string, unknown>;
  particleRun?: { buffer: unknown; group: unknown };
}

interface RenderGroup {
  content: VFXFrame | GFXImage;
  mask: GFXImage | null;
  opaque: boolean;
  addition: boolean;
  depthContext: number;
  nearest: boolean;
  space: number;
  start: number;
  end: number;
  first: number;
  count: number;
}

const spaceSlotBytes = 256, spaceSlotFloats = spaceSlotBytes / 4;

/** Writes C · S · C⁻¹ (column-major) in-place with zero intermediate array allocations,
 * where C maps the packer's pixel-space homogeneous position to clip space exactly as packQuadVertices does. */
export function writeClipSpaceMatrix(out: Float32Array, offset: number, s: readonly number[], width: number, height: number): void {
  const hw = width * 0.5, hh = height * 0.5;
  const ihw = 2 / width, ihh = -2 / height;
  const zScale = 16384, izScale = -1 / 16384;
  const s0 = s[0]!, s1 = s[1]!, s2 = s[2]!, s3 = s[3]!;
  const s4 = s[4]!, s5 = s[5]!, s6 = s[6]!, s7 = s[7]!;
  const s8 = s[8]!, s9 = s[9]!, s10 = s[10]!, s11 = s[11]!;
  const s12 = s[12]!, s13 = s[13]!, s14 = s[14]!, s15 = s[15]!;
  const t0 = s0 * hw, t1 = s1 * hw, t2 = s2 * hw, t3 = s3 * hw;
  const t4 = -s4 * hh, t5 = -s5 * hh, t6 = -s6 * hh, t7 = -s7 * hh;
  const t8 = -s8 * zScale, t9 = -s9 * zScale, t10 = -s10 * zScale, t11 = -s11 * zScale;
  const t12 = s0 * hw + s4 * hh + s12;
  const t13 = s1 * hw + s5 * hh + s13;
  const t14 = s2 * hw + s6 * hh + s14;
  const t15 = s3 * hw + s7 * hh + s15;
  out[offset + 0] = ihw * t0 - t3;
  out[offset + 1] = ihh * t1 + t3;
  out[offset + 2] = izScale * t2;
  out[offset + 3] = t3;
  out[offset + 4] = ihw * t4 - t7;
  out[offset + 5] = ihh * t5 + t7;
  out[offset + 6] = izScale * t6;
  out[offset + 7] = t7;
  out[offset + 8] = ihw * t8 - t11;
  out[offset + 9] = ihh * t9 + t11;
  out[offset + 10] = izScale * t10;
  out[offset + 11] = t11;
  out[offset + 12] = ihw * t12 - t15;
  out[offset + 13] = ihh * t13 + t15;
  out[offset + 14] = izScale * t14;
  out[offset + 15] = t15;
}

type PipelineKey = `${"ext" | "tex2d"}:${"alpha" | "add"}:${0 | 1}:${0 | 1}:${1 | 4}`;

/**
 * WebGPU AFXRendererTarget with zero-copy VideoFrame sampling via
 * `device.importExternalTexture({ source: videoFrame })` and hardware 4x MSAA.
 */
/**
 * A quad's packed vertices, kept while the geometry they were packed from keeps its identity. A
 * video tile publishes a new quad for every new frame, but its transform, bounds and uv stay the
 * same objects, so the key is the geometry rather than the quad.
 */
interface PackedQuad {
  bounds: AFXRendererQuad["bounds"];
  uv: AFXRendererQuad["uv"];
  opacity: number;
  modulation: AFXRendererQuad["colourModulation"];
  maskUV: unknown;
  width: number;
  height: number;
  /** Room for a near-plane-clipped quad, packed in place. */
  readonly storage: Float32Array;
  length: number;
  /** Changes each time the storage is repacked. */
  version: number;
}

export class BrowserAFXWebGPURenderer implements AFXRendererTarget {
  readonly supportsParticleBatches = true;
  readonly supportsTransformSpaces = true;
  readonly #canvas: HTMLCanvasElement;
  readonly #cssLayout: boolean;
  readonly #device: WGPUDevice;
  readonly #format: string;
  readonly #context: WGPUCanvasContext;
  readonly #externalShaderModule: unknown;
  readonly #texture2dShaderModule: unknown;
  readonly #commonBindGroupLayout: unknown;
  readonly #externalBindGroupLayout: unknown;
  readonly #texture2dBindGroupLayout: unknown;
  readonly #spaceBindGroupLayout: unknown;
  // One 256-byte uniform slot per space a frame uses; slot 0 is the identity.
  #spaceValues = new Float32Array(64);
  #spaceBuffer: WGPUBuffer | null = null;
  #spaceBindGroup: unknown = null;
  readonly #externalPipelineLayout: unknown;
  readonly #texture2dPipelineLayout: unknown;
  readonly #pipelines = new Map<PipelineKey, unknown>();
  readonly #linearSampler: unknown;
  readonly #nearestSampler: unknown;
  readonly #whiteMaskTexture: TextureRecord;
  readonly #textures = new Map<VFXFrame | GFXImage, TextureRecord>();
  readonly #groups: RenderGroup[] = [];
  readonly #invalidationListeners = new Set<() => void>();
  #geometry = new Float32Array(0);
  #vertexBuffer: WGPUBuffer | null = null;
  readonly #packedQuads = new WeakMap<object, PackedQuad>();
  // What the vertex buffer holds, quad by quad: unchanged quads are neither repacked nor uploaded.
  #uploadedQuads: (PackedQuad | undefined)[] = [];
  #uploadedVersions: number[] = [];
  #uploadedOffsets: number[] = [];
  // Particle batches: one instanced draw per run, instances and run uniforms uploaded once a frame.
  readonly #particles = new WebGPUParticlePacker();
  #particleModule: unknown = null;
  #particleRunLayout: unknown = null;
  #particleImageLayout: unknown = null;
  #particlePipelineLayout: unknown = null;
  readonly #particlePipelines = new Map<string, unknown>();
  #particleInstanceBuffer: WGPUBuffer | null = null;
  #particleUniformBuffer: WGPUBuffer | null = null;
  #msaaTexture: WGPUTexture | null = null;
  #msaaView: unknown = null;
  #depthTexture: WGPUTexture | null = null;
  #depthView: unknown = null;
  #targetWidth = 0;
  #targetHeight = 0;
  #targetSamples: 1 | 4 = 1;
  #deviceLost = false;
  #disposed = false;

  constructor(canvas: HTMLCanvasElement, state: SharedWebGPUState, options: Readonly<{ layout?: "css" | "layer" }> = {}) {
    this.#canvas = canvas;
    this.#cssLayout = options.layout === "css";
    this.#device = state.device;
    this.#format = state.format;

    const ctx = canvas.getContext("webgpu") as WGPUCanvasContext | null;
    if (!ctx) throw new DOMException("WebGPU canvas context is unavailable.", "NotSupportedError");
    this.#context = ctx;
    this.#context.configure({ device: this.#device, format: this.#format, alphaMode: "premultiplied" });

    this.#externalShaderModule = this.#device.createShaderModule({ code: WGSL_EXTERNAL_SHADER });
    this.#texture2dShaderModule = this.#device.createShaderModule({ code: WGSL_TEXTURE2D_SHADER });

    this.#commonBindGroupLayout = this.#device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPU_SHADER_STAGE_FRAGMENT, sampler: { type: "filtering" } },
        { binding: 1, visibility: GPU_SHADER_STAGE_FRAGMENT, sampler: { type: "filtering" } },
        { binding: 2, visibility: GPU_SHADER_STAGE_FRAGMENT, texture: { sampleType: "float" } },
      ],
    });
    this.#externalBindGroupLayout = this.#device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPU_SHADER_STAGE_FRAGMENT, externalTexture: {} }],
    });
    this.#texture2dBindGroupLayout = this.#device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPU_SHADER_STAGE_FRAGMENT, texture: { sampleType: "float" } }],
    });
    this.#spaceBindGroupLayout = this.#device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPU_SHADER_STAGE_VERTEX, buffer: { type: "uniform", hasDynamicOffset: true } }],
    });
    this.#externalPipelineLayout = this.#device.createPipelineLayout({
      bindGroupLayouts: [this.#commonBindGroupLayout, this.#externalBindGroupLayout, this.#spaceBindGroupLayout],
    });
    this.#texture2dPipelineLayout = this.#device.createPipelineLayout({
      bindGroupLayouts: [this.#commonBindGroupLayout, this.#texture2dBindGroupLayout, this.#spaceBindGroupLayout],
    });

    this.#linearSampler = this.#device.createSampler({
      minFilter: "linear", magFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge",
    });
    this.#nearestSampler = this.#device.createSampler({
      minFilter: "nearest", magFilter: "nearest", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge",
    });

    const whiteTex = this.#device.createTexture({
      size: [1, 1],
      format: "rgba8unorm",
      usage: GPU_TEXTURE_USAGE_TEXTURE_BINDING | GPU_TEXTURE_USAGE_COPY_DST,
    });
    this.#device.queue.writeTexture({ texture: whiteTex }, new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, [1, 1]);
    this.#whiteMaskTexture = { texture: whiteTex, view: whiteTex.createView(), width: 1, height: 1, bytes: 4 };

    void this.#device.lost.then(() => {
      if (this.#disposed) return;
      this.#deviceLost = true;
    });
  }

  get available(): boolean {
    return !this.#disposed && !this.#deviceLost;
  }

  subscribeInvalidation(listener: () => void): () => void {
    this.#invalidationListeners.add(listener);
    return () => { this.#invalidationListeners.delete(listener); };
  }

  setViewport(viewport: AFXRendererViewport): void {
    if (this.#disposed) return;
    const width = Math.max(1, Math.round(viewport.width * viewport.pixelRatio));
    const height = Math.max(1, Math.round(viewport.height * viewport.pixelRatio));
    if (this.#canvas.width !== width) this.#canvas.width = width;
    if (this.#canvas.height !== height) this.#canvas.height = height;
    if (!this.#cssLayout) {
      this.#canvas.style.width = `${viewport.width}px`;
      this.#canvas.style.height = `${viewport.height}px`;
    }
  }

  render(scene: AFXRendererScene): boolean {
    if (this.#disposed || this.#deviceLost) return false;
    const ratio = scene.pixelRatio ?? 1;
    const pixelWidth = Math.max(1, Math.round(scene.width * ratio));
    const pixelHeight = Math.max(1, Math.round(scene.height * ratio));
    if (this.#canvas.width !== pixelWidth) this.#canvas.width = pixelWidth;
    if (this.#canvas.height !== pixelHeight) this.#canvas.height = pixelHeight;

    const quads = scene.quads;
    let wantAntialias = false;
    for (let i = 0; i < quads.length; i++) {
      const quad = quads[i]!;
      if (quad.content instanceof IFXShader || quad.group) {
        throw new DOMException("WebGPU renderer does not support custom GLSL IFXShader graphs.", "NotSupportedError");
      }
      if ((quad.edgeAntialiasingMask ?? 0) !== 0) wantAntialias = true;
    }

    const samples: 1 | 4 = wantAntialias ? 4 : 1;
    this.#ensureAttachments(pixelWidth, pixelHeight, samples);

    // Group consecutive quads sharing content/mask/blend/depth/sampling state.
    const groups = this.#groups;
    let groupCount = 0;
    const retainedContent = new Set<VFXFrame | GFXImage>();
    const batches = scene.particleBatches ?? [];
    for (const batch of batches) {
      for (const image of afxParticleBatchImages(batch)) retainedContent.add(image);
      if (batch.mask) retainedContent.add(batch.mask.content);
    }
    let nextBreak = 0;

    for (let i = 0; i < quads.length; i++) {
      const quad = quads[i]!;
      if (!quad.content) continue;
      const content = quad.content as VFXFrame | GFXImage;
      const mask = quad.mask?.content ?? null;
      const addition = quad.compositingFilter?.parameters.mode === "addition";
      const opaque = quad.opacity === 1 && !addition;
      const depthContext = quad.depthContext ?? 0;
      const nearest = quad.minificationFilter === "nearest" || quad.magnificationFilter === "nearest";
      const space = quad.space ?? 0;
      retainedContent.add(content);
      if (mask) retainedContent.add(mask);
      const prev = groupCount > 0 ? groups[groupCount - 1]! : null;
      // A particle batch drawn between two quads ends the run, keeping painter order.
      while (nextBreak < batches.length && batches[nextBreak]!.beforeQuad < i) nextBreak++;
      const breaks = nextBreak < batches.length && batches[nextBreak]!.beforeQuad === i;
      if (!prev || breaks || prev.content !== content || prev.mask !== mask || prev.opaque !== opaque ||
        prev.addition !== addition || prev.depthContext !== depthContext || prev.nearest !== nearest || prev.space !== space) {
        const next = groups[groupCount] ??= {
          content, mask, opaque, addition, depthContext, nearest, space, start: i, end: i + 1, first: 0, count: 0,
        };
        next.content = content; next.mask = mask; next.opaque = opaque;
        next.addition = addition; next.depthContext = depthContext; next.nearest = nearest; next.space = space;
        next.start = i; next.end = i + 1;
        groupCount++;
      } else {
        prev.end = i + 1;
      }
    }

    // Evict textures no longer referenced in this frame (keeps GPU VRAM bounded).
    for (const [key, record] of this.#textures) {
      if (!retainedContent.has(key)) {
        record.texture.destroy();
        this.#textures.delete(key);
      }
    }

    const capacity = quads.length * 9 * ordinaryVertexStride;
    if (this.#geometry.length < capacity) {
      this.#geometry = new Float32Array(capacity);
      this.#uploadedQuads.length = 0;
    }
    const geometry = this.#geometry;
    let length = 0, slot = 0, dirtyStart = Infinity, dirtyEnd = 0;
    for (let i = 0; i < groupCount; i++) {
      const group = groups[i]!;
      group.first = length / ordinaryVertexStride;
      for (let index = group.start; index < group.end; index++) {
        const packed = this.#packedQuad(quads, index, scene);
        if (this.#uploadedQuads[slot] !== packed || this.#uploadedVersions[slot] !== packed.version || this.#uploadedOffsets[slot] !== length) {
          geometry.set(packed.storage.subarray(0, packed.length), length);
          this.#uploadedQuads[slot] = packed;
          this.#uploadedVersions[slot] = packed.version;
          this.#uploadedOffsets[slot] = length;
          if (length < dirtyStart) dirtyStart = length;
          if (length + packed.length > dirtyEnd) dirtyEnd = length + packed.length;
        }
        length += packed.length;
        slot++;
      }
      group.count = length / ordinaryVertexStride - group.first;
    }
    this.#uploadedQuads.length = slot;

    const spaceSlots = this.#uploadSpaces(scene);

    const byteLength = Math.max(4, length * Float32Array.BYTES_PER_ELEMENT);
    if (length > 0) {
      if (this.#ensureVertexBuffer(byteLength)) { dirtyStart = 0; dirtyEnd = length; }
      if (dirtyEnd > dirtyStart) this.#device.queue.writeBuffer(this.#vertexBuffer!, dirtyStart * 4, geometry, dirtyStart, dirtyEnd - dirtyStart);
    }

    const swapchainView = this.#context.getCurrentTexture().createView();
    const encoder = this.#device.createCommandEncoder();

    const makeColourAttachment = (clear: boolean, isFinalPass: boolean) => (
      samples === 4
        ? {
            view: this.#msaaView,
            resolveTarget: swapchainView,
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: clear ? "clear" : "load",
            // On mobile TBDR GPUs (Adreno/Apple), discarding the 4x MSAA tile
            // attachment on the final pass avoids writing the full multisampled
            // buffer back to DRAM (-40-60% bandwidth & thermal), while intermediate
            // passes keep "store" so subsequent depth-context passes can load it.
            storeOp: isFinalPass ? "discard" : "store",
          }
        : {
            view: swapchainView,
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: clear ? "clear" : "load",
            storeOp: "store",
          }
    );

    this.#particles.pack(batches, scene.width, scene.height);
    if (this.#particles.runs.length) this.#uploadParticles();

    if ((groupCount === 0 || length === 0) && this.#particles.runs.length === 0) {
      const pass = encoder.beginRenderPass({
        colorAttachments: [makeColourAttachment(true, true)],
        depthStencilAttachment: {
          view: this.#depthView,
          depthClearValue: 1.0,
          depthLoadOp: "clear",
          depthStoreOp: "discard",
        },
      });
      pass.end();
      this.#device.queue.submit([encoder.finish()]);
      return true;
    }

    // Pre-compute the exact pass schedule so the final pass can discard both
    // the 4x MSAA buffer and depth24plus buffer in on-chip TBDR tile memory.
    const runs = this.#particles.runs;
    let totalPasses = 0;
    {
      let simContext = -1;
      let simRun = 0;
      const touchCtx = (ctx: number) => {
        if (ctx !== simContext) { simContext = ctx; totalPasses++; }
      };
      for (let i = 0; i < groupCount; i++) {
        const g = groups[i]!;
        if (g.count === 0) continue;
        while (simRun < runs.length && runs[simRun]!.batch.beforeQuad <= g.start) {
          touchCtx(runs[simRun++]!.batch.depthContext ?? 0);
        }
        touchCtx(g.depthContext);
      }
      while (simRun < runs.length) touchCtx(runs[simRun++]!.batch.depthContext ?? 0);
    }

    // Per-frame cache of zero-copy external textures (valid until queue.submit).
    const externalBindGroups = new Map<VFXFrame, unknown>();
    // Persistent unmasked bind-group cache lives on #whiteMaskTexture.maskGroups.
    const defaultMaskGroups = this.#whiteMaskTexture.maskGroups ??= new Map();

    let pass: WGPURenderPassEncoder | null = null;
    let activeDepthContext = -1;
    let passIndex = 0;

    const openPassForContext = (depthContext: number) => {
      if (pass && activeDepthContext === depthContext) return;
      if (pass) pass.end();
      activeDepthContext = depthContext;
      const isFirstPass = passIndex === 0;
      const isFinalPass = passIndex === totalPasses - 1;
      passIndex++;
      pass = encoder.beginRenderPass({
        colorAttachments: [makeColourAttachment(isFirstPass, isFinalPass)],
        depthStencilAttachment: {
          view: this.#depthView,
          depthClearValue: 1.0,
          depthLoadOp: depthContext !== 0 || isFirstPass ? "clear" : "load",
          depthStoreOp: isFinalPass ? "discard" : "store",
        },
      });
      if (this.#vertexBuffer) pass.setVertexBuffer(0, this.#vertexBuffer);
    };

    let nextRun = 0;
    const drawParticlesBefore = (index: number) => {
      while (nextRun < runs.length && runs[nextRun]!.batch.beforeQuad <= index) {
        const run = runs[nextRun++]!;
        const depthContext = run.batch.depthContext ?? 0;
        openPassForContext(depthContext);
        this.#drawParticleRun(pass!, run, depthContext, samples);
        // Quads share slot 0 with the particle instances; restore it.
        if (this.#vertexBuffer) pass!.setVertexBuffer(0, this.#vertexBuffer);
      }
    };

    for (let i = 0; i < groupCount; i++) {
      const group = groups[i]!;
      if (group.count === 0) continue;
      drawParticlesBefore(group.start);
      openPassForContext(group.depthContext);

      const isVideoSurface = !(group.content instanceof GFXImage) && group.content.storageKind === "video-surface";
      let contentBindGroup: unknown;
      let useExternal = false;

      if (isVideoSurface) {
        const vfxFrame = group.content as VFXFrame;
        let cached = externalBindGroups.get(vfxFrame);
        if (!cached) {
          vfxFrame.withVideoFrame((surface) => {
            const externalTexture = this.#device.importExternalTexture({ source: surface });
            cached = this.#device.createBindGroup({
              layout: this.#externalBindGroupLayout,
              entries: [{ binding: 0, resource: externalTexture }],
            });
          });
          externalBindGroups.set(vfxFrame, cached!);
        }
        contentBindGroup = cached!;
        useExternal = true;
      } else {
        const record = this.#textureFor(group.content);
        contentBindGroup = record.content ??= this.#device.createBindGroup({
          layout: this.#texture2dBindGroupLayout,
          entries: [{ binding: 0, resource: record.view }],
        });
      }

      const maskRecord = group.mask ? this.#textureFor(group.mask) : this.#whiteMaskTexture;
      const commonKey = group.mask ? (group.nearest ? "nm" : "lm") : (group.nearest ? "nw" : "lw");
      const maskGroups = group.mask ? (maskRecord.maskGroups ??= new Map()) : defaultMaskGroups;
      let commonBindGroup = maskGroups.get(commonKey);
      if (!commonBindGroup) {
        commonBindGroup = this.#device.createBindGroup({
          layout: this.#commonBindGroupLayout,
          entries: [
            { binding: 0, resource: group.nearest ? this.#nearestSampler : this.#linearSampler },
            { binding: 1, resource: this.#linearSampler },
            { binding: 2, resource: maskRecord.view },
          ],
        });
        maskGroups.set(commonKey, commonBindGroup);
      }

      const depthTest: 0 | 1 = group.depthContext !== 0 ? 1 : 0;
      const depthWrite: 0 | 1 = group.depthContext !== 0 && group.opaque ? 1 : 0;
      const pipeline = this.#pipelineFor(useExternal, group.addition, depthTest, depthWrite, samples);

      pass!.setPipeline(pipeline);
      pass!.setBindGroup(0, commonBindGroup);
      pass!.setBindGroup(1, contentBindGroup);
      pass!.setBindGroup(2, this.#spaceBindGroup, [(spaceSlots.get(group.space) ?? 0) * spaceSlotBytes]);
      pass!.draw(group.count, 1, group.first, 0);
    }
    drawParticlesBefore(Number.POSITIVE_INFINITY);

    if (pass) (pass as WGPURenderPassEncoder).end();
    this.#device.queue.submit([encoder.finish()]);
    return true;
  }

  *measureResidency(): Iterable<{ readonly key: unknown; readonly bytes: number; readonly state: "active" | "idle" }> {
    if (this.#disposed || this.#deviceLost) return;
    for (const record of this.#textures.values()) {
      yield { key: record.texture, bytes: record.bytes, state: "active" };
    }
    if (this.#msaaTexture) {
      yield { key: this.#msaaTexture, bytes: this.#targetWidth * this.#targetHeight * 4 * this.#targetSamples, state: "active" };
    }
    if (this.#depthTexture) {
      yield { key: this.#depthTexture, bytes: this.#targetWidth * this.#targetHeight * 4 * this.#targetSamples, state: "active" };
    }
    if (this.#vertexBuffer) {
      yield { key: this.#vertexBuffer, bytes: this.#vertexBuffer.size, state: "active" };
    }
    for (const buffer of [this.#particleInstanceBuffer, this.#particleUniformBuffer, this.#spaceBuffer])
      if (buffer) yield { key: buffer, bytes: buffer.size, state: "active" };
  }

  releaseIdle(_targetBytes: number): number {
    return 0;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const record of this.#textures.values()) record.texture.destroy();
    this.#textures.clear();
    this.#whiteMaskTexture.texture.destroy();
    this.#msaaTexture?.destroy();
    this.#msaaTexture = null;
    this.#msaaView = null;
    this.#depthTexture?.destroy();
    this.#depthTexture = null;
    this.#depthView = null;
    this.#vertexBuffer?.destroy();
    this.#vertexBuffer = null;
    this.#particleInstanceBuffer?.destroy();
    this.#particleInstanceBuffer = null;
    this.#particleUniformBuffer?.destroy();
    this.#particleUniformBuffer = null;
    this.#spaceBuffer?.destroy();
    this.#spaceBuffer = null;
    this.#spaceBindGroup = null;
    try { this.#context.unconfigure?.(); } catch { /* best-effort */ }
    this.#invalidationListeners.clear();
  }

  /** Uploads one clip-to-clip matrix per space: clip of the space-relative
   * geometry back to pixels, through the space's transform, then to clip. */
  #uploadSpaces(scene: AFXRendererScene): ReadonlyMap<number, number> {
    const spaces = scene.spaces ?? [];
    const slots = new Map<number, number>();
    const floats = (spaces.length + 1) * spaceSlotFloats;
    if (this.#spaceValues.length < floats) this.#spaceValues = new Float32Array(floats);
    const values = this.#spaceValues;
    values.fill(0, 0, spaceSlotFloats);
    values[0] = values[5] = values[10] = values[15] = 1;
    const w = scene.width, h = scene.height;
    spaces.forEach((space, index) => {
      const slot = index + 1;
      slots.set(space.id, slot);
      writeClipSpaceMatrix(values, slot * spaceSlotFloats, space.transform.values, w, h);
    });
    const bytes = floats * Float32Array.BYTES_PER_ELEMENT;
    if (!this.#spaceBuffer || this.#spaceBuffer.size < bytes) {
      this.#spaceBuffer?.destroy();
      this.#spaceBuffer = this.#device.createBuffer({ size: Math.max(bytes, spaceSlotBytes * 4),
        usage: GPU_BUFFER_USAGE_UNIFORM | GPU_BUFFER_USAGE_COPY_DST });
      this.#spaceBindGroup = this.#device.createBindGroup({ layout: this.#spaceBindGroupLayout,
        entries: [{ binding: 0, resource: { buffer: this.#spaceBuffer, size: 64 } }] });
    }
    this.#device.queue.writeBuffer(this.#spaceBuffer, 0, values, 0, floats);
    return slots;
  }

  #ensureAttachments(width: number, height: number, samples: 1 | 4): void {
    if (this.#targetWidth === width && this.#targetHeight === height && this.#targetSamples === samples && this.#depthTexture) {
      return;
    }
    this.#msaaTexture?.destroy();
    this.#msaaTexture = null;
    this.#msaaView = null;
    this.#depthTexture?.destroy();
    this.#depthTexture = null;
    this.#depthView = null;

    if (samples === 4) {
      this.#msaaTexture = this.#device.createTexture({
        size: [width, height],
        format: this.#format,
        usage: GPU_TEXTURE_USAGE_RENDER_ATTACHMENT,
        sampleCount: 4,
      });
      this.#msaaView = this.#msaaTexture.createView();
    }
    this.#depthTexture = this.#device.createTexture({
      size: [width, height],
      format: "depth24plus",
      usage: GPU_TEXTURE_USAGE_RENDER_ATTACHMENT,
      sampleCount: samples,
    });
    this.#depthView = this.#depthTexture.createView();
    this.#targetWidth = width;
    this.#targetHeight = height;
    this.#targetSamples = samples;
  }

  #uploadParticles(): void {
    const packer = this.#particles;
    const grow = (buffer: WGPUBuffer | null, bytes: number, usage: number) => {
      if (buffer && buffer.size >= bytes) return buffer;
      buffer?.destroy();
      return this.#device.createBuffer({ size: Math.ceil(bytes * 1.5 / 256) * 256, usage: usage | GPU_BUFFER_USAGE_COPY_DST });
    };
    this.#particleInstanceBuffer = grow(this.#particleInstanceBuffer, Math.max(4, packer.instanceLength * 4), GPU_BUFFER_USAGE_VERTEX);
    this.#particleUniformBuffer = grow(this.#particleUniformBuffer, packer.uniformLength * 4, GPU_BUFFER_USAGE_UNIFORM);
    if (packer.instanceLength) this.#device.queue.writeBuffer(this.#particleInstanceBuffer, 0, packer.instances, 0, packer.instanceLength);
    this.#device.queue.writeBuffer(this.#particleUniformBuffer, 0, packer.uniforms, 0, packer.uniformLength);
  }

  #drawParticleRun(pass: WGPURenderPassEncoder, run: ParticleRun, depthContext: number, samples: 1 | 4): void {
    if (!this.#particleModule) {
      this.#particleModule = this.#device.createShaderModule({ code: WGSL_PARTICLE_SHADER });
      this.#particleRunLayout = this.#device.createBindGroupLayout({ entries: [
        { binding: 0, visibility: GPU_SHADER_STAGE_VERTEX | GPU_SHADER_STAGE_FRAGMENT, buffer: { type: "uniform", hasDynamicOffset: true } },
        { binding: 1, visibility: GPU_SHADER_STAGE_FRAGMENT, sampler: { type: "filtering" } },
        { binding: 2, visibility: GPU_SHADER_STAGE_FRAGMENT, texture: { sampleType: "float" } },
      ] });
      this.#particleImageLayout = this.#device.createBindGroupLayout({ entries: [
        { binding: 0, visibility: GPU_SHADER_STAGE_FRAGMENT, texture: { sampleType: "float" } },
      ] });
      this.#particlePipelineLayout = this.#device.createPipelineLayout({ bindGroupLayouts: [this.#particleRunLayout, this.#particleImageLayout] });
    }
    const depthTest = depthContext !== 0, depthWrite = depthTest && run.opaque;
    const key = `${run.addition ? "add" : "alpha"}:${depthTest ? 1 : 0}:${depthWrite ? 1 : 0}:${samples}`;
    let pipeline = this.#particlePipelines.get(key);
    if (!pipeline) {
      const blend = run.addition
        ? { color: { srcFactor: "src-alpha", dstFactor: "one", operation: "add" }, alpha: { srcFactor: "src-alpha", dstFactor: "one", operation: "add" } }
        : { color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" } };
      pipeline = this.#device.createRenderPipeline({
        layout: this.#particlePipelineLayout,
        vertex: { module: this.#particleModule, entryPoint: "vs_particle", buffers: [{
          arrayStride: particleInstanceStride * 4, stepMode: "instance",
          attributes: [
            { shaderLocation: 0, offset: 0, format: "float32x3" },
            { shaderLocation: 1, offset: 12, format: "float32x2" },
            { shaderLocation: 2, offset: 20, format: "float32x4" },
          ] }] },
        fragment: { module: this.#particleModule, entryPoint: "fs_particle", targets: [{ format: this.#format, blend }] },
        primitive: { topology: "triangle-list", cullMode: "none" },
        depthStencil: { format: "depth24plus", depthWriteEnabled: depthWrite, depthCompare: depthTest ? "less-equal" : "always" },
        multisample: { count: samples },
      });
      this.#particlePipelines.set(key, pipeline);
    }
    const mask = run.batch.mask ? this.#textureFor(run.batch.mask.content) : this.#whiteMaskTexture;
    // The uniform buffer grows by replacement, so its group is cached per buffer.
    if (mask.particleRun?.buffer !== this.#particleUniformBuffer) mask.particleRun = { buffer: this.#particleUniformBuffer,
      group: this.#device.createBindGroup({ layout: this.#particleRunLayout, entries: [
        { binding: 0, resource: { buffer: this.#particleUniformBuffer, size: particleRunStride } },
        { binding: 1, resource: this.#linearSampler },
        { binding: 2, resource: mask.view },
      ] }) };
    const runGroup = mask.particleRun.group;
    const image = this.#textureFor(run.image);
    const imageGroup = image.particleImage ??= this.#device.createBindGroup({ layout: this.#particleImageLayout,
      entries: [{ binding: 0, resource: image.view }] });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, runGroup, [run.uniformOffset]);
    pass.setBindGroup(1, imageGroup);
    pass.setVertexBuffer(0, this.#particleInstanceBuffer!);
    pass.draw(6, run.instanceCount, 0, run.firstInstance);
  }

  #packedQuad(quads: readonly AFXRendererQuad[], index: number, scene: AFXRendererScene): PackedQuad {
    const quad = quads[index]!;
    const maskUV = quad.mask?.uv;
    let packed = this.#packedQuads.get(quad.transform);
    if (packed && packed.bounds === quad.bounds && packed.uv === quad.uv && packed.opacity === quad.opacity &&
      packed.modulation === quad.colourModulation && packed.maskUV === maskUV &&
      packed.width === scene.width && packed.height === scene.height) return packed;
    if (!packed) {
      packed = { bounds: quad.bounds, uv: quad.uv, opacity: quad.opacity, modulation: quad.colourModulation, maskUV,
        width: scene.width, height: scene.height, storage: new Float32Array(9 * ordinaryVertexStride), length: 0, version: 0 };
      this.#packedQuads.set(quad.transform, packed);
    } else {
      packed.bounds = quad.bounds; packed.uv = quad.uv; packed.opacity = quad.opacity;
      packed.modulation = quad.colourModulation; packed.maskUV = maskUV;
      packed.width = scene.width; packed.height = scene.height;
    }
    packed.length = packQuadVertices(quads, scene, packed.storage, index, index + 1).length;
    packed.version++;
    return packed;
  }

  /** True when the buffer was replaced, and so holds none of the earlier frame's vertices. */
  #ensureVertexBuffer(requiredBytes: number): boolean {
    if (this.#vertexBuffer && this.#vertexBuffer.size >= requiredBytes) return false;
    this.#vertexBuffer?.destroy();
    const aligned = Math.ceil(requiredBytes / 256) * 256;
    this.#vertexBuffer = this.#device.createBuffer({
      size: aligned,
      usage: GPU_BUFFER_USAGE_VERTEX | GPU_BUFFER_USAGE_COPY_DST,
    });
    return true;
  }

  #textureFor(content: VFXFrame | GFXImage): TextureRecord {
    const existing = this.#textures.get(content);
    if (existing) return existing;
    const image = content instanceof GFXImage ? content : content.toGFXImage();
    const pixels = afxImageTexturePixels(image);
    const texture = this.#device.createTexture({
      size: [image.width, image.height],
      format: "rgba8unorm",
      usage: GPU_TEXTURE_USAGE_TEXTURE_BINDING | GPU_TEXTURE_USAGE_COPY_DST,
    });
    this.#device.queue.writeTexture(
      { texture },
      pixels,
      { bytesPerRow: image.width * 4, rowsPerImage: image.height },
      [image.width, image.height],
    );
    const record: TextureRecord = {
      texture,
      view: texture.createView(),
      width: image.width,
      height: image.height,
      bytes: image.width * image.height * 4,
    };
    this.#textures.set(content, record);
    return record;
  }

  #pipelineFor(external: boolean, addition: boolean, depthTest: 0 | 1, depthWrite: 0 | 1, samples: 1 | 4): unknown {
    const key: PipelineKey = `${external ? "ext" : "tex2d"}:${addition ? "add" : "alpha"}:${depthTest}:${depthWrite}:${samples}`;
    const cached = this.#pipelines.get(key);
    if (cached) return cached;

    const blend = addition
      ? {
          color: { srcFactor: "src-alpha", dstFactor: "one", operation: "add" },
          alpha: { srcFactor: "src-alpha", dstFactor: "one", operation: "add" },
        }
      : {
          color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" },
          alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
        };

    const shaderModule = external ? this.#externalShaderModule : this.#texture2dShaderModule;
    const pipeline = this.#device.createRenderPipeline({
      layout: external ? this.#externalPipelineLayout : this.#texture2dPipelineLayout,
      vertex: {
        module: shaderModule,
        entryPoint: "vs_main",
        buffers: [{
          arrayStride: ordinaryVertexStride * Float32Array.BYTES_PER_ELEMENT,
          attributes: [
            { shaderLocation: 0, offset: 0 * 4, format: "float32x4" },
            { shaderLocation: 1, offset: 4 * 4, format: "float32x2" },
            { shaderLocation: 2, offset: 6 * 4, format: "float32" },
            { shaderLocation: 3, offset: 7 * 4, format: "float32x4" },
            { shaderLocation: 4, offset: 11 * 4, format: "float32x4" },
            { shaderLocation: 5, offset: 15 * 4, format: "float32x2" },
          ],
        }],
      },
      fragment: {
        module: shaderModule,
        entryPoint: external ? "fs_external" : "fs_texture2d",
        targets: [{ format: this.#format, blend }],
      },
      primitive: { topology: "triangle-list", cullMode: "none" },
      depthStencil: {
        format: "depth24plus",
        depthWriteEnabled: depthWrite === 1,
        depthCompare: depthTest === 1 ? "less-equal" : "always",
      },
      multisample: { count: samples },
    });
    this.#pipelines.set(key, pipeline);
    return pipeline;
  }
}
