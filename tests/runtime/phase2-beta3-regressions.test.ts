/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import { DFXQueue, DFXQoSClass } from "../../src/FX/DispatchFX/__tests__/systemDispatch";
import { resolveSameOriginWorkerUrl } from "../../src/FX/DispatchFX/internal/pool/WorkerPool";
import { LocationWatchCoordinator } from "../../src/SynCloudOS/LocationFX/LocationWatchCoordinator";
import { LFXCoordinate } from "../../src/FX/LocationFX/LFXCoordinate";
import { LFXLocation } from "../../src/FX/LocationFX/LFXLocation";

function sampleLocation(lat: number, lon: number, mono: number, unix: number) {
  return new LFXLocation({
    coordinate: new LFXCoordinate(lat, lon),
    observedAtUnixMilliseconds: unix,
    receivedAtMonotonicSeconds: mono,
    horizontalAccuracyMetres: 5,
    altitudeMetres: null,
    altitudeAccuracyMetres: null,
    speedMetresPerSecond: null,
    courseRadians: null,
  });
}

describe("Beta 3 Phase 2 regressions (#22, #44, #45)", () => {
  it("uses SynCloudOS queue labels instead of Apple bundle labels (#45)", () => {
    expect(DFXQueue.main.label).toBe("com.syndromatic.main-thread");
    expect(DFXQueue.main.label).not.toContain("com.apple");
    for (const qos of [
      DFXQoSClass.userInteractive,
      DFXQoSClass.userInitiated,
      DFXQoSClass.default,
      DFXQoSClass.utility,
      DFXQoSClass.background,
    ]) {
      const q = DFXQueue.global(qos);
      expect(q.label).toBe(`com.syndromatic.root.${qos}`);
      expect(q.label).not.toContain("com.apple");
    }
  });

  it("converts inlined data: worker URLs to same-origin Blob URLs (#44)", () => {
    const httpUrl = new URL("https://example.test/assets/poolWorker-abc.js");
    expect(resolveSameOriginWorkerUrl(httpUrl)).toBe(httpUrl);

    const script = 'console.log("worker");';
    const dataUrl = new URL(`data:text/javascript;base64,${Buffer.from(script).toString("base64")}`);
    const resolved = resolveSameOriginWorkerUrl(dataUrl);
    expect(typeof resolved).toBe("string");
    expect(String(resolved).startsWith("blob:")).toBe(true);
  });

  it("keeps LocationFX shared watch alive across transient errors and notifies onError (#22)", () => {
    let emitFix!: (loc: LFXLocation) => void;
    let emitError!: (err: unknown) => void;
    let startCount = 0;
    let disposeCount = 0;

    const coordinator = new LocationWatchCoordinator({
      async getAuthorizationStatus() { return "granted"; },
      watch(_request, listener, onError) {
        startCount += 1;
        emitFix = listener;
        emitError = onError ?? (() => {});
        return { dispose() { disposeCount += 1; } };
      },
      nowMonotonicSeconds: () => 10,
    });

    const fixes: LFXLocation[] = [];
    const errors: unknown[] = [];
    const sub = coordinator.subscribe(
      { ownerKey: "com.example.ride", accuracy: "high", onError: err => errors.push(err) },
      loc => fixes.push(loc),
    );

    expect(startCount).toBe(1);
    const fix1 = sampleLocation(53.48, -2.24, 10, 1000);
    emitFix(fix1);
    expect(fixes).toHaveLength(1);

    // Transient errors: POSITION_UNAVAILABLE (NotFoundError) and TIMEOUT (TimeoutError)
    const transient1 = new DOMException("A location fix is unavailable.", "NotFoundError");
    const transient2 = new DOMException("The location request timed out.", "TimeoutError");
    emitError(transient1);
    emitError(transient2);

    expect(errors).toEqual([transient1, transient2]);
    // Shared host watch MUST remain alive!
    expect(disposeCount).toBe(0);

    // Signal returns: fixes keep flowing without re-subscribing
    const fix2 = sampleLocation(53.49, -2.25, 12, 3000);
    emitFix(fix2);
    expect(fixes).toHaveLength(2);

    // Terminal error: PERMISSION_DENIED (NotAllowedError) stops the host watch
    const denied = new DOMException("Location permission was denied.", "NotAllowedError");
    emitError(denied);
    expect(errors).toHaveLength(3);
    expect(errors[2]).toBe(denied);

    // After terminal stop, further emissions from the stale host watch are ignored
    const fix3 = sampleLocation(53.50, -2.26, 15, 6000);
    emitFix(fix3);
    expect(fixes).toHaveLength(2);

    sub.dispose();
    coordinator.dispose();
  });
});
