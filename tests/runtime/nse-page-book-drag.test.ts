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

// @vitest-environment jsdom
import { act, fireEvent, render } from "@testing-library/react";
import { createElement, createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageCurlLeaf } from "../../src/NSE/Page/PageCurlLeaf";
import { getPageBookDragProgress, projectPageCurlPoint, resolvePageGeometry } from "../../src/NSE/Page/pageGeometry";
import { getPagePreset } from "../../src/NSE/Page/pagePresets";
import type { PageCorner, PageHandle, PagePoint } from "../../src/NSE/Page/pageTypes";

const SIZE = { width: 400, height: 600 };
const W = SIZE.width;
const H = SIZE.height;

const CORNERS = [
  { corner: "bottom-right", edge: "right", direction: "forward" },
  { corner: "top-right", edge: "right", direction: "forward" },
  { corner: "bottom-left", edge: "left", direction: "backward" },
  { corner: "top-left", edge: "left", direction: "backward" },
] as const;

function bookDrag(corner: PageCorner, pointer: PagePoint) {
  const preset = getPagePreset("bookCurl");
  const left = corner.endsWith("left");
  const geometry = resolvePageGeometry({
    progress: getPageBookDragProgress(pointer, corner, SIZE),
    mode: "curl",
    edge: left ? "left" : "right",
    corner,
    direction: left ? "backward" : "forward",
    motion: preset.motion,
    material: preset.material,
    size: SIZE,
    pointer,
    phase: "dragging",
  });
  const resting = { x: left ? 0 : W, y: corner.startsWith("top") ? 0 : H };
  const cylinder = geometry.curlCylinder;
  return { geometry, drawn: cylinder ? projectPageCurlPoint(resting, cylinder) : { ...resting, z: 0, angle: 0 } };
}

/** A finger `share` of the way across the spread from the turning corner's edge. */
function across(corner: PageCorner, share: number) {
  return corner.endsWith("left") ? share * 2 * W : W - share * 2 * W;
}

describe("NSEPage book drag", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("puts the book corner under the finger anywhere on the spread", () => {
    for (const { corner } of CORNERS) {
      const top = corner.startsWith("top");
      for (let step = 0; step <= 19; step += 1) {
        const x = corner.endsWith("left") ? -0.95 * W + step * 0.1 * W + W : 0.95 * W - step * 0.1 * W;
        // Along the corner's own edge, the path a turning finger takes. A
        // corner lifted high off that edge folds short and fat by design.
        for (const share of [0.9, 0.97, 1]) {
          const y = (top ? 1 - share : share) * H;
          const { geometry, drawn } = bookDrag(corner, { x, y });
          const label = `${corner} finger ${x.toFixed(0)},${y.toFixed(0)}`;
          // The drawn 3D corner lands where the fold puts it, under the finger.
          expect(Math.abs(drawn.x - geometry.curledCorner.x), label).toBeLessThan(0.5);
          expect(Math.abs(drawn.y - geometry.curledCorner.y), label).toBeLessThan(0.5);
          expect(Math.abs(drawn.x - x), label).toBeLessThan(0.5);
        }
      }
    }
  });

  it("reaches progress 1 exactly at the opposite outer paper edge", () => {
    for (const { corner } of CORNERS) {
      const y = corner.startsWith("top") ? 0 : H;
      expect(getPageBookDragProgress({ x: across(corner, 1), y }, corner, SIZE), corner).toBe(1);
      expect(getPageBookDragProgress({ x: across(corner, 0), y }, corner, SIZE), corner).toBe(0);
      expect(getPageBookDragProgress({ x: across(corner, 1.5), y }, corner, SIZE), corner).toBe(1);
      // A finger a hair short of the far edge holds the corner there, so the
      // leaf lands without a jump.
      for (const shortBy of [40, 12, 4, 1]) {
        const x = corner.endsWith("left") ? 2 * W - shortBy : -W + shortBy;
        const { drawn } = bookDrag(corner, { x, y });
        // The fold keeps a pixel clear of the spine, so the last 2px are the
        // landing's.
        expect(Math.abs(drawn.x - x), `${corner} ${shortBy}px short`).toBeLessThan(shortBy > 2 ? 0.5 : 2);
      }
    }
  });

  it("continues a released drag from the geometry under the finger", () => {
    vi.useFakeTimers();
    const pageRef = createRef<PageHandle>();
    const { container, unmount } = render(createElement(PageCurlLeaf, {
      ref: pageRef, preset: "bookCurl", interactive: { edges: ["right"] },
      reducedMotion: false, front: "Page"
    }));
    const root = container.querySelector<HTMLElement>("[data-nse-page]")!;
    const bounds = { left: 0, top: 0, right: W, bottom: H, width: W, height: H, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    Object.defineProperties(root, {
      getBoundingClientRect: { configurable: true, value: () => bounds },
      setPointerCapture: { configurable: true, value: vi.fn() },
      releasePointerCapture: { configurable: true, value: vi.fn() }
    });
    const frame = () => act(() => { vi.advanceTimersByTime(17); });
    fireEvent.pointerDown(root, { pointerId: 7, button: 0, clientX: W - 4, clientY: H - 10 });
    // Most of the way across the spread.
    for (const x of [W - 20, W * 0.5, 0, -W * 0.4]) {
      fireEvent.pointerMove(root, { pointerId: 7, buttons: 1, clientX: x, clientY: H - 40 });
      frame();
    }
    // The finger comes to rest before it lets go.
    act(() => { vi.advanceTimersByTime(120); });
    const dragged = pageRef.current!.getSnapshot().progress;
    expect(dragged).toBeGreaterThan(0.6);
    expect(dragged).toBeLessThan(0.8);
    fireEvent.pointerUp(root, { pointerId: 7, button: 0, clientX: -W * 0.4, clientY: H - 40 });
    frame();
    expect(Math.abs(pageRef.current!.getSnapshot().progress - dragged)).toBeLessThan(0.01);
    act(() => { vi.runAllTimers(); });
    expect(pageRef.current!.getSnapshot()).toMatchObject({ progress: 1, phase: "idle" });
    unmount();
  });

  it("never lifts the spine and never flattens at extreme drags", () => {
    for (const { corner } of CORNERS) {
      const spineX = corner.endsWith("left") ? W : 0;
      for (const x of [-2 * W, -W, -W / 2, 0, W / 2, W, 1.5 * W, 3 * W]) {
        for (const y of [-H, -H / 4, H / 2, 1.25 * H, 2 * H]) {
          const { geometry } = bookDrag(corner, { x, y });
          const cylinder = geometry.curlCylinder;
          if (!cylinder) continue;
          const label = `${corner} finger ${x},${y}`;
          for (let spineY = 0; spineY <= H; spineY += 50) {
            expect(projectPageCurlPoint({ x: spineX, y: spineY }, cylinder).z, label).toBe(0);
          }
          const progress = getPageBookDragProgress({ x, y }, corner, SIZE);
          if (progress >= 0.1 && progress <= 0.9) expect(cylinder.radius, label).toBeGreaterThanOrEqual(14);
        }
      }
    }
  });
});
