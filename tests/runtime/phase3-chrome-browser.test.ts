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
  tmpDir = mkdtempSync(join(repoRoot, ".artifacts", "phase3-browser-"));
  mkdirSync(join(tmpDir, "src/SynWare/Phase3Probe.app/Contents"), { recursive: true });
  writeFileSync(join(tmpDir, "index.html"), `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>`);
  writeFileSync(join(tmpDir, "src/SynWare/Phase3Probe.app/Contents/Info.ts"), `
export default {
  bundleIdentifier: "com.example.phase3probe",
  displayName: "Phase 3 Probe",
  version: "1.0.0",
  runtime: { policy: { public: true } },
  routes: [{ path: "/phase3", primary: true }],
  webspring: { visible: true },
};
`);
  writeFileSync(join(tmpDir, "src/SynWare/Phase3Probe.app/Contents/index.tsx"), `
import {
  NSEApplication, NSEWindowController, NSEViewController,
  observable, action, actionRef,
} from "@syndromatic/syncloudos";
import {
  NSEAppearance, NSEMenu, NSEToolbar, NSEToolbarItem, NSETitlebarAccessoryViewController,
  NSETabViewController, NSETabViewItem, useNSEApplicationNavigationChrome,
} from "@syndromatic/syncloudos/nse";
import { NSEButton } from "@syndromatic/syncloudos/nse/controls";

class SessionSheetController extends NSEViewController {
  override title = "Export Workout Log";
  override renderView() {
    return (
      <div data-testid="sheet-content" style={{ padding: 16 }}>
        <pre data-testid="sheet-pre">Set 1: 100kg x 5</pre>
        <NSEButton title="Close Sheet" onClick={() => this.dismiss()} />
      </div>
    );
  }
}

class BottomBannerAccessory extends NSETitlebarAccessoryViewController {
  @observable accessor clicked = 0;
  constructor(owner: NSEWindowController) {
    super({ owner });
    this.layoutAttribute = "bottom";
  }
  @action tapStrip() { this.clicked += 1; }
  override renderView() {
    return (
      <div data-testid="bottom-accessory" style={{ padding: "6px 12px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span>Active Session Strip</span>
        <NSEButton title={\`Strip (\${this.clicked})\`} action={actionRef(BottomBannerAccessory, "tapStrip")} />
      </div>
    );
  }
}

class TrailingToolsAccessory extends NSETitlebarAccessoryViewController {
  constructor(owner: NSEWindowController) {
    super({ owner });
    this.layoutAttribute = "trailing";
  }
  override renderView() {
    return (
      <div data-testid="trailing-accessory">
        <NSEButton title="Content Action" action={actionRef(WorkoutTabController, "incrementFromAccessory")} />
      </div>
    );
  }
}

class WorkoutTabController extends NSEViewController {
  @observable accessor appearCount = 0;
  @observable accessor accessoryHits = 0;
  @observable accessor drilledIn = false;

  override viewDidAppear() {
    this.appearCount += 1;
  }

  @action incrementFromAccessory() {
    this.accessoryHits += 1;
  }

  @action openSheet() {
    this.presentAsSheet(SessionSheetController);
  }

  @action toggleDrillIn() {
    this.drilledIn = !this.drilledIn;
  }

  override renderView() {
    useNSEApplicationNavigationChrome(this.drilledIn ? {
      ownerId: "workout-drill",
      title: "Exercise Detail",
      back: {
        label: "Workout",
        showLabel: true,
        controlSize: "small",
        bezelStyle: "texturedRounded",
        onActivate: () => { this.drilledIn = false; },
      },
    } : null);
    return (
      <div data-testid="workout-tab" style={{ padding: 16, paddingBlockStart: "calc(var(--nse-safe-area-inset-top) + 16px)", display: "flex", flexDirection: "column", gap: 8 }}>
        <div data-testid="appear-count">{this.appearCount}</div>
        <div data-testid="accessory-hits">{this.accessoryHits}</div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <NSEButton title="Open Sheet" action={actionRef(WorkoutTabController, "openSheet")} />
          <NSEButton title="Drill In" action={actionRef(WorkoutTabController, "toggleDrillIn")} />
        </div>
      </div>
    );
  }
}

class HistoryTabController extends NSEViewController {
  override renderView() {
    return <div data-testid="history-tab" style={{ padding: 16 }}>History Tab</div>;
  }
}

class Phase3TabsController extends NSETabViewController {
  constructor(owner: NSEWindowController) {
    super({ owner, tabStyle: "sidebarAdaptable" });
    this.addTabViewItem(new NSETabViewItem({ identifier: "workout", label: "Workout", viewController: this.addChild(WorkoutTabController) }));
    this.addTabViewItem(new NSETabViewItem({ identifier: "history", label: "History", viewController: this.addChild(HistoryTabController) }));
  }
}

class Phase3WindowController extends NSEWindowController {
  override windowDidLoad() {
    const win = this.window;
    win.title = "Phase 3 Metal";
    win.styleMask = ["titled", "closable", "resizable", "texturedBackground", "fullSizeContentView"];
    win.titlebarPresentation = "attached";
    win.toolbarStyle = "unified";
    win.appearance = new NSEAppearance("dark");
    const toolbar = new NSEToolbar({
      identifier: "phase3-toolbar",
      items: [
        { kind: "custom", id: "custom-badge", label: "Badge", render: () => <span data-testid="custom-toolbar-item">LIVE</span> },
        NSEToolbarItem.applicationMenu("gear"),
      ],
      defaultItemIdentifiers: ["custom-badge", "applicationMenu"],
    });
    win.toolbar = toolbar;
    win.addTitlebarAccessoryViewController(new BottomBannerAccessory(this));
    win.addTitlebarAccessoryViewController(new TrailingToolsAccessory(this));
    this.contentViewController = new Phase3TabsController(this);
  }
}

export default class Phase3ProbeApp extends NSEApplication {
  static override mainWindow = Phase3WindowController;

  override applicationDidFinishLaunching() {
    this.mainMenu = new NSEMenu({
      owner: this,
      title: "Main",
      items: [
        {
          title: "Workout",
          submenu: [
            { title: "Quick Action", action: actionRef(WorkoutTabController, "incrementFromAccessory") },
          ],
        },
      ],
    });
  }
}
`);
  writeFileSync(join(tmpDir, "src/main.tsx"), `
import "@syndromatic/syncloudos/nse/styles.css";
import "@syndromatic/syncloudos/nse/themes/atmo/styles.css";
import "@syndromatic/syncloudos/browser/styles.css";
import { mountSynCloudOS } from "@syndromatic/syncloudos/browser";

void mountSynCloudOS({
  element: document.getElementById("root")!,
  application: { bundleIdentifier: "com.example.phase3probe", frame: "fullscreen" },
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

describe("Phase 3 chrome, metal bar, bottom accessories, responder routing & adaptive sheets (#3, #11, #14, #19, #29, #30, #33, #35, #40, #48)", () => {
  it("verifies mobile 390x844 phone stack sheet, folded mainMenu, bottom accessory, unified custom item & accessory responder", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors: string[] = [];
    page.on("pageerror", err => errors.push(err.message));
    try {
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded" });
      try {
        await page.getByTestId("workout-tab").waitFor({ state: "visible", timeout: 10_000 });
      } catch (err) {
        await page.getByText("Technical details").click().catch(() => {});
        const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 1200));
        throw new Error(`workout-tab not visible (errors=${JSON.stringify(errors)}, body=${JSON.stringify(bodyText)}): ${(err as Error).message}`);
      }

      // #3: No desktop <menubar> strip above mobile title bar when applicationMenu gear is present
      expect(await page.locator('[role="menubar"]').count()).toBe(0);

      // #19: Custom toolbar item sits inside the titlebar row, NOT a second toolbar row
      expect(await page.locator('[data-window-titlebar-toolbar-row]').count()).toBe(0);
      await page.getByTestId("custom-toolbar-item").waitFor({ state: "visible" });

      // #35: Metal header has overflow: visible so drop shadow is not clipped
      const metalOverflow = await page.evaluate(() => {
        const header = document.querySelector(".nse-app-topbar-metal");
        return header ? getComputedStyle(header).overflow : null;
      });
      expect(metalOverflow).toBe("visible");

      // #29: Bottom accessory renders BELOW the titlebar row (y >= 40) and is clickable!
      const bottomBox = await page.getByTestId("bottom-accessory").boundingBox();
      const titleRowBox = await page.locator("[data-window-titlebar-row]").boundingBox();
      expect(bottomBox).not.toBeNull();
      expect(titleRowBox).not.toBeNull();
      expect(bottomBox!.y).toBeGreaterThanOrEqual(titleRowBox!.y + titleRowBox!.height - 2);
      await page.getByRole("button", { name: "Strip (0)" }).click();
      await page.getByRole("button", { name: "Strip (1)" }).waitFor({ state: "visible" });

      // #19: Trailing accessory button dispatches content controller @action cleanly
      await page.getByRole("button", { name: "Content Action" }).click();
      await page.waitForFunction(() => document.querySelector('[data-testid="accessory-hits"]')?.textContent === "1");

      // #40: Bar-matched navigation back button shows label & isn't forced to 50x50 circular
      await page.getByRole("button", { name: "Drill In" }).click();
      const backBtn = page.locator('[data-nse-role="back"][data-nse-back-style="bar"]');
      await backBtn.waitFor({ state: "visible" });
      expect(await backBtn.textContent()).toContain("Workout");
      await backBtn.click();
      await backBtn.waitFor({ state: "hidden" });

      // #48: On phone 390x844, presentAsSheet presents adaptive full-width bottom-rising "stack" sheet
      await page.getByRole("button", { name: "Open Sheet" }).click();
      const stackLayer = page.locator('[data-nse-sheet-presentation="stack"]');
      await stackLayer.waitFor({ state: "visible" });
      const cardBox = await page.locator(".nse-stack-sheet-card").boundingBox();
      expect(cardBox).not.toBeNull();
      expect(cardBox!.width).toBeGreaterThanOrEqual(385);
      // Escape dismisses stack sheet
      await page.keyboard.press("Escape");
      await stackLayer.waitFor({ state: "hidden", timeout: 5_000 });

      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 45_000);

  it("verifies desktop 1280x800 metal rail over sidebarAdaptable tabs, dark scheme inheritance, classic sheet safe-area & tab viewDidAppear", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors: string[] = [];
    page.on("pageerror", err => errors.push(err.message));
    try {
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded" });
      try {
        await page.getByTestId("workout-tab").waitFor({ state: "visible", timeout: 10_000 });
      } catch (err) {
        await page.getByText("Technical details").click().catch(() => {});
        const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 1200));
        throw new Error(`workout-tab not visible (errors=${JSON.stringify(errors)}, body=${JSON.stringify(bodyText)}): ${(err as Error).message}`);
      }

      // #30: Metal titlebar splits with a sidebar rail over sidebarAdaptable NSETabViewController
      await page.waitForFunction(() => document.querySelector(".nse-app-topbar-metal")?.getAttribute("data-has-rail") === "true", null, { timeout: 5_000 });
      const railBox = await page.locator(".nse-app-topbar-metal-rail").boundingBox();
      expect(railBox).not.toBeNull();
      expect(railBox!.width).toBeGreaterThan(180);

      // Dark titlebar scheme inheritance: toolbar inside dark window resolves "dark", never forced "light"
      const toolbarScheme = await page.evaluate(() => document.querySelector('[data-nse-part="toolbar"]')?.getAttribute("data-nse-colour-scheme-resolved"));
      expect(toolbarScheme).toBe("dark");

      // #33: Switching tabs fires viewDidAppear again on return to Workout tab
      expect(await page.getByTestId("appear-count").textContent()).toBe("1");
      const sidebar = page.locator(".nse-adaptive-tab-sidebar");
      await sidebar.getByText("History", { exact: true }).click();
      await page.getByTestId("history-tab").waitFor({ state: "visible" });
      await sidebar.getByText("Workout", { exact: true }).click();
      await page.waitForFunction(() => Number(document.querySelector('[data-testid="appear-count"]')?.textContent) >= 2);

      // #11 / #14 / #48: On desktop 1280x800, presentAsSheet uses attached sheet anchored below top bar & text-align: start on <pre>
      await page.getByRole("button", { name: "Open Sheet" }).click();
      const sheetPre = page.getByTestId("sheet-pre");
      await sheetPre.waitFor({ state: "visible" });
      await page.waitForFunction(() => {
        const sheet = document.querySelector(".nse-window-sheet-backdrop > .nse-sheet");
        const bar = document.querySelector(".nse-app-topbar-metal");
        if (!sheet || !bar) return false;
        return sheet.getBoundingClientRect().top >= bar.getBoundingClientRect().bottom - 4;
      }, null, { timeout: 3_000 });
      const sheetCheck = await page.evaluate(() => {
        const sheet = document.querySelector(".nse-window-sheet-backdrop > .nse-sheet");
        const pre = document.querySelector('[data-testid="sheet-pre"]');
        const bar = document.querySelector(".nse-app-topbar-metal");
        return {
          sheetTop: sheet?.getBoundingClientRect().top ?? 0,
          barBottom: bar?.getBoundingClientRect().bottom ?? 0,
          preAlign: pre ? getComputedStyle(pre).textAlign : null,
        };
      });
      expect(sheetCheck.sheetTop).toBeGreaterThanOrEqual(sheetCheck.barBottom - 4);
      expect(sheetCheck.preAlign).toBe("start");
      await page.getByRole("button", { name: "Close Sheet" }).click();
      await sheetPre.waitFor({ state: "hidden", timeout: 5_000 });

      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 45_000);
});
