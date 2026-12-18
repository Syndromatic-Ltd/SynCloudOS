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
  mkdirSync(join(repoRoot, ".artifacts"), { recursive: true });
  tmpDir = mkdtempSync(join(repoRoot, ".artifacts", "phase4-browser-"));
  mkdirSync(join(tmpDir, "src/SynWare/Phase4Probe.app/Contents"), { recursive: true });
  writeFileSync(
    join(tmpDir, "index.html"),
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>`,
  );
  writeFileSync(
    join(tmpDir, "src/SynWare/Phase4Probe.app/Contents/Info.ts"),
    `export default {
  bundleIdentifier: "com.example.phase4probe",
  displayName: "Phase 4 Probe",
  version: "1.0.0",
  runtime: { policy: { public: true } },
  routes: [{ path: "/phase4", primary: true }],
  webspring: { visible: true },
};\n`,
  );

  // Build an inline 128x128 SVG icon data URI to verify #11 sidebar icon capping & #5 image containment
  const bigSvg = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><rect width="128" height="128" rx="24" fill="#3a8bcb"/></svg>');

  writeFileSync(
    join(tmpDir, "src/SynWare/Phase4Probe.app/Contents/index.tsx"),
    `import React, { useState } from "react";
import { NSEApplication, NSEWindowController, NSEViewController } from "@syndromatic/syncloudos";
import {
  GroupedRow,
  GroupedRows,
  NSEAppearance,
  NSEArrayController,
  NSEButton,
  NSEImageView,
  NSELevelIndicator,
  NSEOutlineView,
  NSEPickerView,
  NSESegmentedControl,
  NSEStepper,
  NSETabViewController,
  NSETabViewItem,
  NSETableView,
  NSEToolbar,
  NSEToolbarItem,
  NSETreeController,
  nseUnowned,
} from "@syndromatic/syncloudos/nse";
import { NSEScrollView } from "@syndromatic/syncloudos/nse/scroll";

const BIG_ICON = ${JSON.stringify(bigSvg)};

class ControlsViewController extends NSEViewController {
  override title = "Controls";
  override renderView() {
    return <ControlsBody />;
  }
}

function ControlsBody() {
  const [scheme, setScheme] = useState<"light" | "dark">(() =>
    new URLSearchParams(window.location.search).get("scheme") === "dark" ? "dark" : "light",
  );
  const [seg, setSeg] = useState("all");
  const [reps, setReps] = useState(8);
  const [weight, setWeight] = useState([2, 1]);
  const [rows, setRows] = useState([
    { id: "r1", name: "Squat" },
    { id: "r2", name: "Bench" },
  ]);
  const [outlineController] = useState(() => {
    const c = new NSETreeController({
      id: "p4-browser-outline",
      owner: nseUnowned,
      content: [{ id: "g1", title: "History", children: [{ id: "h1", title: "Upper A" }] }],
      getId: (item: any) => item.id,
      getChildren: (item: any) => item.children ?? [],
      withChildren: (item: any, children: any) => ({ ...item, children: [...children] }),
    });
    c.expand("g1");
    return c;
  });
  const [tableController] = useState(() => new NSEArrayController({
    id: "p4-browser-table",
    owner: nseUnowned,
    content: rows,
    getId: (item: any) => item.id,
  }));

  return (
    <NSEScrollView style={{ blockSize: "100%", inlineSize: "100%" }}>
      <div
        data-testid="controls-root"
        data-scheme={scheme}
        style={{ display: "grid", gap: 16, padding: 16, maxInlineSize: 520 }}
      >
        <div style={{ display: "flex", gap: 8 }}>
          <NSEButton
            title={scheme === "dark" ? "Switch Light" : "Switch Dark"}
            onClick={() => setScheme((s) => (s === "dark" ? "light" : "dark"))}
          />
          <NSEButton
            title="Skip"
            alignment="justified"
            image={<span data-testid="btn-arrow">▸</span>}
            imagePosition="imageTrailing"
            style={{ inlineSize: 220 }}
          />
          <NSEButton title="Inline Strip" isBordered={false} />
        </div>

        <div data-testid="image-wrap" style={{ inlineSize: 48, blockSize: 48 }}>
          <NSEImageView src={BIG_ICON} alt="Logo" style={{ inlineSize: "100%", blockSize: "100%" }} />
        </div>

        <NSELevelIndicator
          mode="discrete"
          value={4}
          minimum={0}
          maximum={5}
          warningValue={5}
          aria-label="Weekly Goal"
        />

        <NSESegmentedControl
          aria-label="Filter Mode"
          segmentStyle="texturedRounded"
          controlSize="small"
          items={[
            { id: "all", label: "All" },
            { id: "push", label: "Push" },
            { id: "pull", label: "Pull" },
          ]}
          selection={{ mode: "select-one", selectedIds: new Set([seg]) }}
          onSelectionChange={(sel) => {
            const first = sel.selectedIds.values().next().value;
            if (first) setSeg(first);
          }}
        />

        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <NSEStepper
            aria-label="Reps"
            controlSize="large"
            value={reps}
            minimum={1}
            maximum={20}
            step={1}
            onValueChange={(v) => setReps(v)}
          />
          <span data-testid="reps-value">{reps}</span>
        </div>

        <NSEPickerView
          aria-label="Weight Drum"
          selectedRows={weight}
          onSelectionChange={setWeight}
          components={[
            { id: "kg", label: "Weight", rows: ["60", "65", "70", "75", "80"], unit: "kg" },
            { id: "frac", label: "Half", rows: [".0", ".5"] },
          ]}
        />
        <span data-testid="picker-value">{weight.join(",")}</span>

        <GroupedRows title="Summary" footer="All sets logged">
          <GroupedRow leading="Volume" trailing="1,200 kg" />
          <GroupedRow leading="Duration" trailing="42 min" />
        </GroupedRows>

        <NSEOutlineView
          aria-label="Paneless Outline"
          controller={outlineController}
          labelForItem={(item: any) => item.title}
          selectionHighlightStyle="sourceList"
          drawsBackground={false}
          viewportBlockSize="content"
          delegate={{
            isGroupItem: (_id: any, item: any) => Boolean(item.children?.length),
          }}
        />

        <NSETableView
          aria-label="Exercises Table"
          adapter={{ controller: tableController, idForItem: (r: any) => r.id, labelForItem: (r: any) => r.name }}
          viewportBlockSize="content"
          columns={[{ id: "name", title: "Exercise", value: (r: any) => r.name, width: { min: 80, ideal: 180, max: 320 } }]}
          rowMenu={(r: any) => [{ id: "del", title: "Delete " + r.name, onSelect: () => setRows((prev) => prev.filter((x) => x.id !== r.id)) }]}
          trailingSwipeActions={(r: any) => [{ id: "rm", title: "Remove", role: "destructive", onTrigger: () => setRows((prev) => prev.filter((x) => x.id !== r.id)) }]}
          reorderable
          onMove={(from: number, to: number) => {
            setRows((prev) => {
              const copy = [...prev];
              const [moved] = copy.splice(from, 1);
              if (moved) copy.splice(to, 0, moved);
              return copy;
            });
          }}
        />
      </div>
    </NSEScrollView>
  );
}

class SecondaryViewController extends NSEViewController {
  override title = "History";
  override renderView() {
    return <div data-testid="history-tab">History Tab</div>;
  }
}

class Phase4TabsController extends NSETabViewController {
  constructor(owner: NSEWindowController) {
    super({ owner, tabStyle: "sidebarAdaptable" });
    this.addTabViewItem(new NSETabViewItem({
      identifier: "controls",
      label: "Controls",
      image: { kind: "vector", path: BIG_ICON },
      viewController: this.addChild(ControlsViewController),
    }));
    this.addTabViewItem(new NSETabViewItem({
      identifier: "history",
      label: "History",
      image: { kind: "vector", path: BIG_ICON },
      viewController: this.addChild(SecondaryViewController),
    }));
  }
}

class Phase4WindowController extends NSEWindowController {
  override windowDidLoad() {
    const win = this.window;
    win.title = "Phase 4 Probe";
    win.styleMask = ["titled", "closable", "resizable", "texturedBackground", "fullSizeContentView"];
    win.titlebarPresentation = "attached";
    win.toolbarStyle = "unified";
    const dark = new URLSearchParams(window.location.search).get("scheme") === "dark";
    win.appearance = new NSEAppearance(dark ? "dark" : "light");
    win.toolbar = new NSEToolbar({
      identifier: "phase4-toolbar",
      displayMode: "labelOnly",
      items: [
        {
          kind: "action",
          id: "export-log",
          label: "Export Log",
          onAction: () => undefined,
        },
      ],
      defaultItemIdentifiers: ["export-log"],
    });
    this.contentViewController = new Phase4TabsController(this);
  }
}

export default class Phase4ProbeApplication extends NSEApplication {
  static override mainWindow = Phase4WindowController;
}
`,
  );

  writeFileSync(
    join(tmpDir, "src/main.tsx"),
    `import "@syndromatic/syncloudos/nse/styles.css";
import "@syndromatic/syncloudos/nse/themes/atmo/styles.css";
import "@syndromatic/syncloudos/browser/styles.css";
import { mountSynCloudOS } from "@syndromatic/syncloudos/browser";
void mountSynCloudOS({
  element: document.getElementById("root")!,
  application: { bundleIdentifier: "com.example.phase4probe", frame: "fullscreen" },
  authentication: "disabled",
});\n`,
  );

  await viteBuild({
    configFile: false,
    root: tmpDir,
    logLevel: "error",
    plugins: [react(), synCloudOS({ webspringEntry: false, themesDirectory: false }), localSdkFallbackPlugin()],
    build: { outDir: "dist", emptyOutDir: true },
  });

  const distDir = join(tmpDir, "dist");
  server = createServer((req, res) => {
    const cleanUrl = (req.url || "/").split("?")[0]!;
    let filePath = join(distDir, cleanUrl === "/" ? "index.html" : cleanUrl);
    if (!existsSync(filePath)) filePath = join(distDir, "index.html");
    const ext = extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME[ext] ?? "application/octet-stream" });
    res.end(readFileSync(filePath));
  });
  await new Promise<void>((resolvePromise) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      port = typeof address === "object" && address ? address.port : 0;
      resolvePromise();
    });
  });
  browser = await chromium.launch({ headless: true });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  server?.close();
  if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
});

describe("Phase 4 controls & Atmo visual geometry in real Chromium", () => {
  for (const viewport of [
    { name: "desktop-1280x800", width: 1280, height: 800, isDesktop: true },
    { name: "mobile-390x844", width: 390, height: 844, isDesktop: false },
  ]) {
    for (const scheme of ["light", "dark"] as const) {
      it(`verifies Phase 4 controls at ${viewport.name} in ${scheme} mode`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          colorScheme: scheme,
        });
        const page = await context.newPage();
        const errors: string[] = [];
        page.on("pageerror", (err) => errors.push(err.message));
        page.on("console", (msg) => {
          if (msg.type() === "error") errors.push(msg.text());
        });

        await page.goto(`http://127.0.0.1:${port}/?scheme=${scheme}`, { waitUntil: "domcontentloaded" });
        try {
          await page.locator('[data-testid="controls-root"]').waitFor({ state: "visible", timeout: 10_000 });
        } catch (err) {
          const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 1200));
          throw new Error(`controls-root not visible (errors=${JSON.stringify(errors)}, body=${JSON.stringify(bodyText)}): ${(err as Error).message}`);
        }

        // #5 NSEImageView: no default zoom controls, inner img contained in 48x48 box
        const imgCheck = await page.evaluate(() => {
          const wrap = document.querySelector('[data-testid="image-wrap"]')!;
          const view = wrap.querySelector('[data-nse-control="image-view"]')!;
          const img = view.querySelector("img")!;
          const controls = view.querySelector('[data-nse-part="accessory"]');
          const wrapRect = wrap.getBoundingClientRect();
          const imgRect = img.getBoundingClientRect();
          return {
            hasControls: Boolean(controls),
            imgW: imgRect.width,
            imgH: imgRect.height,
            wrapW: wrapRect.width,
            wrapH: wrapRect.height,
          };
        });
        expect(imgCheck.hasControls).toBe(false);
        expect(imgCheck.imgW).toBeLessThanOrEqual(imgCheck.wrapW + 1);
        expect(imgCheck.imgH).toBeLessThanOrEqual(imgCheck.wrapH + 1);

        // #6 labelOnly toolbar item does not collapse to 26px
        const exportBtn = page.locator('[data-nse-control="toolbar"] button', { hasText: "Export Log" }).first();
        if (await exportBtn.isVisible()) {
          const box = await exportBtn.boundingBox();
          expect(box?.width ?? 0).toBeGreaterThanOrEqual(56);
        }

        // #11 Desktop sidebar: icon capped <= 28px, dark surface in dark mode
        if (viewport.isDesktop) {
          const sidebarCheck = await page.evaluate(() => {
            const sidebar = document.querySelector('[data-nse-control="outline-view"][data-nse-selection-highlight-style="sourceList"]');
            const vev = sidebar?.closest('[data-nse-control="visual-effect-view"][data-nse-material="metal"]') as HTMLElement | null;
            const icon = sidebar?.querySelector("img") as HTMLImageElement | null;
            return {
              iconWidth: icon?.getBoundingClientRect().width ?? 0,
              iconHeight: icon?.getBoundingClientRect().height ?? 0,
              metalBg: vev ? getComputedStyle(vev).getPropertyValue("--nse-sidebar-metal-bg") : "",
            };
          });
          if (sidebarCheck.iconWidth > 0) {
            expect(sidebarCheck.iconWidth).toBeLessThanOrEqual(28);
            expect(sidebarCheck.iconHeight).toBeLessThanOrEqual(28);
          }
          if (scheme === "dark" && sidebarCheck.metalBg) {
            expect(sidebarCheck.metalBg).toContain("#3a3d44");
          }
        }

        // #12 NSELevelIndicator discrete: overflow hidden & non-zero height
        const meterCheck = await page.evaluate(() => {
          const meter = document.querySelector('meter[data-nse-control="level-indicator"][data-nse-type="discrete"]') as HTMLElement;
          const style = getComputedStyle(meter);
          const rect = meter.getBoundingClientRect();
          return { overflow: style.overflow, width: rect.width, height: rect.height };
        });
        expect(meterCheck.overflow).toBe("hidden");
        expect(meterCheck.width).toBeGreaterThan(40);
        expect(meterCheck.height).toBeGreaterThanOrEqual(10);

        // #13 NSESegmentedControl select-one texturedRounded does not squish to 17px
        const segCheck = await page.evaluate(() => {
          const cells = Array.from(document.querySelectorAll('[data-nse-control="segmented-control"][data-nse-segment-style="texturedRounded"] [data-nse-part="cell"]'));
          return cells.map((el) => el.getBoundingClientRect().height);
        });
        expect(segCheck.length).toBe(3);
        for (const h of segCheck) expect(h).toBeGreaterThanOrEqual(26);

        // #18 NSEStepper large horizontal touch size + interactive click
        const stepperBezel = page.locator('[data-nse-control="stepper"][data-nse-orientation="horizontal"] > [data-nse-part="bezel"]');
        const stepperBox = await stepperBezel.boundingBox();
        expect(stepperBox?.height ?? 0).toBeGreaterThanOrEqual(42);
        expect(stepperBox?.width ?? 0).toBeGreaterThanOrEqual(88);
        await page.locator('[data-nse-control="stepper"] [data-nse-part="increment"]').click();
        expect(await page.locator('[data-testid="reps-value"]').textContent()).toBe("9");

        // #21 NSEPickerView renders 3D drum & updates on keyboard arrow
        const picker = page.locator('[data-nse-control="picker-view"]');
        const pickerBox = await picker.boundingBox();
        expect(pickerBox?.height ?? 0).toBeGreaterThanOrEqual(160);
        const firstColumn = picker.locator('[role="spinbutton"]').first();
        await firstColumn.focus();
        await firstColumn.press("ArrowDown");
        expect(await page.locator('[data-testid="picker-value"]').textContent()).toBe("3,1");

        // #28 & #36 NSEButton alignment="justified" & borderless inline button
        const buttonCheck = await page.evaluate(() => {
          const skip = document.querySelector('[data-nse-control="button"][data-nse-alignment="justified"]') as HTMLElement;
          const title = skip.querySelector('[data-nse-part="title"]') as HTMLElement;
          const arrow = skip.querySelector('[data-testid="btn-arrow"]') as HTMLElement;
          const borderless = document.querySelector('[data-nse-control="button"][data-nse-bordered="false"]') as HTMLElement;
          const bStyle = getComputedStyle(borderless);
          return {
            titleLeft: title.getBoundingClientRect().left,
            arrowLeft: arrow.getBoundingClientRect().left,
            borderlessBg: bStyle.backgroundColor,
            borderlessBorderImage: bStyle.borderImageSource,
          };
        });
        expect(buttonCheck.arrowLeft).toBeGreaterThan(buttonCheck.titleLeft + 80);
        expect(buttonCheck.borderlessBg).toBe("rgba(0, 0, 0, 0)");
        expect(buttonCheck.borderlessBorderImage).toBe("none");

        // #41 Pane-less outline view draws transparent background
        const panelessBg = await page.evaluate(() => {
          const outline = document.querySelector('[data-nse-control="outline-view"][data-nse-draws-background="false"]') as HTMLElement;
          return getComputedStyle(outline).backgroundColor;
        });
        expect(panelessBg).toBe("rgba(0, 0, 0, 0)");

        expect(errors).toEqual([]);
        await context.close();
      }, 60_000);
    }
  }
});
