/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. AGPL-3.0-or-later. */
// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageCurlRenderer } from "../../src/NSE/Page/PageCurlRenderer";

/** A canvas whose WebGL 2 context, as in a browser, is the same one every time and stays lost once lost. */
function fakeCanvas(overrides: Record<string, unknown> = {}) {
  let lost = false;
  const canvas = document.createElement("canvas");
  const loseContext = vi.fn(() => { lost = true; });
  const gl = new Proxy({}, {
    get(_target, property) {
      if (typeof property !== "string") return undefined;
      if (property in overrides) return overrides[property];
      if (property === "isContextLost") return () => lost;
      if (property === "getExtension") return (name: string) => !lost && name === "WEBGL_lose_context" ? { loseContext } : null;
      if (property.startsWith("create") || property === "getUniformLocation") return () => ({});
      if (property === "getShaderParameter" || property === "getProgramParameter") return () => true;
      return property === property.toUpperCase() ? 1 : () => undefined;
    },
  }) as unknown as WebGL2RenderingContext;
  vi.spyOn(canvas, "getContext").mockImplementation(((kind: string) => kind === "webgl2" ? gl : null) as HTMLCanvasElement["getContext"]);
  document.body.append(canvas);
  return { canvas, loseContext };
}

const later = () => new Promise<void>((done) => setTimeout(done, 5));

beforeEach(() => { vi.stubGlobal("WebGL2RenderingContext", class {}); });
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

it("curls again on a canvas whose first renderer was disposed as React replayed the leaf's effects", async () => {
  const { canvas, loseContext } = fakeCanvas();
  PageCurlRenderer.create(canvas)!.dispose();
  const replayed = PageCurlRenderer.create(canvas);
  expect(replayed).not.toBeNull();
  await later();
  expect(loseContext).not.toHaveBeenCalled();
  replayed!.setSurfaces(document.createElement("canvas"), document.createElement("canvas"));
  expect(replayed!.ready).toBe(true);
});

it("curls again on a leaf that was hidden for a while and then shown", async () => {
  const { canvas } = fakeCanvas();
  PageCurlRenderer.create(canvas)!.dispose();
  await later();
  expect(PageCurlRenderer.create(canvas)).not.toBeNull();
});

it("leaves its programs compiling off the main thread until they are ready", async () => {
  const LINK_STATUS = 1, COMPLETION_STATUS_KHR = 2;
  const asked: number[] = [];
  let ready = false;
  const { canvas } = fakeCanvas({
    LINK_STATUS,
    getExtension: (name: string) => name === "KHR_parallel_shader_compile" ? { COMPLETION_STATUS_KHR } : null,
    getProgramParameter: (_program: WebGLProgram, status: number) => { asked.push(status); return status === COMPLETION_STATUS_KHR ? ready : true; },
  });
  setTimeout(() => { ready = true; }, 40);
  await PageCurlRenderer.prepare(canvas);
  expect(ready).toBe(true);
  // Asking whether a program linked would block until it had.
  expect(asked).not.toContain(LINK_STATUS);
  expect(PageCurlRenderer.create(canvas)).not.toBeNull();
  expect(asked).toContain(LINK_STATUS);
});

it("releases the GPU context of a leaf that has left the page", async () => {
  const { canvas, loseContext } = fakeCanvas();
  PageCurlRenderer.create(canvas)!.dispose();
  canvas.remove();
  await later();
  expect(loseContext).toHaveBeenCalledTimes(1);
});
