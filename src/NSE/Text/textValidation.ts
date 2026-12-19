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

export interface NSETextDataLimits { readonly maxDepth?: number; readonly maxNodes?: number; readonly maxBytes?: number }

interface CanonicalNodeMeta {
  readonly nodes: number;
  readonly height: number;
  readonly bytes: number;
}

const verifiedTextNodes = new WeakMap<object, CanonicalNodeMeta>();

/** Exact UTF-8 byte length of a JSON-serialized string literal (including surrounding quotes). */
function jsonStringByteLength(text: string): number {
  let bytes = 2; // quotes
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x22 || code === 0x5c || (code >= 0x08 && code <= 0x0d && code !== 0x0b)) {
      bytes += 2; // \" \\ \b \t \n \f \r
    } else if (code < 0x20) {
      bytes += 6; // \u00XX
    } else if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 6; // lone high surrogate -> \uXXXX
      }
    } else if (code >= 0xd800 && code <= 0xdfff) {
      bytes += 6; // lone surrogate
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function primitiveJsonBytes(value: null | boolean | number | string): number {
  if (value === null) return 4;
  if (typeof value === "boolean") return value ? 4 : 5;
  if (typeof value === "number") return String(value).length;
  return jsonStringByteLength(value);
}

export function canonicalNSETextData<T>(value: T, typeId = "nse.text", limits: NSETextDataLimits = {}): T {
  const maxDepth = limits.maxDepth ?? 64;
  const maxNodes = limits.maxNodes ?? 100_000;
  const maxBytes = limits.maxBytes ?? 4 * 1024 * 1024;
  // Fast O(1) path if the root value is already a verified frozen canonical node within limits.
  if (value !== null && typeof value === "object") {
    const rootMeta = verifiedTextNodes.get(value as object);
    if (rootMeta && rootMeta.nodes <= maxNodes && rootMeta.height <= maxDepth && rootMeta.bytes <= maxBytes) {
      return value;
    }
  }
  const seen = new Set<object>();
  let totalNodes = 0;
  let totalBytes = 0;
  const fail = (message: string): never => { throw new TypeError(`${typeId}: ${message}`); };

  const visit = (candidate: unknown, depth: number): { value: unknown; nodes: number; height: number; bytes: number } => {
    if (depth > maxDepth) fail(`value exceeds the ${maxDepth} level depth limit.`);
    if (candidate === null || typeof candidate === "string" || typeof candidate === "boolean") {
      totalNodes += 1;
      if (totalNodes > maxNodes) fail(`value exceeds the ${maxNodes} node limit.`);
      const bytes = primitiveJsonBytes(candidate);
      totalBytes += bytes;
      if (totalBytes > maxBytes) fail(`value exceeds the ${maxBytes} byte limit.`);
      return { value: candidate, nodes: 1, height: 0, bytes };
    }
    if (typeof candidate === "number") {
      if (!Number.isFinite(candidate) || Object.is(candidate, -0)) fail("numbers must be finite and not negative zero.");
      totalNodes += 1;
      if (totalNodes > maxNodes) fail(`value exceeds the ${maxNodes} node limit.`);
      const bytes = primitiveJsonBytes(candidate);
      totalBytes += bytes;
      if (totalBytes > maxBytes) fail(`value exceeds the ${maxBytes} byte limit.`);
      return { value: candidate, nodes: 1, height: 0, bytes };
    }
    if (typeof candidate !== "object") fail("values must contain only JSON data.");

    const objectCandidate = candidate as object;
    const cached = verifiedTextNodes.get(objectCandidate);
    if (cached) {
      totalNodes += cached.nodes;
      if (totalNodes > maxNodes) fail(`value exceeds the ${maxNodes} node limit.`);
      if (depth + cached.height > maxDepth) fail(`value exceeds the ${maxDepth} level depth limit.`);
      totalBytes += cached.bytes;
      if (totalBytes > maxBytes) fail(`value exceeds the ${maxBytes} byte limit.`);
      return { value: objectCandidate, nodes: cached.nodes, height: cached.height, bytes: cached.bytes };
    }

    totalNodes += 1;
    if (totalNodes > maxNodes) fail(`value exceeds the ${maxNodes} node limit.`);
    if (seen.has(objectCandidate)) fail("values must be acyclic.");
    seen.add(objectCandidate);

    let result: object;
    let subNodes = 1;
    let maxChildHeight = 0;
    let subBytes = 2; // [] or {}
    totalBytes += 2;
    if (totalBytes > maxBytes) fail(`value exceeds the ${maxBytes} byte limit.`);

    if (Array.isArray(objectCandidate)) {
      const len = objectCandidate.length;
      const entries = new Array<unknown>(len);
      for (let index = 0; index < len; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(objectCandidate, String(index)) ?? fail("arrays must be dense, not sparse.");
        if (!("value" in descriptor) || !descriptor.enumerable) fail("arrays must use enumerable data properties.");
        if (index > 0) {
          subBytes += 1; // comma
          totalBytes += 1;
          if (totalBytes > maxBytes) fail(`value exceeds the ${maxBytes} byte limit.`);
        }
        const child = visit(descriptor.value, depth + 1);
        entries[index] = child.value;
        subNodes += child.nodes;
        if (child.height + 1 > maxChildHeight) maxChildHeight = child.height + 1;
        subBytes += child.bytes;
      }
      const ownKeys = Reflect.ownKeys(objectCandidate);
      if (ownKeys.length !== len + 1) {
        if (ownKeys.some((key) => key !== "length" && (typeof key !== "string" || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= len))) {
          fail("arrays must contain only indexed JSON elements.");
        }
      }
      result = Object.freeze(entries);
    } else {
      const prototype = Object.getPrototypeOf(objectCandidate);
      if (prototype !== Object.prototype && prototype !== null) fail("values must use plain JSON objects.");
      const descriptors = Object.getOwnPropertyDescriptors(objectCandidate);
      const keys = Reflect.ownKeys(objectCandidate);
      if (keys.some((key) => typeof key !== "string")) fail("objects must not contain symbol properties.");
      const sortedKeys = (keys as string[]).sort();
      const out: Record<string, unknown> = {};
      let emitted = 0;
      for (let i = 0; i < sortedKeys.length; i += 1) {
        const key = sortedKeys[i]!;
        const descriptor = descriptors[key] ?? fail("object descriptor is missing.");
        if (!("value" in descriptor) || !descriptor.enumerable) fail("values must use enumerable data properties, not accessors.");
        if (descriptor.value === undefined) continue;
        const keyOverhead = jsonStringByteLength(key) + 1 + (emitted > 0 ? 1 : 0); // "key": (+ ,)
        subBytes += keyOverhead;
        totalBytes += keyOverhead;
        if (totalBytes > maxBytes) fail(`value exceeds the ${maxBytes} byte limit.`);
        const child = visit(descriptor.value, depth + 1);
        out[key] = child.value;
        subNodes += child.nodes;
        if (child.height + 1 > maxChildHeight) maxChildHeight = child.height + 1;
        subBytes += child.bytes;
        emitted += 1;
      }
      result = Object.freeze(out);
    }

    seen.delete(objectCandidate);
    verifiedTextNodes.set(result, { nodes: subNodes, height: maxChildHeight, bytes: subBytes });
    return { value: result, nodes: subNodes, height: maxChildHeight, bytes: subBytes };
  };

  return visit(value, 0).value as T;
}
