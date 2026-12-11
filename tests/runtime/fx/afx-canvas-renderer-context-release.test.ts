/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. AGPL-3.0-or-later. */
// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { BrowserAFXCanvasRenderer } from "../../../src/SynCloudOS/PlatformAdapters/BrowserAFXCanvasRenderer";

/** A WebGL2 stand-in whose context can really be lost and restored through WEBGL_lose_context. */
function fakeCanvas() {
  let lost = false;
  const canvas = document.createElement("canvas");
  canvas.width = 300; canvas.height = 150;
  const extension = {
    loseContext: vi.fn(() => { lost = true; canvas.dispatchEvent(new Event("webglcontextlost")); }),
    restoreContext: vi.fn(() => { lost = false; canvas.dispatchEvent(new Event("webglcontextrestored")); }),
  };
  const constants = new Map<string, number>(["FRAMEBUFFER_COMPLETE", "TRIANGLES"].map((name, index) => [name, index + 1]));
  const gl = new Proxy({}, {
    get(_target, property) {
      if (typeof property === "string" && constants.has(property)) return constants.get(property);
      if (typeof property === "string" && property.startsWith("create")) return () => ({});
      if (property === "getShaderParameter" || property === "getProgramParameter") return () => true;
      if (property === "getAttribLocation") return () => 0;
      if (property === "getUniformLocation") return () => ({});
      if (property === "isContextLost") return () => lost;
      if (property === "getContextAttributes") return () => ({ antialias: false });
      if (property === "checkFramebufferStatus") return () => constants.get("FRAMEBUFFER_COMPLETE");
      // A lost context hands out no extensions; only an object kept from before can restore it.
      if (property === "getExtension") return (name: string) => !lost && name === "WEBGL_lose_context" ? extension : null;
      return () => {};
    },
  }) as unknown as WebGL2RenderingContext;
  vi.spyOn(canvas, "getContext").mockImplementation(((kind: string) => kind === "webgl2" ? gl : null) as HTMLCanvasElement["getContext"]);
  return { canvas, extension, isLost: () => lost };
}

it("releases its GPU context when disposed, instead of holding it until the canvas is collected", () => {
  const { canvas, extension, isLost } = fakeCanvas();
  const renderer = new BrowserAFXCanvasRenderer(canvas);
  expect(renderer.available).toBe(true);
  renderer.dispose();
  expect(extension.loseContext).toHaveBeenCalledTimes(1);
  expect(isLost()).toBe(true);
});

it("restores a context it released when a new renderer is built on the same canvas", () => {
  const { canvas, extension, isLost } = fakeCanvas();
  new BrowserAFXCanvasRenderer(canvas).dispose();
  const next = new BrowserAFXCanvasRenderer(canvas);
  expect(extension.restoreContext).toHaveBeenCalledTimes(1);
  expect(isLost()).toBe(false);
  expect(next.available).toBe(true);
  next.dispose();
  expect(extension.loseContext).toHaveBeenCalledTimes(2);
});
