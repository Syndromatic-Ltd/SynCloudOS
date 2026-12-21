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
import { getPageCurlProfile, getPageNotepadMargin, projectPageCurlPoint, resolvePageGeometry } from "../../src/NSE/Page/pageGeometry";
import { getPagePreset } from "../../src/NSE/Page/pagePresets";
import type { PageCurlCylinder } from "../../src/NSE/Page/pageTypes";
import { bookLeafLight } from "../../src/NSE/Page/usePageCurlSurface";

function curlGeometry(preset: "settingsPeel" | "bookCurl", progress: number, pointer?: { x: number; y: number }) {
  const resolved = getPagePreset(preset);
  return resolvePageGeometry({
    progress,
    mode: "curl",
    edge: resolved.edge,
    corner: "bottom-right",
    direction: resolved.direction,
    motion: resolved.motion,
    material: resolved.material,
    size: { width: 400, height: 600 },
    pointer,
  });
}

describe("NSEPage notepad curl", () => {
  /** How far left of its page the turning sheet is ever seen, where it is not already above the drawn space. */
  function reach(size: { width: number; height: number }, top: number) {
    const { motion: book, material } = getPagePreset("bookCurl"), motion = { ...book, curlPath: "notepad" as const };
    const focal = Math.max(motion.perspective ?? 1600, Math.max(size.width, size.height) * 2.6);
    let furthest = 0;
    for (let step = 1; step <= 100; step++) {
      const { curlCylinder } = resolvePageGeometry({ progress: step / 100, mode: "curl", edge: "right", corner: "bottom-right", direction: "forward", phase: "turning", motion, material, size });
      if (!curlCylinder) continue;
      for (let u = 0; u <= 20; u++) for (let v = 0; v <= 20; v++) {
        const point = projectPageCurlPoint({ x: size.width * u / 20, y: size.height * v / 20 }, curlCylinder);
        const near = focal / Math.max(1, focal - point.z);
        const x = size.width / 2 + (point.x - size.width / 2) * near, y = size.height / 2 + (point.y - size.height / 2) * near;
        if (y > -top) furthest = Math.max(furthest, -x);
      }
    }
    return furthest;
  }

  it.each([[835, 774, 1280], [1475, 950, 1920], [555, 614, 1000]])("draws the whole of a %i×%i sheet that a %ipx window shows beside its page", (width, height, viewport) => {
    const margin = getPageNotepadMargin({ width, height }, viewport);
    expect(margin.left).toBeGreaterThanOrEqual(Math.min(viewport - width, Math.floor(reach({ width, height }, margin.top))));
  });

  it("draws no further on a phone, whose page fills the window", () => {
    expect(getPageNotepadMargin({ width: 390, height: 790 }, 390)).toEqual({ left: 156, top: 221, right: 24, bottom: 24 });
  });
});

describe("NSEPage curl cylinder", () => {
  const roll = (radius: number, sweep = Math.PI): PageCurlCylinder => ({
    bendX: 300, bendY: 0, normalX: 1, normalY: 0, radius, sweep,
  });

  it("leaves paper behind the bend line flat", () => {
    const cylinder = roll(30);
    expect(projectPageCurlPoint({ x: 120, y: 80 }, cylinder)).toEqual({ x: 120, y: 80, z: 0, angle: 0 });
  });

  it("rolls paper over a tight crest, opens out, then runs straight on", () => {
    const crest = getPageCurlProfile(30 * Math.PI * 0.5, 30, Math.PI);
    expect(crest.x).toBeCloseTo(30);
    expect(crest.z).toBeCloseTo(30);
    // Continuous where the crest hands over to the open turn and the straight run.
    for (const sweep of [Math.PI, Math.PI * 0.75]) {
      for (const at of [30 * Math.PI * 0.55, 30 * Math.PI * 0.55 + 90 * (sweep - Math.PI * 0.55)]) {
        const before = getPageCurlProfile(at - 0.01, 30, sweep);
        const after = getPageCurlProfile(at + 0.01, 30, sweep);
        expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeLessThan(0.03);
      }
    }
    const flat = projectPageCurlPoint({ x: 300 + 2000, y: 50 }, roll(30));
    expect(flat.angle).toBe(Math.PI);
    const standing = getPageCurlProfile(400, 30, Math.PI * 0.7);
    expect(standing.angle).toBeCloseTo(Math.PI * 0.7);
    expect(standing.z).toBeGreaterThan(200);
  });

  // Every pose a finger can pull a book leaf into, from each corner it turns by.
  const bookPoses = () => {
    const resolved = getPagePreset("bookCurl");
    const size = { width: 400, height: 600 };
    const poses: Array<{ label: string; progress: number; cylinder: PageCurlCylinder }> = [];
    const cases = [
      { corner: "bottom-right", edge: "right", direction: "forward" },
      { corner: "top-right", edge: "right", direction: "forward" },
      { corner: "bottom-left", edge: "left", direction: "backward" },
      { corner: "top-left", edge: "left", direction: "backward" },
    ] as const;
    for (const { corner, edge, direction } of cases) {
      for (let x = -400; x <= 800; x += 50) {
        for (let y = -100; y <= 700; y += 50) {
          const progress = Math.min(1, Math.max(0, (edge === "right" ? 400 - x : x) / 800));
          const geometry = resolvePageGeometry({
            progress, mode: "curl", edge, corner, direction,
            motion: resolved.motion, material: resolved.material, size, pointer: { x, y },
          });
          if (geometry.curlCylinder) poses.push({ label: `${corner} finger ${x},${y}`, progress, cylinder: geometry.curlCylinder });
        }
      }
      for (let progress = 0.05; progress < 1; progress += 0.05) {
        const geometry = resolvePageGeometry({
          progress, mode: "curl", edge, corner, direction, motion: resolved.motion, material: resolved.material, size,
        });
        if (geometry.curlCylinder) poses.push({ label: `${corner} turn ${progress.toFixed(2)}`, progress, cylinder: geometry.curlCylinder });
      }
    }
    return poses;
  };

  it("bends the paper without ever stretching it, in every pose", () => {
    let worst = { stretch: 1, where: "" };
    for (const { label, cylinder } of bookPoses()) {
      for (let x = 0; x <= 400; x += 25) {
        for (let y = 0; y <= 600; y += 25) {
          const here = projectPageCurlPoint({ x, y }, cylinder);
          for (const [dx, dy] of [[2, 0], [0, 2]]) {
            const next = projectPageCurlPoint({ x: x + dx, y: y + dy }, cylinder);
            const stretch = Math.hypot(next.x - here.x, next.y - here.y, next.z - here.z) / 2;
            // A bend closed into the gutter as a leaf lands is tighter than
            // these 2px samples: across it they read short, never long.
            if (cylinder.radius < 3 && stretch < 1) continue;
            if (Math.abs(stretch - 1) > Math.abs(worst.stretch - 1)) worst = { stretch, where: `${label} at ${x},${y}` };
          }
        }
      }
    }
    expect(Math.abs(worst.stretch - 1), worst.where).toBeLessThan(0.03);
  }, 60_000);

  it("never folds a lifted book leaf flat, however far the finger pulls", () => {
    for (const { label, progress, cylinder } of bookPoses()) {
      if (progress >= 0.1 && progress <= 0.9) expect(cylinder.radius, label).toBeGreaterThanOrEqual(14);
    }
  });

  it("lands the curled corner where the flat fold puts it, so the curl follows the drag", () => {
    for (const progress of [0.08, 0.3, 0.55]) {
      const geometry = curlGeometry("settingsPeel", progress);
      const cylinder = geometry.curlCylinder!;
      expect(cylinder.radius).toBeGreaterThan(0);
      const corner = projectPageCurlPoint({ x: 400, y: 600 }, cylinder);
      expect(corner.x).toBeCloseTo(geometry.curledCorner.x, 0);
      expect(corner.y).toBeCloseTo(geometry.curledCorner.y, 0);
      expect(corner.angle).toBeGreaterThan(Math.PI / 2);
    }
  });

  it("stands a book leaf up off the page mid-turn, still under the finger", () => {
    const pointer = { x: 120, y: 520 };
    const geometry = curlGeometry("bookCurl", 0.4, pointer);
    const cylinder = geometry.curlCylinder!;
    expect(cylinder.sweep).toBeLessThan(Math.PI);
    const corner = projectPageCurlPoint({ x: 400, y: 600 }, cylinder);
    expect(corner.x).toBeCloseTo(geometry.curledCorner.x, 0);
    expect(corner.y).toBeCloseTo(geometry.curledCorner.y, 0);
    expect(corner.z).toBeGreaterThan(20);
  });

  it("keeps a book leaf's spine attached and lays it flat once turned", () => {
    const halfway = curlGeometry("bookCurl", 0.5).curlCylinder!;
    expect(projectPageCurlPoint({ x: 0, y: 300 }, halfway).z).toBe(0);
    const turned = curlGeometry("bookCurl", 1).curlCylinder!;
    expect(turned.radius).toBeCloseTo(0);
  });

  it("never lifts a book leaf at its spine, wherever the finger goes", () => {
    const resolved = getPagePreset("bookCurl");
    const size = { width: 400, height: 600 };
    const cases = [
      { corner: "bottom-right", edge: "right", direction: "forward", spineX: 0 },
      { corner: "top-right", edge: "right", direction: "forward", spineX: 0 },
      { corner: "bottom-left", edge: "left", direction: "backward", spineX: 400 },
    ] as const;
    for (const { corner, edge, direction, spineX } of cases) {
      for (let x = -400; x <= 800; x += 50) {
        for (let y = -100; y <= 700; y += 50) {
          const geometry = resolvePageGeometry({
            progress: 0.5, mode: "curl", edge, corner, direction,
            motion: resolved.motion, material: resolved.material, size, pointer: { x, y },
          });
          const cylinder = geometry.curlCylinder;
          if (!cylinder) continue;
          for (let spineY = 0; spineY <= 600; spineY += 50) {
            expect(projectPageCurlPoint({ x: spineX, y: spineY }, cylinder).z, `${corner} finger ${x},${y} spine ${spineY}`).toBe(0);
          }
        }
      }
    }
  });

  it("has no cylinder at rest outside curl mode", () => {
    const resolved = getPagePreset("paperTurn");
    const geometry = resolvePageGeometry({
      progress: 0.5, mode: "turn", edge: resolved.edge, direction: resolved.direction,
      motion: resolved.motion, material: resolved.material, size: { width: 400, height: 600 },
    });
    expect(geometry.curlCylinder).toBeNull();
  });
});

describe("NSEPage book leaf light", () => {
  it("deepens a leaf's shadow and bend all the way down, once its print has gone", () => {
    const depths = [0.2, 0.35, 0.5, 0.65, 0.75, 0.9].map((progress) => bookLeafLight(progress).closeness);
    expect(depths).toEqual([...depths].sort((a, b) => a - b));
    expect(depths[0]).toBe(0);
    expect(depths.at(-1)).toBe(1);
    expect(bookLeafLight(0.9)).toEqual({ settle: 0, closeness: 1, printThrough: 0 });
  });

  it("starts and lands as the flat page it stands in for", () => {
    expect(bookLeafLight(0)).toEqual({ settle: 0, closeness: 0, printThrough: 1 });
    expect(bookLeafLight(1)).toEqual({ settle: 1, closeness: 0, printThrough: 0 });
  });
});
