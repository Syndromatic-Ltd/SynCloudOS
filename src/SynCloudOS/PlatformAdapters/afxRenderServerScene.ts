/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * The AnimationFX render server's scene mirror. Core Animation commits a layer tree to its render
 * server and sends only what changed; this does the same for one rendered scene. The main thread's
 * encoder sends each quad's geometry once, while its geometry objects keep their identity, then three
 * integers a quad a frame. Contents are sent once each: a video frame as a transferred VideoFrame, an
 * image as its pixels. The thread's decoder rebuilds a scene whose objects keep their identity too, so
 * the WebGPU renderer's own caches hold there as they do on the main thread.
 *
 * Both sides drop what a frame does not reference, by the same rule, so they agree without a reply.
 */

import type {
  AFXRendererColourModulation, AFXRendererParticleBatch, AFXRendererQuad, AFXRendererScene, AFXRendererSpace,
} from "../../FX/AnimationFX/AFXRenderer";
import type { AFXPackedParticles } from "../../FX/AnimationFX/AFXLayerContent";
import { afxPackedParticleStride } from "../../FX/AnimationFX/AFXLayerContent";
import { AFXTransform3D } from "../../FX/AnimationFX/AFXTransform3D";
import type { GFXRect } from "../../FX/GraphicsFX/GFXGeometry";
import { GFXImage } from "../../FX/GraphicsFX/GFXImage";
import { IFXShader } from "../../FX/ImageFX/IFXShader";
import { MEFXSampleTimingInfo, MEFXTime } from "../../FX/MediaFX/public";
import { VFXFrame } from "../../FX/VideoFX/VFXFrame";
import { afxImageTexturePixels } from "./BrowserAFXImagePixels";

/** Doubles a geometry record takes: id, then the quad's geometry and drawing state. */
const geometryStride = 46;
/** Integers a quad takes each frame: geometry id, content id, mask content id (or -1). */
const quadStride = 3;
const spaceStride = 17;

export type AFXRenderServerContent =
  | { readonly id: number; readonly kind: "video"; readonly frame: VideoFrame }
  | { readonly id: number; readonly kind: "image"; readonly width: number; readonly height: number; readonly pixels: Uint8Array };

export interface AFXRenderServerParticleBatch {
  readonly beforeQuad: number;
  readonly transform: number[];
  readonly opacity: number;
  readonly modulation: number[];
  readonly mask: { readonly content: number; readonly uv: number[] } | null;
  readonly depthContext: number;
  readonly addition: boolean;
  readonly count: number;
  readonly values: Float32Array;
  readonly imageIndices: Uint8Array;
  readonly images: number[];
}

export interface AFXRenderServerFrame {
  readonly kind: "frame";
  readonly width: number;
  readonly height: number;
  readonly pixelRatio: number;
  readonly geometry: Float64Array;
  /** Geometry ids no longer drawn, which the render server forgets. */
  readonly removed: Int32Array;
  readonly quads: Int32Array;
  readonly spaces: Float64Array;
  readonly contents: AFXRenderServerContent[];
  readonly particles: AFXRenderServerParticleBatch[];
}

const filterCode = (filter: AFXRendererQuad["minificationFilter"] | AFXRendererQuad["magnificationFilter"]) =>
  filter === "nearest" ? 1 : filter === "trilinear" ? 2 : 0;
const filterName = (code: number) => code === 1 ? "nearest" as const : code === 2 ? "trilinear" as const : undefined;
const isAddition = (filter: AFXRendererQuad["compositingFilter"]) => filter?.parameters.mode === "addition";

interface GeometryEntry {
  readonly id: number;
  readonly transform: AFXTransform3D;
  bounds: GFXRect; uv: GFXRect; opacity: number; modulation: AFXRendererColourModulation | undefined;
  maskUV: GFXRect | undefined; edge: number; depth: number; min: number; mag: number; space: number; addition: boolean;
  frame: number;
  /** False once the entry is replaced or forgotten. */
  alive: boolean;
}

/** Main-thread side: turns each scene into the changes the render server needs. */
export class AFXRenderServerEncoder {
  readonly #byTransform = new WeakMap<AFXTransform3D, GeometryEntry>();
  readonly #geometry = new Map<number, GeometryEntry>();
  readonly #contentIds = new WeakMap<object, number>();
  readonly #sentContents = new Map<number, object>();
  #nextId = 1;
  #frame = 0;
  /** Geometry entries this frame has drawn so far. */
  #used = 0;
  /** Each position's entry last frame: most quads keep their position, so this skips the WeakMap. */
  #byIndex: (GeometryEntry | undefined)[] = [];

  encode(scene: AFXRendererScene): { message: AFXRenderServerFrame; transfer: Transferable[] } {
    const frame = ++this.#frame;
    this.#used = 0;
    const quads = scene.quads;
    const geometry: number[] = [];
    const quadData = new Int32Array(quads.length * quadStride);
    const contents: AFXRenderServerContent[] = [];
    const transfer: Transferable[] = [];
    const referenced = new Set<number>();
    const contentId = (content: VFXFrame | GFXImage): number => {
      let id = this.#contentIds.get(content);
      if (id === undefined) this.#contentIds.set(content, id = this.#nextId++);
      referenced.add(id);
      if (!this.#sentContents.has(id)) {
        this.#sentContents.set(id, content);
        if (content instanceof VFXFrame && content.storageKind === "video-surface") {
          const clone = content.withVideoFrame(surface => surface.clone());
          contents.push({ id, kind: "video", frame: clone });
          transfer.push(clone as unknown as Transferable);
        } else {
          const image = content instanceof GFXImage ? content : content.toGFXImage();
          const pixels = afxImageTexturePixels(image);
          contents.push({ id, kind: "image", width: image.width, height: image.height, pixels });
          transfer.push(pixels.buffer);
        }
      }
      return id;
    };

    for (let index = 0; index < quads.length; index++) {
      const quad = quads[index]!;
      const at = index * quadStride;
      if (!quad.content) { quadData[at] = 0; quadData[at + 1] = -1; quadData[at + 2] = -1; continue; }
      if (quad.content instanceof IFXShader || quad.group)
        throw new DOMException("The AnimationFX render server does not draw custom GLSL IFXShader graphs.", "NotSupportedError");
      quadData[at] = this.#geometryId(quad, index, frame, geometry);
      quadData[at + 1] = contentId(quad.content as VFXFrame | GFXImage);
      quadData[at + 2] = quad.mask ? contentId(quad.mask.content) : -1;
    }

    const particles: AFXRenderServerParticleBatch[] = [];
    for (const batch of scene.particleBatches ?? []) {
      const packed = batch.packed ?? packParticles(batch);
      const count = packed.count;
      particles.push({
        beforeQuad: batch.beforeQuad,
        transform: [...batch.transform.values],
        opacity: batch.opacity,
        modulation: modulationValues(batch.colourModulation),
        mask: batch.mask ? { content: contentId(batch.mask.content), uv: rectValues(batch.mask.uv) } : null,
        depthContext: batch.depthContext ?? 0,
        addition: isAddition(batch.compositingFilter),
        count,
        values: packed.values.slice(0, count * afxPackedParticleStride),
        imageIndices: packed.imageIndices.slice(0, count),
        images: packed.images.map(contentId),
      });
    }

    const spaces = new Float64Array((scene.spaces?.length ?? 0) * spaceStride);
    scene.spaces?.forEach((space, index) => {
      spaces[index * spaceStride] = space.id;
      spaces.set(space.transform.values, index * spaceStride + 1);
    });

    // Geometry this frame did not draw is forgotten on both sides; sweep only when some went unused.
    const removed: number[] = [];
    if (this.#geometry.size > this.#used)
      for (const [id, entry] of this.#geometry)
        if (entry.frame !== frame) {
          removed.push(id);
          entry.alive = false;
          this.#geometry.delete(id);
          if (this.#byTransform.get(entry.transform) === entry) this.#byTransform.delete(entry.transform);
        }
    // Contents are few: both sides drop those this frame did not reference.
    for (const id of this.#sentContents.keys()) if (!referenced.has(id)) this.#sentContents.delete(id);

    const geometryData = Float64Array.from(geometry), removedData = Int32Array.from(removed);
    transfer.push(geometryData.buffer, removedData.buffer, quadData.buffer, spaces.buffer);
    for (const batch of particles) transfer.push(batch.values.buffer, batch.imageIndices.buffer);
    return {
      message: { kind: "frame", width: scene.width, height: scene.height, pixelRatio: scene.pixelRatio ?? 1,
        geometry: geometryData, removed: removedData, quads: quadData, spaces, contents, particles },
      transfer,
    };
  }

  /** Closes the video frames of a message that was never sent. */
  static discard(message: AFXRenderServerFrame): void {
    for (const content of message.contents) if (content.kind === "video") content.frame.close();
  }

  #geometryId(quad: AFXRendererQuad, index: number, frame: number, out: number[]): number {
    const maskUV = quad.mask?.uv, edge = quad.edgeAntialiasingMask ?? 0, depth = quad.depthContext ?? 0;
    const min = filterCode(quad.minificationFilter), mag = filterCode(quad.magnificationFilter);
    const space = quad.space ?? 0, addition = isAddition(quad.compositingFilter);
    const previous = this.#byIndex[index];
    const entry = previous !== undefined && previous.alive && previous.transform === quad.transform
      ? previous : this.#byTransform.get(quad.transform);
    if (entry && entry.bounds === quad.bounds && entry.uv === quad.uv && entry.opacity === quad.opacity &&
      entry.modulation === quad.colourModulation && entry.maskUV === maskUV && entry.edge === edge && entry.depth === depth &&
      entry.min === min && entry.mag === mag && entry.space === space && entry.addition === addition) {
      if (entry.frame !== frame) { entry.frame = frame; this.#used++; }
      this.#byIndex[index] = entry;
      return entry.id;
    }
    // A transform another quad already used this frame with other geometry gets an id of its own.
    const shared = entry !== undefined && entry.frame === frame;
    const fresh: GeometryEntry = { id: shared || !entry ? this.#nextId++ : entry.id, transform: quad.transform,
      bounds: quad.bounds, uv: quad.uv, opacity: quad.opacity, modulation: quad.colourModulation, maskUV,
      edge, depth, min, mag, space, addition, frame, alive: true };
    if (entry && !shared) entry.alive = false;
    if (!shared) this.#byTransform.set(quad.transform, fresh);
    // A replaced entry keeps its id; if it was already counted this frame it is not counted again.
    if (!(entry && !shared && entry.frame === frame)) this.#used++;
    this.#geometry.set(fresh.id, fresh);
    this.#byIndex[index] = fresh;
    out.push(fresh.id, ...quad.transform.values, ...rectValues(quad.bounds), ...rectValues(quad.uv), quad.opacity,
      ...(quad.colourModulation ? modulationValues(quad.colourModulation) : [1, 1, 1, 1, 0, 0, 0, 0]),
      quad.colourModulation ? 1 : 0, ...(maskUV ? rectValues(maskUV) : [0, 0, 1, 1]), maskUV ? 1 : 0,
      edge, depth, min, mag, space, addition ? 1 : 0);
    return fresh.id;
  }
}

interface MirroredGeometry {
  readonly transform: AFXTransform3D; readonly bounds: GFXRect; readonly uv: GFXRect; readonly opacity: number;
  readonly modulation?: AFXRendererColourModulation; readonly maskUV?: GFXRect; readonly edge: number;
  readonly depth: number; readonly min?: "nearest" | "trilinear"; readonly mag?: "nearest" | "trilinear";
  readonly space: number; readonly addition: boolean;
  quad?: AFXRendererQuad; content?: unknown; mask?: unknown;
}

const timing = new MEFXSampleTimingInfo({ presentationTime: MEFXTime.finite(0n, 1) });
const additionFilter = Object.freeze({ parameters: Object.freeze({ mode: "addition" }) }) as unknown as AFXRendererQuad["compositingFilter"];

/** Render-server side: rebuilds each frame's scene from the changes, keeping object identity across frames. */
export class AFXRenderServerDecoder {
  readonly #geometry = new Map<number, MirroredGeometry>();
  readonly #contents = new Map<number, VFXFrame | GFXImage>();
  readonly #spaces = new Map<number, AFXRendererSpace>();

  decode(message: AFXRenderServerFrame): AFXRendererScene {
    for (const content of message.contents) {
      if (content.kind === "video") {
        this.#contents.set(content.id, VFXFrame.fromVideoFrame(content.frame, timing));
        content.frame.close();
      } else {
        this.#contents.set(content.id, imageFromTexturePixels(content.width, content.height, content.pixels));
      }
    }
    const g = message.geometry;
    for (let at = 0; at < g.length; at += geometryStride) {
      const values = Array.from(g.subarray(at + 1, at + 17));
      const read = (offset: number) => g[at + offset]!;
      // A holder per id, which also caches the quad last built from it.
      this.#geometry.set(read(0), {
        transform: new AFXTransform3D(values),
        bounds: rect(g, at + 17), uv: rect(g, at + 21), opacity: read(25),
        ...(read(34) ? { modulation: modulation(g, at + 26) } : {}),
        ...(read(39) ? { maskUV: rect(g, at + 35) } : {}),
        edge: read(40), depth: read(41), min: filterName(read(42)), mag: filterName(read(43)),
        space: read(44), addition: read(45) === 1,
      });
    }

    for (const id of message.removed) this.#geometry.delete(id);
    const referencedContent = new Set<number>();
    const quads: AFXRendererQuad[] = [];
    const q = message.quads;
    for (let at = 0; at < q.length; at += quadStride) {
      const geometryId = q[at]!, contentId = q[at + 1]!, maskId = q[at + 2]!;
      if (contentId < 0) { quads.push(emptyQuad); continue; }
      const geometry = this.#geometry.get(geometryId);
      const content = this.#contents.get(contentId);
      if (!geometry || !content) throw new Error("Render server frame names geometry or contents it was never sent.");
      referencedContent.add(contentId);
      const mask = maskId >= 0 ? this.#contents.get(maskId) as GFXImage : undefined;
      if (maskId >= 0) referencedContent.add(maskId);
      if (!geometry.quad || geometry.content !== content || geometry.mask !== mask) {
        geometry.content = content; geometry.mask = mask;
        geometry.quad = Object.freeze({
          content, transform: geometry.transform, bounds: geometry.bounds, uv: geometry.uv, opacity: geometry.opacity,
          ...(geometry.modulation ? { colourModulation: geometry.modulation } : {}),
          ...(mask && geometry.maskUV ? { mask: { content: mask, uv: geometry.maskUV } } : {}),
          edgeAntialiasingMask: geometry.edge,
          ...(geometry.depth ? { depthContext: geometry.depth } : {}),
          ...(geometry.min ? { minificationFilter: geometry.min } : {}),
          ...(geometry.mag === "nearest" ? { magnificationFilter: geometry.mag } : {}),
          ...(geometry.space ? { space: geometry.space } : {}),
          ...(geometry.addition ? { compositingFilter: additionFilter } : {}),
        });
      }
      quads.push(geometry.quad!);
    }

    const particleBatches: AFXRendererParticleBatch[] = message.particles.map(batch => {
      for (const id of batch.images) referencedContent.add(id);
      if (batch.mask) referencedContent.add(batch.mask.content);
      const packed: AFXPackedParticles = { images: batch.images.map(id => this.#contents.get(id) as GFXImage),
        count: batch.count, values: batch.values, imageIndices: batch.imageIndices };
      return Object.freeze({
        beforeQuad: batch.beforeQuad, particles: [], packed, transform: new AFXTransform3D(batch.transform),
        opacity: batch.opacity, colourModulation: modulation(Float64Array.from(batch.modulation), 0),
        ...(batch.mask ? { mask: { content: this.#contents.get(batch.mask.content) as GFXImage, uv: rect(Float64Array.from(batch.mask.uv), 0) } } : {}),
        ...(batch.depthContext ? { depthContext: batch.depthContext } : {}),
        ...(batch.addition ? { compositingFilter: additionFilter } : {}),
      });
    });

    const spaces: AFXRendererSpace[] = [];
    const s = message.spaces;
    for (let at = 0; at < s.length; at += spaceStride) {
      const id = s[at]!, values = s.subarray(at + 1, at + spaceStride);
      let space = this.#spaces.get(id);
      if (!space || space.transform.values.some((value, index) => value !== values[index]))
        this.#spaces.set(id, space = Object.freeze({ id, transform: new AFXTransform3D(Array.from(values)) }));
      spaces.push(space);
    }

    for (const [id, content] of this.#contents)
      if (!referencedContent.has(id)) { this.#contents.delete(id); if (content instanceof VFXFrame) content.close(); }

    return Object.freeze({ width: message.width, height: message.height, pixelRatio: message.pixelRatio, quads: Object.freeze(quads),
      ...(particleBatches.length ? { particleBatches: Object.freeze(particleBatches) } : {}),
      ...(spaces.length ? { spaces: Object.freeze(spaces) } : {}) });
  }

  dispose(): void {
    for (const content of this.#contents.values()) if (content instanceof VFXFrame) content.close();
    this.#contents.clear(); this.#geometry.clear(); this.#spaces.clear();
  }
}

const emptyQuad: AFXRendererQuad = Object.freeze({ content: null, transform: new AFXTransform3D(),
  bounds: Object.freeze({ x: 0, y: 0, width: 0, height: 0 }), uv: Object.freeze({ x: 0, y: 0, width: 1, height: 1 }), opacity: 0 });

const rectValues = (r: GFXRect) => [r.x, r.y, r.width, r.height];
const rect = (values: ArrayLike<number>, at: number): GFXRect =>
  Object.freeze({ x: values[at]!, y: values[at + 1]!, width: values[at + 2]!, height: values[at + 3]! });
const modulationValues = (m: AFXRendererColourModulation) =>
  [m.scale.r, m.scale.g, m.scale.b, m.scale.a, m.offset.r, m.offset.g, m.offset.b, m.offset.a];
const modulation = (v: ArrayLike<number>, at: number): AFXRendererColourModulation => Object.freeze({
  scale: Object.freeze({ r: v[at]!, g: v[at + 1]!, b: v[at + 2]!, a: v[at + 3]! }),
  offset: Object.freeze({ r: v[at + 4]!, g: v[at + 5]!, b: v[at + 6]!, a: v[at + 7]! }),
});

/** Particles given as objects, packed as AFXEmitterLayer packs them (see AFXPackedParticles). */
function packParticles(batch: AFXRendererParticleBatch): AFXPackedParticles {
  const images: GFXImage[] = [], index = new Map<GFXImage, number>();
  const values = new Float32Array(batch.particles.length * afxPackedParticleStride);
  const imageIndices = new Uint8Array(batch.particles.length);
  batch.particles.forEach((particle, i) => {
    let image = index.get(particle.contents);
    if (image === undefined) { index.set(particle.contents, image = images.length); images.push(particle.contents); }
    const c = particle.colour.converting("srgb").components, at = i * afxPackedParticleStride;
    values.set([particle.position.x, particle.position.y, particle.zPosition,
      Math.cos(particle.rotation) * particle.scale, Math.sin(particle.rotation) * particle.scale, c.r, c.g, c.b, c.a], at);
    imageIndices[i] = image;
  });
  return { images, count: batch.particles.length, values, imageIndices };
}

/** Rebuilds an image from texture pixels, which store rows bottom-up (afxImageTexturePixels). */
function imageFromTexturePixels(width: number, height: number, pixels: Uint8Array): GFXImage {
  const stride = width * 4, data = new Uint8Array(pixels.length);
  for (let y = 0; y < height; y++) data.set(pixels.subarray((height - 1 - y) * stride, (height - y) * stride), y * stride);
  return new GFXImage({ width, height, alpha: "straight", colourSpace: "srgb", data });
}
