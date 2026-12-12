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

import { NSEData } from "../../../Foundation/NSEData";
import { GFXPDFDocument, pdfAssertLive } from "./GFXPDFDocument";
import { GFXColourProfile } from "../GFXColourProfile";
import type { GFXRGBAComponents } from "../colourTypes";
import type { GFXImageDescriptor } from "../GFXImage";
import { GFXPath } from "../GFXPath";
import { GFXColour } from "../GFXColour";
import { GFXGradient } from "../GFXGradient";
import { GFXImage, GFXDataConsumer } from "../GFXImage";
import { GFXIdentityTransform, normaliseAffineTransform, normaliseRect, concatenateTransforms, type GFXAffineTransform, type GFXRect } from "../GFXGeometry";
import type { GFXFillRule, GFXBlendMode, GFXLineCap, GFXLineJoin } from "../graphicsTypes";
import { bounded, dataRecord, type GFXPDFPageOptions, type GFXPDFMetadata } from "./pdfTypes";
import { GFXPDFFontSubset, type GFXPDFPositionedTextRun } from "./GFXPDFFontSubset";
import { normalisePDFLanguage, normalisePDFLink, normalisePDFMarkedContent, normalisePDFOutline, normalisePDFOutputIntentOptions, type GFXPDFLink, type GFXPDFMarkedContent, type GFXPDFOutline, type GFXPDFOutputIntentOptions } from "./GFXPDFStructure";
import type { PDFCommand as Command, PDFMarkerRecord as MarkerRecord, PDFPageRecord as PageRecord, PDFState as State } from "./GFXPDFContextExport";
const initial = (): State => Object.freeze({ transform: GFXIdentityTransform, alpha: 1, blend: "normal", fill: GFXColour.rgba(0, 0, 0), stroke: GFXColour.rgba(0, 0, 0), lineWidth: 1, lineCap: "butt", lineJoin: "miter", dash: Object.freeze([]), phase: 0, clips: Object.freeze([]) });
const blendNames = { normal: "Normal", multiply: "Multiply", screen: "Screen", overlay: "Overlay", darken: "Darken", lighten: "Lighten" };
function rule(value: GFXFillRule): GFXFillRule {
    if (value !== "nonzero" && value !== "evenodd")
        throw new TypeError("Invalid PDF fill rule.");
    return value;
}
export class GFXPDFContext {
    readonly #pages: PageRecord[] = [];
    #page: PageRecord | null = null;
    #state = initial();
    #stack: State[] = [];
    #closed = false;
    #generation = 0;
    #commands = 0;
    #pathElements = 0;
    #imagePixels = 0;
    readonly #metadata: GFXPDFMetadata;
    #language: string | null = null;
    #outputIntent: Readonly<{ profile: GFXColourProfile; options: GFXPDFOutputIntentOptions }> | null = null;
    readonly #outlines: GFXPDFOutline[] = [];
    #markedStack: MarkerRecord[] = [];
    constructor(metadata: GFXPDFMetadata = {}) {
        const copied: Record<string, string> = {};
        for (const [key, value] of Object.entries(dataRecord(metadata, ["title", "author", "subject", "keywords"]))) {
            if (!["title", "author", "subject", "keywords"].includes(key) || typeof value !== "string" || value.length > 4096)
                throw new TypeError("Invalid PDF metadata.");
            copied[key] = value;
        }
        this.#metadata = Object.freeze(copied);
        Object.freeze(this);
    }
    #live() {
        if (this.#closed)
            throw new Error("PDF recorder is closed.");
    }
    #drawing() {
        this.#live();
        if (!this.#page)
            throw new Error("Begin a PDF page before drawing.");
        return this.#page;
    }
    beginPage(options: GFXPDFPageOptions): void {
        this.#live();
        options = dataRecord(options, ["width", "height", "rotation", "cropBox", "bleedBox", "trimBox", "artBox"]) as unknown as GFXPDFPageOptions;
        if (this.#page)
            throw new Error("End the current PDF page first.");
        if (this.#pages.length >= 256)
            throw new RangeError("PDF page limit exceeded.");
        const width = bounded(options.width, "page width", .001, 14400), height = bounded(options.height, "page height", .001, 14400), rotation = options.rotation ?? 0;
        if (![0, 90, 180, 270].includes(rotation))
            throw new RangeError("PDF rotation must be a quarter turn.");
        const value: Record<string, unknown> = { width, height, rotation };
        for (const key of ["cropBox", "bleedBox", "trimBox", "artBox"] as const) {
            if (options[key])
                value[key] = normaliseRect(options[key]!);
        }
        this.#page = { options: Object.freeze(value) as unknown as GFXPDFPageOptions, commands: [], links: [], markers: [] };
        this.#pages.push(this.#page);
        this.#state = initial();
        this.#stack = [];
        this.#markedStack = [];
    }
    endPage(): void {
        this.#drawing();
        if (this.#stack.length)
            throw new Error("PDF graphics state is unbalanced.");
        if (this.#markedStack.length)
            throw new Error("PDF marked-content state is unbalanced.");
        this.#page = null;
    }
    setLanguage(language: string): void {
        this.#live();
        this.#language = normalisePDFLanguage(language);
    }
    setOutputIntent(profile: GFXColourProfile, options: GFXPDFOutputIntentOptions): void {
        this.#live();
        if (!(profile instanceof GFXColourProfile))
            throw new TypeError("PDF output intent requires a canonical GFXColourProfile.");
        this.#outputIntent = Object.freeze({ profile, options: normalisePDFOutputIntentOptions(options) });
    }
    addOutline(outline: GFXPDFOutline): void {
        this.#live();
        const value = normalisePDFOutline(outline);
        if (value.pageIndex >= this.#pages.length)
            throw new RangeError("PDF outline page index is out of range.");
        if (this.#outlines.length >= 4096)
            throw new RangeError("PDF outline limit exceeded.");
        this.#outlines.push(value);
    }
    addLink(link: GFXPDFLink): void {
        const page = this.#drawing(), value = normalisePDFLink(link);
        if (page.links.length >= 4096)
            throw new RangeError("PDF link annotation limit exceeded.");
        page.links.push(value);
    }
    beginMarkedContent(marked: GFXPDFMarkedContent): void {
        const page = this.#drawing(), value = normalisePDFMarkedContent(marked);
        if (this.#markedStack.length >= 32 || page.markers.length >= 4096)
            throw new RangeError("PDF marked-content limit exceeded.");
        const marker = Object.freeze({ ...value, mcid: page.markers.length });
        page.markers.push(marker);
        this.#markedStack.push(marker);
        this.#append({ kind: "marked-begin", marker, state: this.#state });
    }
    endMarkedContent(): void {
        this.#drawing();
        if (!this.#markedStack.pop())
            throw new Error("PDF marked-content stack is empty.");
        this.#append({ kind: "marked-end", state: this.#state });
    }
    save(): void {
        this.#drawing();
        if (this.#stack.length >= 128)
            throw new RangeError("PDF state stack limit exceeded.");
        this.#stack.push(this.#state);
    }
    restore(): void {
        this.#drawing();
        const state = this.#stack.pop();
        if (!state)
            throw new Error("PDF graphics state underflow.");
        this.#state = state;
    }
    setTransform(value: GFXAffineTransform): void {
        this.#drawing();
        this.#state = Object.freeze({ ...this.#state, transform: normaliseAffineTransform(value) });
    }
    concatTransform(value: GFXAffineTransform): void {
        this.setTransform(concatenateTransforms(this.#state.transform, value));
    }
    setAlpha(alpha: number): void {
        this.#drawing();
        this.#state = Object.freeze({ ...this.#state, alpha: bounded(alpha, "alpha", 0, 1) });
    }
    setBlendMode(blend: GFXBlendMode): void {
        this.#drawing();
        if (!Object.prototype.hasOwnProperty.call(blendNames, blend))
            throw new TypeError("Unsupported PDF blend mode.");
        this.#state = Object.freeze({ ...this.#state, blend });
    }
    setFillColour(colour: GFXColour): void {
        this.#drawing();
        if (!(colour instanceof GFXColour))
            throw new TypeError("GFXColour required.");
        this.#state = Object.freeze({ ...this.#state, fill: colour });
    }
    setProfiledFillColour(profile: GFXColourProfile, components: GFXRGBAComponents): void {
        if (!(profile instanceof GFXColourProfile))
            throw new TypeError("GFXColourProfile required.");
        const c = profile.toSRGB(components);
        this.setFillColour(GFXColour.rgba(c.r, c.g, c.b, c.a));
    }
    drawProfiledImage(profile: GFXColourProfile, pixels: Omit<GFXImageDescriptor, "colourSpace">, destination: GFXRect): void {
        this.#drawing();
        if (!(profile instanceof GFXColourProfile))
            throw new TypeError("GFXColourProfile required.");
        this.drawImage(profile.decodeImage(pixels), destination);
    }
    setStrokeColour(colour: GFXColour): void {
        this.#drawing();
        if (!(colour instanceof GFXColour))
            throw new TypeError("GFXColour required.");
        this.#state = Object.freeze({ ...this.#state, stroke: colour });
    }
    setLineWidth(width: number): void {
        this.#drawing();
        this.#state = Object.freeze({ ...this.#state, lineWidth: bounded(width, "stroke width", 0, 1e4) });
    }
    setLineCap(cap: GFXLineCap): void {
        this.#drawing();
        if (!["butt", "round", "square"].includes(cap))
            throw new TypeError("Invalid PDF line cap.");
        this.#state = Object.freeze({ ...this.#state, lineCap: cap });
    }
    setLineJoin(join: GFXLineJoin): void {
        this.#drawing();
        if (!["miter", "round", "bevel"].includes(join))
            throw new TypeError("Invalid PDF line join.");
        this.#state = Object.freeze({ ...this.#state, lineJoin: join });
    }
    setLineDash(lengths: readonly number[], phase = 0): void {
        this.#drawing();
        if (!Array.isArray(lengths) || lengths.length > 64 || lengths.some(v => !Number.isFinite(v) || v < 0) || lengths.length && lengths.every(v => v === 0) || !Number.isFinite(phase))
            throw new RangeError("Invalid PDF dash pattern.");
        this.#state = Object.freeze({ ...this.#state, dash: Object.freeze([...lengths]), phase });
    }
    clip(path: GFXPath, fillRule: GFXFillRule = "nonzero"): void {
        this.#drawing();
        if (!(path instanceof GFXPath))
            throw new TypeError("GFXPath required.");
        if (this.#state.clips.length >= 64)
            throw new RangeError("PDF clip limit exceeded.");
        const next = Object.freeze({ path, transform: this.#state.transform, rule: rule(fillRule) });
        this.#state = Object.freeze({ ...this.#state, clips: Object.freeze([...this.#state.clips, next]) });
    }
    #append(command: Command): void {
        const page = this.#drawing();
        let elements = command.state.clips.reduce((sum, item) => sum + item.path.commands.length, 0);
        if (command.kind === "fill" || command.kind === "stroke") elements += command.path.commands.length;
        else if (command.kind === "text") elements += command.runs.reduce((sum, run) => sum + run.outlines.reduce((glyphSum, glyph) => glyphSum + glyph.path.commands.length, 0), 0);
        if (this.#commands >= 10000 || this.#pathElements + elements > 100000)
            throw new RangeError("PDF drawing command budget exceeded.");
        this.#commands++;
        this.#pathElements += elements;
        page.commands.push(Object.freeze(command));
    }
    fill(path: GFXPath, paint: GFXColour | GFXGradient = this.#state.fill, fillRule: GFXFillRule = "nonzero"): void {
        this.#drawing();
        if (!(path instanceof GFXPath) || !(paint instanceof GFXColour || paint instanceof GFXGradient))
            throw new TypeError("Invalid PDF fill data.");
        this.#append({ kind: "fill", path, paint, rule: rule(fillRule), state: this.#state });
    }
    stroke(path: GFXPath): void {
        if (!(path instanceof GFXPath))
            throw new TypeError("GFXPath required.");
        this.#append({ kind: "stroke", path, state: this.#state });
    }
    drawGlyphOutlines(outlines: readonly Readonly<{
        glyphId: number;
        stringIndex: number;
        path: GFXPath;
        embedding: "allowed" | "restricted" | "unknown";
    }>[]): void {
        this.#drawing();
        if (!Array.isArray(outlines) || outlines.length > 10000)
            throw new RangeError("Glyph outline limit exceeded.");
        let elements = 0;
        for (const entry of outlines) {
            if (!Number.isSafeInteger(entry.glyphId) || entry.glyphId < 0 || !Number.isSafeInteger(entry.stringIndex) || entry.stringIndex < 0 || !(entry.path instanceof GFXPath))
                throw new TypeError("Invalid positioned glyph outline.");
            if (entry.embedding !== "allowed")
                throw new DOMException("Glyph font export permission is restricted or unknown.", "SecurityError");
            elements += entry.path.commands.length + this.#state.clips.reduce((sum, item) => sum + item.path.commands.length, 0);
        }
        if (this.#commands + outlines.length > 10000 || this.#pathElements + elements > 100000)
            throw new RangeError("Glyph outline drawing budget exceeded.");
        for (const entry of outlines)
            this.fill(entry.path);
    }
    drawPositionedText(runs: readonly GFXPDFPositionedTextRun[]): void {
        this.#drawing();
        if (!Array.isArray(runs) || runs.length > 4096)
            throw new RangeError("PDF positioned-text run limit exceeded.");
        const copied: GFXPDFPositionedTextRun[] = [];
        let glyphs = 0;
        for (const run of runs) {
            if (!run || typeof run !== "object" || !Number.isSafeInteger(run.sourceStart) || !Number.isSafeInteger(run.sourceEnd) || run.sourceStart < 0 || run.sourceEnd < run.sourceStart || typeof run.text !== "string" || run.text.length !== run.sourceEnd - run.sourceStart || run.text.length > 65536)
                throw new TypeError("Invalid PDF positioned-text source range.");
            if (!["ltr", "rtl", "ttb", "btt"].includes(run.direction))
                throw new TypeError("Invalid PDF positioned-text direction.");
            if (!(run.font instanceof GFXPDFFontSubset) || run.font.embedding !== "allowed")
                throw new DOMException("PDF font export permission is restricted or unknown.", "SecurityError");
            if (!run.baseline || !Number.isFinite(run.baseline.x) || !Number.isFinite(run.baseline.y))
                throw new TypeError("Invalid PDF positioned-text baseline.");
            if (!Array.isArray(run.outlines) || glyphs + run.outlines.length > 10000)
                throw new RangeError("PDF positioned-text glyph limit exceeded.");
            const outlines = run.outlines.map((entry: GFXPDFPositionedTextRun["outlines"][number]) => {
                if (!Number.isSafeInteger(entry.glyphId) || entry.glyphId < 0 || !Number.isSafeInteger(entry.stringIndex) || entry.stringIndex < run.sourceStart || entry.stringIndex >= run.sourceEnd || !(entry.path instanceof GFXPath) || entry.embedding !== "allowed")
                    throw new TypeError("Invalid PDF positioned-text glyph mapping.");
                return Object.freeze({ ...entry });
            });
            glyphs += outlines.length;
            copied.push(Object.freeze({ ...run, baseline: Object.freeze({ x: run.baseline.x, y: run.baseline.y }), outlines: Object.freeze(outlines) }));
        }
        this.#append({ kind: "text", runs: Object.freeze(copied), state: this.#state });
    }
    drawPDFPage(document: GFXPDFDocument, index: number, destination: GFXRect): void {
        this.#drawing();
        const descriptor = document.page(index), rect = normaliseRect(destination), viewport = descriptor.viewport();
        if (!viewport.width || !viewport.height)
            throw new RangeError("PDF source page has empty bounds.");
        if (!rect.width || !rect.height)
            return;
        this.#append({ kind: "pdf-page", document, index, rect, state: this.#state });
    }
    drawImage(image: GFXImage, destination: GFXRect): void {
        this.#drawing();
        if (!(image instanceof GFXImage))
            throw new TypeError("Owned GFXImage required.");
        const rect = normaliseRect(destination);
        if (!rect.width || !rect.height)
            return;
        const count = image.width * image.height;
        if (count > 1048576 || this.#imagePixels + count > 4194304)
            throw new RangeError("PDF image pixel budget exceeded.");
        this.#append({ kind: "image", image, rect, state: this.#state });
        this.#imagePixels += count;
    }
    async finish(consumer?: GFXDataConsumer, signal?: AbortSignal): Promise<NSEData> {
        this.#live();
        if (this.#page)
            throw new Error("End the current PDF page before finishing.");
        if (!this.#pages.length)
            throw new Error("PDF requires at least one page.");
        this.#closed = true;
        const generation = ++this.#generation;
        const check = () => {
            signal?.throwIfAborted();
            if (this.#generation !== generation)
                throw new DOMException("PDF export disposed.", "AbortError");
        };
        try {
            check();
            const { exportPDFContext } = await import("./GFXPDFContextExport");
            return await exportPDFContext({
                pages: this.#pages,
                metadata: this.#metadata,
                language: this.#language,
                outputIntent: this.#outputIntent,
                outlines: this.#outlines,
                consumer,
                signal,
                check,
            });
        }
        finally {
            this.#pages.length = 0;
        }
    }
    dispose(): void {
        this.#generation++;
        this.#closed = true;
        this.#pages.length = 0;
        this.#page = null;
        this.#stack = [];
    }
}
