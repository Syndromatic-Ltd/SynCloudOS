// @vitest-environment jsdom
import { useRef } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DrawnPage } from "../../src/NSE/Page/usePageCurlSurface";

const drawing = vi.hoisted(() => ({ draw: vi.fn() }));
vi.mock("../../src/NSE/Page/usePageCurlSurface", async (original) => ({
  ...await original<typeof import("../../src/NSE/Page/usePageCurlSurface")>(),
  drawPage: drawing.draw,
}));
import { usePagePress } from "../../src/NSE/Page/usePagePress";

const objects = ["one", "two", "three", "four"];
const pages = [2, 3];
const prepare = () => undefined;

function Book({ cache }: { readonly cache: Map<string, DrawnPage> }) {
  const host = useRef<HTMLDivElement>(null), press = useRef<HTMLDivElement>(null);
  const printing = usePagePress({ enabled: true, host, prepare, press, cache, objects, pages });
  return <div ref={host}>
    <div className="nse-page__face--front">open</div>
    {printing === null ? null : <div ref={press} className="nse-page-controller__press">
      <div className="nse-page-controller__page"><div data-nse-view-controller>{objects[printing]}</div></div>
    </div>}
  </div>;
}

/** A canvas that remembers what its page said when it was drawn. */
const drawn = (text: string | null): DrawnPage => {
  const canvas = document.createElement("canvas");
  canvas.width = 10; canvas.height = 10; canvas.title = text ?? "";
  return { canvas, paper: undefined, scale: 1 };
};
const contents = (cache: Map<string, DrawnPage>) => [...cache].map(([key, page]) => [key.split(":").at(-1), page.canvas.title]);

beforeEach(() => { vi.stubGlobal("WebGL2RenderingContext", class {}); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); drawing.draw.mockReset(); });

it("prints each page ahead under its own key", async () => {
  drawing.draw.mockImplementation(async (sheet: HTMLElement) => {
    await new Promise((done) => setTimeout(done, 5));
    return drawn(sheet.textContent);
  });
  const cache = new Map<string, DrawnPage>();
  render(<Book cache={cache} />);
  await act(() => new Promise((done) => setTimeout(done, 700)));
  expect(contents(cache)).toEqual([["three", "three"], ["four", "four"]]);
});

it("throws away a drawing of a page that changed while it was drawn", async () => {
  drawing.draw.mockImplementation(async (sheet: HTMLElement) => {
    const view = sheet.querySelector("[data-nse-view-controller]")!;
    if (view.textContent === "three") view.firstChild!.nodeValue = "three, changed";
    return drawn(sheet.textContent);
  });
  const cache = new Map<string, DrawnPage>();
  render(<Book cache={cache} />);
  await act(() => new Promise((done) => setTimeout(done, 700)));
  for (const [key, title] of contents(cache)) expect(title).toBe(key);
  expect(contents(cache)).toContainEqual(["four", "four"]);
});
