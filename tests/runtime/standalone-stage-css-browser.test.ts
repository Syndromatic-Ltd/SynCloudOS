/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { chromium } from "playwright";
import { build as viteBuild } from "vite";
import react from "@vitejs/plugin-react";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { synCloudOS } from "../../scripts/synware/vite-plugin.mjs";
import { synWarePackageName, synWareSdkEntries } from "../../scripts/synware/sdk-entries.mjs";

const repoRoot = resolve(import.meta.dirname, "../..");
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
};

function localSdkFallbackPlugin() {
  const map = new Map<string, string>([
    ...Object.entries(synWareSdkEntries).map(([entry, source]): [string, string] => [
      entry === "index" ? synWarePackageName : `${synWarePackageName}/${entry}`,
      resolve(repoRoot, source),
    ]),
    [`${synWarePackageName}/nse/styles.css`, resolve(repoRoot, "src/NSE/public/styles.css")],
    [`${synWarePackageName}/browser/styles.css`, resolve(repoRoot, "src/Webspring/WebspringHost.css")],
    [`${synWarePackageName}/nse/themes/atmo/styles.css`, resolve(repoRoot, "src/NSE/Appearance/atmo-theme.css")],
  ]);
  return {
    name: "local-sdk-fallback",
    resolveId(id: string) {
      return map.get(id) ?? null;
    },
  };
}

let tmpDir: string;
let server: ReturnType<typeof createServer>;
let port: number;
let browser: Awaited<ReturnType<typeof chromium.launch>>;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(repoRoot, ".artifacts", "standalone-stage-css-"));
  mkdirSync(join(tmpDir, "src/SynWare/Probe.app/Contents"), { recursive: true });
  writeFileSync(join(tmpDir, "index.html"), `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>`);
  writeFileSync(join(tmpDir, "src/SynWare/Probe.app/Contents/Info.ts"), `
export default {
  bundleIdentifier: "com.example.stageprobe",
  displayName: "Stage Probe",
  version: "1.0.0",
  runtime: { policy: { public: true } },
  routes: [{ path: "/probe", primary: true }],
  webspring: { visible: true },
};
`);
  writeFileSync(join(tmpDir, "src/SynWare/Probe.app/Contents/index.tsx"), `
import { NSEApplication, NSEViewController, observable, action, actionRef } from "@syndromatic/syncloudos";
import { NSEButton } from "@syndromatic/syncloudos/nse/controls";
import { HFXHapticPattern, HFXHapticParameterCurve } from "@syndromatic/syncloudos/fx/haptics";

export class ProbeViewController extends NSEViewController {
  @observable accessor clicks = 0;
  readonly bumpAction = actionRef(ProbeViewController, "bump");
  @action bump() {
    this.clicks += 1;
    void HFXHapticPattern;
    void HFXHapticParameterCurve;
  }
  override renderView() {
    return (
      <div data-testid="probe-body" style={{ flex: 1, minHeight: "100%", padding: 16 }}>
        <h1>Stage Probe</h1>
        <p data-testid="clicks">{this.clicks}</p>
        <NSEButton title="Increment" action={this.bumpAction} />
      </div>
    );
  }
}

export default class StageProbeApp extends NSEApplication {
  static override mainViewController = ProbeViewController;
}
`);
  writeFileSync(join(tmpDir, "src/main.tsx"), `
import "@syndromatic/syncloudos/nse/styles.css";
import "@syndromatic/syncloudos/nse/themes/atmo/styles.css";
import "@syndromatic/syncloudos/browser/styles.css";
import { mountSynCloudOS } from "@syndromatic/syncloudos/browser";

void mountSynCloudOS({
  element: document.getElementById("root")!,
  application: { bundleIdentifier: "com.example.stageprobe", frame: "fullscreen" },
  authentication: "disabled",
});
`);

  await viteBuild({
    configFile: false,
    root: tmpDir,
    mode: "production",
    logLevel: "silent",
    plugins: [react(), synCloudOS({ webspringEntry: false }), localSdkFallbackPlugin()],
    build: { outDir: "dist", minify: true },
  });

  const distDir = join(tmpDir, "dist");
  server = createServer((req, res) => {
    const pathname = (req.url ?? "/").split("?")[0];
    const target = join(distDir, pathname === "/" ? "index.html" : pathname.slice(1));
    const file = existsSync(target) ? target : join(distDir, "index.html");
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  });
  await new Promise<void>(resolveListen => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  port = typeof address === "object" && address ? address.port : 0;
  browser = await chromium.launch({ headless: true });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  server?.close();
  if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
});

describe("standalone fullscreen stage CSS & Vite 8 build (#1, #4, #47)", () => {
  it.each([
    { label: "mobile 390x844", width: 390, height: 844 },
    { label: "desktop 1280x800", width: 1280, height: 800 },
  ])("renders non-collapsed application stage (>400px tall) with zero errors on $label", async ({ width, height }) => {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors: string[] = [];
    page.on("pageerror", err => errors.push(err.message));
    page.on("console", msg => { if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`); });
    try {
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded" });
      try {
        await page.getByTestId("probe-body").waitFor({ state: "visible", timeout: 10_000 });
      } catch (err) {
        const html = await page.evaluate(() => document.body.innerHTML.slice(0, 1000));
        throw new Error(`probe-body not visible; errors=${JSON.stringify(errors)}; html=${html}`, { cause: err });
      }
      const metrics = await page.evaluate(() => {
        const frame = document.querySelector(".webspring-app-view-frame")?.getBoundingClientRect();
        const content = document.querySelector(".webspring-app-view-fullbleed-content")?.getBoundingClientRect();
        const body = document.querySelector('[data-testid="probe-body"]')?.getBoundingClientRect();
        return {
          frameHeight: frame?.height ?? 0,
          contentHeight: content?.height ?? 0,
          bodyHeight: body?.height ?? 0,
          bodyWidth: body?.width ?? 0,
        };
      });
      expect(errors).toEqual([]);
      expect(metrics.frameHeight).toBeGreaterThan(400);
      expect(metrics.contentHeight).toBeGreaterThan(400);
      expect(metrics.bodyHeight).toBeGreaterThan(400);
      expect(metrics.bodyWidth).toBeGreaterThan(300);

      // Verify TC39 Stage 3 @observable accessor + @action work in production Vite 8 bundle
      await page.getByRole("button", { name: "Increment" }).click();
      await page.waitForFunction(() => document.querySelector('[data-testid="clicks"]')?.textContent === "1");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
});
