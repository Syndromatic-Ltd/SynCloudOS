/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSynWareValidator } from "../../scripts/synware/validation-core.mjs";
import { readThemeBundle } from "../../scripts/synware/theme-bundles.mjs";
import { referencedThemeIdentifiers, scopeThemeCSS } from "../../scripts/synware/theme-loading.mjs";
import { validateTheme } from "../../scripts/developer-mcp/themes.mjs";
import { synCloudOS } from "../../scripts/synware/vite-plugin.mjs";

const tempDirs: string[] = [];
const repository = resolve(import.meta.dirname, "../..");
const sdkVersion = JSON.parse(readFileSync(resolve(repository, "package.json"), "utf8")).version as string;

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("Phase 4 Beta 3 theme toolchain regressions (#15, #16, #37)", () => {
  it("#15 validation-core allows virtual:syncloudos/themes and virtual:syncloudos/typography", () => {
    const dir = makeTempDir("scos-p4-imports-");
    const entry = join(dir, "index.tsx");
    writeFileSync(
      entry,
      'import { themes } from "virtual:syncloudos/themes";\nimport { fontDeclaration } from "virtual:syncloudos/typography";\nexport default () => [themes, fontDeclaration];\n',
    );
    const schema = JSON.parse(readFileSync(resolve(repository, "src/SynCloudOS/AppSDK/manifest/synapp-manifest.schema.json"), "utf8"));
    const validator = createSynWareValidator({ schema, allowedImports: [] });
    expect(() => validator.validateImports(entry)).not.toThrow();
  });

  it("#16 app-theme gates() uses at-least-these-states, SVG data-URI accepts #id, AST handles parenthesised/typed lookup, and validate_theme recognises app themes", async () => {
    const appCss = scopeThemeCSS('[data-nse-control="tab-view"] [data-nse-part="cell"][data-nse-selected] { background: #c8102e; }', "com.example.brand", {
      layer: "nse.app-theme",
      boundary: "data-nse-app-theme",
    });
    expect(appCss).toContain(".nse\\:selected");
    expect(appCss).not.toContain(":not(.nse\\:hovered)");
    expect(appCss).not.toContain(":not(.nse\\:focused)");

    const dir = makeTempDir("scos-p4-app-theme-");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app-theme-consumer" }));
    const installed = join(dir, "node_modules/@syndromatic/syncloudos");
    mkdirSync(join(installed, "tooling"), { recursive: true });
    writeFileSync(join(installed, "package.json"), JSON.stringify({ name: "@syndromatic/syncloudos", version: sdkVersion }));
    writeFileSync(join(installed, "tooling/nse-theme-contract.json"), readFileSync(resolve(repository, "tooling/nse-theme-contract.json"), "utf8"));

    const appThemeDir = join(dir, "src/SynWare/Demo.app/Contents/Resources/Brand.scostheme");
    mkdirSync(join(appThemeDir, "Contents/Resources"), { recursive: true });
    writeFileSync(
      join(appThemeDir, "Contents/Info.ts"),
      'export default { bundleIdentifier: "com.example.brand", displayName: "Brand", version: "1.0.0", themeContractVersion: 1 };\n',
    );
    const filterSvg = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"><defs><filter id="tint"><feColorMatrix type="saturate" values="0"/></filter></defs></svg>#tint';
    writeFileSync(
      join(appThemeDir, "Contents/Resources/theme.css"),
      `[data-nse-control="tab-view"] [data-nse-part="cell"][data-nse-selected] { filter: url('${filterSvg}'); }\n`,
    );

    const bundle = readThemeBundle(appThemeDir, { kind: "app" });
    expect(bundle.theme.kind).toBe("app");

    const validated = await validateTheme({
      projectRoot: dir,
      path: "src/SynWare/Demo.app/Contents/Resources/Brand.scostheme",
    });
    expect(validated.ok).toBe(true);
    expect(validated.kind).toBe("app");
    expect(validated.errors).toEqual([]);
    expect(validated.warnings).toEqual([]);

    writeFileSync(
      join(dir, "src/main.ts"),
      'import { themes } from "virtual:syncloudos/themes";\nconst picked = (themes)["com.example.brand" as const];\nexport { picked };\n',
    );
    const selected = referencedThemeIdentifiers(dir, [bundle]);
    expect(selected.has("com.example.brand")).toBe(true);
  });

  it("#37 Vite plugin surfaces theme compile errors to dev overlay and terminal instead of serving stale theme CSS", async () => {
    const dir = makeTempDir("scos-p4-hmr-theme-");
    const themeCss = join(dir, "src/SynWare/Demo.app/Contents/Resources/Brand.scostheme/Contents/Resources/theme.css");
    mkdirSync(join(dir, "src/SynWare/Demo.app/Contents/Resources/Brand.scostheme/Contents/Resources"), { recursive: true });
    writeFileSync(join(dir, "src/SynWare/Demo.app/Contents/Info.ts"), 'export default { bundleIdentifier: "com.example.demo", displayName: "Demo", version: "1.0.0" };');
    writeFileSync(join(dir, "src/SynWare/Demo.app/Contents/index.tsx"), 'import { themes } from "virtual:syncloudos/themes"; export default function Demo() { return themes["com.example.brand"].displayName; }');
    writeFileSync(join(dir, "src/SynWare/Demo.app/Contents/Resources/Brand.scostheme/Contents/Info.ts"), 'export default { bundleIdentifier: "com.example.brand", displayName: "Brand", version: "1.0.0", themeContractVersion: 1 };');
    writeFileSync(themeCss, '[data-nse-control="tab-view"] [data-nse-part="cell"] { background: red; }\n');

    const plugin = synCloudOS({ webspringEntry: false, themesDirectory: false });
    await plugin.configResolved({ root: dir, command: "serve" });

    const wsSend = vi.fn();
    const loggerError = vi.fn();
    plugin.configureServer({
      middlewares: { use: vi.fn() },
      watcher: { add: vi.fn(), on: vi.fn(), off: vi.fn(), once: vi.fn() },
      moduleGraph: { getModuleById: vi.fn(), invalidateModule: vi.fn() },
      ws: { send: wsSend },
      config: { logger: { error: loggerError } },
    });

    writeFileSync(themeCss, ".illegal-class { background: blue; }\n");
    await plugin.handleHotUpdate({ file: themeCss });

    expect(wsSend).toHaveBeenCalledWith(expect.objectContaining({
      type: "error",
      err: expect.objectContaining({ message: expect.stringMatching(/Use contract hooks only/i) }),
    }));
    expect(loggerError).toHaveBeenCalled();
    expect(() => plugin.load("\0virtual:syncloudos/theme-style/com.example.brand.css")).toThrow(/Use contract hooks only/i);

    writeFileSync(themeCss, '[data-nse-control="tab-view"] [data-nse-part="cell"] { background: green; }\n');
    await plugin.handleHotUpdate({ file: themeCss });
    expect(plugin.load("\0virtual:syncloudos/theme-style/com.example.brand.css")).toContain("green");
  });
});
