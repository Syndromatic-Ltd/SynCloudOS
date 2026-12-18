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

import { NSEData, type NSEDataConvertible } from "../../Foundation/NSEData";


import { VFXEncodedChunk } from "./VFXEncodedChunk";
import type { VFXContainerBackend, VFXContainerTrack } from "./VFXContainerWriter";

export interface VFXContainerSeekPoint {
  readonly timestampMicroseconds: number;
  readonly byteOffset: number;
}

export interface VFXContainerReadResult {
  readonly container: string;
  readonly track: VFXContainerTrack;
  readonly chunks: readonly VFXEncodedChunk[];
  readonly seekIndex: readonly VFXContainerSeekPoint[];
}

export interface VFXContainerReadLimits {
  readonly maximumBufferedBytes: number;
  readonly maximumElementBytes: number;
  readonly maximumChunks: number;
}

export interface VFXContainerBackendReadSession {
  push(bytes: NSEDataConvertible): void;
  finish(): VFXContainerReadResult;
}

export interface VFXContainerReadableBackend extends VFXContainerBackend {
  createReader(limits: VFXContainerReadLimits): VFXContainerBackendReadSession;
  /** Optional off-thread read path for contiguous byte buffers (e.g. browser worker demux). */
  readAsync?(bytes: Uint8Array, limits: VFXContainerReadLimits, signal?: AbortSignal): Promise<VFXContainerReadResult>;
}

export interface VFXContainerReaderOptions {
  readonly backend: VFXContainerReadableBackend;
  readonly maximumBufferedBytes?: number;
  readonly maximumElementBytes?: number;
  readonly maximumChunks?: number;
  readonly signal?: AbortSignal;
}

function limit(value: unknown, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || Number(value) < 32 || Number(value) > 512 * 1024 * 1024)
    throw new RangeError(`${name} must be between 32 bytes and 512 MiB.`);
  return Number(value);
}

async function* source(input: NSEDataConvertible | AsyncIterable<NSEDataConvertible>): AsyncIterable<NSEDataConvertible> {
  let data: NSEData | undefined;
  try { data = NSEData.from(input as NSEDataConvertible); }
  catch { /* Non-byte input must supply the async stream protocol below. */ }
  if (data) { yield data; return; }
  const stream = input as AsyncIterable<NSEDataConvertible>;
  if (!stream || typeof stream[Symbol.asyncIterator] !== "function")
    throw new TypeError("Video container source must be NSEDataConvertible or AsyncIterable<NSEDataConvertible>.");
  yield* stream;
}

export class VFXContainerReader {
  readonly #backend: VFXContainerReadableBackend;
  readonly #limits: VFXContainerReadLimits;
  readonly #signal?: AbortSignal;

  constructor(options: VFXContainerReaderOptions) {
    if (!options || typeof options !== "object" || !options.backend) throw new TypeError("Video container reader requires a backend.");
    const maximumBufferedBytes = limit(options.maximumBufferedBytes, 8 * 1024 * 1024, "Video container maximumBufferedBytes");
    const maximumElementBytes = limit(options.maximumElementBytes, 4 * 1024 * 1024, "Video container maximumElementBytes");
    const maximumChunks = options.maximumChunks ?? 65_536;
    if (!Number.isSafeInteger(maximumChunks) || maximumChunks < 1 || maximumChunks > 1_048_576)
      throw new RangeError("Video container maximumChunks must be between 1 and 1048576.");
    if (maximumElementBytes > maximumBufferedBytes) throw new RangeError("Video container maximumElementBytes cannot exceed maximumBufferedBytes.");
    this.#backend = options.backend;
    this.#limits = Object.freeze({ maximumBufferedBytes, maximumElementBytes, maximumChunks });
    this.#signal = options.signal;
  }

  async read(input: NSEDataConvertible | AsyncIterable<NSEDataConvertible>): Promise<VFXContainerReadResult> {
    this.#throwIfAborted();
    if (this.#backend.readAsync) {
      let bytes: Uint8Array | undefined;
      if (input instanceof Uint8Array) bytes = input;
      else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
      else if (input instanceof NSEData) bytes = input.bytes;
      if (bytes) {
        const result = await this.#backend.readAsync(bytes, this.#limits, this.#signal);
        this.#throwIfAborted();
        if (!this.#backend.supports(result.track, "read"))
          throw new DOMException(`Unsupported ${result.track.codec} codec/container combination for ${this.#backend.container}.`, "NotSupportedError");
        return result;
      }
    }
    const session = this.#backend.createReader(this.#limits);
    for await (const bytes of source(input)) {
      this.#throwIfAborted();
      session.push(NSEData.from(bytes));
    }
    this.#throwIfAborted();
    const result = session.finish();
    if (!this.#backend.supports(result.track, "read"))
      throw new DOMException(`Unsupported ${result.track.codec} codec/container combination for ${this.#backend.container}.`, "NotSupportedError");
    return result;
  }

  #throwIfAborted(): void {
    if (this.#signal?.aborted) throw this.#signal.reason ?? new DOMException("Video container import aborted.", "AbortError");
  }
}
