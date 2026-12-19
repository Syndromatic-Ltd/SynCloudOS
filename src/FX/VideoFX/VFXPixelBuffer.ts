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

import { borrowGFXImageBytes, bytePixelComponents, GFXImage } from "../GraphicsFX/GFXImage";
import { VFXVideoFormat, type VFXPixelFormat } from "./VFXVideoFormat";

const BYTE_TO_UNIT = Float64Array.from({ length: 256 }, (_, i) => i / 255);
const CHROMA_CR_R = Float64Array.from({ length: 256 }, (_, i) => (i / 255 - 0.5) * 1.5748);
const CHROMA_CB_G = Float64Array.from({ length: 256 }, (_, i) => (i / 255 - 0.5) * -0.187324);
const CHROMA_CR_G = Float64Array.from({ length: 256 }, (_, i) => (i / 255 - 0.5) * -0.468124);
const CHROMA_CB_B = Float64Array.from({ length: 256 }, (_, i) => (i / 255 - 0.5) * 1.8556);

interface VFXPixelBacking {
  readonly format: VFXVideoFormat;
  readonly bytes: Uint8Array;
  refs: number;
  onZero?: (backing: VFXPixelBacking) => void;
}

const pixelBufferState = new WeakMap<VFXPixelBuffer, VFXPixelBacking | null>();

function pixelBufferFromBacking(backing: VFXPixelBacking, increment = true): VFXPixelBuffer {
  const value = Object.create(VFXPixelBuffer.prototype) as VFXPixelBuffer;
  if (increment) backing.refs += 1;
  pixelBufferState.set(value, backing);
  Object.freeze(value);
  return value;
}

function closedError(): DOMException {
  return new DOMException("Video pixel buffer is closed.", "InvalidStateError");
}

function byte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value * 255)));
}

function yuvFromRGB(r: number, g: number, b: number): readonly [number, number, number] {
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const u = -0.114572 * r - 0.385428 * g + 0.5 * b + 0.5;
  const v = 0.5 * r - 0.454153 * g - 0.045847 * b + 0.5;
  return [y, u, v];
}

function rgbFromYUV(y: number, u: number, v: number): readonly [number, number, number] {
  const cb = u - 0.5, cr = v - 0.5;
  return [
    Math.max(0, Math.min(1, y + 1.5748 * cr)),
    Math.max(0, Math.min(1, y - 0.187324 * cb - 0.468124 * cr)),
    Math.max(0, Math.min(1, y + 1.8556 * cb)),
  ];
}

export class VFXPixelBuffer {
  constructor(format: VFXVideoFormat, data?: Uint8Array) {
    if (!(format instanceof VFXVideoFormat)) throw new TypeError("Video pixel buffer requires a VFXVideoFormat.");
    if (data !== undefined && !(data instanceof Uint8Array)) throw new TypeError("Video pixel storage must be Uint8Array.");
    if (data && data.byteLength !== format.byteLength) throw new RangeError("Video pixel storage length must match the format plane layout.");
    const bytes = data ? data.slice() : new Uint8Array(format.byteLength);
    pixelBufferState.set(this, { format, bytes, refs: 1 });
    Object.freeze(this);
  }


  static fromGFXImage(image: GFXImage, options: Readonly<{ pixelFormat?: VFXPixelFormat }> = {}): VFXPixelBuffer {
    if (!(image instanceof GFXImage)) throw new TypeError("Video conversion requires a GFXImage.");
    const pixelFormat = options.pixelFormat ?? (image.pixelFormat === "bgra8" ? "bgra8" : "rgba8");
    const width = image.width, height = image.height;
    const format = new VFXVideoFormat({
      codedWidth: width,
      codedHeight: height,
      pixelFormat,
      colourSpace: image.colourSpace === "grayscale" ? "srgb" : image.colourSpace,
      alpha: pixelFormat === "i420" || pixelFormat === "nv12" ? "opaque" : image.alpha,
    });
    const bytes = new Uint8Array(format.byteLength);
    const src = borrowGFXImageBytes(image);
    const srcBpr = image.bytesPerRow, srcBpp = image.bytesPerPixel;
    const srcFmt = image.pixelFormat, srcAlpha = image.alpha;
    const fastRgbaSrc = (srcFmt === "rgba8" || srcFmt === "bgra8") && (srcAlpha === "straight" || srcAlpha === "opaque");
    const srcIsBgra = srcFmt === "bgra8";
    const forceOpaque = format.alpha === "opaque";

    if (pixelFormat === "rgba8" || pixelFormat === "bgra8") {
      const plane = format.planeLayouts[0]!;
      const dstIsBgra = pixelFormat === "bgra8";
      if (fastRgbaSrc && srcIsBgra === dstIsBgra && (!forceOpaque || srcAlpha === "opaque")) {
        const rowBytes = width * 4;
        for (let y = 0; y < height; y += 1) {
          const s = y * srcBpr;
          bytes.set(src.subarray(s, s + rowBytes), plane.offset + y * plane.bytesPerRow);
        }
      } else if (fastRgbaSrc) {
        const rOff = srcIsBgra ? 2 : 0, bOff = srcIsBgra ? 0 : 2;
        for (let y = 0; y < height; y += 1) {
          let s = y * srcBpr;
          let d = plane.offset + y * plane.bytesPerRow;
          for (let x = 0; x < width; x += 1, s += 4, d += 4) {
            const r = src[s + rOff]!, g = src[s + 1]!, b = src[s + bOff]!, a = forceOpaque || srcAlpha === "opaque" ? 255 : src[s + 3]!;
            if (dstIsBgra) { bytes[d] = b; bytes[d + 1] = g; bytes[d + 2] = r; bytes[d + 3] = a; }
            else { bytes[d] = r; bytes[d + 1] = g; bytes[d + 2] = b; bytes[d + 3] = a; }
          }
        }
      } else {
        for (let y = 0; y < height; y += 1) {
          const sRow = y * srcBpr, dRow = plane.offset + y * plane.bytesPerRow;
          for (let x = 0; x < width; x += 1) {
            const pixel = bytePixelComponents(src, sRow + x * srcBpp, srcFmt, srcAlpha);
            const d = dRow + x * 4;
            const r = byte(pixel.r), g = byte(pixel.g), b = byte(pixel.b), a = forceOpaque ? 255 : byte(pixel.a);
            if (dstIsBgra) { bytes[d] = b; bytes[d + 1] = g; bytes[d + 2] = r; bytes[d + 3] = a; }
            else { bytes[d] = r; bytes[d + 1] = g; bytes[d + 2] = b; bytes[d + 3] = a; }
          }
        }
      }
    } else {
      const yPlane = format.planeLayouts[0]!;
      const isI420 = pixelFormat === "i420";
      const uPlane = format.planeLayouts[1]!;
      const vPlane = isI420 ? format.planeLayouts[2]! : uPlane;
      const chromaHeight = (height + 1) >> 1, chromaWidth = (width + 1) >> 1;

      if (fastRgbaSrc) {
        const rOff = srcIsBgra ? 2 : 0, bOff = srcIsBgra ? 0 : 2;
        // Luma pass: zero allocations, direct byte indexing.
        for (let y = 0; y < height; y += 1) {
          let s = y * srcBpr;
          let d = yPlane.offset + y * yPlane.bytesPerRow;
          for (let x = 0; x < width; x += 1, s += 4, d += 1) {
            const luma = 0.2126 * src[s + rOff]! + 0.7152 * src[s + 1]! + 0.0722 * src[s + bOff]!;
            bytes[d] = luma <= 0 ? 0 : luma >= 255 ? 255 : Math.round(luma);
          }
        }
        // Chroma 2x2 box-filter pass: direct byte indexing.
        for (let cy = 0; cy < chromaHeight; cy += 1) {
          const y0 = cy << 1;
          const hasY1 = y0 + 1 < height;
          const sRow0 = y0 * srcBpr;
          const sRow1 = (y0 + 1) * srcBpr;
          const uRow = uPlane.offset + cy * uPlane.bytesPerRow;
          const vRow = vPlane.offset + cy * vPlane.bytesPerRow;
          for (let cx = 0; cx < chromaWidth; cx += 1) {
            const x0 = cx << 1;
            const hasX1 = x0 + 1 < width;
            let rSum = 0, gSum = 0, bSum = 0, count = 0;
            const p00 = sRow0 + x0 * 4;
            rSum += src[p00 + rOff]!; gSum += src[p00 + 1]!; bSum += src[p00 + bOff]!; count += 1;
            if (hasX1) {
              const p01 = p00 + 4;
              rSum += src[p01 + rOff]!; gSum += src[p01 + 1]!; bSum += src[p01 + bOff]!; count += 1;
            }
            if (hasY1) {
              const p10 = sRow1 + x0 * 4;
              rSum += src[p10 + rOff]!; gSum += src[p10 + 1]!; bSum += src[p10 + bOff]!; count += 1;
              if (hasX1) {
                const p11 = p10 + 4;
                rSum += src[p11 + rOff]!; gSum += src[p11 + 1]!; bSum += src[p11 + bOff]!; count += 1;
              }
            }
            const invC = 1 / count;
            const r = rSum * invC, g = gSum * invC, b = bSum * invC;
            const uVal = -0.114572 * r - 0.385428 * g + 0.5 * b + 127.5;
            const vVal = 0.5 * r - 0.454153 * g - 0.045847 * b + 127.5;
            const uByte = uVal <= 0 ? 0 : uVal >= 255 ? 255 : Math.round(uVal);
            const vByte = vVal <= 0 ? 0 : vVal >= 255 ? 255 : Math.round(vVal);
            if (isI420) {
              bytes[uRow + cx] = uByte;
              bytes[vRow + cx] = vByte;
            } else {
              const off = uRow + cx * 2;
              bytes[off] = uByte;
              bytes[off + 1] = vByte;
            }
          }
        }
      } else {
        for (let y = 0; y < height; y += 1) {
          const sRow = y * srcBpr, dRow = yPlane.offset + y * yPlane.bytesPerRow;
          for (let x = 0; x < width; x += 1) {
            const pixel = bytePixelComponents(src, sRow + x * srcBpp, srcFmt, srcAlpha);
            bytes[dRow + x] = byte(0.2126 * pixel.r + 0.7152 * pixel.g + 0.0722 * pixel.b);
          }
        }
        for (let cy = 0; cy < chromaHeight; cy += 1) {
          for (let cx = 0; cx < chromaWidth; cx += 1) {
            let u = 0, v = 0, count = 0;
            for (let dy = 0; dy < 2; dy += 1) for (let dx = 0; dx < 2; dx += 1) {
              const x = cx * 2 + dx, y = cy * 2 + dy;
              if (x >= width || y >= height) continue;
              const pixel = bytePixelComponents(src, y * srcBpr + x * srcBpp, srcFmt, srcAlpha);
              u += -0.114572 * pixel.r - 0.385428 * pixel.g + 0.5 * pixel.b + 0.5;
              v += 0.5 * pixel.r - 0.454153 * pixel.g - 0.045847 * pixel.b + 0.5;
              count += 1;
            }
            if (isI420) {
              bytes[uPlane.offset + cy * uPlane.bytesPerRow + cx] = byte(u / count);
              bytes[vPlane.offset + cy * vPlane.bytesPerRow + cx] = byte(v / count);
            } else {
              const off = uPlane.offset + cy * uPlane.bytesPerRow + cx * 2;
              bytes[off] = byte(u / count); bytes[off + 1] = byte(v / count);
            }
          }
        }
      }
    }
    return pixelBufferFromBacking({ format, bytes, refs: 1 }, false);
  }

  get closed(): boolean { return pixelBufferState.get(this) === null; }
  get format(): VFXVideoFormat { return this.assertLive().format; }
  get byteLength(): number { return this.assertLive().bytes.byteLength; }

  clone(): VFXPixelBuffer {
    return pixelBufferFromBacking(this.assertLive());
  }

  transfer(): VFXPixelBuffer {
    const backing = this.assertLive();
    pixelBufferState.set(this, null);
    return pixelBufferFromBacking(backing, false);
  }

  copyData(): Uint8Array {
    return this.assertLive().bytes.slice();
  }

  copyPlane(index: number): Uint8Array {
    const backing = this.assertLive();
    if (!Number.isSafeInteger(index) || index < 0 || index >= backing.format.planeLayouts.length) throw new RangeError("Video plane index is outside the format.");
    const plane = backing.format.planeLayouts[index]!;
    return backing.bytes.slice(plane.offset, plane.offset + plane.byteLength);
  }

  toGFXImage(): GFXImage {
    const backing = this.assertLive(), format = backing.format;
    const width = format.codedWidth, height = format.codedHeight;
    const src = backing.bytes;
    const output = new Uint8Array(width * height * 4);
    if (format.pixelFormat === "rgba8" || format.pixelFormat === "bgra8") {
      const plane = format.planeLayouts[0]!;
      const isRgba = format.pixelFormat === "rgba8";
      const opaque = format.alpha === "opaque";
      if (isRgba && !opaque) {
        const rowBytes = width * 4;
        for (let y = 0; y < height; y += 1) {
          const s = plane.offset + y * plane.bytesPerRow;
          output.set(src.subarray(s, s + rowBytes), y * rowBytes);
        }
      } else {
        for (let y = 0; y < height; y += 1) {
          let s = plane.offset + y * plane.bytesPerRow;
          let t = y * width * 4;
          for (let x = 0; x < width; x += 1, s += 4, t += 4) {
            output[t] = isRgba ? src[s]! : src[s + 2]!;
            output[t + 1] = src[s + 1]!;
            output[t + 2] = isRgba ? src[s + 2]! : src[s]!;
            output[t + 3] = opaque ? 255 : src[s + 3]!;
          }
        }
      }
    } else {
      const yPlane = format.planeLayouts[0]!;
      const yOff0 = yPlane.offset, yStride = yPlane.bytesPerRow;
      if (format.pixelFormat === "i420") {
        const up = format.planeLayouts[1]!, vp = format.planeLayouts[2]!;
        const uOff0 = up.offset, uStride = up.bytesPerRow;
        const vOff0 = vp.offset, vStride = vp.bytesPerRow;
        for (let y = 0; y < height; y += 1) {
          const yRow = yOff0 + y * yStride;
          const cy = y >> 1;
          const uRow = uOff0 + cy * uStride;
          const vRow = vOff0 + cy * vStride;
          let t = y * width * 4;
          for (let x = 0; x < width; x += 1, t += 4) {
            const luma = BYTE_TO_UNIT[src[yRow + x]!]!;
            const cx = x >> 1;
            const uIdx = src[uRow + cx]!;
            const vIdx = src[vRow + cx]!;
            const r = luma + CHROMA_CR_R[vIdx]!;
            const g = luma + CHROMA_CB_G[uIdx]! + CHROMA_CR_G[vIdx]!;
            const b = luma + CHROMA_CB_B[uIdx]!;
            output[t] = r <= 0 ? 0 : r >= 1 ? 255 : Math.round(r * 255);
            output[t + 1] = g <= 0 ? 0 : g >= 1 ? 255 : Math.round(g * 255);
            output[t + 2] = b <= 0 ? 0 : b >= 1 ? 255 : Math.round(b * 255);
            output[t + 3] = 255;
          }
        }
      } else {
        const uv = format.planeLayouts[1]!;
        const uvOff0 = uv.offset, uvStride = uv.bytesPerRow;
        for (let y = 0; y < height; y += 1) {
          const yRow = yOff0 + y * yStride;
          const uvRow = uvOff0 + (y >> 1) * uvStride;
          let t = y * width * 4;
          for (let x = 0; x < width; x += 1, t += 4) {
            const luma = BYTE_TO_UNIT[src[yRow + x]!]!;
            const off = uvRow + ((x >> 1) << 1);
            const uIdx = src[off]!;
            const vIdx = src[off + 1]!;
            const r = luma + CHROMA_CR_R[vIdx]!;
            const g = luma + CHROMA_CB_G[uIdx]! + CHROMA_CR_G[vIdx]!;
            const b = luma + CHROMA_CB_B[uIdx]!;
            output[t] = r <= 0 ? 0 : r >= 1 ? 255 : Math.round(r * 255);
            output[t + 1] = g <= 0 ? 0 : g >= 1 ? 255 : Math.round(g * 255);
            output[t + 2] = b <= 0 ? 0 : b >= 1 ? 255 : Math.round(b * 255);
            output[t + 3] = 255;
          }
        }
      }
    }
    return new GFXImage({ width, height, pixelFormat: "rgba8", alpha: format.alpha, colourSpace: format.colourSpace, data: output });
  }

  close(): void {
    const backing = pixelBufferState.get(this);
    if (!backing) return;
    pixelBufferState.set(this, null);
    backing.refs -= 1;
    if (backing.refs === 0) backing.onZero?.(backing);
  }

  private assertLive(): VFXPixelBacking {
    const backing = pixelBufferState.get(this);
    if (!backing) throw closedError();
    return backing;
  }
}

export interface VFXPixelBufferPoolOptions {
  readonly maximumBuffers?: number;
  readonly maximumBytes?: number;
}

export interface VFXPixelBufferPoolDiagnostics {
  readonly allocatedBuffers: number;
  readonly availableBuffers: number;
  readonly liveHandles: number;
  readonly retainedBytes: number;
  readonly allocationCount: number;
  readonly reuseCount: number;
  readonly disposed: boolean;
}

export class VFXPixelBufferPool {
  readonly #maximumBuffers: number;
  readonly #maximumBytes: number;
  readonly #backings = new Set<VFXPixelBacking>();
  readonly #available: VFXPixelBacking[] = [];
  #allocationCount = 0;
  #reuseCount = 0;
  #disposed = false;

  constructor(options: VFXPixelBufferPoolOptions = {}) {
    const maximumBuffers = options.maximumBuffers ?? 16, maximumBytes = options.maximumBytes ?? 64 * 1024 * 1024;
    if (!Number.isSafeInteger(maximumBuffers) || maximumBuffers < 1 || maximumBuffers > 4096) throw new RangeError("Video pool maximumBuffers must be between 1 and 4096.");
    if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > 512 * 1024 * 1024) throw new RangeError("Video pool maximumBytes must be between 1 byte and 512 MiB.");
    this.#maximumBuffers = maximumBuffers;
    this.#maximumBytes = maximumBytes;
  }

  acquire(format: VFXVideoFormat, data?: Uint8Array): VFXPixelBuffer {
    if (this.#disposed) throw new DOMException("Video pixel pool is disposed.", "InvalidStateError");
    if (!(format instanceof VFXVideoFormat)) throw new TypeError("Video pool requires a VFXVideoFormat.");
    if (data !== undefined && (!(data instanceof Uint8Array) || data.byteLength !== format.byteLength)) throw new RangeError("Video pool input must match the requested format byte length.");
    const candidateIndex = this.#available.findIndex((candidate) => candidate.format.equals(format));
    let backing: VFXPixelBacking;
    if (candidateIndex >= 0) {
      backing = this.#available.splice(candidateIndex, 1)[0]!;
      backing.refs = 1;
      this.#reuseCount += 1;
    } else {
      const retainedBytes = [...this.#backings].reduce((sum, entry) => sum + entry.bytes.byteLength, 0);
      if (this.#backings.size >= this.#maximumBuffers || format.byteLength > this.#maximumBytes - retainedBytes)
        throw new DOMException("Video pixel pool quota reached.", "QuotaExceededError");
      backing = { format, bytes: new Uint8Array(format.byteLength), refs: 1 };
      backing.onZero = (released) => this.#releaseBacking(released);
      this.#backings.add(backing);
      this.#allocationCount += 1;
    }
    backing.bytes.fill(0);
    if (data) backing.bytes.set(data);
    return pixelBufferFromBacking(backing, false);
  }

  diagnostics(): VFXPixelBufferPoolDiagnostics {
    return Object.freeze({
      allocatedBuffers: this.#backings.size,
      availableBuffers: this.#available.length,
      liveHandles: [...this.#backings].reduce((sum, entry) => sum + entry.refs, 0),
      retainedBytes: [...this.#backings].reduce((sum, entry) => sum + entry.bytes.byteLength, 0),
      allocationCount: this.#allocationCount,
      reuseCount: this.#reuseCount,
      disposed: this.#disposed,
    });
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const backing of [...this.#available]) this.#backings.delete(backing);
    this.#available.length = 0;
    for (const backing of [...this.#backings]) if (backing.refs === 0) this.#backings.delete(backing);
  }

  #releaseBacking(backing: VFXPixelBacking): void {
    if (!this.#backings.has(backing)) return;
    if (this.#disposed) {
      this.#backings.delete(backing);
      return;
    }
    this.#available.push(backing);
  }
}
