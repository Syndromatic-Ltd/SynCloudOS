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

import LineBreaker from "linebreak";
import createBidi from "bidi-js";
import { unicodeScriptCode } from "unicode-script";
import { isTFXStringBoundary, TFXAttributedString, type TFXTextAttributes } from "./TFXAttributedString";
import { TFXLine, type TFXPositionedGlyphRun, type TFXPositionedRubyRun } from "./TFXLine";
import { inlineAdvance, glyphInlineAdvance, logicalDirection, positionedInlineAdvance, type TFXLineOrientation } from "./TFXInlineGeometry";
import { TFXParagraphStyle } from "./TFXParagraphStyle";
import { measureTFXSafePrefixes } from "./TFXFont";
import { layoutTFXRuby, tfxRubyGlyphOffsets } from "./TFXRubyLayout";
import {
  tfxAllowsLineBreak,
  tfxVerticalOrientationForGrapheme,
  type TFXVerticalPresentation,
} from "./TFXVerticalOrientation";

const bidi = createBidi();
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const defaultParagraphStyle = new TFXParagraphStyle();
const trailingLineSeparators = /[\r\n\u000b\u000c\u0085\u2028\u2029]+$/u;

interface TFXLogicalRun {
  readonly start: number;
  readonly end: number;
  readonly level: number;
  readonly script: string;
  readonly attributes: TFXTextAttributes;
  readonly verticalPresentation?: TFXVerticalPresentation;
  readonly sourceScriptNeutral?: boolean;
}

function sameResolvedAttributes(left: TFXTextAttributes, right: TFXTextAttributes): boolean {
  return left.font === right.font &&
    left.language === right.language &&
    left.features === right.features &&
    left.paragraphStyle === right.paragraphStyle &&
    left.fallbackFonts === right.fallbackFonts &&
    left.verticalForms === right.verticalForms &&
    left.verticalOrientation === right.verticalOrientation &&
    left.textCombine === right.textCombine &&
    left.lineBreakPolicy === right.lineBreakPolicy &&
    left.runDelegate === right.runDelegate &&
    left.rubyAnnotation === right.rubyAnnotation;
}

function expandVerticalLogicalRuns(runs: readonly TFXLogicalRun[], text: string, orientation: TFXLineOrientation): TFXLogicalRun[] {
  if (orientation !== "vertical") return [...runs];
  const expanded: TFXLogicalRun[] = [];
  for (const run of runs) {
    if (run.attributes.runDelegate || run.attributes.rubyAnnotation) {
      expanded.push({
        ...run,
        ...(run.attributes.verticalForms ? { verticalPresentation: "upright" as const } : {}),
      });
      continue;
    }
    const value = text.slice(run.start, run.end);
    const segments = [...graphemes.segment(value)];
    if (run.attributes.textCombine === "all" && segments.length) {
      expanded.push({ ...run, verticalPresentation: "combined" });
      continue;
    }
    for (let index = 0; index < segments.length;) {
      const segment = segments[index]!;
      const absoluteStart = run.start + segment.index;
      if (
        run.attributes.textCombine === "digits2" &&
        /^[0-9]$/u.test(segment.segment) &&
        index + 1 < segments.length &&
        /^[0-9]$/u.test(segments[index + 1]!.segment)
      ) {
        const next = segments[index + 1]!;
        expanded.push({
          ...run,
          start: absoluteStart,
          end: run.start + next.index + next.segment.length,
          verticalPresentation: "combined",
        });
        index += 2;
        continue;
      }
      const presentation: TFXVerticalPresentation | undefined = run.attributes.verticalForms
        ? "upright"
        : run.attributes.verticalOrientation === "upright"
          ? "upright"
          : run.attributes.verticalOrientation === "sideways"
            ? "sideways"
            : run.attributes.verticalOrientation === "auto"
              ? tfxVerticalOrientationForGrapheme(segment.segment)
              : undefined;
      const strongScript = [...segment.segment]
        .map(unicodeScriptCode)
        .find(script => !["Zyyy", "Zinh", "Zzzz"].includes(script));
      const sourceScriptNeutral = strongScript === undefined;
      const resolvedScript = strongScript ?? run.script;
      const absoluteEnd = absoluteStart + segment.segment.length;
      const previous = expanded.at(-1);
      if (
        previous &&
        previous.end === absoluteStart &&
        previous.level === run.level &&
        previous.attributes === run.attributes &&
        previous.verticalPresentation === presentation &&
        (previous.script === resolvedScript || previous.sourceScriptNeutral === true || sourceScriptNeutral)
      ) {
        expanded[expanded.length - 1] = {
          ...previous,
          end: absoluteEnd,
          script: previous.sourceScriptNeutral === true && !sourceScriptNeutral ? resolvedScript : previous.script,
          sourceScriptNeutral: previous.sourceScriptNeutral === true && sourceScriptNeutral,
        };
      } else {
        expanded.push({
          ...run,
          start: absoluteStart,
          end: absoluteEnd,
          script: resolvedScript,
          sourceScriptNeutral,
          ...(presentation ? { verticalPresentation: presentation } : {}),
        });
      }
      index += 1;
    }
  }
  return expanded;
}

function adjustedBreakCandidate(
  input: TFXAttributedString,
  start: number,
  candidate: number,
  attributes: TFXTextAttributes | undefined,
): number {
  let absolute = start + candidate;
  if (!attributes || absolute <= attributes.start) return candidate;
  if (
    attributes.textCombine === "digits2" &&
    /^[0-9]$/u.test(input.text.slice(absolute - 1, absolute)) &&
    /^[0-9]$/u.test(input.text.slice(absolute, absolute + 1))
  ) {
    absolute += 1;
  } else if (attributes.textCombine === "all") {
    absolute = attributes.end;
  }
  const policy = attributes.lineBreakPolicy ?? "auto";
  if (policy !== "auto" && absolute < input.text.length) {
    const before = [...graphemes.segment(input.text.slice(attributes.start, absolute))].at(-1)?.segment ?? "";
    const after = [...graphemes.segment(input.text.slice(absolute, attributes.end))][0]?.segment ?? "";
    if (before && after && !tfxAllowsLineBreak(before, after, policy, attributes.language)) {
      absolute += after.length;
    }
  }
  return absolute - start;
}

function runIndexAt(runs: readonly TFXTextAttributes[], offset: number): number {
  let low = 0, high = runs.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (runs[middle]!.end <= offset) low = middle + 1;
    else high = middle;
  }
  return low;
}

function createRubyRuns(run: { readonly attributes: TFXTextAttributes; readonly direction: "ltr" | "rtl" | "ttb" | "btt"; readonly script: string }, baseWidth: number, orientation: TFXLineOrientation, signal?: AbortSignal): { readonly baseOffset: number; readonly cellWidth: number; readonly ruby: readonly TFXPositionedRubyRun[] } {
  const annotation = run.attributes.rubyAnnotation;
  if (!annotation) return { baseOffset: 0, cellWidth: baseWidth, ruby: Object.freeze([]) };
  const ruby: TFXPositionedRubyRun[] = [];
  let cellWidth = baseWidth, baseOffset = 0;
  for (const position of ["before", "after", "interCharacter", "inline"] as const) {
    signal?.throwIfAborted();
    const content = annotation.contentForPosition(position);
    if (!content) continue;
    const text = content.text;
    const rubyScripts = scriptsForText(text);
    const rubyScript = rubyScripts.find(script => script !== "Zyyy") ?? run.script;
    if (rubyScripts.some(script => script !== "Zyyy" && script !== rubyScript)) throw new DOMException("Ruby text may not cross script boundaries in portable TextFX.", "NotSupportedError");
    const font = content.font ?? run.attributes.font;
    const scale = content.font ? 1 : annotation.sizeFactor;
    const shaped = font.shape(text, {
      direction: run.direction,
      script: rubyScript,
      language: content.language ?? run.attributes.language,
      features: content.features ?? run.attributes.features,
    });
    const naturalWidth = inlineAdvance(shaped) * scale;
    const rubyAscent = (orientation === "vertical" ? font.verticalAscent : font.ascent) * scale;
    const rubyDescent = (orientation === "vertical" ? font.verticalDescent : font.descent) * scale;
    const placement = layoutTFXRuby({
      position,
      baseWidth,
      rubyWidth: naturalWidth,
      alignment: annotation.alignment,
      overhang: annotation.overhang,
      collisionPolicy: annotation.collisionPolicy,
      direction: logicalDirection(run.direction),
      orientation,
      baseAscent: run.attributes.font.ascent,
      baseDescent: run.attributes.font.descent,
      baseVerticalAscent: run.attributes.font.verticalAscent,
      baseVerticalDescent: run.attributes.font.verticalDescent,
      rubyAscent,
      rubyDescent,
      fontSize: run.attributes.font.descriptor.size,
    });
    cellWidth = Math.max(cellWidth, placement.cellWidth);
    baseOffset = Math.max(baseOffset, placement.baseInlineOffset);
    ruby.push(Object.freeze({
      position,
      text,
      font,
      shaped,
      scale,
      baseInlineOffset: placement.baseInlineOffset,
      cellWidth: placement.cellWidth,
      inlineOffset: placement.inlineOffset,
      crossOffset: placement.crossOffset,
      crossMin: placement.crossMin,
      crossMax: placement.crossMax,
      width: placement.width,
      glyphInlineOffsets: tfxRubyGlyphOffsets(shaped.glyphs.length, naturalWidth, placement.width, annotation.alignment),
    }));
  }
  const reconciled = ruby.map((item) => Object.freeze({
    ...item,
    baseInlineOffset: baseOffset,
    cellWidth,
    inlineOffset: item.inlineOffset + item.baseInlineOffset - baseOffset,
  }));
  return { baseOffset, cellWidth, ruby: Object.freeze(reconciled) };
}

function isPureAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) return false;
  }
  return true;
}

const scriptsCache = new Map<string, readonly string[]>();
const bidiCache = new Map<string, Uint8Array>();

/** Resolve neutral graphemes to adjacent script context without splitting combining sequences. */
function scriptsForText(text: string): readonly string[] {
  const len = text.length;
  if (len === 0) return [];
  if (len <= 512) {
    const cached = scriptsCache.get(text);
    if (cached) return cached;
  }
  let scripts: string[];
  if (isPureAscii(text)) {
    let hasLatin = false;
    for (let i = 0; i < len; i++) {
      const c = text.charCodeAt(i);
      if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) { hasLatin = true; break; }
    }
    scripts = new Array<string>(len).fill(hasLatin ? "Latn" : "Zyyy");
  } else {
    const segments = [...graphemes.segment(text)].map(segment => ({
      ...segment,
      script: [...segment.segment].map(unicodeScriptCode).find(script => !["Zyyy", "Zinh", "Zzzz"].includes(script)),
    }));
    let previous: string | undefined;
    for (const segment of segments) {
      segment.script ??= previous;
      previous = segment.script;
    }
    let next = "Zyyy";
    scripts = new Array(len);
    for (let index = segments.length - 1; index >= 0; index--) {
      const segment = segments[index]!;
      segment.script ??= next;
      next = segment.script;
      scripts.fill(segment.script, segment.index, segment.index + segment.segment.length);
    }
  }
  if (len <= 512) {
    if (scriptsCache.size >= 256) {
      const oldest = scriptsCache.keys().next().value;
      if (oldest !== undefined) scriptsCache.delete(oldest);
    }
    scriptsCache.set(text, scripts);
  }
  return scripts;
}

function embeddingLevelsFor(content: string, direction: "ltr" | "rtl"): Uint8Array | null {
  if (direction === "ltr" && isPureAscii(content)) return null;
  if (content.length <= 512) {
    const key = `${direction}\0${content}`;
    const cached = bidiCache.get(key);
    if (cached) return cached;
    const levels = bidi.getEmbeddingLevels(content, direction).levels;
    if (bidiCache.size >= 256) {
      const oldest = bidiCache.keys().next().value;
      if (oldest !== undefined) bidiCache.delete(oldest);
    }
    bidiCache.set(key, levels);
    return levels;
  }
  return bidi.getEmbeddingLevels(content, direction).levels;
}

function findParagraphEnd(text: string, start: number): number {
  const len = text.length;
  for (let i = start; i < len; i++) {
    const c = text.charCodeAt(i);
    if (c === 10 || c === 11 || c === 12 || c === 133 || c === 8232 || c === 8233) {
      return i + 1;
    }
    if (c === 13) {
      return i + 1 < len && text.charCodeAt(i + 1) === 10 ? i + 2 : i + 1;
    }
  }
  return len;
}

export class TFXTypesetter {
  readonly #input: TFXAttributedString;
  readonly #direction: "ltr" | "rtl";
  readonly #orientation: TFXLineOrientation;
  constructor(input: TFXAttributedString, direction: "ltr" | "rtl" = "ltr", orientation: TFXLineOrientation = "horizontal") {
    if (!["ltr", "rtl"].includes(direction)) throw new TypeError("Invalid paragraph direction.");
    if (orientation !== "horizontal" && orientation !== "vertical") throw new TypeError("Invalid line orientation.");
    this.#input = input;
    this.#direction = direction;
    this.#orientation = orientation;
  }
  createLine(start: number, length: number, signal?: AbortSignal): TFXLine {
    signal?.throwIfAborted();
    const end = start + length;
    const text = this.#input.text;
    if (length < 0 || !isTFXStringBoundary(text, start) || !isTFXStringBoundary(text, end)) throw new RangeError("Invalid line range.");
    const { runs: attributes } = this.#input;
    const first = attributes[runIndexAt(attributes, start)];
    const last = attributes[runIndexAt(attributes, end)];
    const splitsFirst = first?.rubyAnnotation && first.start < start && first.start < end;
    const splitsLast = last?.rubyAnnotation && last.start < end && last.end > start;
    if (splitsFirst || splitsLast) throw new RangeError("A line may not split an atomic ruby base range.");
    const content = text.slice(start, end).replace(trailingLineSeparators, "");
    if (!content.includes("\t")) return this.#createUntabbedLine(start, length, signal);
    const tabs = [...content.matchAll(/\t/gu)].map((match) => start + match.index);
    if (tabs.length > 1024) throw new RangeError("A TextFX line accepts at most 1024 tab controls.");
    const paragraphStart = start === 0 ? 0 : Math.max(text.lastIndexOf("\n", start - 1), text.lastIndexOf("\r", start - 1), text.lastIndexOf("\u2029", start - 1)) + 1;
    const paragraphStyle = attributes[runIndexAt(attributes, paragraphStart)]?.paragraphStyle ?? defaultParagraphStyle;
    const fields = [start, ...tabs.map((index) => index + 1)];
    const fieldEnds = [...tabs, start + content.length];
    const lines = fields.map((fieldStart, index) => this.#createUntabbedLine(fieldStart, fieldEnds[index]! - fieldStart, signal));
    const logicalRuns: TFXPositionedGlyphRun[] = [];
    let cursor = 0;
    for (let index = 0; index < lines.length; index += 1) {
      signal?.throwIfAborted();
      const field = lines[index]!;
      if (index > 0) {
        const tabIndex = tabs[index - 1]!;
        const attributes = this.#input.runs.find((run) => run.start <= tabIndex && run.end > tabIndex)!;
        const style = paragraphStyle;
        const explicit = style.tabStops.find((tab) => tab.location > cursor + 1e-9);
        let target = explicit?.location ?? cursor;
        if (!explicit && style.defaultTabInterval > 0) {
          target = Math.ceil(cursor / style.defaultTabInterval) * style.defaultTabInterval;
          if (target <= cursor + 1e-9) target += style.defaultTabInterval;
        }
        const alignment = explicit?.textAlignment === "natural"
          ? (this.#direction === "rtl" ? "right" : "left")
          : (explicit?.textAlignment ?? "left");
        const fieldStart = Math.max(cursor, target - (alignment === "right" ? field.width : alignment === "center" ? field.width / 2 : 0));
        const advance = fieldStart - cursor;
        logicalRuns.push({
          kind: "tab",
          start: tabIndex,
          end: tabIndex + 1,
          x: cursor,
          font: attributes.font,
          shaped: Object.freeze({
            text: "\t",
            direction: this.#direction,
            glyphs: Object.freeze([]),
            advance: Object.freeze(this.#orientation === "vertical" ? { width: 0, height: advance } : { width: advance, height: 0 }),
          }),
        });
        cursor = fieldStart;
      }
      for (const run of field.runs) logicalRuns.push({ ...run, x: cursor + run.x });
      cursor += field.width;
    }
    const runs = this.#direction === "rtl"
      ? logicalRuns.map((run) => ({ ...run, x: cursor - run.x - positionedInlineAdvance(run) })).sort((left, right) => left.x - right.x)
      : logicalRuns;
    const trailing = content.match(/\s+$/u)?.[0] ?? "";
    const trailingStart = start + content.length - trailing.length;
    const trailingWidth = runs.reduce((width, run) => width + (run.kind === "tab"
      ? (run.start >= trailingStart ? inlineAdvance(run.shaped) : 0)
      : run.shaped.glyphs.reduce((sum, glyph) => sum + (run.start + glyph.cluster >= trailingStart ? glyphInlineAdvance(glyph, run.shaped.direction) : 0), 0)), 0);
    return new TFXLine(start, end, runs, trailingWidth, this.#direction, null, this.#orientation);
  }

  #createUntabbedLine(start: number, length: number, signal?: AbortSignal): TFXLine {
    signal?.throwIfAborted();
    const end = start + length;
    const text = this.#input.text;
    if (length < 0 || !isTFXStringBoundary(text, start) || !isTFXStringBoundary(text, end)) throw new RangeError("Invalid line range.");
    const content = text.slice(start, end).replace(trailingLineSeparators, "");
    const levels = embeddingLevelsFor(content, this.#direction);
    const scripts = scriptsForText(content);
    let logical: TFXLogicalRun[] = [];
    const resolved: TFXTextAttributes[] = [];
    const contentEnd = start + content.length;
    const { runs: attributes } = this.#input;
    for (let index = runIndexAt(attributes, start); index < attributes.length; index++) {
      const run = attributes[index]!;
      if (run.start >= contentEnd) break;
      signal?.throwIfAborted();
      if (!run.fallbackFonts) { resolved.push(run); continue; }
      const begin = Math.max(start, run.start), finish = Math.min(contentEnd, run.end);
      for (const segment of graphemes.segment(text.slice(begin, finish))) {
        const font = run.fallbackFonts.fontForText(segment.segment, run.font) ?? run.font;
        const segmentStart = begin + segment.index, segmentEnd = segmentStart + segment.segment.length;
        const previous = resolved[resolved.length - 1];
        if (previous && previous.end === segmentStart && sameResolvedAttributes(previous, { ...run, font })) resolved[resolved.length - 1] = { ...previous, end: segmentEnd };
        else resolved.push({ ...run, start: segmentStart, end: segmentEnd, font });
      }
    }
    for (const attributes of resolved) {
      let cursor = Math.max(start, attributes.start);
      const finish = Math.min(contentEnd, attributes.end);
      if (attributes.rubyAnnotation && cursor < finish) {
        const level = levels ? (levels[cursor - start] ?? 0) : 0;
        const script = scripts[cursor - start]!;
        for (let index = cursor + 1; index < finish; index += 1) {
          if ((levels ? (levels[index - start] ?? 0) : 0) !== level || scripts[index - start] !== script) throw new DOMException("A ruby base range may not cross bidi or script boundaries.", "NotSupportedError");
        }
        logical.push({ start: cursor, end: finish, level, script, attributes });
        continue;
      }
      while (cursor < finish) {
        signal?.throwIfAborted();
        const level = levels ? (levels[cursor - start] ?? 0) : 0;
        const script = scripts[cursor - start]!;
        let next = cursor + 1;
        while (next < finish && (levels ? (levels[next - start] ?? 0) : 0) === level && scripts[next - start] === script) next++;
        logical.push({ start: cursor, end: next, level, script, attributes });
        cursor = next;
      }
    }
    logical = expandVerticalLogicalRuns(logical, text, this.#orientation);
    const maximum = Math.max(0, ...logical.map(run => run.level));
    const minimumOdd = Math.min(Infinity, ...logical.filter(run => run.level % 2).map(run => run.level));
    for (let level = maximum; level >= minimumOdd; level--) {
      for (let i = 0; i < logical.length;) {
        if (logical[i].level < level) { i++; continue; }
        let j = i + 1;
        while (j < logical.length && logical[j].level >= level) j++;
        logical.splice(i, j - i, ...logical.slice(i, j).reverse()); i = j;
      }
    }
    let x = 0;
    const runs: TFXPositionedGlyphRun[] = logical.map(run => {
      const upright = run.verticalPresentation === "upright" || (run.verticalPresentation === undefined && run.attributes.verticalForms);
      const direction = this.#orientation === "vertical" && (upright || run.attributes.runDelegate)
        ? (run.level % 2 ? "btt" as const : "ttb" as const)
        : (run.level % 2 ? "rtl" as const : "ltr" as const);
      const shapingOptions = { direction, script: run.script, language: run.attributes.language, features: run.attributes.features };
      const delegate = run.attributes.runDelegate;
      if (delegate) {
        const shaped = Object.freeze({
          text: "\uFFFC",
          direction,
          glyphs: Object.freeze([]),
          advance: Object.freeze(this.#orientation === "vertical" ? { width: 0, height: delegate.width } : { width: delegate.width, height: 0 }),
        });
        const result = { kind: "attachment" as const, start: run.start, end: run.end, x, font: run.attributes.font, shaped, delegate };
        x += delegate.width;
        return result;
      }
      const shaped = run.attributes.font.shape(text.slice(run.start, run.end), shapingOptions);
      const combined = this.#orientation === "vertical" && run.verticalPresentation === "combined";
      const combinedScale = combined
        ? Math.min(
            1,
            run.attributes.font.descriptor.size / Math.max(shaped.advance.width, 1e-9),
            run.attributes.font.descriptor.size / Math.max(run.attributes.font.ascent + run.attributes.font.descent, 1e-9),
          )
        : undefined;
      const naturalAdvance = combined ? run.attributes.font.descriptor.size : inlineAdvance(shaped);
      const rubyLayout = createRubyRuns({ attributes: run.attributes, direction, script: run.script }, naturalAdvance, this.#orientation, signal);
      const result = {
        kind: "glyph" as const,
        start: run.start,
        end: run.end,
        x: x + rubyLayout.baseOffset,
        font: run.attributes.font,
        shaped,
        shapingOptions,
        ...(run.verticalPresentation ? { verticalPresentation: run.verticalPresentation } : {}),
        ...(combined ? { inlineAdvanceOverride: naturalAdvance, combinedScale } : {}),
        ...(rubyLayout.ruby.length ? { ruby: rubyLayout.ruby } : {}),
      };
      x += rubyLayout.cellWidth;
      return result;
    });
    let minimumRuby = 0;
    for (const run of runs) for (const ruby of run.ruby ?? []) minimumRuby = Math.min(minimumRuby, run.x + ruby.inlineOffset);
    if (minimumRuby < 0) {
      for (let index = 0; index < runs.length; index += 1) runs[index] = { ...runs[index]!, x: runs[index]!.x - minimumRuby };
    }
    const trailing = content.match(/\s+$/u)?.[0] ?? "";
    const trailingStart = start + content.length - trailing.length;
    const trailingWidth = runs.reduce((width, run) => width + run.shaped.glyphs.reduce((sum, glyph) =>
      sum + (run.start + glyph.cluster >= trailingStart ? glyphInlineAdvance(glyph, run.shaped.direction) : 0), 0), 0);
    return new TFXLine(start, end, runs, trailingWidth, this.#direction, null, this.#orientation);
  }

  #prefixWidths(start: number): ((candidate: number) => number | undefined) | undefined {
    const { runs, text } = this.#input;
    const run = runs[runIndexAt(runs, start)];
    if (this.#orientation !== "horizontal" || this.#direction !== "ltr" || !run
      || run.fallbackFonts || run.runDelegate || run.rubyAnnotation
      || (run.textCombine && run.textCombine !== "none")
      || (run.lineBreakPolicy && run.lineBreakPolicy !== "auto")) return;

    let limit = 0, length = 0, firstLetter = 0;
    let widths: ReadonlyMap<number, number> | undefined;
    return candidate => {
      const available = run.end - start;
      if (candidate > available) return;
      const end = candidate <= length ? candidate : text.slice(start, start + candidate).replace(trailingLineSeparators, "").length;
      if (!limit || (end > length && length === limit && limit < available)) {
        limit = Math.min(Math.max(128, limit * 2, end), available);
        // Reuse widths only within a single LTR Latin shaping run, expanding the sample on demand.
        const prefix = /^ *[A-Za-z][A-Za-z \u0300-\u036f]*/u.exec(text.slice(start, start + limit))?.[0];
        length = prefix?.length ?? 0;
        firstLetter = prefix?.search(/[A-Za-z]/u) ?? 0;
        widths = undefined;
      }
      if (end > firstLetter && end <= length) {
        widths ??= measureTFXSafePrefixes(run.font, text.slice(start, start + length), { direction: "ltr", script: "Latn", language: run.language, features: run.features });
        return widths.get(end);
      }
    };
  }

  suggestLineBreak(start: number, width: number, signal?: AbortSignal): number {
    signal?.throwIfAborted();
    const text = this.#input.text;
    if (!isTFXStringBoundary(text, start) || !Number.isFinite(width) || width < 0) throw new RangeError("Invalid line start or width.");
    if (start === text.length) return 0;
    const paraEnd = findParagraphEnd(text, start);
    const suffix = text.slice(start, paraEnd);
    const breaker = new LineBreaker(suffix);
    const prefixWidth = this.#prefixWidths(start);
    const widthAt = (candidate: number) => prefixWidth?.(candidate) ?? this.createLine(start, candidate, signal).width;
    let accepted = 0;
    const atomicEnd = (candidate: number) => {
      const absolute = start + candidate;
      const { runs } = this.#input;
      const attributes = runs[runIndexAt(runs, absolute)];
      if (attributes?.rubyAnnotation && absolute > attributes.start) return attributes.end - start;
      return adjustedBreakCandidate(this.#input, start, candidate, attributes);
    };
    let lastCandidate = -1;
    for (let next = breaker.nextBreak(); next; next = breaker.nextBreak()) {
      signal?.throwIfAborted();
      const candidate = atomicEnd(next.position);
      if (candidate === lastCandidate) continue;
      lastCandidate = candidate;
      if (widthAt(candidate) > width) break;
      accepted = candidate;
      if (next.required) return accepted;
    }
    if (accepted) return accepted;
    // A too-wide LineBreaker candidate must not suppress the policy-adjusted
    // forced grapheme candidate used when no natural break fits.
    lastCandidate = -1;
    for (const segment of graphemes.segment(suffix)) {
      signal?.throwIfAborted();
      const end = atomicEnd(segment.index + segment.segment.length);
      if (end === lastCandidate) continue;
      lastCandidate = end;
      const tooWide = widthAt(end) > width;
      if (accepted && tooWide) break;
      accepted = end;
      if (tooWide) break;
    }
    return accepted;
  }
}
