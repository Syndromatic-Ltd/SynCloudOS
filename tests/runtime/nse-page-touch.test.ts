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
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createElement, createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageCurlLeaf } from "../../src/NSE/Page/PageCurlLeaf";
import type { PageHandle } from "../../src/NSE/Page/pageTypes";

// The page fills a phone screen from its bottom edge, at bookCurl's own
// measured size, so a finger's x maps straight onto progress.
const W = 480;
const H = 640;
const SCREEN_H = 768;
const TOP = SCREEN_H - H;

type Pointer = "touch" | "mouse";

function mountLeaf(side: "right" | "left" = "right") {
  const pageRef = createRef<PageHandle>();
  const { container } = render(createElement(PageCurlLeaf, {
    ref: pageRef, preset: "bookCurl", interactive: { edges: [side] },
    edge: side, corner: side === "right" ? "bottom-right" : "bottom-left",
    direction: side === "right" ? "forward" : "backward",
    reducedMotion: false, front: "Page"
  }));
  const root = container.querySelector<HTMLElement>("[data-nse-page]")!;
  const bounds = { left: 0, top: TOP, right: W, bottom: SCREEN_H, width: W, height: H, x: 0, y: TOP, toJSON: () => ({}) } as DOMRect;
  Object.defineProperties(root, {
    getBoundingClientRect: { configurable: true, value: () => bounds },
    setPointerCapture: { configurable: true, value: vi.fn() },
    releasePointerCapture: { configurable: true, value: vi.fn() }
  });
  const frame = (ms = 17) => act(() => { vi.advanceTimersByTime(ms); });
  const down = (pointerType: Pointer, clientX: number, clientY: number) => {
    const event = new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerId: 3, pointerType, button: 0, clientX, clientY });
    act(() => { root.dispatchEvent(event); });
    return event;
  };
  const move = (pointerType: Pointer, clientX: number, clientY: number) => {
    fireEvent.pointerMove(root, { pointerId: 3, pointerType, buttons: 1, clientX, clientY });
  };
  const up = (pointerType: Pointer, clientX: number, clientY: number) => {
    fireEvent.pointerUp(root, { pointerId: 3, pointerType, button: 0, clientX, clientY });
  };
  const snapshot = () => pageRef.current!.getSnapshot();
  /** A finger's x at `progress` of the way across the spread from the right edge. */
  const at = (progress: number) => W - progress * 2 * W;
  return { root, frame, down, move, up, snapshot, at };
}

/** Drags slowly to `progress`, rests, and lets go; returns where the leaf settles. */
function slowDrag(pointerType: Pointer, progress: number) {
  const leaf = mountLeaf();
  const y = SCREEN_H - 120;
  leaf.down(pointerType, W - 6, y);
  for (let step = 1; step <= 10; step += 1) {
    leaf.move(pointerType, W - 6 + (leaf.at(progress) - (W - 6)) * (step / 10), y);
    leaf.frame(40);
  }
  leaf.frame(150);
  expect(leaf.snapshot().progress).toBeCloseTo(progress, 1);
  leaf.up(pointerType, leaf.at(progress), y);
  act(() => { vi.runAllTimers(); });
  return leaf.snapshot().progress;
}

describe("NSEPage touch turns", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(window, "innerHeight", { configurable: true, value: SCREEN_H });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("leaves a touch near the bottom of the screen to the system", () => {
    const touch = mountLeaf();
    const touched = touch.down("touch", W - 4, SCREEN_H - 30);
    expect(touched.defaultPrevented).toBe(false);
    expect(touch.snapshot().phase).toBe("idle");
    cleanup();
    const mouse = mountLeaf();
    mouse.down("mouse", W - 4, SCREEN_H - 30);
    expect(mouse.snapshot().phase).toBe("dragging");
  });

  it("leaves a touch at the leading screen edge to the system", () => {
    const leaf = mountLeaf("left");
    const touched = leaf.down("touch", 10, SCREEN_H - 200);
    expect(touched.defaultPrevented).toBe(false);
    expect(leaf.snapshot().phase).toBe("idle");
  });

  it("commits a touch turn past a lower threshold than a mouse's", () => {
    expect(slowDrag("touch", 0.32)).toBe(1);
    cleanup();
    expect(slowDrag("mouse", 0.32)).toBe(0);
  });

  it("commits a flick and cancels a reverse flick", () => {
    const flick = mountLeaf();
    const y = SCREEN_H - 120;
    flick.down("touch", W - 6, y);
    for (const progress of [0.02, 0.06, 0.12]) {
      flick.move("touch", flick.at(progress), y);
      flick.frame(20);
    }
    flick.up("touch", flick.at(0.12), y);
    act(() => { vi.runAllTimers(); });
    expect(flick.snapshot().progress).toBe(1);
    cleanup();

    const back = mountLeaf();
    back.down("touch", W - 6, y);
    for (let step = 1; step <= 10; step += 1) {
      back.move("touch", back.at(0.6 * step / 10), y);
      back.frame(40);
    }
    back.frame(150);
    for (const progress of [0.56, 0.5, 0.42]) {
      back.move("touch", back.at(progress), y);
      back.frame(20);
    }
    back.up("touch", back.at(0.42), y);
    act(() => { vi.runAllTimers(); });
    expect(back.snapshot().progress).toBe(0);
  });

  it("lets a vertical touch scroll instead of turning the page", () => {
    const leaf = mountLeaf();
    const y = SCREEN_H - 200;
    leaf.down("touch", W - 6, y);
    leaf.move("touch", W - 8, y - 12);
    leaf.frame();
    expect(leaf.snapshot().phase).toBe("idle");
    leaf.move("touch", W - 60, y - 14);
    leaf.frame();
    expect(leaf.snapshot().progress).toBe(0);
    expect(leaf.snapshot().phase).toBe("idle");
  });
});
