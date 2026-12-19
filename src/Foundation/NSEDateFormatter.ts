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

import { NSEFormatter, formatterFailure, type NSEFormatterContext, type NSEFormatterResult } from "./NSEFormatter";

export type NSEDateFormatterStyle = "none" | "short" | "medium" | "long" | "full";
export interface NSEDateFormatterOptions {
  locale?: string;
  timeZone?: string;
  calendar?: string;
  dateStyle?: NSEDateFormatterStyle;
  timeStyle?: NSEDateFormatterStyle;
  dateFormat?: string;
}
type Fields = { year: number; month: number; day: number; hour: number; minute: number; second: number };
type Part = { type: string; value: string };
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const numericFields = new Set(["year", "month", "day", "hour", "minute", "second"]);
const tokenTypes: Record<string, keyof Fields> = { yyyy: "year", MM: "month", dd: "day", HH: "hour", mm: "minute", ss: "second" };
function tokenize(format: string): Part[] {
  const parts: Part[] = [];
  for (let i = 0; i < format.length;) {
    if (format[i] === "'") {
      let literal = ""; i++;
      if (format[i] === "'") { parts.push({type:"literal",value:"'"}); i++; continue; }
      let closed=false;
      while (i < format.length) {
        if (format[i] === "'") { if (format[i+1] === "'") { literal += "'"; i+=2; continue; } i++; closed=true; break; }
        literal += format[i++];
      }
      if (!closed) throw new RangeError("Unterminated date format literal.");
      parts.push({type:"literal", value:literal}); continue;
    }
    if (/[A-Za-z]/.test(format[i])) {
      let end = i + 1; while (format[end] === format[i]) end++;
      const token = format.slice(i, end), type = tokenTypes[token];
      if (!type) throw new RangeError(`Unsupported date format token: ${token}`);
      parts.push({type, value:token}); i = end;
    } else { parts.push({type:"literal", value:format[i++]}); }
  }
  return parts;
}
const MAX_CACHE_ENTRIES = 256;
function cacheGetOrSet<K, V>(cache: Map<K, V>, key: K, compute: () => V): V {
  const existing = cache.get(key);
  if (existing !== undefined) return existing;
  const value = compute();
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  cache.set(key, value);
  return value;
}

const tokenizeCache = new Map<string, readonly Part[]>();
function tokenizeCached(format: string): readonly Part[] {
  return cacheGetOrSet(tokenizeCache, format, () => tokenize(format));
}

const civilFormatterCache = new Map<string, Intl.DateTimeFormat>();
function civilFormatterFor(timeZone: string | undefined): Intl.DateTimeFormat {
  return cacheGetOrSet(civilFormatterCache, timeZone ?? "", () => new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }));
}

const eraFormatterCache = new Map<string, Intl.DateTimeFormat>();
function eraFormatterFor(timeZone: string | undefined): Intl.DateTimeFormat {
  return cacheGetOrSet(eraFormatterCache, timeZone ?? "", () => new Intl.DateTimeFormat("en-US-u-ca-gregory", {
    timeZone, era: "short", year: "numeric",
  }));
}

const digitMapsCache = new Map<string, readonly [Map<string, string>, string[], boolean]>();
function digitMaps(locale: string | undefined): readonly [Map<string, string>, string[], boolean] {
  return cacheGetOrSet(digitMapsCache, locale ?? "", () => {
    const formatter = new Intl.NumberFormat(locale, { useGrouping: false });
    const digits = Array.from({ length: 10 }, (_, i) => formatter.format(i));
    const isAscii = digits.every((d, i) => d === String(i));
    return [new Map(digits.map((d, i) => [d, String(i)])), digits, isAscii] as const;
  });
}

interface CachedStyleInfo {
  readonly formatter: Intl.DateTimeFormat;
  readonly calendar: string;
  readonly hourCycle: string | undefined;
  readonly styleParts: readonly Part[] | null;
  readonly styleRegex: RegExp | null;
  readonly styleGroups: readonly string[] | null;
  monthMap: Map<string, number> | null;
  dayPeriods: readonly [string | undefined, string | undefined] | null;
}

const styleInfoCache = new Map<string, CachedStyleInfo>();
const patternRegexCache = new Map<string, readonly [RegExp, readonly string[]]>();

function buildParseRegex(parts: readonly Part[], isCustomFormat: boolean): readonly [RegExp, readonly string[]] {
  const groups: string[] = [];
  let pattern = "^";
  for (const p of parts) {
    if (p.type === "literal") pattern += escape(p.value).replace(/\s/gu, "[\\s\\u00a0\\u202f]");
    else if (numericFields.has(p.type)) {
      groups.push(p.type);
      pattern += isCustomFormat ? `([\\p{Number}]{${p.value.length}})` : p.type === "month" ? "(.+?)" : "([\\p{Number}]+)";
    } else if (["dayPeriod", "weekday", "era", "timeZoneName"].includes(p.type)) {
      groups.push(p.type);
      pattern += "(.+?)";
    } else {
      throw new RangeError(`Unsupported date parsing field: ${p.type}`);
    }
  }
  return [new RegExp(pattern + "$", "u"), groups] as const;
}

function styleInfoFor(
  locale: string | undefined,
  timeZone: string | undefined,
  calendar: string | undefined,
  dateStyle: NSEDateFormatterStyle,
  timeStyle: NSEDateFormatterStyle,
): CachedStyleInfo {
  const key = `${locale ?? ""}\0${timeZone ?? ""}\0${calendar ?? ""}\0${dateStyle}\0${timeStyle}`;
  return cacheGetOrSet(styleInfoCache, key, () => {
    const ds = dateStyle === "none" ? undefined : dateStyle;
    const ts = timeStyle === "none" ? undefined : timeStyle;
    const formatter = new Intl.DateTimeFormat(locale, { dateStyle: ds, timeStyle: ts, timeZone, calendar });
    const resolved = formatter.resolvedOptions();
    let styleParts: readonly Part[] | null = null;
    let styleRegex: RegExp | null = null;
    let styleGroups: readonly string[] | null = null;
    if (dateStyle !== "none" || timeStyle !== "none") {
      styleParts = formatter.formatToParts(new Date("2006-11-22T13:44:55Z"));
      try {
        [styleRegex, styleGroups] = buildParseRegex(styleParts, false);
      } catch {
        // Defer unsupported-field error to date() call when actually parsing.
      }
    }
    return {
      formatter,
      calendar: resolved.calendar,
      hourCycle: resolved.hourCycle,
      styleParts,
      styleRegex,
      styleGroups,
      monthMap: null,
      dayPeriods: null,
    };
  });
}

function civil(date: Date, timeZone: string | undefined): Fields {
  const result = civilFormatterFor(timeZone).formatToParts(date);
  let year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0;
  for (let i = 0; i < result.length; i++) {
    const p = result[i]!;
    switch (p.type) {
      case "year": year = Number(p.value); break;
      case "month": month = Number(p.value); break;
      case "day": day = Number(p.value); break;
      case "hour": hour = Number(p.value); break;
      case "minute": minute = Number(p.value); break;
      case "second": second = Number(p.value); break;
    }
  }
  return { year, month, day, hour, minute, second };
}
function utcValue(f: Fields): number {
  const d = new Date(0); d.setUTCFullYear(f.year, f.month - 1, f.day); d.setUTCHours(f.hour, f.minute, f.second, 0); return d.getTime();
}
function resolveCivil(f: Fields, timeZone: string | undefined): Date | null {
  const target = utcValue(f);
  const check = new Date(target);
  if (check.getUTCFullYear() !== f.year || check.getUTCMonth() + 1 !== f.month || check.getUTCDate() !== f.day || f.hour > 23 || f.minute > 59 || f.second > 59) return null;
  if (timeZone === "UTC" || timeZone === "Etc/UTC" || timeZone === "GMT") return check;
  let instant = target;
  for (let i = 0; i < 4; i++) {
    const delta = target - utcValue(civil(new Date(instant), timeZone));
    if (!delta) break;
    instant += delta;
  }
  const result = new Date(instant), actual = civil(result, timeZone);
  return f.year === actual.year && f.month === actual.month && f.day === actual.day && f.hour === actual.hour && f.minute === actual.minute && f.second === actual.second ? result : null;
}
/** Intl-backed NSDateFormatter with Gregorian numeric patterns and localized style parsing. */
export class NSEDateFormatter extends NSEFormatter<Date> {
  locale?: string; timeZone?: string; calendar?: string;
  dateStyle: NSEDateFormatterStyle; timeStyle: NSEDateFormatterStyle; dateFormat?: string;
  constructor(options: NSEDateFormatterOptions = {}) {
    super(); this.locale = options.locale; this.timeZone = options.timeZone; this.calendar = options.calendar;
    this.dateStyle = options.dateStyle ?? "none"; this.timeStyle = options.timeStyle ?? "none"; this.dateFormat = options.dateFormat;
  }
  #locale(context?: NSEFormatterContext): string | undefined { return context?.locale ?? this.locale; }
  #zone(context?: NSEFormatterContext): string | undefined { return context?.timeZone ?? this.timeZone; }
  #styleInfo(locale: string | undefined, timeZone: string | undefined): CachedStyleInfo {
    return styleInfoFor(locale, timeZone, this.calendar, this.dateStyle, this.timeStyle);
  }
  string(value: Date, context?: NSEFormatterContext): string {
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new RangeError("Invalid date.");
    const locale = this.#locale(context), zone = this.#zone(context);
    if (this.dateFormat !== undefined) {
      if (this.#styleInfo(locale, zone).calendar !== "gregory") throw new RangeError("Pattern formatting only supports the Gregorian calendar.");
      const era = eraFormatterFor(zone).formatToParts(value).find(p => p.type === "era")?.value;
      if (era !== "AD") throw new RangeError("Pattern formatting does not support this era.");
      const f = civil(value, zone), [, localDigits, isAscii] = digitMaps(locale);
      if (f.year > 9999) throw new RangeError("Pattern formatting requires a four-digit year.");
      const parts = tokenizeCached(this.dateFormat);
      let out = "";
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i]!;
        if (p.type === "literal") { out += p.value; continue; }
        const padded = String(f[p.type as keyof Fields]).padStart(p.value.length, "0");
        out += isAscii ? padded : padded.replace(/\d/g, d => localDigits[Number(d)]!);
      }
      return out;
    }
    if (this.dateStyle === "none" && this.timeStyle === "none") return "";
    return this.#styleInfo(locale, zone).formatter.format(value);
  }
  date(text: string, context?: NSEFormatterContext): Date | null {
    if (this.calendar && this.calendar !== "gregory") throw new RangeError("Date parsing only supports the Gregorian calendar.");
    const locale = this.#locale(context), zone = this.#zone(context);
    const info = this.#styleInfo(locale, zone);
    if (info.calendar !== "gregory") throw new RangeError("Date parsing only supports the Gregorian calendar.");
    let regex: RegExp;
    let groups: readonly string[];
    if (this.dateFormat !== undefined) {
      [regex, groups] = cacheGetOrSet(patternRegexCache, this.dateFormat, () => buildParseRegex(tokenizeCached(this.dateFormat!), true));
    } else {
      if (this.dateStyle === "none" && this.timeStyle === "none") return null;
      if (!info.styleRegex || !info.styleGroups) {
        [regex, groups] = buildParseRegex(info.styleParts!, false);
      } else {
        regex = info.styleRegex;
        groups = info.styleGroups;
      }
    }
    const match = regex.exec(text); if (!match) return null;
    const [map, , isAscii] = digitMaps(locale);
    const fields: Fields = { year: 2001, month: 1, day: 1, hour: 0, minute: 0, second: 0 };
    let dayPeriod: string | undefined;
    for (let i = 0; i < groups.length; i++) {
      const grp = groups[i]!;
      if (grp === "dayPeriod") { dayPeriod = match[i + 1]; continue; }
      if (grp === "weekday" || grp === "era" || grp === "timeZoneName") continue;
      let raw = match[i + 1]!;
      if (!isAscii) {
        for (const [digit, ascii] of map) raw = raw.split(digit).join(ascii);
      }
      if (!/^\d+$/.test(raw)) {
        if (grp !== "month") return null;
        if (!info.monthMap) {
          const monthMap = new Map<string, number>();
          for (let monthIndex = 0; monthIndex < 12; monthIndex++) {
            const sample = resolveCivil({ year: 2006, month: monthIndex + 1, day: 15, hour: 12, minute: 0, second: 0 }, zone)!;
            const label = info.formatter.formatToParts(sample).find(p => p.type === "month")?.value;
            if (label !== undefined) monthMap.set(label, monthIndex + 1);
          }
          info.monthMap = monthMap;
        }
        const month = info.monthMap.get(match[i + 1]!);
        if (month === undefined) return null;
        fields.month = month; continue;
      }
      let n = Number(raw); if (this.dateFormat === undefined && grp === "year" && raw.length <= 2) n += 2000;
      fields[grp as keyof Fields] = n;
    }
    const hourCycle = this.dateFormat === undefined ? info.hourCycle : undefined;
    if (groups.includes("hour") && hourCycle === "h24") {
      if (fields.hour < 1 || fields.hour > 24) return null;
      fields.hour %= 24;
    }
    if (dayPeriod !== undefined) {
      if (!info.dayPeriods) {
        const period = (hour: number) => {
          const instant = resolveCivil({ year: 2006, month: 11, day: 22, hour, minute: 0, second: 0 }, zone)!;
          return info.formatter.formatToParts(instant).find(p => p.type === "dayPeriod")?.value;
        };
        info.dayPeriods = [period(0), period(12)] as const;
      }
      const [am, pm] = info.dayPeriods;
      if (dayPeriod !== am && dayPeriod !== pm) return null;
      if (hourCycle === "h11") {
        if (fields.hour < 0 || fields.hour > 11) return null;
      } else if (fields.hour < 1 || fields.hour > 12) return null;
      fields.hour = fields.hour % 12 + (dayPeriod === pm ? 12 : 0);
    }
    const result = resolveCivil(fields, zone);
    if (!result) return null;
    if (this.dateFormat !== undefined) {
      if (fields.year < 1 || fields.year > 9999) return null;
    } else {
      const normalise = (value: string) => value.replace(/[\s\u00a0\u202f]+/gu, " ");
      if (normalise(info.formatter.format(result)) !== normalise(text)) return null;
    }
    return result;
  }
  editingString(value: Date, context?: NSEFormatterContext): string { return this.string(value,context); }
  getObjectValue(text: string, context?: NSEFormatterContext): NSEFormatterResult<Date> {
    const value=this.date(text,context); return value ? {ok:true,value} : formatterFailure("date.invalid", "Enter a valid date.", text);
  }
  isPartialStringValid(_text: string, _context?: NSEFormatterContext): {readonly valid:true} { return {valid:true}; }
}
