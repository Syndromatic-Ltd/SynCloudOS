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
import fontkit from "./fontkitRuntime";
import { GFXPDFDocument, pdfAssertLive, pdfPageForEmbedding } from "./GFXPDFDocument";
import type { GFXColourProfile } from "../GFXColourProfile";
import { PDFDocument, PDFName, PDFDict, PDFHexString, PDFString, PDFOperator, PDFOperatorNames, degrees, pushGraphicsState, popGraphicsState, concatTransformationMatrix, setFillingRgbColor, setStrokingRgbColor, setLineWidth, setDashPattern, setLineCap, setLineJoin, setGraphicsState, clip, clipEvenOdd, endPath, fill, stroke, drawObject, beginText, endText, endMarkedContent, setFontAndSize, setTextMatrix, setTextRenderingMode, showText, TextRenderingMode, type PDFPage, type PDFFont } from "pdf-lib";
import type { GFXPath } from "../GFXPath";
import { GFXColour } from "../GFXColour";
import type { GFXGradient } from "../GFXGradient";
import { GFXImage, type GFXDataConsumer } from "../GFXImage";
import { transformPoint, type GFXAffineTransform, type GFXRect } from "../GFXGeometry";
import type { GFXFillRule, GFXBlendMode, GFXLineCap, GFXLineJoin } from "../graphicsTypes";
import type { GFXPDFPageOptions, GFXPDFMetadata } from "./pdfTypes";
import { pathOperators } from "./pdfOperators";
import { GFXPDFFontSubset, pdfFontProgram, type GFXPDFPositionedTextRun } from "./GFXPDFFontSubset";
import type { GFXPDFLink, GFXPDFMarkedContent, GFXPDFOutline, GFXPDFOutputIntentOptions } from "./GFXPDFStructure";

export type PDFClip = Readonly<{
    path: GFXPath;
    transform: GFXAffineTransform;
    rule: GFXFillRule;
}>;

export type PDFState = Readonly<{
    transform: GFXAffineTransform;
    alpha: number;
    blend: GFXBlendMode;
    fill: GFXColour;
    stroke: GFXColour;
    lineWidth: number;
    lineCap: GFXLineCap;
    lineJoin: GFXLineJoin;
    dash: readonly number[];
    phase: number;
    clips: readonly PDFClip[];
}>;

export type PDFMarkerRecord = Readonly<GFXPDFMarkedContent & { mcid: number }>;

export type PDFCommand = Readonly<{
    kind: "pdf-page";
    document: GFXPDFDocument;
    index: number;
    rect: GFXRect;
    state: PDFState;
}> | Readonly<{
    kind: "fill";
    path: GFXPath;
    paint: GFXColour | GFXGradient;
    rule: GFXFillRule;
    state: PDFState;
}> | Readonly<{
    kind: "stroke";
    path: GFXPath;
    state: PDFState;
}> | Readonly<{
    kind: "image";
    image: GFXImage;
    rect: GFXRect;
    state: PDFState;
}> | Readonly<{
    kind: "text";
    runs: readonly GFXPDFPositionedTextRun[];
    state: PDFState;
}> | Readonly<{
    kind: "marked-begin";
    marker: PDFMarkerRecord;
    state: PDFState;
}> | Readonly<{
    kind: "marked-end";
    state: PDFState;
}>;

export type PDFPageRecord = {
    options: GFXPDFPageOptions;
    commands: PDFCommand[];
    links: GFXPDFLink[];
    markers: PDFMarkerRecord[];
};

export interface PDFExportInput {
    readonly pages: readonly PDFPageRecord[];
    readonly metadata: GFXPDFMetadata;
    readonly language: string | null;
    readonly outputIntent: Readonly<{ profile: GFXColourProfile; options: GFXPDFOutputIntentOptions }> | null;
    readonly outlines: readonly GFXPDFOutline[];
    readonly consumer?: GFXDataConsumer;
    readonly signal?: AbortSignal;
    readonly check: () => void;
}

const matrix = (t: GFXAffineTransform) => concatTransformationMatrix(t.a, t.b, t.c, t.d, t.tx, t.ty);
const blendNames = { normal: "Normal", multiply: "Multiply", screen: "Screen", overlay: "Overlay", darken: "Darken", lighten: "Lighten" };

function pdfUnicodeHex(text: string): string {
    let result = "";
    for (const character of text) {
        const codePoint = character.codePointAt(0)!;
        if (codePoint <= 0xffff) result += codePoint.toString(16).padStart(4, "0");
        else {
            const value = codePoint - 0x10000;
            result += (0xd800 + (value >> 10)).toString(16).padStart(4, "0");
            result += (0xdc00 + (value & 0x3ff)).toString(16).padStart(4, "0");
        }
    }
    return result.toUpperCase();
}

const parsedFontkitCache = new WeakMap<GFXPDFFontSubset, ReturnType<typeof fontkit.create>>();

function parsedFontkit(font: GFXPDFFontSubset): ReturnType<typeof fontkit.create> {
    let cached = parsedFontkitCache.get(font);
    if (!cached) {
        cached = fontkit.create(pdfFontProgram(font));
        parsedFontkitCache.set(font, cached);
    }
    return cached;
}

function recordSourceUnicode(font: GFXPDFFontSubset, text: string, encoded: Uint8Array, mappings: Map<number, string>): PDFHexString {
    if (encoded.byteLength % 2 !== 0) throw new TypeError("PDF subset text encoding must use 16-bit CIDs.");
    const layout = parsedFontkit(font).layout(text);
    if (layout.glyphs.length * 2 !== encoded.byteLength) throw new TypeError("PDF subset encoding diverged from font layout.");
    const source = new Set(Array.from(text, character => character.codePointAt(0)!));
    let retained = "";
    for (let index = 0; index < layout.glyphs.length; index++) {
        const cid = encoded[index * 2]! << 8 | encoded[index * 2 + 1]!;
        const codePoints = layout.glyphs[index]!.codePoints.filter((codePoint: number) => source.has(codePoint));
        if (!codePoints.length) continue;
        retained += cid.toString(16).padStart(4, "0");
        if (!mappings.has(cid)) mappings.set(cid, String.fromCodePoint(...codePoints));
    }
    return PDFHexString.of(retained);
}

function pdfSourceCMap(mappings: ReadonlyMap<number, string>): Uint8Array {
    const rows = [...mappings.entries()]
        .sort(([left], [right]) => left - right)
        .map(([cid, text]) => `<${cid.toString(16).padStart(4, "0").toUpperCase()}> <${pdfUnicodeHex(text)}>`);
    const lines = [
        "begincmap",
        "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
        "/CMapName /Adobe-Identity-UCS def",
        "/CMapType 2 def",
        "1 begincodespacerange",
        "<0000><FFFF>",
        "endcodespacerange",
        `${rows.length} beginbfchar`,
        ...rows,
        "endbfchar",
        "endcmap",
        "",
    ];
    return new TextEncoder().encode(lines.join("\n"));
}

async function emitGradientImage(pdf: PDFDocument, page: PDFPage, path: GFXPath, gradient: GFXGradient, fillRule: GFXFillRule): Promise<void> {
    const bounds = path.bounds;
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const maximumPixels = 1024 * 1024;
    const desiredWidth = Math.max(1, Math.ceil(bounds.width)), desiredHeight = Math.max(1, Math.ceil(bounds.height));
    const scale = Math.min(1, Math.sqrt(maximumPixels / (desiredWidth * desiredHeight)));
    const width = Math.max(1, Math.floor(desiredWidth * scale)), height = Math.max(1, Math.floor(desiredHeight * scale));
    const pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const colour = gradient.sampleAt({
                x: bounds.x + (x + .5) * bounds.width / width,
                y: bounds.y + (y + .5) * bounds.height / height,
            }, bounds).converting("srgb").components;
            const offset = (y * width + x) * 4;
            pixels[offset] = Math.round(colour.r * 255);
            pixels[offset + 1] = Math.round(colour.g * 255);
            pixels[offset + 2] = Math.round(colour.b * 255);
            pixels[offset + 3] = Math.round(colour.a * 255);
        }
    }
    const image = new GFXImage({ width, height, alpha: "straight", colourSpace: "srgb", data: pixels });
    const embedded = await pdf.embedPng(image.toPNG().bytes);
    const name = page.node.newXObject("GFXGradientImage", embedded.ref);
    page.pushOperators(
        ...pathOperators(path),
        fillRule === "evenodd" ? clipEvenOdd() : clip(),
        endPath(),
        concatTransformationMatrix(bounds.width, 0, 0, -bounds.height, bounds.x, bounds.y + bounds.height),
        drawObject(name),
    );
}

async function emitGradient(pdf: PDFDocument, page: PDFPage, path: GFXPath, gradient: GFXGradient, fillRule: GFXFillRule): Promise<void> {
    const firstAlpha = gradient.stops[0]!.colour.components.a;
    if (gradient.stops.some(stop => stop.colour.components.a !== firstAlpha)) {
        await emitGradientImage(pdf, page, path, gradient, fillRule);
        return;
    }
    let stops = [...gradient.stops];
    if (stops[0]!.offset > 0) stops.unshift({ offset: 0, colour: stops[0]!.colour });
    if (stops[stops.length - 1]!.offset < 1) stops.push({ offset: 1, colour: stops[stops.length - 1]!.colour });
    if (stops.length === 1) stops = [{ offset: 0, colour: stops[0]!.colour }, { offset: 1, colour: stops[0]!.colour }];
    const groups: Array<{ offset: number; first: GFXColour; last: GFXColour }> = [];
    for (const stop of stops) {
        const previous = groups[groups.length - 1];
        if (previous?.offset === stop.offset) previous.last = stop.colour;
        else groups.push({ offset: stop.offset, first: stop.colour, last: stop.colour });
    }
    if (groups.length === 1) groups.push({ offset: 1, first: groups[0]!.last, last: groups[0]!.last });
    const functions = groups.slice(0, -1).map((group, index) => {
        const next = groups[index + 1]!;
        const a = group.last.converting("srgb").components, b = next.first.converting("srgb").components;
        return pdf.context.obj({ FunctionType: 2, Domain: [0, 1], C0: [a.r, a.g, a.b], C1: [b.r, b.g, b.b], N: 1 });
    });
    const fn = functions.length === 1 ? functions[0]! : pdf.context.obj({
        FunctionType: 3,
        Domain: [0, 1],
        Functions: functions,
        Bounds: groups.slice(1, -1).map(group => group.offset),
        Encode: functions.flatMap(() => [0, 1]),
    });
    const g = gradient.geometry, shading = pdf.context.register(pdf.context.obj({
        ShadingType: g.kind === "linear" ? 2 : 3,
        ColorSpace: "DeviceRGB",
        Coords: g.kind === "linear" ? [g.start.x, g.start.y, g.end.x, g.end.y] : [g.centre.x, g.centre.y, 0, g.centre.x, g.centre.y, g.radius],
        Function: fn,
        Extend: [true, true],
    }));
    const resources = page.node.normalizedEntries().Resources;
    let dict = resources.lookupMaybe(PDFName.of("Shading"), PDFDict);
    if (!dict) {
        dict = pdf.context.obj({});
        resources.set(PDFName.of("Shading"), dict);
    }
    const name = PDFName.of(`GFXShading${shading.objectNumber}`);
    dict.set(name, shading);
    page.pushOperators(...pathOperators(path), fillRule === "evenodd" ? clipEvenOdd() : clip(), endPath());
    if (gradient.units === "objectBoundingBox") {
        const bounds = path.bounds;
        page.pushOperators(concatTransformationMatrix(bounds.width, 0, 0, bounds.height, bounds.x, bounds.y));
    }
    page.pushOperators(matrix(gradient.transform), PDFOperator.of(PDFOperatorNames.ShadingFill, [name]));
}

export async function exportPDFContext({ pages, metadata, language, outputIntent, outlines, consumer, signal, check }: PDFExportInput): Promise<NSEData> {
    check();
    const pdf = await PDFDocument.create({ updateMetadata: false });
    pdf.registerFontkit(fontkit);
    const embeddedFonts = new Map<GFXPDFFontSubset, PDFFont>();
    const unicodeMappings = new Map<GFXPDFFontSubset, Map<number, string>>();
    const renderedPages: PDFPage[] = [];
    check();
    if (metadata.title) pdf.setTitle(metadata.title);
    if (metadata.author) pdf.setAuthor(metadata.author);
    if (metadata.subject) pdf.setSubject(metadata.subject);
    if (metadata.keywords) pdf.setKeywords([metadata.keywords]);
    if (language) pdf.setLanguage(language);
    if (outputIntent) {
        const profile = pdf.context.register(pdf.context.flateStream(outputIntent.profile.copyData().bytes, { N: 3 }));
        const intent = pdf.context.register(pdf.context.obj({
            Type: "OutputIntent",
            S: "GTS_PDFA1",
            OutputConditionIdentifier: PDFString.of(outputIntent.options.identifier),
            Info: PDFString.of(outputIntent.options.identifier),
            DestOutputProfile: profile,
        }));
        pdf.catalog.set(PDFName.of("OutputIntents"), pdf.context.obj([intent]));
    }
    pdf.setProducer("GraphicsFX");
    for (const record of pages) {
        check();
        const page = pdf.addPage([record.options.width, record.options.height]);
        renderedPages.push(page);
        page.setRotation(degrees(record.options.rotation ?? 0));
        for (const key of ["cropBox", "bleedBox", "trimBox", "artBox"] as const) {
            const box = record.options[key];
            if (box) {
                const setter = { cropBox: page.setCropBox, bleedBox: page.setBleedBox, trimBox: page.setTrimBox, artBox: page.setArtBox }[key];
                setter.call(page, box.x, box.y, box.width, box.height);
            }
        }
        for (const command of record.commands) {
            check();
            if (command.kind === "marked-begin") {
                const resources = page.node.normalizedEntries().Resources;
                let propertyLists = resources.lookupMaybe(PDFName.of("Properties"), PDFDict);
                if (!propertyLists) {
                    propertyLists = pdf.context.obj({});
                    resources.set(PDFName.of("Properties"), propertyLists);
                }
                const properties = pdf.context.obj({
                    MCID: command.marker.mcid,
                    ActualText: command.marker.actualText === undefined ? undefined : PDFHexString.fromText(command.marker.actualText),
                });
                const propertyName = propertyLists.uniqueKey("GFXMark");
                propertyLists.set(propertyName, properties);
                page.pushOperators(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [PDFName.of(command.marker.tag), propertyName]));
                continue;
            }
            if (command.kind === "marked-end") {
                page.pushOperators(endMarkedContent());
                continue;
            }
            const state = command.state;
            page.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, -1, 0, record.options.height));
            for (const item of state.clips) {
                page.pushOperators(...pathOperators(item.path.transformed(item.transform)), item.rule === "evenodd" ? clipEvenOdd() : clip(), endPath());
            }
            page.pushOperators(matrix(state.transform));
            let opacity = state.alpha;
            if (command.kind === "stroke") opacity *= state.stroke.components.a;
            else if (command.kind === "fill") {
                if (command.paint instanceof GFXColour) opacity *= command.paint.components.a;
                else {
                    const alpha = command.paint.stops[0]!.colour.components.a;
                    if (command.paint.stops.every(stop => stop.colour.components.a === alpha)) opacity *= alpha;
                }
            }
            else if (command.kind === "text") opacity *= state.fill.components.a;
            const gs = page.node.newExtGState("GFX", pdf.context.obj({ Type: "ExtGState", ca: opacity, CA: opacity, BM: blendNames[state.blend as keyof typeof blendNames] }));
            page.pushOperators(setGraphicsState(gs));
            if (command.kind === "image") {
                const image = await pdf.embedPng(command.image.toPNG().bytes);
                check();
                const name = page.node.newXObject("GFXImage", image.ref), r = command.rect;
                page.pushOperators(concatTransformationMatrix(r.width, 0, 0, -r.height, r.x, r.y + r.height), drawObject(name));
            }
            else if (command.kind === "pdf-page") {
                const descriptor = command.document.page(command.index), box = descriptor.cropBox, viewport = descriptor.viewport();
                const source = await pdfPageForEmbedding(command.document, command.index, signal);
                check();
                const embedded = await pdf.embedPage(source, { left: box.x, bottom: box.y, right: box.x + box.width, top: box.y + box.height }, [1, 0, 0, 1, 0, 0]);
                check();
                pdfAssertLive(command.document);
                const name = page.node.newXObject("GFXPDFPage", embedded.ref), r = command.rect;
                page.pushOperators(concatTransformationMatrix(r.width / viewport.width, 0, 0, r.height / viewport.height, r.x, r.y), matrix(viewport.transform), drawObject(name));
            }
            else if (command.kind === "stroke") {
                const colour = state.stroke.converting("srgb").components;
                page.pushOperators(setStrokingRgbColor(colour.r, colour.g, colour.b), setLineWidth(state.lineWidth), setDashPattern([...state.dash], state.phase), setLineCap(({ butt: 0, round: 1, square: 2 } as const)[state.lineCap]), setLineJoin(({ miter: 0, round: 1, bevel: 2 } as const)[state.lineJoin]), ...pathOperators(command.path), stroke());
            }
            else if (command.kind === "text") {
                const colour = state.fill.converting("srgb").components;
                page.pushOperators(setFillingRgbColor(colour.r, colour.g, colour.b));
                for (const run of command.runs)
                    for (const outline of run.outlines)
                        page.pushOperators(...pathOperators(outline.path), fill());
            }
            else if (command.paint instanceof GFXColour) {
                const colour = command.paint.converting("srgb").components;
                page.pushOperators(setFillingRgbColor(colour.r, colour.g, colour.b), ...pathOperators(command.path), command.rule === "evenodd" ? PDFOperator.of(PDFOperatorNames.FillEvenOdd) : fill());
            }
            else
                await emitGradient(pdf, page, command.path, command.paint, command.rule);
            page.pushOperators(popGraphicsState());
            if (command.kind === "text") {
                for (const run of command.runs) {
                    check();
                    let embedded = embeddedFonts.get(run.font);
                    if (!embedded) {
                        embedded = await pdf.embedFont(pdfFontProgram(run.font), { subset: true, customName: run.font.familyName });
                        check();
                        embeddedFonts.set(run.font, embedded);
                    }
                    const resource = page.node.newFontDictionary("GFXSearchText", embedded.ref);
                    const baseline = transformPoint(run.baseline, state.transform);
                    const encoded = embedded.encodeText(run.text);
                    let mappings = unicodeMappings.get(run.font);
                    if (!mappings) {
                        mappings = new Map();
                        unicodeMappings.set(run.font, mappings);
                    }
                    const searchable = recordSourceUnicode(run.font, run.text, encoded.asBytes(), mappings);
                    page.pushOperators(
                        pushGraphicsState(),
                        beginText(),
                        setTextRenderingMode(TextRenderingMode.Invisible),
                        setFontAndSize(resource, run.font.size),
                        setTextMatrix(1, 0, 0, 1, baseline.x, record.options.height - baseline.y),
                        showText(searchable),
                        endText(),
                        popGraphicsState(),
                    );
                }
            }
        }
        for (const link of record.links) {
            const rect = link.rect;
            const annotation = pdf.context.register(pdf.context.obj({
                Type: "Annot",
                Subtype: "Link",
                Rect: [rect.x, record.options.height - rect.y - rect.height, rect.x + rect.width, record.options.height - rect.y],
                Border: [0, 0, 0],
                A: { S: "URI", URI: PDFString.of(link.uri) },
            }));
            page.node.addAnnot(annotation);
        }
        await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    check();
    if (pages.some(record => record.markers.length > 0)) {
        const root = pdf.context.obj({ Type: "StructTreeRoot" }), rootRef = pdf.context.register(root);
        const children = [], parentNumbers = [];
        for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
            const record = pages[pageIndex]!, page = renderedPages[pageIndex]!;
            if (!record.markers.length) continue;
            page.node.set(PDFName.of("StructParents"), pdf.context.obj(pageIndex));
            const pageChildren = [];
            for (const marker of record.markers) {
                const element = pdf.context.obj({
                    Type: "StructElem",
                    S: marker.tag,
                    P: rootRef,
                    Pg: page.ref,
                    K: marker.mcid,
                    ActualText: marker.actualText === undefined ? undefined : PDFHexString.fromText(marker.actualText),
                });
                const elementRef = pdf.context.register(element);
                children.push(elementRef);
                pageChildren.push(elementRef);
            }
            parentNumbers.push(pdf.context.obj(pageIndex), pdf.context.obj(pageChildren));
        }
        root.set(PDFName.of("K"), pdf.context.obj(children));
        root.set(PDFName.of("ParentTree"), pdf.context.register(pdf.context.obj({ Nums: parentNumbers })));
        pdf.catalog.set(PDFName.of("StructTreeRoot"), rootRef);
        pdf.catalog.set(PDFName.of("MarkInfo"), pdf.context.obj({ Marked: true }));
    }
    if (outlines.length) {
        const root = pdf.context.obj({ Type: "Outlines" }), rootRef = pdf.context.register(root);
        const dictionaries = outlines.map(outline => pdf.context.obj({
            Title: PDFHexString.fromText(outline.title),
            Parent: rootRef,
            Dest: [renderedPages[outline.pageIndex]!.ref, "Fit"],
        }));
        const references = dictionaries.map(dictionary => pdf.context.register(dictionary));
        for (let index = 0; index < dictionaries.length; index++) {
            if (index > 0) dictionaries[index]!.set(PDFName.of("Prev"), references[index - 1]!);
            if (index + 1 < dictionaries.length) dictionaries[index]!.set(PDFName.of("Next"), references[index + 1]!);
        }
        root.set(PDFName.of("First"), references[0]!);
        root.set(PDFName.of("Last"), references[references.length - 1]!);
        root.set(PDFName.of("Count"), pdf.context.obj(references.length));
        pdf.catalog.set(PDFName.of("Outlines"), rootRef);
    }
    check();
    for (const [font, embedded] of embeddedFonts) {
        await embedded.embed();
        check();
        const dictionary = pdf.context.lookup(embedded.ref, PDFDict);
        const mappings = unicodeMappings.get(font);
        if (!mappings?.size) throw new TypeError("Searchable PDF font has no source Unicode mapping.");
        const cmap = pdf.context.register(pdf.context.flateStream(pdfSourceCMap(mappings)));
        dictionary.set(PDFName.of("ToUnicode"), cmap);
    }
    check();
    const bytes = await pdf.save({ useObjectStreams: false, addDefaultPage: false, objectsPerTick: 50, updateFieldAppearances: false });
    check();
    if (bytes.length > 32 * 1024 * 1024) throw new RangeError("PDF output exceeds 32 MiB.");
    if (consumer) consumer.write(bytes);
    return NSEData.from(bytes);
}
