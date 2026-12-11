/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. AGPL-3.0-or-later. */
import { describe, expect, it } from "vitest";
import { NSEVelocityTracker } from "../../src/NSE/Gestures/NSEVelocityTracker";
import { NSEVelocityTracker as Exported } from "../../src/NSE/NSE";

describe("NSEVelocityTracker", () => {
  it("is exported from NSE", () => {
    expect(Exported).toBe(NSEVelocityTracker);
  });

  it("recovers an exact linear velocity", () => {
    const tracker = new NSEVelocityTracker();
    for (let t = 0; t <= 80; t += 8) tracker.addSample(t, 10 + 0.5 * t, 20 - 1.25 * t);
    const velocity = tracker.velocity(80);
    expect(velocity.x).toBeCloseTo(500, 6);
    expect(velocity.y).toBeCloseTo(-1250, 6);
  });

  it("returns zero with fewer than two samples", () => {
    const tracker = new NSEVelocityTracker();
    expect(tracker.velocity(0)).toEqual({ x: 0, y: 0 });
    tracker.addSample(0, 5, 5);
    expect(tracker.velocity(0)).toEqual({ x: 0, y: 0 });
  });

  it("ignores samples older than 100 ms before the newest", () => {
    const tracker = new NSEVelocityTracker();
    tracker.addSample(0, 0, 0);
    tracker.addSample(10, 1000, 0); // fast, then stale
    for (let t = 200; t <= 280; t += 10) tracker.addSample(t, 1000 + (t - 200), 0);
    expect(tracker.velocity(280).x).toBeCloseTo(1000, 6);
  });

  it("returns zero once the pointer has rested for 40 ms", () => {
    const tracker = new NSEVelocityTracker();
    for (let t = 0; t <= 50; t += 10) tracker.addSample(t, t, 0);
    expect(tracker.velocity(89).x).toBeCloseTo(1000, 6);
    expect(tracker.velocity(90)).toEqual({ x: 0, y: 0 });
  });

  it("keeps at most 20 samples", () => {
    const tracker = new NSEVelocityTracker();
    for (let t = 0; t < 50; t++) tracker.addSample(t, t < 30 ? 0 : (t - 30) * 2, 0);
    expect(tracker.sampleCount).toBe(20);
    expect(tracker.velocity(49).x).toBeCloseTo(2000, 6);
    tracker.reset();
    expect(tracker.sampleCount).toBe(0);
  });
});
