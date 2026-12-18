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
  tmpDir = mkdtempSync(join(repoRoot, ".artifacts", "phase2-browser-"));
  mkdirSync(join(tmpDir, "src/SynWare/Phase2Probe.app/Contents"), { recursive: true });
  writeFileSync(join(tmpDir, "index.html"), `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>`);
  writeFileSync(join(tmpDir, "src/SynWare/Phase2Probe.app/Contents/Info.ts"), `
export default {
  bundleIdentifier: "com.example.phase2probe",
  displayName: "Phase 2 Probe",
  version: "1.0.0",
  entitlements: ["notifications.post"],
  runtime: { policy: { public: true } },
  routes: [{ path: "/phase2", primary: true }],
  webspring: { visible: true },
};
`);
  writeFileSync(join(tmpDir, "src/SynWare/Phase2Probe.app/Contents/index.tsx"), `
import {
  NSEApplication, NSEViewController, SCOS,
  observable, action, actionRef, bind,
} from "@syndromatic/syncloudos";
import {
  NSETabViewController, NSETabViewItem,
  NSEViewControllerTransitionOptions,
} from "@syndromatic/syncloudos/nse";
import { NSEButton, NSETextField } from "@syndromatic/syncloudos/nse/controls";
import { NSEScrollView } from "@syndromatic/syncloudos/nse/scroll";
import { DFXQueue, DFXQoSClass } from "@syndromatic/syncloudos/fx/dispatch";

class StepOneViewController extends NSEViewController {
  @observable accessor note = "";
  readonly noteBinding = bind<StepOneViewController, "note">(this, "note");

  override renderView() {
    return (
      <NSEScrollView data-testid="step-one-scroll">
        <div style={{ padding: 16, paddingBlockEnd: "calc(var(--nse-safe-area-inset-bottom) + 16px)" }}>
          <NSETextField aria-label="Note" binding={this.noteBinding} />
          {Array.from({ length: 40 }, (_, i) => (
            <div key={i} style={{ height: 64, borderBottom: "1px solid #888" }}>Row {i + 1}</div>
          ))}
        </div>
      </NSEScrollView>
    );
  }
}

class StepTwoViewController extends NSEViewController {
  @observable accessor secondNote = "";
  readonly secondBinding = bind<StepTwoViewController, "secondNote">(this, "secondNote");

  override renderView() {
    return (
      <NSEScrollView data-testid="step-two-scroll">
        <div style={{ padding: 16, paddingBlockEnd: "calc(var(--nse-safe-area-inset-bottom) + 16px)" }}>
          <p data-testid="step-two-marker">Step Two Active</p>
          <NSETextField aria-label="Second Note" binding={this.secondBinding} />
          {Array.from({ length: 30 }, (_, i) => (
            <div key={i} style={{ height: 64 }}>Detail {i + 1}</div>
          ))}
        </div>
      </NSEScrollView>
    );
  }
}

class WorkoutTabController extends NSEViewController {
  readonly stepOne = this.addChild(StepOneViewController);
  readonly stepTwo = this.addChild(StepTwoViewController);
  @observable accessor current: NSEViewController = this.stepOne;
  @observable accessor dispatchResult = "";
  readonly swapAction = actionRef(WorkoutTabController, "swap");
  readonly notifyAction = actionRef(WorkoutTabController, "notify");
  readonly dispatchAction = actionRef(WorkoutTabController, "runDispatch");

  @action swap() {
    const next = this.current === this.stepOne ? this.stepTwo : this.stepOne;
    const prev = this.current;
    this.transition(prev, next, NSEViewControllerTransitionOptions.slideForward, () => {
      this.current = next;
    });
  }

  @action notify() {
    void SCOS.notifications.post({
      title: "Rest Complete",
      body: "Time for Set 2",
    });
  }

  @action runDispatch() {
    const input = 21;
    DFXQueue.global(DFXQoSClass.userInitiated).async(() => {
      const doubled = input * 2;
      DFXQueue.main.async(() => {
        this.dispatchResult = String(doubled);
      });
    });
  }

  override renderView() {
    const CurrentView = this.current.view;
    return (
      <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, height: "100%" }}>
        <div style={{ display: "flex", gap: 8, padding: 8, paddingBlockStart: "calc(var(--nse-safe-area-inset-top) + 8px)" }}>
          <NSEButton title="Swap Step" action={this.swapAction} />
          <NSEButton title="Post Banner" action={this.notifyAction} />
          <NSEButton title="Run Worker" action={this.dispatchAction} />
          <span data-testid="dispatch-result">{this.dispatchResult}</span>
        </div>
        <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
          <CurrentView />
        </div>
      </div>
    );
  }
}

class HistoryTabController extends NSEViewController {
  override renderView() {
    return <div data-testid="history-tab" style={{ padding: 16 }}>History</div>;
  }
}

class AppTabsController extends NSETabViewController {
  constructor() {
    super();
    this.tabStyle = "sidebarAdaptable";
    this.addTabViewItem(new NSETabViewItem({ identifier: "workout", label: "Workout", viewController: this.addChild(WorkoutTabController) }));
    this.addTabViewItem(new NSETabViewItem({ identifier: "history", label: "History", viewController: this.addChild(HistoryTabController) }));
  }
}

export class RootController extends NSEViewController {
  readonly tabs = this.addChild(AppTabsController);
  override renderView() {
    const TabsView = this.tabs.view;
    return (
      <div data-testid="root-shell" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, height: "100%" }}>
        <TabsView />
      </div>
    );
  }
}

export default class Phase2ProbeApp extends NSEApplication {
  static override mainViewController = RootController;
}
`);
  writeFileSync(join(tmpDir, "src/main.tsx"), `
import "@syndromatic/syncloudos/nse/styles.css";
import "@syndromatic/syncloudos/nse/themes/atmo/styles.css";
import "@syndromatic/syncloudos/browser/styles.css";
import { mountSynCloudOS } from "@syndromatic/syncloudos/browser";

void mountSynCloudOS({
  element: document.getElementById("root")!,
  application: { bundleIdentifier: "com.example.phase2probe", frame: "fullscreen" },
  authentication: "disabled",
});
`);

  await viteBuild({
    configFile: false,
    root: tmpDir,
    mode: "production",
    logLevel: "silent",
    plugins: [react(), synCloudOS({ webspringEntry: false }), localSdkFallbackPlugin()],
    build: { outDir: "dist", minify: true, assetsInlineLimit: 100_000 },
  });

  const distDir = join(tmpDir, "dist");
  // Intentionally NO Access-Control-Allow-Origin header to mirror real vite preview / static hosts (#44).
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

describe("Phase 2 runtime stability, nested tabs, transitions, DispatchFX & standalone notifications (#2, #10, #17, #44, #46)", () => {
  it("mounts NSEScrollView + NSETextField inside nested NSETabViewController with visible mobile tab bar, transition(), DispatchFX worker & 3D notification banner at 390x844", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors: string[] = [];
    page.on("pageerror", err => errors.push(`${err.message} :: ${err.stack ?? ""}`));
    page.on("console", async msg => {
      if (msg.type() === "error") {
        const parts = await Promise.all(msg.args().map(arg => arg.evaluate(v => v instanceof Error ? `${v.message} (cause: ${(v as { cause?: unknown }).cause instanceof Error ? ((v as { cause: Error }).cause.message) : String((v as { cause?: unknown }).cause)})` : String(v)).catch(() => msg.text())));
        errors.push(`console.error: ${parts.join(" | ")}`);
      }
    });
    await page.addInitScript(() => {
      window.addEventListener("error", (ev) => {
        const err = ev.error as (Error & { cause?: unknown }) | undefined;
        if (err) console.error("WINDOW_ERROR", err.message, err.cause instanceof Error ? err.cause.message : String(err.cause ?? ""));
      });
    });
    try {
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded" });
      await page.getByTestId("step-one-scroll").waitFor({ state: "visible", timeout: 10_000 });

      // 1. Zero React #185 errors on initial mount with NSEScrollView + NSETextField (#2)
      expect(errors).toEqual([]);

      // 2. Mobile bottom tab bar is visible inside the 844px viewport, not pushed off-screen (#10)
      const tabBarRect = await page.evaluate(() => {
        const bar = document.querySelector(".nse-adaptive-tab-chrome") ?? document.querySelector('[role="tablist"]');
        const rect = bar?.getBoundingClientRect();
        return rect ? { top: rect.top, bottom: rect.bottom, height: rect.height } : null;
      });
      expect(tabBarRect).not.toBeNull();
      expect(tabBarRect!.height).toBeGreaterThan(24);
      expect(tabBarRect!.bottom).toBeLessThanOrEqual(845);
      expect(tabBarRect!.top).toBeGreaterThan(600);

      // 3. Trigger transition(from, to, slideForward) to a view with NSEScrollView + NSETextField + safe-area padding (#17)
      await page.getByRole("button", { name: "Swap Step" }).click();
      await page.getByTestId("step-two-marker").waitFor({ state: "visible", timeout: 10_000 });
      await page.waitForTimeout(400);
      expect(errors).toEqual([]);

      // 4. Post a notification in standalone mountSynCloudOS and verify 3D banner renders (#46)
      await page.getByRole("button", { name: "Post Banner" }).click();
      const banner = page.locator('[data-nse-control="notification-banner"]');
      await banner.waitFor({ state: "visible", timeout: 5_000 });
      await page.waitForFunction(
        () => (document.querySelector('[data-nse-control="notification-banner"]')?.textContent ?? "").includes("Rest Complete"),
        null,
        { timeout: 5_000 },
      );
      await page.getByRole("button", { name: "Dismiss notification" }).click();
      await banner.waitFor({ state: "hidden", timeout: 5_000 });

      // 5. Run DFXQueue.global() worker work without CORS headers (#44)
      await page.getByRole("button", { name: "Run Worker" }).click();
      try {
        await page.waitForFunction(() => document.querySelector('[data-testid="dispatch-result"]')?.textContent === "42", null, { timeout: 10_000 });
      } catch (err) {
        throw new Error(`Worker result never arrived (errors=${JSON.stringify(errors)}, text=${await page.getByTestId("dispatch-result").textContent()}): ${(err as Error).message}`);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 45_000);
});
