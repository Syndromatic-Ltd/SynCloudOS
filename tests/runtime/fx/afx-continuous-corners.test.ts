/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. AGPL-3.0-or-later. */
import { describe, expect, it } from "vitest";
import { continuousCornerExtent, continuousLayerPath } from "../../../src/FX/AnimationFX/layerCornerGeometry";
import { generateSmoothSurfacePath } from "../../../src/NSE/SmoothSurface/smoothSurfacePath";

const all = ["top-left", "top-right", "bottom-right", "bottom-left"] as const;
const continuousRatio = 1.52866483, kappa = 0.55228475;

function commands(path: string): Array<{ readonly op: string; readonly values: number[] }> {
  return [...path.matchAll(/([MLCZ])([^MLCZ]*)/gu)].map(match => ({
    op: match[1]!,
    values: match[2]!.trim().split(/\s+/u).filter(Boolean).map(Number),
  }));
}

function points(path: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const { values } of commands(path)) for (let i = 0; i < values.length; i += 2) out.push([values[i]!, values[i + 1]!]);
  return out;
}

describe("continuousLayerPath", () => {
  it("starts each continuous corner 1.52866483·r from the vertex", () => {
    const path = continuousLayerPath(0, 0, 300, 200, 20, all);
    const parsed = commands(path);
    expect(parsed[0]).toEqual({ op: "M", values: [Number((continuousRatio * 20).toFixed(5)), 0] });
    expect(parsed[1]).toEqual({ op: "L", values: [Number((300 - continuousRatio * 20).toFixed(5)), 0] });
    expect(parsed[2]!.op).toBe("C");
    expect(parsed[2]!.values.slice(0, 2)).toEqual([Number((300 - 1.08849323 * 20).toFixed(5)), 0]);
    expect(points(path)).toContainEqual([300, Number((continuousRatio * 20).toFixed(5))]);
    expect(path.endsWith("Z")).toBe(true);
  });

  it("rounds every coordinate to five decimal places", () => {
    for (const value of points(continuousLayerPath(0.123456789, 0, 97.3, 51.7, 13.3333333, all)).flat())
      expect(Math.abs(value * 1e5 - Math.round(value * 1e5))).toBeLessThan(1e-6);
  });

  it("keeps the transition between continuous and circular inside the short side", () => {
    const shortHalf = 50;
    let previous = 0;
    for (const radius of [10, shortHalf / continuousRatio, 40, 45, 49.9, 50]) {
      const extent = continuousCornerExtent(radius, shortHalf);
      expect(extent).toBeLessThanOrEqual(shortHalf + 1e-9);
      expect(extent).toBeGreaterThanOrEqual(previous);
      previous = extent;
      for (const [x, y] of points(continuousLayerPath(0, 0, 160, 100, radius, all))) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(160);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(100);
      }
    }
    expect(continuousCornerExtent(10, shortHalf)).toBeCloseTo(continuousRatio * 10, 9);
    expect(continuousCornerExtent(shortHalf / continuousRatio, shortHalf)).toBeCloseTo(shortHalf, 9);
    // Moving through the transition is continuous: a tiny radius change moves the path a tiny amount.
    const a = points(continuousLayerPath(0, 0, 160, 100, 42, all));
    const b = points(continuousLayerPath(0, 0, 160, 100, 42.001, all));
    expect(a.length).toBe(b.length);
    for (let i = 0; i < a.length; i++) expect(Math.hypot(a[i]![0] - b[i]![0], a[i]![1] - b[i]![1])).toBeLessThan(0.01);
  });

  it("is an exact capsule of circular quarter-arcs once r reaches half the short side", () => {
    for (const radius of [50, 80, 1000]) {
      const path = continuousLayerPath(0, 0, 200, 100, radius, all);
      const parsed = commands(path);
      expect(parsed[0]).toEqual({ op: "M", values: [50, 0] });
      expect(parsed[1]).toEqual({ op: "L", values: [150, 0] });
      expect(parsed[2]).toEqual({ op: "C", values: [Number((150 + kappa * 50).toFixed(5)), 0, 200, Number((50 - kappa * 50).toFixed(5)), 200, 50] });
      expect(parsed.filter(command => command.op === "C")).toHaveLength(4);
    }
  });

  it("draws square vertices when r is zero or a corner is not masked", () => {
    expect(continuousLayerPath(0, 0, 100, 60, 0, all)).toBe("M 0 0 L 100 0 L 100 60 L 0 60 Z");
    const path = continuousLayerPath(0, 0, 100, 60, 10, ["top-left"]);
    expect(points(path)).toContainEqual([100, 0]);
    expect(points(path)).toContainEqual([100, 60]);
    expect(points(path)).toContainEqual([0, 60]);
  });

  it("offsets by x and y", () => {
    const base = points(continuousLayerPath(0, 0, 120, 80, 12, all));
    const moved = points(continuousLayerPath(7, -3, 120, 80, 12, all));
    for (let i = 0; i < base.length; i++) {
      expect(moved[i]![0]).toBeCloseTo(base[i]![0] + 7, 5);
      expect(moved[i]![1]).toBeCloseTo(base[i]![1] - 3, 5);
    }
  });
});

describe("smooth surface continuous curve", () => {
  it("matches the layer geometry corner for corner", () => {
    for (const radius of [12, 40, 60]) {
      const surface = points(generateSmoothSurfacePath(200, 120, { radius, curve: "continuous" }));
      const layer = points(continuousLayerPath(0, 0, 200, 120, radius, all));
      const near = (p: [number, number]) => layer.some(q => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-3);
      for (const point of surface) expect(near(point)).toBe(true);
      expect(surface.length).toBeGreaterThan(3);
    }
  });

  it("starts the top edge at the continuous extent", () => {
    const path = generateSmoothSurfacePath(200, 120, { radius: 10, curve: "continuous" });
    expect(path.startsWith(`M ${Number((continuousRatio * 10).toFixed(4))} 0`)).toBe(true);
  });
});
