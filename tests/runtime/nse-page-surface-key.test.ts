// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { pageSurfaceKey } from "../../src/NSE/Page/pageSurfaceKey";
import { fitSurfaceCache, keepSurfacesNear, rememberSurface, type DrawnPage } from "../../src/NSE/Page/usePageCurlSurface";

it("adopts prefetched controller print despite host/outlet wrapper differences, and invalidates changed content", () => {
  const inside = document.createElement("div");
  inside.className = "nse-page__inside";
  inside.innerHTML = '<div class="nse-page-controller__page" inert><div data-nse-view-controller tabindex="-1"><article><img src="plate.png">Plate</article></div></div>';
  const front = document.createElement("div");
  front.className = "nse-page__face--front";
  front.innerHTML = '<div class="nse-page-controller__page"><div data-nse-view-controller tabindex="-1"><article><img src="plate.png">Plate</article></div></div>';
  expect(pageSurfaceKey(front)).toBe(pageSurfaceKey(inside));
  front.querySelector("article")!.append(" changed");
  expect(pageSurfaceKey(front)).not.toBe(pageSurfaceKey(inside));
  const back = inside.cloneNode(true) as HTMLElement;
  back.className = "nse-page__face--back";
  expect(pageSurfaceKey(back)).not.toBe(pageSurfaceKey(inside));
});

it("knows a page printed ahead as the page it becomes when shown", () => {
  const press = document.createElement("div");
  press.className = "nse-page-controller__press";
  press.innerHTML = '<div class="nse-page-controller__page"><div data-nse-view-controller><article>Plate</article></div></div>';
  const front = press.cloneNode(true) as HTMLElement;
  front.className = "nse-page__face--front";
  expect(pageSurfaceKey(press)).toBe(pageSurfaceKey(front));
});

const page = (width: number, height: number): DrawnPage => {
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  return { canvas, paper: undefined, scale: 1 };
};
const MEGAPIXELS_16 = [4096, 4096] as const; // 64 MiB: one more of any size passes the desktop budget of 72.

it("makes room for a page printed ahead out of pages no longer near, never out of the open ones", () => {
  vi.stubGlobal("innerWidth", 1280);
  const cache = new Map<string, DrawnPage>();
  const far = page(...MEGAPIXELS_16);
  rememberSurface(cache, "far", far);
  rememberSurface(cache, "open", page(1000, 1000));
  keepSurfacesNear(cache, new Set(["open"]));
  expect(rememberSurface(cache, "ahead", page(1500, 1500), true)).toBe(true);
  expect([...cache.keys()]).toEqual(["open", "ahead"]);
  expect(far.canvas.width).toBe(0);

  const open = page(...MEGAPIXELS_16);
  cache.clear();
  keepSurfacesNear(cache, new Set(["open", "facing"]));
  rememberSurface(cache, "open", open);
  rememberSurface(cache, "facing", page(1000, 1000));
  expect(rememberSurface(cache, "ahead", page(1500, 1500), true)).toBe(false);
  expect([...cache.keys()]).toEqual(["open", "facing"]);
  expect(open.canvas.width).toBe(4096);
  // A page that is needed now always finds room: from the far ones, then from the near.
  rememberSurface(cache, "far", page(10, 10));
  rememberSurface(cache, "needed", page(1500, 1500));
  expect([...cache.keys()]).toEqual(["facing", "needed"]);
  vi.unstubAllGlobals();
});

it("keeps a drawing that shows on both sides of a leaf until neither needs it", () => {
  const cache = new Map<string, DrawnPage>();
  const drawn = page(100, 100);
  rememberSurface(cache, "front", drawn);
  rememberSurface(cache, "back", { ...drawn, flippedX: true });
  rememberSurface(cache, "front", page(200, 200));
  expect(drawn.canvas.width).toBe(100);
  rememberSurface(cache, "back", page(200, 200));
  expect(drawn.canvas.width).toBe(0);
});

it("keeps its drawings when another leaf of the same size appears, and drops them on a resize", () => {
  const cache = new Map<string, DrawnPage>();
  const leaf = (width: number) => {
    const element = document.createElement("div");
    Object.defineProperties(element, { offsetWidth: { value: width }, offsetHeight: { value: 800 } });
    return element;
  };
  fitSurfaceCache(cache, leaf(600), "back");
  rememberSurface(cache, "page", page(10, 10));
  fitSurfaceCache(cache, leaf(600), "back");
  expect(cache.size).toBe(1);
  fitSurfaceCache(cache, leaf(500), "back");
  expect(cache.size).toBe(0);
});
