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

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BrowserVideoDecoder, resetBrowserHardwareDecoderLedger } from "../../../src/SynCloudOS/PlatformAdapters/BrowserVideoDecoder";
import { VFXEncodedChunk } from "../../../src/FX/VideoFX/VFXEncodedChunk";
import { MEFXSampleTimingInfo } from "../../../src/FX/MediaFX/MEFXSampleTimingInfo";
import { MEFXTime } from "../../../src/FX/MediaFX/MEFXTime";
import type { VFXDecoderConfig } from "../../../src/FX/VideoFX/public";

/** A device with room for `slots` hardware sessions, failing the next like Android does. */
function installDevice(slots: number) {
  const sessions: FakeDecoder[] = [];
  class FakeDecoder {
    state = "unconfigured";
    decodeQueueSize = 0;
    hardware = false;
    decoded: number[] = [];
    readonly init: VideoDecoderInit;
    constructor(init: VideoDecoderInit) { this.init = init; sessions.push(this); }
    configure(config: VideoDecoderConfig) { this.state = "configured"; this.hardware = config.hardwareAcceleration !== "prefer-software"; }
    decode(chunk: { timestamp: number }) {
      this.decoded.push(chunk.timestamp);
      const live = sessions.filter(s => s.hardware && s.state === "configured" && s !== this).length;
      if (this.hardware && live >= slots) queueMicrotask(() => {
        if (this.state !== "configured") return;
        this.state = "closed";
        this.init.error(new DOMException("Decoding error.", "EncodingError"));
      });
    }
    async flush() {
      await Promise.resolve(); await Promise.resolve();
      if (this.state !== "configured") throw new DOMException("Aborted due to close()", "AbortError");
    }
    reset() {}
    close() { this.state = "closed"; }
  }
  vi.stubGlobal("VideoDecoder", FakeDecoder);
  vi.stubGlobal("EncodedVideoChunk", class { timestamp: number; constructor(init: { timestamp: number }) { this.timestamp = init.timestamp; } });
  return sessions;
}

const config = (hardwareAcceleration: HardwareAcceleration = "no-preference") =>
  ({ codec: "vp09.00.41.08", codedWidth: 1920, codedHeight: 1080, hardwareAcceleration, optimizeForLatency: true }) as VFXDecoderConfig;
const chunk = (index: number) => new VFXEncodedChunk({ type: index === 0 ? "key" : "delta", data: new Uint8Array([index]),
  timing: new MEFXSampleTimingInfo({ presentationTime: MEFXTime.finite(BigInt(index * 41_667), 1_000_000) }) });

beforeEach(() => resetBrowserHardwareDecoderLedger());
afterEach(() => vi.unstubAllGlobals());

it("moves a session past the device's hardware decoders to software without an error", async () => {
  const sessions = installDevice(2);
  const errors: unknown[] = [];
  const decoders = [0, 1, 2].map(() => new BrowserVideoDecoder());
  for (const decoder of decoders) {
    decoder.configure(config(), { output() {}, error(error) { errors.push(error); } });
    for (let i = 0; i < 3; i++) decoder.decode(chunk(i));
  }
  await Promise.all(decoders.map(d => d.flush()));
  expect(errors).toEqual([]);
  // The third hardware session failed; a software session replayed all its inputs.
  const software = sessions.filter(s => !s.hardware);
  expect(software).toHaveLength(1);
  expect(software[0]!.decoded).toEqual([0, 41_667, 83_334]);

  // The page now knows its limit: the next session starts in software.
  const fourth = new BrowserVideoDecoder();
  fourth.configure(config(), { output() {}, error(error) { errors.push(error); } });
  expect(sessions.at(-1)!.hardware).toBe(false);
  // Closing a hardware session frees its place for the next one.
  decoders[0]!.dispose();
  const fifth = new BrowserVideoDecoder();
  fifth.configure(config(), { output() {}, error(error) { errors.push(error); } });
  expect(sessions.at(-1)!.hardware).toBe(true);
  expect(errors).toEqual([]);
});

it("reports the error to a caller that insisted on hardware", async () => {
  installDevice(0);
  const errors: unknown[] = [];
  const decoder = new BrowserVideoDecoder();
  decoder.configure(config("prefer-hardware"), { output() {}, error(error) { errors.push(error); } });
  decoder.decode(chunk(0));
  await expect(decoder.flush()).rejects.toThrow();
  expect(errors).toHaveLength(1);
});
