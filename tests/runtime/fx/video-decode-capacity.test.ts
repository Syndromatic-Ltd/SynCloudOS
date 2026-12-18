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

import { describe, expect, it } from "vitest";
import {
  VFXDecodeCapacityTracker,
  estimateVFXDecodeCapacity,
  isVFXDecoderResourceFailure,
} from "../../../src/FX/VideoFX/VFXDecodeCapacity";
import { createBrowserDecodeDeviceProfile } from "../../../src/SynCloudOS/PlatformAdapters/BrowserDecodeDeviceProfile";

const workstation = { logicalCores: 32, memoryGiB: 8, mobile: false } as const;
const phone = { logicalCores: 8, memoryGiB: 8, mobile: true } as const;

describe("VFX decode capacity", () => {
  it("keeps the reference workstation's measured throughput and a large session pool", () => {
    const capacity = estimateVFXDecodeCapacity(workstation);
    expect(capacity.pixelsPerSecond).toBeCloseTo(768e6, -6);
    expect(capacity.sessions).toBe(192);
    expect(capacity.tier).toBe("high");
  });

  it("gives a phone a small pool, larger with hardware decode", () => {
    const software = estimateVFXDecodeCapacity(phone, false);
    const hardware = estimateVFXDecodeCapacity(phone, true);
    expect(software.sessions).toBe(6);
    expect(hardware.sessions).toBe(12);
    expect(hardware.pixelsPerSecond).toBeGreaterThan(software.pixelsPerSecond);
    expect(hardware.tier).toBe("constrained");
    expect(hardware.configuredBytes).toBeLessThan(estimateVFXDecodeCapacity(workstation).configuredBytes);
  });

  it("learns throughput only while the decoders are saturated", () => {
    let now = 0;
    const tracker = new VFXDecodeCapacityTracker(phone, () => now);
    const believed = tracker.snapshot().pixelsPerSecond;
    tracker.setBacklogged(true);
    // 2 s saturated, delivering 24 fps of 1080p: about 50 Mpx/s.
    for (let frame = 0; frame < 48; frame++) { now += 2000 / 48; tracker.recordOutput(1920 * 1080); }
    now += 1; tracker.recordOutput(1920 * 1080);
    const learned = tracker.snapshot();
    expect(learned.measured).toBe(true);
    expect(learned.pixelsPerSecond).toBeLessThan(believed);
    expect(learned.pixelsPerSecond).toBeGreaterThan(50e6);
  });

  it("does not lower throughput for light demand", () => {
    let now = 0;
    const tracker = new VFXDecodeCapacityTracker(workstation, () => now);
    for (let frame = 0; frame < 48; frame++) { now += 2100 / 48; tracker.recordOutput(512 * 288); }
    expect(tracker.snapshot().pixelsPerSecond).toBe(estimateVFXDecodeCapacity(workstation).pixelsPerSecond);
  });

  it("shrinks the session pool below a refused decoder and tells subscribers", () => {
    const tracker = new VFXDecodeCapacityTracker(phone, () => 0);
    let notified = 0;
    tracker.subscribe(() => { notified++; });
    tracker.recordResourceFailure(5);
    expect(tracker.snapshot().sessions).toBe(4);
    expect(notified).toBe(1);
  });

  it("refines the estimate once hardware decode is known", async () => {
    const tracker = new VFXDecodeCapacityTracker({ ...phone, hardwareDecode: async () => true }, () => 0);
    expect(tracker.snapshot().sessions).toBe(6);
    await Promise.resolve(); await Promise.resolve();
    expect(tracker.snapshot().sessions).toBe(12);
    expect(tracker.snapshot().hardwareDecode).toBe(true);
  });

  it("recognises an exhausted decoder pool but not unsupported media", () => {
    expect(isVFXDecoderResourceFailure(new DOMException("Decoding error.", "EncodingError"))).toBe(true);
    expect(isVFXDecoderResourceFailure(new DOMException("Too many", "QuotaExceededError"))).toBe(true);
    expect(isVFXDecoderResourceFailure(new DOMException("Unsupported codec", "NotSupportedError"))).toBe(false);
    expect(isVFXDecoderResourceFailure(new TypeError("bad"))).toBe(false);
  });

  it("reads a browser's device facts", () => {
    const profile = createBrowserDecodeDeviceProfile({
      hardwareConcurrency: 8, deviceMemory: 8, userAgent: "Mozilla/5.0 (Linux; Android 14; SM-S918B) Mobile",
    } as unknown as Navigator);
    expect(profile).toMatchObject({ logicalCores: 8, memoryGiB: 8, mobile: true });
    expect(createBrowserDecodeDeviceProfile(null)).toMatchObject({ logicalCores: null, mobile: false });
  });
});
