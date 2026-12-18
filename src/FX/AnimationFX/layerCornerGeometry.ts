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

import type { AFXLayerCorner } from "./AFXLayerStyle";

/** How far a continuous corner reaches along each edge, per unit of corner radius. */
export const CONTINUOUS_CORNER_EXTENT = 1.52866483;
const QUARTER_ARC_KAPPA = 0.55228475;

/** A corner point as (along the incoming edge back from the vertex, inward from that edge), in pixels. */
type CornerPoint = readonly [number, number];
/** A corner as cubic segments; each segment is [start, control 1, control 2, end]. */
type CornerCurves = ReadonlyArray<readonly [CornerPoint, CornerPoint, CornerPoint, CornerPoint]>;

/** Unit continuous corner: three cubics joined by two short straight runs, symmetric about the diagonal. */
const unitContinuous: CornerCurves = [
  [[1.52866483, 0], [1.08849323, 0], [0.86840689, 0], [0.66993427, 0.065496]],
  [[0.63149399, 0.074911], [0.37282392, 0.16905899], [0.16905899, 0.37282392], [0.074911, 0.63149399]],
  [[0.065496, 0.66993427], [0, 0.86840689], [0, 1.08849323], [0, 1.52866483]],
];

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpPoint = (a: CornerPoint, b: CornerPoint, t: number): CornerPoint => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];

/** The circular quarter-arc of radius `s` split at thirds, so it lines up segment for segment with the continuous corner. */
function splitQuarterArc(s: number): CornerCurves {
  const curve: readonly [CornerPoint, CornerPoint, CornerPoint, CornerPoint] = [[s, 0], [s * (1 - QUARTER_ARC_KAPPA), 0], [0, s * (1 - QUARTER_ARC_KAPPA)], [0, s]];
  const split = (c: typeof curve, t: number) => {
    const ab = lerpPoint(c[0], c[1], t), bc = lerpPoint(c[1], c[2], t), cd = lerpPoint(c[2], c[3], t);
    const abc = lerpPoint(ab, bc, t), bcd = lerpPoint(bc, cd, t), mid = lerpPoint(abc, bcd, t);
    return [[c[0], ab, abc, mid], [mid, bcd, cd, c[3]]] as const;
  };
  const [first, rest] = split(curve, 1 / 3);
  const [second, third] = split(rest, 1 / 2);
  return [first, second, third];
}

/** Where the corner blends from continuous to circular: 0 below `shortHalf / 1.52866483`, 1 at `shortHalf`. */
function capsuleBlend(radius: number, shortHalf: number): number {
  const limit = shortHalf / CONTINUOUS_CORNER_EXTENT;
  if (radius <= limit) return 0;
  if (radius >= shortHalf) return 1;
  return (radius - limit) / (shortHalf - limit);
}

/** Distance from the vertex at which a continuous corner of `radius` meets its edges, given half the short side. */
export function continuousCornerExtent(radius: number, shortHalf: number): number {
  const r = Math.max(0, radius), s = Math.max(0, shortHalf);
  if (r === 0 || s === 0) return 0;
  const limited = Math.min(r, s / CONTINUOUS_CORNER_EXTENT);
  return lerp(CONTINUOUS_CORNER_EXTENT * limited, s, capsuleBlend(r, s));
}

/**
 * Cubic segments of one continuous corner in corner-local coordinates. The corner keeps its continuous
 * shape up to `shortHalf / 1.52866483`, then blends into an exact circular quarter-arc at `shortHalf`.
 */
export function continuousCornerCurves(radius: number, shortHalf: number): CornerCurves {
  const r = Math.max(0, radius), s = Math.max(0, shortHalf);
  if (r === 0 || s === 0) return [];
  const blend = capsuleBlend(r, s);
  if (blend === 1) return [[[s, 0], [s * (1 - QUARTER_ARC_KAPPA), 0], [0, s * (1 - QUARTER_ARC_KAPPA)], [0, s]]];
  const scale = Math.min(r, s / CONTINUOUS_CORNER_EXTENT);
  const continuous = unitContinuous.map(segment => segment.map(([a, b]) => [a * scale, b * scale] as CornerPoint));
  if (blend === 0) return continuous as unknown as CornerCurves;
  const circular = splitQuarterArc(s);
  return continuous.map((segment, index) => segment.map((point, j) => lerpPoint(point, circular[index]![j]!, blend))) as unknown as CornerCurves;
}

/** Maps a corner-local point to page coordinates for a corner of a `width × height` rectangle at (x, y). */
function placeCorner(corner: AFXLayerCorner, x: number, y: number, width: number, height: number, [a, b]: CornerPoint): CornerPoint {
  if (corner === "top-right") return [x + width - a, y + b];
  if (corner === "bottom-right") return [x + width - b, y + height - a];
  if (corner === "bottom-left") return [x + a, y + height - b];
  return [x + b, y + a];
}

/** A continuous-corner rectangle: cubic corners reaching 1.52866483·r along each edge, becoming a capsule at half the short side. */
export function continuousLayerPath(x: number, y: number, width: number, height: number, radius: number, corners: readonly AFXLayerCorner[]): string {
  const shortHalf = Math.max(0, Math.min(width, height) / 2);
  const curves = continuousCornerCurves(radius, shortHalf);
  const format = (value: number) => Number(value.toFixed(5));
  const out: string[] = [];
  let open = false;
  const move = ([px, py]: CornerPoint) => {
    out.push(`${open ? "L" : "M"} ${format(px)} ${format(py)}`);
    open = true;
  };
  const corner = (name: AFXLayerCorner) => {
    if (curves.length === 0 || !corners.includes(name)) {
      move(placeCorner(name, x, y, width, height, [0, 0]));
      return;
    }
    for (const [start, c1, c2, end] of curves) {
      move(placeCorner(name, x, y, width, height, start));
      const [p1, p2, p3] = [c1, c2, end].map(point => placeCorner(name, x, y, width, height, point));
      out.push(`C ${format(p1![0])} ${format(p1![1])} ${format(p2![0])} ${format(p2![1])} ${format(p3![0])} ${format(p3![1])}`);
    }
  };
  // Start on the top edge where the top-left corner ends, then walk clockwise.
  const topLeftEnd: CornerPoint = curves.length && corners.includes("top-left") ? curves[curves.length - 1]![3] : [0, 0];
  move(placeCorner("top-left", x, y, width, height, topLeftEnd));
  corner("top-right");
  corner("bottom-right");
  corner("bottom-left");
  corner("top-left");
  // Drop the closing move back onto the starting point; Z closes the outline.
  if (out.length > 1 && !out[out.length - 1]!.startsWith("C")) out.pop();
  return out.join(" ") + " Z";
}
