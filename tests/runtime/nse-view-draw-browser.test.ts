import { build as viteBuild } from "vite";
import { chromium } from "playwright";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { standardDecoratorsPlugin } from "../../scripts/synware/decorators.mjs";

let script: string;
let styles: string;
let browser: Awaited<ReturnType<typeof chromium.launch>>;

beforeAll(async () => {
  const entrySource = `
      import React, { useState } from "react";
      import { createRoot } from "react-dom/client";
      import { NSEView } from "${process.cwd().replaceAll("\\", "/")}/src/NSE/Views/NSEView";
      import { NSEAppearance } from "${process.cwd().replaceAll("\\", "/")}/src/NSE/Appearance/NSEAppearance";
      import { ViewDrawingEnvironmentContext } from "${process.cwd().replaceAll("\\", "/")}/src/NSE/Views/NSEViewDrawingEnvironment";
      import { createOwnedGFXIdentifierIssuer } from "${process.cwd().replaceAll("\\", "/")}/src/FX/GraphicsFX/identifierAuthority";
      import { GFXColour } from "${process.cwd().replaceAll("\\", "/")}/src/FX/GraphicsFX/GFXColour";
      import { GFXPath } from "${process.cwd().replaceAll("\\", "/")}/src/FX/GraphicsFX/GFXPath";
      import "${process.cwd().replaceAll("\\", "/")}/src/NSE/Views/nse-view.css";
      let sequence = 0;
      const environment = {
        createGraphicsIdentifierIssuer: () => createOwnedGFXIdentifierIssuer(() => () => "browserFigure" + ++sequence),
        geometry: {
          measure: element => ({ width: element.clientWidth, height: element.clientHeight }),
          observe: (element, listener) => { const observer = new ResizeObserver(listener); observer.observe(element); return () => observer.disconnect(); }
        }
      };
      window.drawnBounds = [];
      function Figures() {
        const [updated, setUpdated] = useState(false);
        return <ViewDrawingEnvironmentContext.Provider value={environment}>
          <button id="redraw" onClick={() => setUpdated(value => !value)}>Redraw</button>
          {['light', 'dark'].map((name, index) => <NSEView key={name} id={name} className="figure" appearance={new NSEAppearance(name)}
            aria-label={name + ' figure'} style={{ top: 60 + index * 180 }} draw={(rect, context) => {
              window.drawnBounds.push({ name, ...rect });
              context.setFill(GFXColour.parse(updated ? '#008844' : '#0055aa')); context.fill(GFXPath.rect(rect));
            }}><span className="foreground">Subview</span></NSEView>)}
        </ViewDrawingEnvironmentContext.Provider>;
      }
      createRoot(document.getElementById('root')).render(<Figures />);
  `;
  const bundle = await viteBuild({
    configFile: false,
    publicDir: false,
    mode: "production",
    logLevel: "silent",
    oxc: { jsx: { development: false } },
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env.DEV": "false",
      "import.meta.url": JSON.stringify(new URL("../../src/NSE/Appearance/atmoTheme.ts", import.meta.url).href),
    },
    plugins: [
      standardDecoratorsPlugin(),
      {
        name: "virtual-figure-entry",
        resolveId(id) { return (id === "virtual:figure.tsx" || id.replaceAll("\\", "/").endsWith("/virtual:figure.tsx")) ? "\0virtual:figure.tsx" : null; },
        load(id) { return id === "\0virtual:figure.tsx" ? entrySource : null; },
      },
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      assetsInlineLimit: 10_000_000,
      lib: { entry: "virtual:figure.tsx", formats: ["iife"], name: "FigureTest", fileName: () => "figure.js" },
      rolldownOptions: { external: [/^\/assets\//u] },
    },
  }) as { output: Array<{ type: string; fileName: string; code?: string; source?: string | Uint8Array }> }[];
  const outputs = (Array.isArray(bundle) ? bundle : [bundle])[0].output;
  script = outputs.find(file => file.type === "chunk" && file.fileName.endsWith(".js"))!.code!;
  const cssAsset = outputs.find(file => file.type === "asset" && file.fileName.endsWith(".css"));
  styles = typeof cssAsset?.source === "string" ? cssAsset.source : "";
  browser = await chromium.launch({ headless: true });
}, 30_000);

afterAll(async () => { await browser?.close(); });

describe("NSEView.draw browser composition", () => {
  it.each([1, 2])("keeps subviews above drawing, class positioning, resizing and accessible images at DPR %s", async (dpr) => {
    const page = await browser.newPage({ viewport: { width: 640, height: 480 }, deviceScaleFactor: dpr });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
      await page.setContent(`<style>${styles}
        .figure { position:absolute; left:30px; width:300px; height:140px; background:white; }
        .foreground { display:inline-block; width:70px; height:40px; background:#cc2222; color:white; }
      </style><div id="root"></div>`);
      await page.addScriptTag({ content: script });
      if (errors.length) throw new Error(`pageerror: ${errors.join("; ")}`);
      for (const name of ["light", "dark"]) {
        const figure = page.locator(`#${name}`);
        try {
          await page.getByRole("img", { name: `${name} figure`, exact: true }).waitFor({ timeout: 5_000 });
        } catch (err) {
          const html = await page.evaluate(() => document.body.innerHTML.slice(0, 500));
          throw new Error(`errors=${JSON.stringify(errors)} html=${html}`, { cause: err });
        }
        expect(await figure.evaluate(element => getComputedStyle(element).position)).toBe("absolute");
        expect(await figure.locator("svg").getAttribute("viewBox")).toBe("0 0 300 140");
        const png = await figure.screenshot();
        const pixels = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
        const pixel = (x: number, y: number) => [...pixels.data.subarray((y * pixels.info.width + x) * 3, (y * pixels.info.width + x) * 3 + 3)];
        // The span is in normal flow. Its opaque red background must paint above the blue drawing.
        expect(pixel(5 * dpr, 30 * dpr)).toEqual([204, 34, 34]);
        expect(pixel(200 * dpr, 80 * dpr)).toEqual([0, 85, 170]);
      }
      await page.locator("#light").evaluate(element => { element.style.width = "420px"; });
      await page.waitForFunction(() => document.querySelector("#light svg")?.getAttribute("viewBox") === "0 0 420 140");
      await page.getByRole("button", { name: "Redraw" }).click();
      await page.waitForFunction(() => document.querySelector("#light path")?.getAttribute("fill") === "rgb(0 136 68)");
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);
});
