/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, describe, expect, it } from "vitest";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { errorCatalogue } from "../../src/SynCloudOS/ErrorManager/errorCatalogue";
import { scaffold, validateProject, explainError } from "../../scripts/developer-mcp/tools.mjs";
import { runLaunchCheck, runBrowserLaunchCheck } from "../../scripts/developer-mcp/launch-check.mjs";
import { auditSynWareIdioms } from "../../scripts/synware/idiom-audit.mjs";

const repository = resolve(import.meta.dirname, "../..");
const sdkVersion: string = JSON.parse(readFileSync(resolve(repository, "package.json"), "utf8")).version;
const createdDirs: string[] = [];

function createTempProject() {
  const project = mkdtempSync(resolve(tmpdir(), "syncloudos-phase5-"));
  createdDirs.push(project);
  const put = (path: string, text: string) => {
    const file = resolve(project, path);
    mkdirSync(resolve(file, ".."), { recursive: true });
    writeFileSync(file, text);
  };
  put("package.json", JSON.stringify({ name: "phase5-consumer", version: "1.0.0", dependencies: { "@syndromatic/syncloudos": sdkVersion } }));
  put("vite.config.ts", 'import { synCloudOS } from "@syndromatic/syncloudos/vite"; export default { plugins: [synCloudOS({ appsDirectory: "src/SynWare", webspringEntry: false })] };');
  put("node_modules/@syndromatic/syncloudos/package.json", JSON.stringify({
    name: "@syndromatic/syncloudos",
    version: sdkVersion,
    exports: { ".": { types: "./index.d.ts" }, "./sdk": { types: "./sdk.d.ts" }, "./nse": { types: "./nse.d.ts" }, "./nse/controls": { types: "./nse-controls.d.ts" } },
  }));
  mkdirSync(resolve(project, "node_modules/@syndromatic/syncloudos/tooling"), { recursive: true });
  cpSync(resolve(repository, "src/SynCloudOS/AppSDK/manifest/synapp-manifest.schema.json"), resolve(project, "node_modules/@syndromatic/syncloudos/tooling/manifest.schema.json"));
  put("node_modules/@syndromatic/syncloudos/tooling/error-catalogue.json", JSON.stringify(errorCatalogue));
  return { project, put };
}

afterEach(() => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Phase 5 — Beta 3 Developer MCP & Validator DX", () => {
  it("#7: scaffold interpolates the application name instead of hardcoding SearchView / SearchViewController", async () => {
    const { project } = createTempProject();
    const created = await scaffold({ projectRoot: project, name: "Vitalica", bundleIdentifier: "com.example.vitalica", route: "/vitalica" });
    expect(created.createdPaths).toContain("src/SynWare/Vitalica.app/Contents/Views/VitalicaView.tsx");
    expect(created.createdPaths.some((p: string) => p.includes("SearchView"))).toBe(false);
    const entryText = readFileSync(resolve(project, "src/SynWare/Vitalica.app/Contents/index.tsx"), "utf8");
    const viewText = readFileSync(resolve(project, "src/SynWare/Vitalica.app/Contents/Views/VitalicaView.tsx"), "utf8");
    expect(entryText).toContain("export class VitalicaViewController extends NSEViewController");
    expect(entryText).toContain('import { VitalicaView } from "./Views/VitalicaView";');
    expect(entryText).not.toContain("SearchViewController");
    expect(viewText).toContain("export function VitalicaView(");
    expect(viewText).toContain('import type { VitalicaViewController } from "../index";');
  });

  it("#9: launch check ignores enclosing role=group toolbar wrapper around application-menu button", async () => {
    const { project, put } = createTempProject();
    rmSync(resolve(project, "vite.config.ts"), { force: true });
    for (const name of ["vite", "jsdom"]) symlinkSync(resolve(repository, "node_modules", name), resolve(project, "node_modules", name), "junction");
    put("index.html", '<!doctype html><div id="root"></div><script type="module" src="/src/main.ts"></script>\n');
    put("src/main.ts", [
      'document.getElementById("root")!.innerHTML = `',
      '  <div data-nse-control="window">',
      '    <header data-nse-part="header" data-nse-chrome="true">',
      '      <div role="toolbar" data-nse-control="toolbar">',
      '        <span role="group" data-nse-toolbar-item-id="applicationMenu">',
      '          <button type="button" aria-label="Application Menu">Menu</button>',
      '        </span>',
      '      </div>',
      '    </header>',
      '  </div>`;',
    ].join("\n"));
    const report = await runLaunchCheck(project);
    expect(report.ran).toBe(true);
    expect(report.findings.filter((f: { rule: string }) => f.rule === "idiom.duplicate-window-action")).toEqual([]);
  }, 60000);

  it("#20: idiom.duplicate-chrome exempts titlebar accessory views and non-structural div classes containing 'titlebar'", () => {
    const { project, put } = createTempProject();
    put("src/SynWare/Demo.app/Contents/Info.ts", 'export default { bundleIdentifier: "com.example.demo", displayName: "Demo", version: "1.0.0" };');
    put("src/SynWare/Demo.app/Contents/index.tsx", [
      'import { NSEApplication, NSETitlebarAccessoryViewController } from "@syndromatic/syncloudos";',
      'import { NSEToolbarItem } from "@syndromatic/syncloudos/nse";',
      'export class SearchAccessory extends NSETitlebarAccessoryViewController {',
      '  override renderView() {',
      '    return <header className="app-titlebar-accessory"><div className="synlift-titlebar-tools">Tools</div></header>;',
      '  }',
      '}',
      'export function HelperTools() {',
      '  return <div className="synlift-titlebar-tools">Inline Tools</div>;',
      '}',
      'export default class DemoApp extends NSEApplication {',
      '  readonly item = NSEToolbarItem.applicationMenu("gear");',
      '}',
    ].join("\n"));
    const result = auditSynWareIdioms({
      root: project,
      sdkRoot: resolve(project, "node_modules/@syndromatic/syncloudos"),
      applications: [{ directory: resolve(project, "src/SynWare/Demo.app"), bundleIdentifier: "com.example.demo", manifest: {} }],
    });
    expect(result.findings.filter((f: { rule: string }) => f.rule === "idiom.duplicate-chrome")).toEqual([]);
  });

  it("#27: idiom.unused-resource scans @font-face CSS url() references and supports path-naming opt-outs", () => {
    const { project, put } = createTempProject();
    put("src/SynWare/Fonts.app/Contents/Info.ts", 'export default { bundleIdentifier: "com.example.fonts", displayName: "Fonts", version: "1.0.0" };');
    put("src/SynWare/Fonts.app/Contents/Resources/Fonts/Display-Regular.woff2", "fake-woff2-bytes");
    put("src/SynWare/Fonts.app/Contents/Resources/Icons/DynamicBadge.png", "fake-png-bytes");
    put("src/SynWare/Fonts.app/Contents/Styles/fonts.css", [
      "@font-face {",
      '  font-family: "Display";',
      '  src: url("../Resources/Fonts/Display-Regular.woff2") format("woff2");',
      "}",
    ].join("\n"));
    put("src/SynWare/Fonts.app/Contents/index.tsx", [
      "// syncloudos-allow idiom.unused-resource: DynamicBadge.png is resolved dynamically at runtime",
      'import { NSEApplication } from "@syndromatic/syncloudos";',
      'import { NSEToolbarItem } from "@syndromatic/syncloudos/nse";',
      'export default class FontsApp extends NSEApplication {',
      '  readonly item = NSEToolbarItem.applicationMenu("gear");',
      '}',
    ].join("\n"));
    const result = auditSynWareIdioms({
      root: project,
      sdkRoot: resolve(project, "node_modules/@syndromatic/syncloudos"),
      applications: [{ directory: resolve(project, "src/SynWare/Fonts.app"), bundleIdentifier: "com.example.fonts", manifest: {} }],
    });
    expect(result.findings.filter((f: { rule: string }) => f.rule === "idiom.unused-resource")).toEqual([]);
    expect(result.idiomAudit.optOuts.some((o: { rule: string; suppressed: number }) => o.rule === "idiom.unused-resource" && o.suppressed === 1)).toBe(true);
  });

  it("#23: fast getComputedStyle custom-property reads complete quickly, timeout diagnostics name pending work, and explain_error resolves LAUNCH_TIMEOUT", async () => {
    const { project, put } = createTempProject();
    rmSync(resolve(project, "vite.config.ts"), { force: true });
    for (const name of ["vite", "jsdom"]) symlinkSync(resolve(repository, "node_modules", name), resolve(project, "node_modules", name), "junction");
    put("index.html", '<!doctype html><div id="root"></div><script type="module" src="/src/main.ts"></script>\n');
    put("src/main.ts", [
      'const style = document.createElement("style");',
      'const rules = [":root { --nse-atmo-accent: #22aa55; --nse-colour-accent: var(--nse-atmo-accent); }"];',
      'for (let i = 0; i < 600; i++) rules.push(`[data-nse-control="button"][data-idx="${i}"]:not([disabled]):where(.x-${i}) { color: red; }`);',
      'style.textContent = rules.join("\\n");',
      'document.head.appendChild(style);',
      'const el = document.getElementById("root")!;',
      'let resolved = "";',
      'for (let i = 0; i < 500; i++) resolved = getComputedStyle(el).getPropertyValue("--nse-colour-accent");',
      'if (resolved !== "#22aa55") throw new Error("Unexpected token: " + resolved);',
      'el.textContent = resolved;',
    ].join("\n"));
    const started = Date.now();
    const fastReport = await runLaunchCheck(project);
    const elapsedMs = Date.now() - started;
    expect(fastReport.ran).toBe(true);
    expect(fastReport.findings).toEqual([]);
    expect(elapsedMs).toBeLessThan(15000);

    put("src/main.ts", [
      'function stuckLoop() { requestAnimationFrame(stuckLoop); }',
      'stuckLoop();',
      'await new Promise(() => {});',
    ].join("\n"));
    const prevTimeout = process.env.SYNCLOUDOS_LAUNCH_TIMEOUT_MS;
    process.env.SYNCLOUDOS_LAUNCH_TIMEOUT_MS = "1600";
    try {
      const timeoutReport = await runLaunchCheck(project);
      expect(timeoutReport.ran).toBe(true);
      const failed = timeoutReport.findings.find((f: { rule: string }) => f.rule === "launch.failed");
      expect(failed?.message).toContain("LAUNCH_TIMEOUT");
      expect(failed?.message).toContain("phase: loading-entry");
      expect(failed?.message).toContain("rAF:");
      const explained = await explainError({ projectRoot: project, query: failed!.message });
      expect(explained.matches[0]?.code).toBe("LAUNCH_TIMEOUT");
    } finally {
      if (prevTimeout === undefined) delete process.env.SYNCLOUDOS_LAUNCH_TIMEOUT_MS;
      else process.env.SYNCLOUDOS_LAUNCH_TIMEOUT_MS = prevTimeout;
    }
  }, 60000);

  it("#8: real Chromium browserLaunch verifies desktop & mobile bounds and flags zero-bound collapsed layouts", async () => {
    const { project, put } = createTempProject();
    rmSync(resolve(project, "vite.config.ts"), { force: true });
    symlinkSync(resolve(repository, "node_modules/vite"), resolve(project, "node_modules/vite"), "junction");
    put("index.html", '<!doctype html><html><body style="margin:0"><div id="root"></div><script type="module" src="/src/main.ts"></script></body></html>\n');
    put("src/main.ts", [
      'const root = document.getElementById("root")!;',
      'root.innerHTML = `<div data-nse-control="window" style="width:100vw;height:100vh;">Ready</div>`;',
    ].join("\n"));
    const okReport = await runBrowserLaunchCheck(project);
    expect(okReport.ran).toBe(true);
    expect(okReport.findings).toEqual([]);
    expect(okReport.viewports).toHaveLength(2);
    expect(okReport.viewports[0].primaryRect.width).toBe(1280);
    expect(okReport.viewports[1].primaryRect.width).toBe(390);

    put("src/main.ts", 'document.getElementById("root")!.innerHTML = `<div data-nse-control="window" style="width:0;height:0;"></div>`;\n');
    const badReport = await validateProject({ projectRoot: project, typescript: false, idioms: false, launch: false, browserLaunch: true });
    expect(badReport.browserLaunch.ran).toBe(true);
    expect(badReport.ok).toBe(false);
    expect(badReport.findings.some((f: { rule: string }) => f.rule === "browser.launch.layout")).toBe(true);

    put("src/main.ts", [
      'document.getElementById("root")!.innerHTML = `<div data-nse-control="window" style="width:100vw;height:100vh;"><div data-nse-control="box" style="width:60px"><span data-nse-part="title" style="white-space:nowrap">Far too long for its box</span></div></div>`;',
      'console.error("fixture failure");',
    ].join("\n"));
    const checkedReport = await runBrowserLaunchCheck(project);
    expect(checkedReport.viewports.map((viewport: { name: string; width: number }) => [viewport.name, viewport.width])).toEqual([["desktop", 1280], ["mobile", 390]]);
    expect(checkedReport.findings.some((f: { rule: string; message: string }) => f.rule === "browser.launch.error" && f.message.includes("fixture failure"))).toBe(true);
    expect(checkedReport.findings.find((f: { rule: string }) => f.rule === "text.overflow")).toMatchObject({ severity: "warning", message: expect.stringContaining("[desktop 1280x800]") });
  }, 90000);
});
