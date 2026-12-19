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

import { convertColourComponents, GFXColour } from "../GraphicsFX/GFXColour";
import { borrowGFXImageBytes, bytePixelComponents, type GFXImage } from "../GraphicsFX/GFXImage";
import { namedColourTransform } from "../GraphicsFX/namedColourTransform";
import { GFXFloatImage } from "../GraphicsFX/GFXFloatImage";
import type { GFXColourSpace, GFXRGBAComponents } from "../GraphicsFX/colourTypes";
import { intersectRects, normalisePoint, normaliseRect, transformPoint, transformRect, type GFXPoint, type GFXRect } from "../GraphicsFX/GFXGeometry";
import type { GFXInterpolation } from "../GraphicsFX/GFXImage";
import { imageNode, IFXImage, type ImageNode } from "./IFXImage";
import type { ImageProcessor, ProcessingAccess, ProcessingPreparationAccess } from "./processing";
export type IFXPremultipliedSample = Readonly<{
    r: number;
    g: number;
    b: number;
    a: number;
}>;
const transparent: IFXPremultipliedSample = Object.freeze({ r: 0, g: 0, b: 0, a: 0 });
type SampleBounds = Readonly<{ image: IFXImage; rect: GFXRect; }>;
type OperationNode = Extract<ImageNode, { kind: "operation"; }>;
type PreparationNode = Readonly<{ image: IFXImage; node: OperationNode }>;
export interface IFXPreparationRequirements {
    readonly scratchBytes: number;
    readonly work: number;
    readonly globalPreparationCount: number;
}
function contains(rect: GFXRect, x: number, y: number): boolean {
    return x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height;
}
export function workingColour(colour: GFXColour, space: GFXColourSpace): IFXPremultipliedSample {
    const c = colour.converting(space).components;
    return { r: c.r * c.a, g: c.g * c.a, b: c.b * c.a, a: c.a };
}
export function componentColour(c: GFXRGBAComponents, space: GFXColourSpace): GFXColour {
    return space === "linear-srgb" ? GFXColour.linearSRGB(c.r, c.g, c.b, c.a) : space === "display-p3" ? GFXColour.displayP3(c.r, c.g, c.b, c.a) : GFXColour.rgba(c.r, c.g, c.b, c.a);
}
function workingExtended(c: GFXRGBAComponents, from: GFXColourSpace, to: GFXColourSpace): IFXPremultipliedSample {
    const converted = namedColourTransform(from, to, "preserve", "none").apply(c);
    return { r: converted.r * converted.a, g: converted.g * converted.a, b: converted.b * converted.a, a: converted.a };
}
/** Byte pixels in any space other than linear-sRGB or Display P3 are sampled
 * as sRGB components (as `componentColour` does). */
function sampledByteSpace(space: GFXColourSpace): GFXColourSpace {
    return space === "linear-srgb" || space === "display-p3" ? space : "srgb";
}
// Precomputed sRGB byte [0..255] -> linear-sRGB [0..1] LUT (exact IEC 61966-2-1).
const SRGB_BYTE_TO_LINEAR = Float64Array.from({ length: 256 }, (_, i) => {
    const v = i / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
});
const BYTE_TO_UNIT = Float64Array.from({ length: 256 }, (_, i) => i / 255);

/** `workingColour(componentColour(pixels.pixel(x, y), space), working)` without
 * allocating a pixel record or colour objects per sample; same arithmetic. */
function workingByte(pixels: GFXImage, bytes: Uint8Array, px: number, py: number, working: GFXColourSpace): IFXPremultipliedSample {
    const offset = py * pixels.bytesPerRow + px * pixels.bytesPerPixel;
    const from = sampledByteSpace(pixels.colourSpace);
    if (pixels.pixelFormat === "rgba8" && (pixels.alpha === "straight" || pixels.alpha === "opaque")) {
        const a = pixels.alpha === "opaque" ? 1 : BYTE_TO_UNIT[bytes[offset + 3]!]!;
        if (a === 0) return transparent;
        if (from === "srgb" && working === "linear-srgb") {
            return {
                r: SRGB_BYTE_TO_LINEAR[bytes[offset]!]! * a,
                g: SRGB_BYTE_TO_LINEAR[bytes[offset + 1]!]! * a,
                b: SRGB_BYTE_TO_LINEAR[bytes[offset + 2]!]! * a,
                a,
            };
        }
        if (from === working) {
            return {
                r: BYTE_TO_UNIT[bytes[offset]!]! * a,
                g: BYTE_TO_UNIT[bytes[offset + 1]!]! * a,
                b: BYTE_TO_UNIT[bytes[offset + 2]!]! * a,
                a,
            };
        }
    }
    const straight = bytePixelComponents(bytes, offset, pixels.pixelFormat, pixels.alpha);
    const c = from === working ? straight : convertColourComponents(straight, from, working);
    return { r: c.r * c.a, g: c.g * c.a, b: c.b * c.a, a: c.a };
}

type MemoKey = number | string;
function memoKeyFor(x: number, y: number, mode: GFXInterpolation, selected: GFXRect | undefined): MemoKey {
    if (selected === undefined) {
        const x2 = x * 2;
        const y2 = y * 2;
        if ((x2 | 0) === x2 && (y2 | 0) === y2 && x2 >= -1048576 && x2 < 1048576 && y2 >= -1048576 && y2 < 1048576) {
            return ((x2 + 1048576) * 2097152 + (y2 + 1048576)) * 2 + (mode === "linear" ? 1 : 0);
        }
        return `${x},${y},${mode}`;
    }
    return `${x},${y},${mode},${selected.x},${selected.y},${selected.width},${selected.height}`;
}

/** One render-local memo: identity, coordinate and interpolation are the cache key. */
export class IFXSampler {
    readonly #memo = new Map<IFXImage, Map<MemoKey, IFXPremultipliedSample>>();
    /** Working-space value of each constant node, resolved once per render. */
    readonly #constants = new Map<IFXImage, IFXPremultipliedSample>();
    #states = new WeakMap<ImageProcessor, Map<object, unknown>>();
    readonly #accessPool = new WeakMap<OperationNode, ProcessingAccess[]>();
    #evaluations = 0;
    #cacheHits = 0;
    #requests = 0;
    #cacheEntries = 0;
    #cacheEvictions = 0;
    readonly #memoOrder: Array<Readonly<{ memo: Map<MemoKey, IFXPremultipliedSample>; key: MemoKey }>> = [];
    #memoHead = 0;
    get evaluations() {
        return this.#evaluations;
    }
    get cacheHits() {
        return this.#cacheHits;
    }
    get requests() { return this.#requests; }
    get cacheEntries() { return this.#cacheEntries; }
    get cacheEvictions() { return this.#cacheEvictions; }
    get estimatedCacheBytes() { return this.#cacheEntries * 64; }
    constructor(readonly image: IFXImage, readonly workingColourSpace: GFXColourSpace = "linear-srgb", readonly maximumSamples = 2 * 1024 * 1024, readonly maximumWork = maximumSamples * 32, readonly maximumMemoEntries = maximumSamples) {
        imageNode(image);
        GFXColour.rgba(0, 0, 0).converting(workingColourSpace);
        if (!Number.isSafeInteger(maximumSamples) || maximumSamples < 1 || maximumSamples > 16 * 1024 * 1024)
            throw new RangeError("Invalid sample budget.");
        if (!Number.isSafeInteger(maximumWork) || maximumWork < 1 || maximumWork > 1024 * 1024 * 1024)
            throw new RangeError("Invalid sampling work budget.");
        if (!Number.isSafeInteger(maximumMemoEntries) || maximumMemoEntries < 0 || maximumMemoEntries > 16 * 1024 * 1024)
            throw new RangeError("Invalid memo cache budget.");
        Object.freeze(this);
    }
    sample(position: GFXPoint, interpolation: GFXInterpolation = "linear"): IFXPremultipliedSample {
        if (interpolation !== "linear" && interpolation !== "nearest")
            throw new TypeError("Unknown interpolation.");
        const p = normalisePoint(position);
        return Object.freeze({ ...this.#sampleXY(this.image, p.x, p.y, interpolation, 0) });
    }
    /** @internal Fast render-loop sampling for trusted finite coordinates (no freeze/normalise overhead). */
    sampleTrusted(x: number, y: number, interpolation: GFXInterpolation): IFXPremultipliedSample {
        return this.#sampleXY(this.image, x, y, interpolation, 0);
    }
    #statesFor(processor: ImageProcessor): Map<object, unknown> {
        let states = this.#states.get(processor);
        if (!states) {
            states = new Map();
            this.#states.set(processor, states);
        }
        return states;
    }
    #access(node: OperationNode, mode: GFXInterpolation, depth: number): ProcessingAccess;
    #access(node: OperationNode, mode: GFXInterpolation, depth: number, checkpoint: () => Promise<void>): ProcessingPreparationAccess;
    #access(node: OperationNode, mode: GFXInterpolation, depth: number, checkpoint?: () => Promise<void>): ProcessingAccess | ProcessingPreparationAccess {
        if (!checkpoint) {
            let pool = this.#accessPool.get(node);
            if (!pool) {
                pool = [];
                this.#accessPool.set(node, pool);
            }
            const slot = (depth << 1) | (mode === "linear" ? 1 : 0);
            let cached = pool[slot];
            if (!cached) {
                const inputs = node.inputs;
                const proc = node.processor;
                cached = {
                    sample: (index, position, interpolation = mode) => {
                        if (!Number.isSafeInteger(index) || !inputs[index])
                            throw new RangeError("Processor input is outside its declared inputs.");
                        const px = position.x, py = position.y;
                        if (typeof px !== "number" || typeof py !== "number" || !Number.isFinite(px) || !Number.isFinite(py)) {
                            const np = normalisePoint(position);
                            return this.#sampleXY(inputs[index]!, np.x, np.y, interpolation, depth + 1);
                        }
                        return this.#sampleXY(inputs[index]!, px, py, interpolation, depth + 1);
                    },
                    sampleWithin: (index, position, bounds, interpolation = mode) => {
                        if (!Number.isSafeInteger(index) || !inputs[index])
                            throw new RangeError("Processor input is outside its declared inputs.");
                        const source = inputs[index]!;
                        const px = position.x, py = position.y;
                        if (typeof px !== "number" || typeof py !== "number" || !Number.isFinite(px) || !Number.isFinite(py)) {
                            const np = normalisePoint(position);
                            return this.#sampleXY(source, np.x, np.y, interpolation, depth + 1, { image: source, rect: bounds });
                        }
                        return this.#sampleXY(source, px, py, interpolation, depth + 1, { image: source, rect: bounds });
                    },
                    getState: <T>(token: object): T | undefined => {
                        if (!token || (typeof token !== "object" && typeof token !== "function"))
                            throw new TypeError("Processor state token must be an object.");
                        return this.#statesFor(proc).get(token) as T | undefined;
                    },
                    setState: <T>(token: object, value: T): T => {
                        if (!token || (typeof token !== "object" && typeof token !== "function"))
                            throw new TypeError("Processor state token must be an object.");
                        this.#statesFor(proc).set(token, value);
                        return value;
                    },
                };
                pool[slot] = cached;
            }
            return cached;
        }
        const states = this.#statesFor(node.processor), input = (index: number): IFXImage => {
            if (!Number.isSafeInteger(index) || !node.inputs[index])
                throw new RangeError("Processor input is outside its declared inputs.");
            return node.inputs[index]!;
        }, state = (token: object): Map<object, unknown> => {
            if (!token || (typeof token !== "object" && typeof token !== "function"))
                throw new TypeError("Processor state token must be an object.");
            return states;
        }, access: ProcessingAccess = {
            sample: (index, position, interpolation = mode) => {
                const p = normalisePoint(position);
                return this.#sampleXY(input(index), p.x, p.y, interpolation, depth + 1);
            },
            sampleWithin: (index, position, bounds, interpolation = mode) => {
                const source = input(index);
                const p = normalisePoint(position);
                return this.#sampleXY(source, p.x, p.y, interpolation, depth + 1, { image: source, rect: bounds });
            },
            getState: <T>(token: object): T | undefined => state(token).get(token) as T | undefined,
            setState: <T>(token: object, value: T): T => {
                state(token).set(token, value);
                return value;
            },
        };
        return Object.freeze({ ...access, checkpoint });
    }
    #preparationNodes(bounds?: GFXRect): readonly PreparationNode[] {
        const requested = bounds === undefined
            ? this.image.extent.kind === "finite" ? this.image.extent.rect : undefined
            : normaliseRect(bounds);
        if (requested && (requested.width === 0 || requested.height === 0))
            return Object.freeze([]);
        const complete = new Set<IFXImage>(), visiting = new Set<IFXImage>(), prepared: PreparationNode[] = [];
        let graphWork = 0;
        const visit = (image: IFXImage, region: GFXRect | undefined, depth: number): void => {
            if (complete.has(image))
                return;
            if (visiting.has(image))
                throw new RangeError("Image preparation graph contains a cycle.");
            if (++graphWork > 4096 || depth > 128)
                throw new RangeError("Image preparation graph exceeds its work limit.");
            if (image.extent.kind === "finite" && region) {
                const clipped = intersectRects(region, image.extent.rect);
                if (!clipped || clipped.width === 0 || clipped.height === 0)
                    return;
                region = clipped;
            }
            else if (!region && image.extent.kind === "finite")
                region = image.extent.rect;
            visiting.add(image);
            try {
                const node = imageNode(image);
                if (node.kind === "operation") {
                    if (!region && node.processor.preparation?.scope !== "global")
                        throw new RangeError("Regional preparation requires finite output bounds.");
                    const inputRegions = region ? node.processor.regions(region) : node.inputs.map(input => input.extent.kind === "finite" ? input.extent.rect : undefined);
                    if (inputRegions.length !== node.inputs.length)
                        throw new RangeError("Invalid processor ROI count.");
                    node.inputs.forEach((input, index) => {
                        const inputRegion = inputRegions[index];
                        if (inputRegion)
                            visit(input, normaliseRect(inputRegion), depth + 1);
                        else if (node.processor.preparation?.scope === "global")
                            visit(input, undefined, depth + 1);
                    });
                    if (node.processor.prepare || node.processor.preparation)
                        prepared.push(Object.freeze({ image, node }));
                }
                else if (node.kind === "crop")
                    visit(node.input, region, depth + 1);
                else if (node.kind === "transform") {
                    if (!region)
                        visit(node.input, undefined, depth + 1);
                    else {
                        let sourceRegion = transformRect(region, node.inverse);
                        if (node.interpolation === "linear")
                            sourceRegion = { x: sourceRegion.x - 0.5, y: sourceRegion.y - 0.5, width: sourceRegion.width + 1, height: sourceRegion.height + 1 };
                        visit(node.input, sourceRegion, depth + 1);
                    }
                }
                else if (node.kind === "clamp") {
                    if (node.input.extent.kind !== "finite")
                        throw new Error("Invalid clamp extent.");
                    visit(node.input, node.input.extent.rect, depth + 1);
                }
                else if (node.kind === "over") {
                    visit(node.foreground, region, depth + 1);
                    visit(node.background, region, depth + 1);
                }
                complete.add(image);
            }
            finally {
                visiting.delete(image);
            }
        };
        visit(this.image, requested, 0);
        return Object.freeze(prepared);
    }
    preparationRequirements(bounds?: GFXRect): IFXPreparationRequirements {
        let scratchBytes = 0, work = 0, globalPreparationCount = 0;
        for (const { node } of this.#preparationNodes(bounds)) {
            const preparation = node.processor.preparation;
            if (!preparation)
                continue;
            if (!Number.isSafeInteger(preparation.scratchBytes) || preparation.scratchBytes < 0 || !Number.isSafeInteger(preparation.work) || preparation.work < 0)
                throw new RangeError("Invalid processor preparation budget declaration.");
            scratchBytes = Math.max(scratchBytes, preparation.scratchBytes);
            work += preparation.work;
            if (!Number.isSafeInteger(work))
                throw new RangeError("Processor preparation work budget overflows.");
            if (preparation.scope === "global")
                globalPreparationCount += 1;
        }
        return Object.freeze({ scratchBytes, work, globalPreparationCount });
    }
    /** Prepares only DAG dependencies that can contribute to the requested output bounds. */
    async prepare(check: () => void = () => undefined, bounds?: GFXRect): Promise<void> {
        if (typeof check !== "function")
            throw new TypeError("Preparation check must be a function.");
        const checkpoint = async () => {
            check();
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            check();
        };
        for (const { node } of this.#preparationNodes(bounds)) {
            check();
            await node.processor.prepare?.(this.#access(node, "linear", 0, checkpoint));
            check();
        }
    }
    #memoize(memo: Map<MemoKey, IFXPremultipliedSample>, key: MemoKey, value: IFXPremultipliedSample): IFXPremultipliedSample {
        if (this.maximumMemoEntries === 0)
            return value;
        if (memo.has(key))
            return memo.get(key)!;
        while (this.#cacheEntries >= this.maximumMemoEntries && this.#memoHead < this.#memoOrder.length) {
            const oldest = this.#memoOrder[this.#memoHead++]!;
            if (oldest.memo.delete(oldest.key)) {
                this.#cacheEntries -= 1;
                this.#cacheEvictions += 1;
            }
        }
        if (this.#memoHead > 4096 && this.#memoHead * 2 > this.#memoOrder.length) {
            this.#memoOrder.splice(0, this.#memoHead);
            this.#memoHead = 0;
        }
        if (this.#cacheEntries < this.maximumMemoEntries) {
            memo.set(key, value);
            this.#memoOrder.push({ memo, key });
            this.#cacheEntries += 1;
        }
        return value;
    }
    #sampleXY(image: IFXImage, px0: number, py0: number, mode: GFXInterpolation, depth: number, bounds?: SampleBounds): IFXPremultipliedSample {
        if (++this.#requests > this.maximumWork)
            throw new RangeError("Graph sampling work budget exceeded.");
        if (depth > 128)
            throw new RangeError("Graph depth exceeds 128.");
        const selected = bounds?.image === image ? bounds.rect : undefined;
        let memo = this.#memo.get(image);
        if (!memo) {
            memo = new Map();
            this.#memo.set(image, memo);
        }
        const key = memoKeyFor(px0, py0, mode, selected);
        const cached = memo.get(key);
        if (cached) {
            this.#cacheHits++;
            return cached;
        }
        if (++this.#evaluations > this.maximumSamples)
            throw new RangeError("Graph sample budget exceeded.");
        const extent = image.extent;
        if ((selected && !contains(selected, px0, py0)) || (extent.kind === "finite" && !contains(extent.rect, px0, py0))) {
            return this.#memoize(memo, key, transparent);
        }
        const node = imageNode(image);
        let result: IFXPremultipliedSample;
        if (node.kind === "operation") {
            result = node.processor.evaluate({ x: px0, y: py0 }, this.#access(node, mode, depth));
            if (!Number.isFinite(result.r) || !Number.isFinite(result.g) || !Number.isFinite(result.b) || !Number.isFinite(result.a))
                throw new RangeError("Processor returned nonfinite pixels.");
            const alpha = result.a < 0 ? 0 : result.a > 1 ? 1 : result.a;
            if (alpha === 0) result = transparent;
            else if (alpha !== result.a) result = { r: result.r, g: result.g, b: result.b, a: alpha };
        }
        else if (node.kind === "constant") {
            let constant = this.#constants.get(image);
            if (!constant) {
                constant = Object.freeze(workingColour(node.colour, this.workingColourSpace));
                this.#constants.set(image, constant);
            }
            result = constant;
        }
        else if (node.kind === "pixels") {
            const x = px0 - node.origin.x, y = py0 - node.origin.y;
            const pixels = node.pixels;
            const isFloat = pixels instanceof GFXFloatImage;
            const bytes = isFloat ? null : borrowGFXImageBytes(pixels);
            const w = pixels.width, h = pixels.height;
            const read = (px: number, py: number): IFXPremultipliedSample => {
                if (px < 0 || py < 0 || px >= w || py >= h) return transparent;
                if (selected && !contains(selected, node.origin.x + px + 0.5, node.origin.y + py + 0.5)) return transparent;
                return isFloat
                    ? workingExtended((pixels as GFXFloatImage).pixel(px, py), pixels.colourSpace, this.workingColourSpace)
                    : workingByte(pixels as GFXImage, bytes!, px, py, this.workingColourSpace);
            };
            if (mode === "nearest") {
                result = read(Math.floor(x), Math.floor(y));
            } else {
                const ix = Math.floor(x - 0.5), iy = Math.floor(y - 0.5);
                const fx = x - 0.5 - ix, fy = y - 0.5 - iy;
                if (fx === 0 && fy === 0) {
                    result = read(ix, iy);
                } else if (fy === 0) {
                    const v0 = read(ix, iy), v1 = read(ix + 1, iy);
                    const w0 = 1 - fx;
                    result = { r: v0.r * w0 + v1.r * fx, g: v0.g * w0 + v1.g * fx, b: v0.b * w0 + v1.b * fx, a: v0.a * w0 + v1.a * fx };
                } else if (fx === 0) {
                    const v0 = read(ix, iy), v1 = read(ix, iy + 1);
                    const w0 = 1 - fy;
                    result = { r: v0.r * w0 + v1.r * fy, g: v0.g * w0 + v1.g * fy, b: v0.b * w0 + v1.b * fy, a: v0.a * w0 + v1.a * fy };
                } else {
                    const v00 = read(ix, iy), v10 = read(ix + 1, iy), v01 = read(ix, iy + 1), v11 = read(ix + 1, iy + 1);
                    const ifx = 1 - fx, ify = 1 - fy;
                    const w00 = ifx * ify, w10 = fx * ify, w01 = ifx * fy, w11 = fx * fy;
                    result = {
                        r: v00.r * w00 + v10.r * w10 + v01.r * w01 + v11.r * w11,
                        g: v00.g * w00 + v10.g * w10 + v01.g * w01 + v11.g * w11,
                        b: v00.b * w00 + v10.b * w10 + v01.b * w01 + v11.b * w11,
                        a: v00.a * w00 + v10.a * w10 + v01.a * w01 + v11.a * w11,
                    };
                }
            }
        }
        else if (node.kind === "crop") {
            const crop = selected && intersectRects(selected, node.rect);
            result = selected ? crop ? this.#sampleXY(node.input, px0, py0, mode, depth + 1, { image: node.input, rect: crop }) : transparent : this.#sampleXY(node.input, px0, py0, mode, depth + 1);
        }
        else if (node.kind === "transform") {
            const inv = node.inverse;
            result = this.#sampleXY(node.input, inv.a * px0 + inv.c * py0 + inv.tx, inv.b * px0 + inv.d * py0 + inv.ty, node.interpolation, depth + 1);
        }
        else if (node.kind === "clamp") {
            const e = node.input.extent;
            if (e.kind !== "finite")
                throw new Error("Invalid clamp extent.");
            const cx = Math.max(e.rect.x + Math.min(0.5, e.rect.width / 2), Math.min(e.rect.x + e.rect.width - Math.min(0.5, e.rect.width / 2), px0));
            const cy = Math.max(e.rect.y + Math.min(0.5, e.rect.height / 2), Math.min(e.rect.y + e.rect.height - Math.min(0.5, e.rect.height / 2), py0));
            result = this.#sampleXY(node.input, cx, cy, mode, depth + 1);
        }
        else {
            const a = this.#sampleXY(node.foreground, px0, py0, mode, depth + 1), b = this.#sampleXY(node.background, px0, py0, mode, depth + 1), f = 1 - a.a;
            result = { r: a.r + b.r * f, g: a.g + b.g * f, b: a.b + b.b * f, a: a.a + b.a * f };
        }
        return this.#memoize(memo, key, result);
    }
    /** Drops tile-local sample memoization while preserving prepared processor state and cumulative diagnostics. */
    clearMemo(): void {
        this.#memo.clear();
        this.#memoOrder.length = 0;
        this.#memoHead = 0;
        this.#cacheEntries = 0;
    }
    clear(): void {
        this.clearMemo();
        this.#constants.clear();
        this.#states = new WeakMap();
        this.#evaluations = 0;
        this.#cacheHits = 0;
        this.#requests = 0;
        this.#cacheEvictions = 0;
    }
}
