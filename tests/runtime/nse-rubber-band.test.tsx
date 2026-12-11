/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. AGPL-3.0-or-later. */
// @vitest-environment jsdom
import { useRef, type ReactNode } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RubberBandProvider, rubberBandDistance, rubberBandOffset, useNSERubberBandScroll } from "../../src/NSE/Scroll";
import { NSEScrollView } from "../../src/NSE/Scroll/NSEScrollView";
import { AnimationEnvironmentProvider } from "../../src/NSE/Animation/NSEAnimationEnvironment";

describe("hyperbolic rubber band", () => {
  it("follows d·(1 − 1/(|x|·c/d + 1)) with sign symmetry", () => {
    expect(rubberBandOffset(0, 400)).toBe(0);
    expect(rubberBandOffset(100, 400)).toBeCloseTo(400 * (1 - 1 / (100 * 0.55 / 400 + 1)), 10);
    expect(rubberBandOffset(-100, 400)).toBeCloseTo(-rubberBandOffset(100, 400), 10);
    expect(rubberBandOffset(250, 300, 0.8)).toBeCloseTo(300 * (1 - 1 / (250 * 0.8 / 300 + 1)), 10);
    expect(rubberBandOffset(1e9, 400)).toBeLessThan(400);
    expect(rubberBandOffset(50, 0)).toBe(0);
  });

  it("inverts exactly with rubberBandDistance", () => {
    for (const distance of [-900, -120, -3, 0, 0.5, 42, 300, 2000]) {
      for (const [dimension, coeff] of [[400, 0.55], [180, 0.3], [900, 1]] as const) {
        const offset = rubberBandOffset(distance, dimension, coeff);
        expect(rubberBandDistance(offset, dimension, coeff)).toBeCloseTo(distance, 6);
      }
    }
    expect(rubberBandDistance(0, 400)).toBe(0);
    expect(Number.isFinite(rubberBandDistance(400, 400))).toBe(true);
  });
});

let now = 0;
let frames: FrameRequestCallback[] = [];
function flushFrame(ms = 1000 / 60) {
  now += ms;
  const pending = frames;
  frames = [];
  act(() => { for (const callback of pending) callback(now); });
}
function touch(type: string, target: Element, y?: number) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "touches", { value: y === undefined ? [] : [{ clientX: 0, clientY: y }] });
  act(() => { target.dispatchEvent(event); });
}

beforeEach(() => {
  now = 0;
  frames = [];
  vi.spyOn(performance, "now").mockImplementation(() => now);
  if (window.performance !== performance) vi.spyOn(window.performance, "now").mockImplementation(() => now);
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => { frames.push(callback); return frames.length; });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => { frames = []; });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Drags 120 px down from the top, either still moving at release or after resting. */
function drag(target: Element, moving: boolean) {
  touch("touchstart", target, 0);
  for (let step = 1; step <= 6; step++) {
    now += 8;
    touch("touchmove", target, step * 20);
  }
  if (!moving) now += 60;
  touch("touchend", target);
}

function ManagedHarness({ onOffset }: { readonly onOffset: (y: number) => void }) {
  const host = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null);
  useNSERubberBandScroll(host, content, { alwaysBounce: true, onOffsetChange: offset => onOffset(offset.y) });
  return <div ref={host} data-testid="host"><div ref={content}>Content</div></div>;
}

function sizeManaged(host: HTMLElement) {
  Object.defineProperties(host, { clientHeight: { value: 400 }, scrollHeight: { value: 400 }, clientWidth: { value: 300 }, scrollWidth: { value: 300 } });
}

function releaseTrace(mount: (onOffset: (y: number) => void) => { readonly target: Element }, moving: boolean): number[] {
  const offsets: number[] = [];
  const { target } = mount(y => offsets.push(y));
  drag(target, moving);
  const released = offsets.length;
  for (let i = 0; i < 240 && frames.length > 0; i++) flushFrame();
  return offsets.slice(released - 1);
}

describe("velocity-carrying spring release", () => {
  const mountManaged = (wrap?: (node: ReactNode) => ReactNode) => (onOffset: (y: number) => void) => {
    const node = <ManagedHarness onOffset={onOffset} />;
    const view = render(<>{wrap ? wrap(node) : node}</>);
    const host = view.getByTestId("host");
    sizeManaged(host);
    return { target: host.firstElementChild! };
  };

  it("useNSERubberBandScroll carries release velocity into the spring and rests at zero", () => {
    const moving = releaseTrace(mountManaged(), true);
    cleanup();
    const rested = releaseTrace(mountManaged(), false);
    expect(moving[0]).toBeCloseTo(rested[0]!, 6);
    expect(moving[1]! - rested[1]!).toBeGreaterThan(1);
    expect(moving.at(-1)).toBe(0);
    expect(rested.at(-1)).toBe(0);
    expect(frames).toHaveLength(0);
  });

  it("NSEScrollView springs back through the same release", () => {
    const trace = (moving: boolean) => {
      const view = render(<NSEScrollView alwaysBounce>Content</NSEScrollView>);
      const scroller = view.container.querySelector('[data-nse-rubberband="managed"]') as HTMLElement;
      sizeManaged(scroller);
      const target = scroller.querySelector("*")!;
      const content = scroller.firstElementChild as HTMLElement;
      drag(target, moving);
      const values = [content.style.transform];
      flushFrame();
      values.push(content.style.transform);
      for (let i = 0; i < 240 && frames.length > 0; i++) flushFrame();
      values.push(content.style.transform);
      view.unmount();
      return values.map(value => Number(/translateY\((-?[\d.]+)px\)/u.exec(value)?.[1] ?? 0));
    };
    const moving = trace(true), rested = trace(false);
    expect(moving[0]).toBeGreaterThan(0);
    expect(moving[1]! - rested[1]!).toBeGreaterThan(1);
    expect(moving[2]).toBe(0);
    expect(rested[2]).toBe(0);
  });

  it("RubberBandProvider carries release velocity and rests at zero", () => {
    const trace = (moving: boolean) => {
      const view = render(
        <RubberBandProvider>
          <div data-testid="surface" style={{ overflowY: "auto" }}><div>Row</div></div>
        </RubberBandProvider>,
      );
      const surface = view.getByTestId("surface");
      Object.defineProperties(surface, { clientHeight: { value: 200 }, scrollHeight: { value: 600 }, scrollTop: { value: 0 } });
      const row = surface.firstElementChild as HTMLElement;
      drag(row, moving);
      const values = [row.style.transform];
      flushFrame();
      values.push(row.style.transform);
      for (let i = 0; i < 240 && frames.length > 0; i++) flushFrame();
      values.push(row.style.transform);
      view.unmount();
      return values.map(value => Number(/translateY\((-?[\d.]+)px\)/u.exec(value)?.[1] ?? 0));
    };
    const moving = trace(true), rested = trace(false);
    expect(moving[0]).toBeGreaterThan(0);
    expect(moving[0]).toBeCloseTo(rested[0]!, 6);
    expect(moving[1]! - rested[1]!).toBeGreaterThan(1);
    expect(moving[2]).toBe(0);
    expect(rested[2]).toBe(0);
  });

  it("snaps straight back to zero under reduced motion", () => {
    const offsets: number[] = [];
    const { target } = mountManaged(node => <AnimationEnvironmentProvider reducedMotion>{node}</AnimationEnvironmentProvider>)(y => offsets.push(y));
    drag(target, true);
    expect(offsets.at(-1)).toBe(0);
    expect(frames).toHaveLength(0);

    const view = render(
      <AnimationEnvironmentProvider reducedMotion>
        <RubberBandProvider>
          <div data-testid="surface" style={{ overflowY: "auto" }}><div>Row</div></div>
        </RubberBandProvider>
      </AnimationEnvironmentProvider>,
    );
    const surface = view.getByTestId("surface");
    Object.defineProperties(surface, { clientHeight: { value: 200 }, scrollHeight: { value: 600 }, scrollTop: { value: 0 } });
    const row = surface.firstElementChild as HTMLElement;
    drag(row, true);
    expect(row.style.transform).toBe("");
    expect(frames).toHaveLength(0);
  });
});
