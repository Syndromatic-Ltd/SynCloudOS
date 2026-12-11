/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. AGPL-3.0-or-later. */
import { describe, expect, it } from "vitest";
import { AFXSpringValue } from "../../../src/FX/AnimationFX/AFXSpringValue";
import { sampleSpring, springParameters } from "../../../src/FX/AnimationFX/AFXTimingFunction";

function run(spring: AFXSpringValue, seconds: number, hz: number): void {
  const frames = Math.round(seconds * hz);
  for (let i = 0; i < frames; i++) spring.step(1 / hz);
}

describe("AFXSpringValue", () => {
  it("matches the closed-form sampleSpring step response", () => {
    for (const bounce of [0.3, 0, -0.4]) {
      const { mass, stiffness, damping } = springParameters(0.5, bounce);
      const spring = new AFXSpringValue({ value: 0, perceptualDuration: 0.5, bounce, restDelta: 0, restVelocity: 0 });
      spring.setTarget(100);
      let previous = 0;
      for (const t of [0.05, 0.1, 0.2, 0.35]) {
        spring.step(t - previous);
        previous = t;
        expect(spring.value).toBeCloseTo(100 * sampleSpring(t, mass, stiffness, damping), 6);
      }
    }
  });

  it("is frame-rate independent at 60 Hz and 120 Hz", () => {
    const a = new AFXSpringValue({ value: 0, bounce: 0.2 });
    const b = new AFXSpringValue({ value: 0, bounce: 0.2 });
    a.setTarget(1);
    b.setTarget(1);
    run(a, 0.25, 60);
    run(b, 0.25, 120);
    expect(a.value).toBeCloseTo(b.value, 9);
    expect(a.velocity).toBeCloseTo(b.velocity, 7);
  });

  it("preserves velocity across setTarget", () => {
    const spring = new AFXSpringValue({ value: 0 });
    spring.setTarget(100);
    run(spring, 0.1, 60);
    const before = spring.velocity;
    expect(before).toBeGreaterThan(0);
    spring.setTarget(-50);
    expect(spring.velocity).toBe(before);
    spring.step(1 / 240);
    expect(Math.abs(spring.velocity - before)).toBeLessThan(Math.abs(before));
  });

  it("carries an initial velocity from setValue", () => {
    const spring = new AFXSpringValue({ value: 0, restDelta: 0, restVelocity: 0 });
    spring.setValue(20, -400);
    spring.setTarget(0);
    spring.step(1 / 120);
    expect(spring.value).toBeLessThan(20 - 400 / 120 / 2);
  });

  it("snaps exactly to target once at rest and on settle()", () => {
    const spring = new AFXSpringValue({ value: 0 });
    spring.setTarget(10);
    let moving = true;
    for (let i = 0; i < 600 && moving; i++) moving = spring.step(1 / 60);
    expect(moving).toBe(false);
    expect(spring.value).toBe(10);
    expect(spring.velocity).toBe(0);
    spring.setTarget(3);
    spring.step(1 / 60);
    spring.settle();
    expect(spring.value).toBe(3);
    expect(spring.velocity).toBe(0);
    expect(spring.step(1 / 60)).toBe(false);
  });

  it("stays finite for critically and over-damped springs", () => {
    for (const bounce of [0, -0.9, 0.95]) {
      const spring = new AFXSpringValue({ value: 0, bounce, perceptualDuration: 0.07 });
      spring.setValue(0, 10_000);
      spring.setTarget(1e6);
      for (let i = 0; i < 2000; i++) {
        spring.step(1 / 30);
        expect(Number.isFinite(spring.value)).toBe(true);
        expect(Number.isFinite(spring.velocity)).toBe(true);
      }
    }
  });

  it("validates its options", () => {
    expect(() => new AFXSpringValue({ perceptualDuration: 0.5, stiffness: 100 } as never)).toThrow(TypeError);
    expect(() => new AFXSpringValue({ bounce: 0.1, mass: 1, damping: 10 } as never)).toThrow(TypeError);
    expect(() => new AFXSpringValue({ perceptualDuration: 0.05 })).toThrow(RangeError);
    expect(() => new AFXSpringValue({ perceptualDuration: 11 })).toThrow(RangeError);
    expect(() => new AFXSpringValue({ bounce: 1 })).toThrow(RangeError);
    expect(() => new AFXSpringValue({ bounce: -1 })).toThrow(RangeError);
    expect(() => new AFXSpringValue({ value: Number.NaN })).toThrow(RangeError);
    const spring = new AFXSpringValue();
    expect(() => spring.setTarget(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => spring.setParameters({ bounce: 2 })).toThrow(RangeError);
    expect(() => spring.step(-1)).toThrow(RangeError);
  });

  it("uses the documented defaults", () => {
    const spring = new AFXSpringValue();
    expect(spring.perceptualDuration).toBe(0.5);
    expect(spring.bounce).toBe(0);
    expect(spring.restDelta).toBe(0.001);
    expect(spring.restVelocity).toBe(0.01);
    expect(spring.value).toBe(0);
    expect(spring.target).toBe(0);
  });
});
