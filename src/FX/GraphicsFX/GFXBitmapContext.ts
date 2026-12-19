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

import { SynCloudOSLifecycleRecord } from "../../SynCloudOS/fxRuntimeContracts";
import { GFXShadow } from "./GFXShadow";
import { filterShadowAlpha, sampleShadowAlpha } from "./bitmapShadow";
import type { GFXBlendMode, GFXShadowValue, GFXFillRule } from "./graphicsTypes";
import { GFXColour } from "./GFXColour";
import { GFXGradient } from "./GFXGradient";
import { GFXImage, type GFXInterpolation } from "./GFXImage";
import { GFXShading } from "./GFXShading";
import { GFXPattern } from "./GFXPattern";
import { GFXPath, gfxPathContainsTrusted, gfxPathGeometry, type GFXStrokeOptions } from "./GFXPath";
import { GFXIdentityTransform, normaliseAffineTransform, normaliseRect, invertTransform, transformPoint, transformRect, type GFXAffineTransform, type GFXPoint, type GFXRect } from "./GFXGeometry";
import type { GFXRGBAComponents } from "./colourTypes";
import { GFXTransparencyGroup, type GFXTransparencyGroupOptions } from "./GFXTransparencyGroup";
export type GFXBitmapPaint = GFXColour | GFXGradient | GFXPattern | GFXShading;
interface Clip {
    readonly path: GFXPath;
    readonly rule: GFXFillRule;
    readonly inverse: GFXAffineTransform;
}
interface Mask {
    readonly image: GFXImage;
    readonly rect: GFXRect;
    readonly inverse: GFXAffineTransform;
}
interface State {
    readonly interpolation: GFXInterpolation;
    readonly antialiasing: boolean;
    readonly blendMode: GFXBlendMode;
    readonly shadow: GFXShadow | null;
    readonly transform: GFXAffineTransform;
    readonly alpha: number;
    readonly clips: readonly Clip[];
    readonly masks: readonly Mask[];
    readonly patternPhase: GFXPoint;
}
interface TransparencyGroupState {
    readonly token: GFXTransparencyGroup;
    readonly bytes: Uint8Array;
    readonly stateBefore: State;
    readonly stackDepth: number;
}
const bitmapBlendModes: readonly GFXBlendMode[] = ["normal", "multiply", "screen", "overlay", "darken", "lighten", "source-in", "source-out", "source-atop", "destination-in", "destination-out", "destination-atop", "xor", "copy", "clear"];
const inside = (p: GFXPoint, r: GFXRect) => p.x >= r.x && p.y >= r.y && p.x < r.x + r.width && p.y < r.y + r.height;
/** Portable RGBA8 raster surface. Coverage antialiasing is opt-in; it owns no DOM or runtime authority. */
export class GFXBitmapContext {
    readonly #lifecycle = new SynCloudOSLifecycleRecord({ kind: "GFXBitmapContext" });
    readonly width: number;
    readonly height: number;
    readonly scale: number;
    readonly pixelWidth: number;
    readonly pixelHeight: number;
    #bytes: Uint8Array | null;
    #state: State = { transform: GFXIdentityTransform, alpha: 1, clips: [], masks: [], antialiasing: false, blendMode: "normal", shadow: null, interpolation: "nearest", patternPhase: Object.freeze({ x: 0, y: 0 }) };
    #stack: State[] = [];
    #groups: TransparencyGroupState[] = [];
    #groupSequence = 0;
    constructor(options: Readonly<{
        width: number;
        height: number;
        scale?: number;
    }>) {
        const scale = options.scale ?? 1;
        if (![options.width, options.height, scale].every(n => Number.isFinite(n) && n > 0) || scale > 8)
            throw new RangeError("Bitmap dimensions and scale must be finite and positive; scale must not exceed eight.");
        this.width = options.width;
        this.height = options.height;
        this.scale = scale;
        this.pixelWidth = Math.ceil(this.width * scale);
        this.pixelHeight = Math.ceil(this.height * scale);
        if (this.pixelWidth * this.pixelHeight > 16 * 1024 * 1024)
            throw new RangeError("Bitmap exceeds 16 megapixels.");
        this.#bytes = new Uint8Array(this.pixelWidth * this.pixelHeight * 4);
        Object.freeze(this);
    }
    #assert(operation: string): Uint8Array {
        if (!this.#bytes)
            throw this.#lifecycle.error({ code: "GFX_BITMAP_CONTEXT_DISPOSED", operation: operation });
        return this.#bytes;
    }
    #target(operation: string): Uint8Array {
        this.#assert(operation);
        return this.#groups.at(-1)?.bytes ?? this.#bytes!;
    }
    save(): void {
        this.#assert("save");
        if (this.#stack.length >= 64)
            throw new RangeError("Bitmap state depth exceeded.");
        this.#stack.push(this.#state);
    }
    restore(): void {
        this.#assert("restore");
        const activeGroup = this.#groups.at(-1);
        if (activeGroup && this.#stack.length <= activeGroup.stackDepth)
            throw new Error("Bitmap restore has no matching save inside the transparency group.");
        const state = this.#stack.pop();
        if (!state)
            throw new Error("Bitmap restore has no matching save.");
        this.#state = state;
    }
    setTransform(transform: GFXAffineTransform): void {
        this.#assert("setTransform");
        const t = normaliseAffineTransform(transform);
        invertTransform(t);
        this.#state = { ...this.#state, transform: t };
    }
    convertPointToDeviceSpace(point: GFXPoint): GFXPoint {
        this.#assert("convertPointToDeviceSpace");
        const transformed = transformPoint(point, this.#state.transform);
        return Object.freeze({ x: transformed.x * this.scale, y: transformed.y * this.scale });
    }
    convertPointFromDeviceSpace(point: GFXPoint): GFXPoint {
        this.#assert("convertPointFromDeviceSpace");
        if (!Number.isFinite(point.x) || !Number.isFinite(point.y))
            throw new RangeError("Device point must be finite.");
        return transformPoint({ x: point.x / this.scale, y: point.y / this.scale }, invertTransform(this.#state.transform));
    }
    setAlpha(alpha: number): void {
        this.#assert("setAlpha");
        if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1)
            throw new RangeError("Alpha must be in [0,1].");
        this.#state = { ...this.#state, alpha };
    }
    /** Use sixteen premultiplied coverage samples per output pixel. */
    setInterpolation(mode: GFXInterpolation): void {
        this.#assert("setInterpolation");
        if (mode !== "nearest" && mode !== "linear")
            throw new TypeError("Unsupported image interpolation.");
        this.#state = { ...this.#state, interpolation: mode };
    }
    setAntialiasing(enabled: boolean): void {
        this.#assert("setAntialiasing");
        if (typeof enabled !== "boolean")
            throw new TypeError("Antialiasing requires a boolean.");
        this.#state = { ...this.#state, antialiasing: enabled };
    }
    setBlendMode(blendMode: GFXBlendMode): void {
        this.#assert("setBlendMode");
        if (!bitmapBlendModes.includes(blendMode))
            throw new TypeError("Unsupported bitmap blend mode.");
        this.#state = { ...this.#state, blendMode };
    }
    setPatternPhase(phase: GFXPoint): void {
        this.#assert("setPatternPhase");
        if (!Number.isFinite(phase.x) || !Number.isFinite(phase.y))
            throw new RangeError("Pattern phase must be finite.");
        this.#state = { ...this.#state, patternPhase: Object.freeze({ x: phase.x, y: phase.y }) };
    }
    beginTransparencyGroup(options: GFXTransparencyGroupOptions = {}): GFXTransparencyGroup {
        this.#assert("beginTransparencyGroup");
        if (this.#groups.length >= 16)
            throw new RangeError("Transparency group depth exceeded.");
        const alpha = options.alpha ?? this.#state.alpha, blendMode = options.blendMode ?? this.#state.blendMode;
        if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1 || !bitmapBlendModes.includes(blendMode))
            throw new RangeError("Invalid bitmap transparency group.");
        const token = new GFXTransparencyGroup(`bitmap:${++this.#groupSequence}`, alpha, blendMode);
        const stateBefore = this.#state;
        this.#groups.push({ token, bytes: new Uint8Array(this.#assert("beginTransparencyGroup").length), stateBefore, stackDepth: this.#stack.length });
        this.#state = { ...stateBefore, alpha: 1, blendMode: "normal" };
        return token;
    }
    endTransparencyGroup(group: GFXTransparencyGroup): void {
        this.#assert("endTransparencyGroup");
        const entry = this.#groups.at(-1);
        if (!entry || entry.token !== group)
            throw new Error("Transparency group has no matching active scope.");
        if (this.#stack.length !== entry.stackDepth)
            throw new Error("Bitmap transparency group has unbalanced save/restore state.");
        this.#groups.pop();
        const target = this.#target("endTransparencyGroup");
        this.#state = { ...entry.stateBefore, alpha: 1, blendMode: group.blendMode };
        for (let index = 0; index < entry.bytes.length; index += 4) {
            const alpha = entry.bytes[index + 3]! / 255;
            if (!alpha)
                continue;
            this.#blend(target, index, { r: entry.bytes[index]! / 255, g: entry.bytes[index + 1]! / 255, b: entry.bytes[index + 2]! / 255, a: alpha }, group.alpha);
        }
        this.#state = entry.stateBefore;
    }
    /** Offset, blur and spread are surface logical units. Blur's Gaussian sigma is blur / 2. */
    setShadow(value: GFXShadowValue | null): void {
        this.#assert("setShadow");
        const shadow = value === null ? null : value instanceof GFXShadow ? value : new GFXShadow(value);
        if (shadow && shadow.spread < 0)
            throw new RangeError("Bitmap shadow spread must be non-negative.");
        this.#state = { ...this.#state, shadow };
    }
    clip(path: GFXPath, rule: GFXFillRule = "nonzero"): void {
        if (rule !== "nonzero" && rule !== "evenodd")
            throw new TypeError("Unsupported clip rule.");
        this.#assert("clip");
        if (!(path instanceof GFXPath))
            throw new TypeError("Clip requires GFXPath.");
        if (this.#state.clips.length >= 64)
            throw new RangeError("Clip depth exceeded.");
        this.#state = { ...this.#state, clips: [...this.#state.clips, { path, rule, inverse: invertTransform(this.#state.transform) }] };
    }
    clipToMask(image: GFXImage, rect: GFXRect): void {
        this.#assert("clipToMask");
        if (!(image instanceof GFXImage))
            throw new TypeError("Mask requires GFXImage.");
        if (this.#state.masks.length >= 64)
            throw new RangeError("Mask depth exceeded.");
        const bounds = normaliseRect(rect);
        if (!bounds.width || !bounds.height)
            throw new RangeError("Mask destination must be nonempty.");
        this.#state = { ...this.#state, masks: [...this.#state.masks, { image, rect: bounds, inverse: invertTransform(this.#state.transform) }] };
    }
    #coverageXY(wx: number, wy: number, includeAlpha = true): number {
        const clips = this.#state.clips;
        for (let i = 0; i < clips.length; i++) {
            const clip = clips[i]!;
            const inv = clip.inverse;
            const cx = inv.a * wx + inv.c * wy + inv.tx;
            const cy = inv.b * wx + inv.d * wy + inv.ty;
            if (!gfxPathContainsTrusted(clip.path, cx, cy, clip.rule))
                return 0;
        }
        let alpha = includeAlpha ? this.#state.alpha : 1;
        const masks = this.#state.masks;
        for (let i = 0; i < masks.length; i++) {
            const mask = masks[i]!;
            const inv = mask.inverse;
            const px = inv.a * wx + inv.c * wy + inv.tx;
            const py = inv.b * wx + inv.d * wy + inv.ty;
            const r = mask.rect;
            if (px < r.x || py < r.y || px >= r.x + r.width || py >= r.y + r.height)
                return 0;
            const x = Math.floor((px - r.x) / r.width * mask.image.width);
            const y = Math.floor((py - r.y) / r.height * mask.image.height);
            alpha *= mask.image.pixel(x, y).a;
        }
        return alpha;
    }
    #blendRGBA(bytes: Uint8Array, index: number, sr: number, sg: number, sb: number, srcA: number, coverage: number): void {
        const sa = srcA * coverage;
        const composite = this.#state.blendMode;
        if (composite === "normal") {
            const da = bytes[index + 3]! / 255;
            if (da === 0) {
                bytes[index] = Math.round(sr * 255);
                bytes[index + 1] = Math.round(sg * 255);
                bytes[index + 2] = Math.round(sb * 255);
                bytes[index + 3] = Math.round(sa * 255);
                return;
            }
            const invSa = 1 - sa;
            const alpha = sa + da * invSa;
            if (!alpha) {
                bytes[index] = 0; bytes[index + 1] = 0; bytes[index + 2] = 0; bytes[index + 3] = 0;
                return;
            }
            const invAlpha255 = 255 / alpha;
            const daInvSa = da * invSa;
            bytes[index] = Math.round(((bytes[index]! / 255) * daInvSa + sr * sa) * invAlpha255);
            bytes[index + 1] = Math.round(((bytes[index + 1]! / 255) * daInvSa + sg * sa) * invAlpha255);
            bytes[index + 2] = Math.round(((bytes[index + 2]! / 255) * daInvSa + sb * sa) * invAlpha255);
            bytes[index + 3] = Math.round(alpha * 255);
            return;
        }
        const da = bytes[index + 3]! / 255;
        if (composite === "clear" || composite === "copy" || composite === "source-in" || composite === "source-out" || composite === "source-atop" || composite === "destination-in" || composite === "destination-out" || composite === "destination-atop" || composite === "xor") {
            let sourceFactor = 1, destinationFactor = 1 - sa;
            switch (composite) {
                case "clear": sourceFactor = 0; destinationFactor = 0; break;
                case "copy": sourceFactor = 1; destinationFactor = 0; break;
                case "source-in": sourceFactor = da; destinationFactor = 0; break;
                case "source-out": sourceFactor = 1 - da; destinationFactor = 0; break;
                case "source-atop": sourceFactor = da; destinationFactor = 1 - sa; break;
                case "destination-in": sourceFactor = 0; destinationFactor = sa; break;
                case "destination-out": sourceFactor = 0; destinationFactor = 1 - sa; break;
                case "destination-atop": sourceFactor = 1 - da; destinationFactor = sa; break;
                case "xor": sourceFactor = 1 - da; destinationFactor = 1 - sa; break;
            }
            const alpha = sa * sourceFactor + da * destinationFactor;
            if (!alpha) {
                bytes[index] = 0; bytes[index + 1] = 0; bytes[index + 2] = 0; bytes[index + 3] = 0;
                return;
            }
            const invAlpha255 = 255 / alpha;
            const sMul = sa * sourceFactor;
            const dMul = (da * destinationFactor) / 255;
            bytes[index] = Math.round((sr * sMul + bytes[index]! * dMul) * invAlpha255);
            bytes[index + 1] = Math.round((sg * sMul + bytes[index + 1]! * dMul) * invAlpha255);
            bytes[index + 2] = Math.round((sb * sMul + bytes[index + 2]! * dMul) * invAlpha255);
            bytes[index + 3] = Math.round(alpha * 255);
            return;
        }
        const alpha = sa + da * (1 - sa);
        if (!alpha) {
            bytes[index] = 0; bytes[index + 1] = 0; bytes[index + 2] = 0; bytes[index + 3] = 0;
            return;
        }
        const invAlpha255 = 255 / alpha;
        const br = bytes[index]! / 255, bg = bytes[index + 1]! / 255, bb = bytes[index + 2]! / 255;
        let mr: number, mg: number, mb: number;
        switch (composite) {
            case "multiply": mr = br * sr; mg = bg * sg; mb = bb * sb; break;
            case "screen": mr = br + sr - br * sr; mg = bg + sg - bg * sg; mb = bb + sb - bb * sb; break;
            case "overlay":
                mr = br <= 0.5 ? 2 * br * sr : 1 - 2 * (1 - br) * (1 - sr);
                mg = bg <= 0.5 ? 2 * bg * sg : 1 - 2 * (1 - bg) * (1 - sg);
                mb = bb <= 0.5 ? 2 * bb * sb : 1 - 2 * (1 - bb) * (1 - sb);
                break;
            case "darken": mr = Math.min(br, sr); mg = Math.min(bg, sg); mb = Math.min(bb, sb); break;
            case "lighten": mr = Math.max(br, sr); mg = Math.max(bg, sg); mb = Math.max(bb, sb); break;
            default: mr = sr; mg = sg; mb = sb; break;
        }
        const kB = (1 - sa) * da, kS = (1 - da) * sa, kM = sa * da;
        bytes[index] = Math.round((kB * br + kS * sr + kM * mr) * invAlpha255);
        bytes[index + 1] = Math.round((kB * bg + kS * sg + kM * mg) * invAlpha255);
        bytes[index + 2] = Math.round((kB * bb + kS * sb + kM * mb) * invAlpha255);
        bytes[index + 3] = Math.round(alpha * 255);
    }
    #blend(bytes: Uint8Array, index: number, colour: GFXRGBAComponents, coverage: number): void {
        this.#blendRGBA(bytes, index, colour.r, colour.g, colour.b, colour.a, coverage);
    }
    #sampleSource(sample: (point: GFXPoint) => GFXColour | null, inverse: GFXAffineTransform, x: number, y: number, clipped: boolean): GFXRGBAComponents {
        const grid = this.#state.antialiasing ? 4 : 1;
        const invScale = 1 / this.scale;
        let red = 0, green = 0, blue = 0, alpha = 0;
        for (let sy = 0; sy < grid; sy++) {
            const wy = (y + (sy + 0.5) / grid) * invScale;
            for (let sx = 0; sx < grid; sx++) {
                const wx = (x + (sx + 0.5) / grid) * invScale;
                const coverage = clipped ? this.#coverageXY(wx, wy) : this.#state.alpha;
                if (!coverage)
                    continue;
                const colour = sample({ x: inverse.a * wx + inverse.c * wy + inverse.tx, y: inverse.b * wx + inverse.d * wy + inverse.ty });
                if (!colour)
                    continue;
                const value = colour.converting("srgb").components;
                const a = value.a * coverage;
                red += value.r * a;
                green += value.g * a;
                blue += value.b * a;
                alpha += a;
            }
        }
        return { r: alpha ? red / alpha : 0, g: alpha ? green / alpha : 0, b: alpha ? blue / alpha : 0, a: alpha / (grid * grid) };
    }
    #clipPixel(x: number, y: number): number {
        const grid = this.#state.antialiasing ? 4 : 1;
        const invScale = 1 / this.scale;
        let coverage = 0;
        for (let sy = 0; sy < grid; sy++) {
            const wy = (y + (sy + 0.5) / grid) * invScale;
            for (let sx = 0; sx < grid; sx++)
                coverage += this.#coverageXY((x + (sx + 0.5) / grid) * invScale, wy, false);
        }
        return coverage / (grid * grid);
    }
    #deviceBounds(rect: GFXRect): { minX: number; maxX: number; minY: number; maxY: number } | null {
        const worldRect = transformRect(rect, this.#state.transform);
        const minX = Math.max(0, Math.floor(worldRect.x * this.scale) - 1);
        const minY = Math.max(0, Math.floor(worldRect.y * this.scale) - 1);
        const maxX = Math.min(this.pixelWidth - 1, Math.ceil((worldRect.x + worldRect.width) * this.scale) + 1);
        const maxY = Math.min(this.pixelHeight - 1, Math.ceil((worldRect.y + worldRect.height) * this.scale) + 1);
        if (minX > maxX || minY > maxY) return null;
        return { minX, maxX, minY, maxY };
    }
    #draw(operation: string, sample: (point: GFXPoint) => GFXColour | null, complexity = 1, sourceRect?: GFXRect): void {
        const bytes = this.#target(operation), inverse = invertTransform(this.#state.transform);
        const samples = this.#state.antialiasing ? 16 : 1;
        const clipWork = this.#state.clips.reduce((n, clip) => n + clip.path.commands.length, 0) + this.#state.masks.length;
        const baseWork = this.pixelWidth * this.pixelHeight * samples * (complexity + clipWork);
        if (baseWork > 64 * 1024 * 1024)
            throw new RangeError("Raster operation exceeds the portable work budget.");
        const shadow = this.#state.shadow;
        if (shadow && shadow.colour.components.a && this.#state.alpha) {
            const dx = shadow.offset.x * this.scale, dy = shadow.offset.y * this.scale;
            const sigma = shadow.blur * this.scale / 2;
            const radius = Math.ceil(sigma * 3), spread = Math.ceil(shadow.spread * this.scale);
            const paddingX = Math.ceil(Math.abs(dx)) + radius + spread + 2;
            const paddingY = Math.ceil(Math.abs(dy)) + radius + spread + 2;
            const width = this.pixelWidth + 2 * paddingX, height = this.pixelHeight + 2 * paddingY;
            const pixels = width * height;
            const filterWork = 2 * (2 * radius + 1) + 2 * (2 * spread + 1);
            if (!Number.isSafeInteger(pixels) || pixels > 16 * 1024 * 1024 || baseWork + pixels * (samples * complexity + filterWork) > 64 * 1024 * 1024)
                throw new RangeError("Bitmap shadow exceeds the allocation or work limit.");
            const alpha = new Float32Array(pixels);
            for (let y = 0; y < height; y++)
                for (let x = 0; x < width; x++)
                    alpha[y * width + x] = this.#sampleSource(sample, inverse, x - paddingX, y - paddingY, false).a;
            const blurred = filterShadowAlpha(alpha, width, height, spread, sigma);
            const colour = shadow.colour.converting("srgb").components;
            for (let y = 0; y < this.pixelHeight; y++) {
                for (let x = 0; x < this.pixelWidth; x++) {
                    const coverage = this.#clipPixel(x, y) * sampleShadowAlpha(blurred, width, height, x + paddingX - dx, y + paddingY - dy);
                    if (coverage)
                        this.#blendRGBA(bytes, (y * this.pixelWidth + x) * 4, colour.r, colour.g, colour.b, colour.a, coverage);
                }
            }
        }
        const roi = sourceRect ? this.#deviceBounds(sourceRect) : { minX: 0, maxX: this.pixelWidth - 1, minY: 0, maxY: this.pixelHeight - 1 };
        if (!roi) return;
        for (let y = roi.minY; y <= roi.maxY; y++) {
            for (let x = roi.minX; x <= roi.maxX; x++) {
                const colour = this.#sampleSource(sample, inverse, x, y, true);
                if (colour.a)
                    this.#blendRGBA(bytes, (y * this.pixelWidth + x) * 4, colour.r, colour.g, colour.b, colour.a, 1);
            }
        }
    }
    /** Scanline polygon fill rasterizer (1× or 4×4 exact subpixel coverage, bbox-clipped). */
    #fillPathScanline(bytes: Uint8Array, path: GFXPath, paint: GFXBitmapPaint, rule: GFXFillRule, paintBounds: GFXRect): void {
        const roi = this.#deviceBounds(paintBounds);
        if (!roi) return;
        const t = this.#state.transform;
        const scale = this.scale;
        const ta = t.a * scale, tb = t.b * scale, tc = t.c * scale, td = t.d * scale, ttx = t.tx * scale, tty = t.ty * scale;
        const geom = gfxPathGeometry(path);
        const contours = geom.contours;
        // Build flat device-space edge list (y0 < y1 normalized with winding direction).
        const edgeY0: number[] = [];
        const edgeY1: number[] = [];
        const edgeX0: number[] = [];
        const edgeInvSlope: number[] = [];
        const edgeDir: number[] = [];
        let globalMinY = Infinity, globalMaxY = -Infinity;
        for (let ci = 0; ci < contours.length; ci++) {
            const pts = contours[ci]!.points;
            const len = pts.length;
            if (len < 3) continue;
            for (let i = 0; i < len; i++) {
                const p0 = pts[i]!;
                const p1 = pts[i + 1 < len ? i + 1 : 0]!;
                const x0 = ta * p0.x + tc * p0.y + ttx;
                const y0 = tb * p0.x + td * p0.y + tty;
                const x1 = ta * p1.x + tc * p1.y + ttx;
                const y1 = tb * p1.x + td * p1.y + tty;
                if (y0 === y1) continue;
                if (y0 < y1) {
                    edgeY0.push(y0); edgeY1.push(y1); edgeX0.push(x0); edgeInvSlope.push((x1 - x0) / (y1 - y0)); edgeDir.push(1);
                    if (y0 < globalMinY) globalMinY = y0;
                    if (y1 > globalMaxY) globalMaxY = y1;
                } else {
                    edgeY0.push(y1); edgeY1.push(y0); edgeX0.push(x1); edgeInvSlope.push((x0 - x1) / (y0 - y1)); edgeDir.push(-1);
                    if (y1 < globalMinY) globalMinY = y1;
                    if (y0 > globalMaxY) globalMaxY = y0;
                }
            }
        }
        const edgeCount = edgeY0.length;
        if (edgeCount === 0) return;

        const yStart = Math.max(roi.minY, Math.floor(globalMinY));
        const yEnd = Math.min(roi.maxY, Math.ceil(globalMaxY));
        if (yStart > yEnd) return;

        const grid = this.#state.antialiasing ? 4 : 1;
        const gridSq = grid * grid;
        const pw = this.pixelWidth;
        const rowCov = new Uint8Array(pw);
        const crossX: number[] = [];
        const crossDir: number[] = [];
        const hasClipsOrMasks = this.#state.clips.length > 0 || this.#state.masks.length > 0;
        const solidColour = paint instanceof GFXColour ? paint.converting("srgb").components : null;
        const stateAlpha = this.#state.alpha;
        const phase = this.#state.patternPhase;
        const inverse = hasClipsOrMasks || !solidColour ? invertTransform(t) : null;
        const invScale = 1 / scale;
        const evenOdd = rule === "evenodd";

        for (let y = yStart; y <= yEnd; y++) {
            let rowMinPx = pw;
            let rowMaxPx = -1;
            for (let sy = 0; sy < grid; sy++) {
                const scanY = y + (sy + 0.5) / grid;
                if (scanY < globalMinY || scanY > globalMaxY) continue;
                crossX.length = 0;
                crossDir.length = 0;
                for (let e = 0; e < edgeCount; e++) {
                    const ey0 = edgeY0[e]!;
                    if (ey0 <= scanY && edgeY1[e]! > scanY) {
                        crossX.push(edgeX0[e]! + (scanY - ey0) * edgeInvSlope[e]!);
                        crossDir.push(edgeDir[e]!);
                    }
                }
                const n = crossX.length;
                if (n < 2) continue;
                // Insertion sort crossings by x (typically 2-6 crossings per scanline).
                for (let i = 1; i < n; i++) {
                    const kx = crossX[i]!, kd = crossDir[i]!;
                    let j = i - 1;
                    while (j >= 0 && crossX[j]! > kx) {
                        crossX[j + 1] = crossX[j]!;
                        crossDir[j + 1] = crossDir[j]!;
                        j--;
                    }
                    crossX[j + 1] = kx;
                    crossDir[j + 1] = kd;
                }
                let winding = 0;
                for (let i = 0; i < n - 1; i++) {
                    winding += crossDir[i]!;
                    const active = evenOdd ? (Math.abs(winding) & 1) === 1 : winding !== 0;
                    if (!active) continue;
                    const x0 = crossX[i]!;
                    const x1 = crossX[i + 1]!;
                    if (x1 <= 0 || x0 >= pw) continue;
                    const kMin = Math.max(0, Math.ceil(x0 * grid - 0.5));
                    const kMax = Math.min(pw * grid - 1, Math.floor(x1 * grid - 0.5));
                    if (kMin > kMax) continue;
                    const pxMin = Math.floor(kMin / grid);
                    const pxMax = Math.floor(kMax / grid);
                    if (pxMin < rowMinPx) rowMinPx = pxMin;
                    if (pxMax > rowMaxPx) rowMaxPx = pxMax;
                    if (grid === 1) {
                        for (let px = pxMin; px <= pxMax; px++) rowCov[px] = 1;
                    } else if (pxMin === pxMax) {
                        rowCov[pxMin] = rowCov[pxMin]! + (kMax - kMin + 1);
                    } else {
                        const headCount = (pxMin + 1) * grid - kMin;
                        rowCov[pxMin] = rowCov[pxMin]! + headCount;
                        for (let px = pxMin + 1; px < pxMax; px++) rowCov[px] = rowCov[px]! + grid;
                        const tailCount = kMax - pxMax * grid + 1;
                        rowCov[pxMax] = rowCov[pxMax]! + tailCount;
                    }
                }
            }
            if (rowMinPx > rowMaxPx) continue;
            const rowBase = y * pw;
            if (solidColour && !hasClipsOrMasks) {
                const sr = solidColour.r, sg = solidColour.g, sb = solidColour.b, sa = solidColour.a;
                if (sa > 0 && stateAlpha > 0) {
                    const alphaScale = stateAlpha / gridSq;
                    for (let px = rowMinPx; px <= rowMaxPx; px++) {
                        const c = rowCov[px]!;
                        if (c) {
                            rowCov[px] = 0;
                            this.#blendRGBA(bytes, (rowBase + px) * 4, sr, sg, sb, sa, c * alphaScale);
                        }
                    }
                } else {
                    rowCov.fill(0, rowMinPx, rowMaxPx + 1);
                }
            } else {
                const inv = inverse!;
                for (let px = rowMinPx; px <= rowMaxPx; px++) {
                    const c = rowCov[px]!;
                    if (!c) continue;
                    rowCov[px] = 0;
                    if (grid === 1) {
                        const wx = (px + 0.5) * invScale, wy = (y + 0.5) * invScale;
                        const cov = hasClipsOrMasks ? this.#coverageXY(wx, wy) : stateAlpha;
                        if (!cov) continue;
                        const pt = { x: inv.a * wx + inv.c * wy + inv.tx, y: inv.b * wx + inv.d * wy + inv.ty };
                        const col = solidColour
                            ?? (paint instanceof GFXGradient ? paint.sampleAt(pt, paintBounds)
                                : paint instanceof GFXPattern ? paint.sample({ x: pt.x - phase.x, y: pt.y - phase.y })
                                : (paint as GFXShading).sample(pt)).converting("srgb").components;
                        if (col.a) this.#blendRGBA(bytes, (rowBase + px) * 4, col.r, col.g, col.b, col.a, cov);
                    } else {
                        let red = 0, green = 0, blue = 0, alpha = 0;
                        for (let sy = 0; sy < 4; sy++) {
                            const wy = (y + (sy + 0.5) * 0.25) * invScale;
                            for (let sx = 0; sx < 4; sx++) {
                                const wx = (px + (sx + 0.5) * 0.25) * invScale;
                                const cov = hasClipsOrMasks ? this.#coverageXY(wx, wy) : stateAlpha;
                                if (!cov) continue;
                                const lx = inv.a * wx + inv.c * wy + inv.tx;
                                const ly = inv.b * wx + inv.d * wy + inv.ty;
                                if (c < 16 && !gfxPathContainsTrusted(path, lx, ly, rule)) continue;
                                const col = solidColour
                                    ?? (paint instanceof GFXGradient ? paint.sampleAt({ x: lx, y: ly }, paintBounds)
                                        : paint instanceof GFXPattern ? paint.sample({ x: lx - phase.x, y: ly - phase.y })
                                        : (paint as GFXShading).sample({ x: lx, y: ly })).converting("srgb").components;
                                const a = col.a * cov;
                                red += col.r * a; green += col.g * a; blue += col.b * a; alpha += a;
                            }
                        }
                        if (alpha > 0) this.#blendRGBA(bytes, (rowBase + px) * 4, red / alpha, green / alpha, blue / alpha, alpha / 16, 1);
                    }
                }
            }
        }
    }
    fillPath(path: GFXPath, paint: GFXBitmapPaint, rule: GFXFillRule = "nonzero"): void {
        if (rule !== "nonzero" && rule !== "evenodd")
            throw new TypeError("Unsupported fill rule.");
        this.#assert("fillPath");
        if (!(path instanceof GFXPath) || !(paint instanceof GFXColour || paint instanceof GFXGradient || paint instanceof GFXPattern || paint instanceof GFXShading))
            throw new TypeError("Typed path and bitmap paint required.");
        const work = path.commands.length + this.#state.clips.reduce((n, c) => n + c.path.commands.length, 0);
        if (this.pixelWidth * this.pixelHeight * work > 64 * 1024 * 1024)
            throw new RangeError("Raster path exceeds the portable work budget.");
        const paintBounds = path.bounds;
        const samples = this.#state.antialiasing ? 16 : 1;
        const clipWork = this.#state.clips.reduce((n, clip) => n + clip.path.commands.length, 0) + this.#state.masks.length;
        const baseWork = this.pixelWidth * this.pixelHeight * samples * (path.commands.length + clipWork);
        if (baseWork > 64 * 1024 * 1024)
            throw new RangeError("Raster operation exceeds the portable work budget.");
        const shadow = this.#state.shadow;
        if (!shadow || !shadow.colour.components.a || !this.#state.alpha) {
            this.#fillPathScanline(this.#target("fillPath"), path, paint, rule, paintBounds);
            return;
        }
        const phase = this.#state.patternPhase;
        this.#draw("fillPath", point => gfxPathContainsTrusted(path, point.x, point.y, rule) ? paint instanceof GFXColour ? paint : paint instanceof GFXGradient ? paint.sampleAt(point, paintBounds) : paint instanceof GFXPattern ? paint.sample({ x: point.x - phase.x, y: point.y - phase.y }) : paint.sample(point) : null, path.commands.length, paintBounds);
    }
    strokePath(path: GFXPath, paint: GFXBitmapPaint, options: GFXStrokeOptions): void {
        this.#assert("strokePath");
        if (!(path instanceof GFXPath))
            throw new TypeError("Stroke requires GFXPath.");
        this.fillPath(path.stroked(options), paint);
    }
    drawImage(image: GFXImage, rect: GFXRect): void {
        this.#assert("drawImage");
        if (!(image instanceof GFXImage))
            throw new TypeError("Drawing requires GFXImage.");
        const bounds = normaliseRect(rect);
        this.#draw("drawImage", point => {
            if (!inside(point, bounds))
                return null;
            const c = image.sample({ x: (point.x - bounds.x) / bounds.width * image.width, y: (point.y - bounds.y) / bounds.height * image.height }, { interpolation: this.#state.interpolation });
            return image.colourSpace === "display-p3" ? GFXColour.displayP3(c.r, c.g, c.b, c.a) : image.colourSpace === "linear-srgb" ? GFXColour.linearSRGB(c.r, c.g, c.b, c.a) : GFXColour.rgba(c.r, c.g, c.b, c.a);
        }, 1, bounds);
    }
    clear(): void {
        this.#target("clear").fill(0);
    }
    makeImage(): GFXImage {
        if (this.#groups.length)
            throw new Error("Cannot snapshot a bitmap while a transparency group is open.");
        return new GFXImage({ width: this.pixelWidth, height: this.pixelHeight, alpha: "straight", colourSpace: "srgb", data: this.#assert("makeImage") });
    }
    dispose(): void {
        this.#lifecycle.markDisposed("explicit");
        this.#bytes = null;
        this.#stack = [];
        this.#groups = [];
        this.#state = { transform: GFXIdentityTransform, alpha: 1, clips: [], masks: [], antialiasing: false, blendMode: "normal", shadow: null, interpolation: "nearest", patternPhase: Object.freeze({ x: 0, y: 0 }) };
    }
}
