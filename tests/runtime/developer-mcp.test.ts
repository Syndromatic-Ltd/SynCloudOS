/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
import { inspectProject, lookupSdk, validateProject, scaffold, explainError } from "../../scripts/developer-mcp/tools.mjs";
import { guidelineTopics } from "../../scripts/developer-mcp/guidelines.mjs";
import { hostEntryFor, runLaunchCheck } from "../../scripts/developer-mcp/launch-check.mjs";
import { errorCatalogue } from "../../src/SynCloudOS/ErrorManager/errorCatalogue";
import { parseManifest } from "../../scripts/synware/validation-core.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { writeDeveloperMcpPackage, writeDeveloperSdkData } from "../../scripts/developer-mcp/build-package.mjs";
import { discoverSynWareProject } from "../../scripts/synware/vite-plugin.mjs";
import { servePages } from "../fixtures/developer-mcp/serve-pages.mjs";

const repository = resolve(import.meta.dirname, "../..");
const sdkVersion: string = JSON.parse(readFileSync(resolve(repository, "package.json"), "utf8")).version;
let project: string;
function put(path: string, text: string) { const file = resolve(project, path); mkdirSync(resolve(file, ".."), { recursive: true }); writeFileSync(file, text); }
beforeEach(() => {
  project = mkdtempSync(resolve(tmpdir(), "syncloudos-mcp-test-"));
  put("package.json", JSON.stringify({ name: "consumer", version: "2.3.4", dependencies: { "@syndromatic/syncloudos": sdkVersion } }));
  put("vite.config.ts", 'import { synCloudOS } from "@syndromatic/syncloudos/vite"; export default {plugins:[synCloudOS({appsDirectory:"applications",webspringEntry:false})]};');
  put("node_modules/@syndromatic/syncloudos/package.json", JSON.stringify({ name: "@syndromatic/syncloudos", version: sdkVersion, exports: { ".": { types: "./index.d.ts" }, "./sdk": { types: "./sdk.d.ts" }, "./nse": { types: "./nse.d.ts" }, "./nse/controls": { types: "./nse-controls.d.ts" }, "./nse/styles.css": "./nse/styles.css" } }));
  const sdk = resolve(project, "node_modules/@syndromatic/syncloudos");
  cpSync(resolve(repository, "tests/fixtures/developer-mcp/sdk.d.ts"), resolve(sdk, "sdk.d.ts"));
  put("node_modules/@syndromatic/syncloudos/index.d.ts", "export declare const SCOS: { app: { bundleIdentifier: string; displayName: string; version: string } };\n");
  mkdirSync(resolve(sdk, "tooling"));
  cpSync(resolve(repository, "src/SynCloudOS/AppSDK/manifest/synapp-manifest.schema.json"), resolve(sdk, "tooling/manifest.schema.json"));
  put("node_modules/@syndromatic/syncloudos/tooling/error-catalogue.json", JSON.stringify(errorCatalogue));
  put("node_modules/@syndromatic/syncloudos/tooling/build-receipt.json", '{"commit":"fixture"}');
  put("node_modules/@syndromatic/syncloudos/docs/framework/sdk.md", '# SDK\n\n## createSynWare\n\nUse createSynWare to define an application.\n');
});
afterEach(() => rmSync(project, { recursive: true, force: true }));
describe("developer MCP tools", () => {
  it("accepts an installed SDK on the same release line when run from a framework checkout", async () => {
    const sdkManifest = resolve(project, "node_modules/@syndromatic/syncloudos/package.json");
    const manifest = JSON.parse(readFileSync(sdkManifest, "utf8"));
    const [base, tag] = sdkVersion.split("-");
    const tagName = (tag ?? "beta.1").split(".")[0];
    writeFileSync(sdkManifest, JSON.stringify({ ...manifest, version: `${base}-${tagName}.0` }));
    await expect(inspectProject({ projectRoot: project })).resolves.toMatchObject({ projectRoot: project });
    writeFileSync(sdkManifest, JSON.stringify({ ...manifest, version: "0.0.1" }));
    await expect(inspectProject({ projectRoot: project })).rejects.toThrow(/requires installed SDK/u);
  });
  it("finds project roots, installed receipts and static Vite options", async () => {
    mkdirSync(resolve(project, "nested"));
    const result = await inspectProject({ projectRoot: resolve(project, "nested") });
    expect(result.projectRoot).toBe(project);
    expect(result.sdk.version).toBe(sdkVersion);
    expect(result.sdk.buildReceipt.commit).toBe("fixture");
    expect(result.vite.options.appsDirectory).toBe("applications");
    expect(result.shell.enabled).toBe(false);
  });
  it("resolves explicit Info.ts consistently with the plugin and validator", async () => {
    put("applications/NSEControlGallery.app/Contents/index.tsx", '// syncloudos-allow idiom.application-menu: test fixture\nexport default function Gallery() { return null; }');
    put("applications/NSEControlGallery.app/Contents/Info.ts", 'export default { bundleIdentifier: "com.example.NSEControlGallery", displayName: "NSE Control Gallery", version: "1.0.0" };');
    const inspected = await inspectProject({ projectRoot: project });
    expect(inspected.bundles[0].resolvedManifest).toMatchObject({ bundleIdentifier: "com.example.NSEControlGallery", displayName: "NSE Control Gallery", version: "1.0.0", schemaVersion: 1 });
    const validated = await validateProject({ projectRoot: project, typescript: false });
    expect(validated.ok).toBe(true);
    expect(validated.bundles[0].manifest).toEqual(inspected.bundles[0].resolvedManifest);
    const plugin = discoverSynWareProject(project, { appsDirectory: "applications", webspringEntry: false });
    expect(plugin.bundles[0].manifest).toEqual(inspected.bundles[0].resolvedManifest);
  });
  it.each(["preferencePane", "widget", "integration"])("scaffolds and validates %s", async kind => {
    await scaffold({ projectRoot: project, name: "Latest", kind, owners: ["com.example.notes"] });
    expect((await inspectProject({ projectRoot: project })).folders).toHaveLength(1);
    expect((await validateProject({ projectRoot: project, typescript: false })).ok).toBe(true);
  });
  it("scaffolds the Webspring as Info.ts and a WSApplication subclass", async () => {
    put("vite.config.ts", 'import { synCloudOS } from "@syndromatic/syncloudos/vite"; export default {plugins:[synCloudOS({appsDirectory:"applications"})]};');
    const result = await scaffold({ projectRoot: project, kind: "webspring", name: "Example Site", organisation: "org.example" });
    expect(result.createdPaths).toEqual(["src/Webspring/Contents/Info.ts", "src/Webspring/Contents/index.tsx"]);
    expect(readFileSync(resolve(project, "src/Webspring/Contents/Info.ts"), "utf8")).toContain('bundleIdentifier: "org.example.example-site"');
    expect(readFileSync(resolve(project, "src/Webspring/Contents/index.tsx"), "utf8")).toContain("export default class ExampleSite extends WSApplication {}");
    expect((await inspectProject({ projectRoot: project })).shell).toMatchObject({ enabled: true, exists: true, info: "src/Webspring/Contents/Info.ts", infoExists: true });
    await expect(scaffold({ projectRoot: project, kind: "webspring", name: "Again" })).rejects.toThrow(/already exists/u);
  });
  it("names the class that replaces each removed Webspring helper", async () => {
    put("vite.config.ts", 'import { synCloudOS } from "@syndromatic/syncloudos/vite"; export default {plugins:[synCloudOS({appsDirectory:"applications"})]};');
    put("src/Webspring/Contents/Info.ts", 'export default { bundleIdentifier: "org.example.site", displayName: "Site", version: "1.0.0" };');
    put("src/Webspring/Contents/index.tsx", 'import { defineWebspring } from "@syndromatic/syncloudos/webspring";\nexport default defineWebspring({});');
    put("src/Widgets/News.widget/index.tsx", 'import { defineWidget } from "@syndromatic/syncloudos";\nexport default class News {}\nvoid defineWidget;');
    const { findings } = await validateProject({ projectRoot: project, typescript: false, idioms: false });
    const retired = findings.filter((finding: { rule: string }) => finding.rule === "synware.retired");
    expect(retired.map((finding: { message: string }) => finding.message)).toEqual([
      expect.stringMatching(/defineWidget was removed: default-export a WSWidget subclass/u),
      expect.stringMatching(/defineWebspring was removed: .*WSApplication subclass/u),
    ]);
    put("node_modules/@syndromatic/syncloudos/sdk.d.ts", "export declare class WSApplication {}\nexport declare function createWebspring(input: unknown): unknown;\n");
    const lookup = await lookupSdk({ projectRoot: project, entry: "sdk", query: "defineWebspring" });
    expect(lookup.retired).toMatchObject({ name: "defineWebspring", replacements: ["WSApplication", "createWebspring"] });
    expect(lookup.symbols.map((symbol: { name: string }) => symbol.name).sort()).toEqual(["WSApplication", "createWebspring"]);
  });
  it("lists entries and returns signatures, JSDoc and relevant offline sections", async () => {
    expect((await lookupSdk({ projectRoot: project })).entries).toContain("sdk");
    const result = await lookupSdk({ projectRoot: project, entry: "sdk", query: "createSynWre" });
    expect(result.symbols[0].name).toBe("createSynWare");
    expect(result.symbols[0].signature).toContain("options:");
    expect(result.symbols[0].jsDoc).toContain("runnable SynWare");
    expect(result.docs[0].text).toContain("define an application");
    expect((await lookupSdk({ projectRoot: project, entry: "sdk", query: "noSuchUnrelatedSymbol" })).symbols).toEqual([]);
  });
  it.each(["application menu", "settings", "preferences", "account"])("prioritises the public application-menu entry and example for %s", async query => {
    put("node_modules/@syndromatic/syncloudos/sdk.d.ts", [
      "export declare const NSEToolbarItem: { applicationMenu(glyph: string): unknown };",
      "export declare class NSEApplication { mainMenu: unknown; }",
      "export interface NSEApplicationMenuProps { settings: unknown; }",
      "export declare function getAccountAvailability(): boolean;",
    ].join("\n"));
    put("node_modules/@syndromatic/syncloudos/docs/framework/menu.md", '# Menus\n\n## Application menu and Preferences\n\nAccount opens through System Preferences. Set the application menu toolbar item.\n\n```tsx\nconst menu = NSEToolbarItem.applicationMenu("gear");\n```\n');
    put("node_modules/@syndromatic/syncloudos/docs/framework/low-level.md", "# Low-level settings and account\n\nNSEApplicationMenuProps configures menu props.\n");
    const result = await lookupSdk({ projectRoot: project, query });
    expect(result.symbols[0].name).toBe("NSEToolbarItem");
    expect(result.symbols[1].name).toBe("NSEApplication");
    expect(result.docs[0].file).toBe("docs/framework/menu.md");
    expect(result.docs[0].text).toContain("```tsx");
  });
  it("keeps access private by default and returns host-mode next steps", async () => {
    const result = await scaffold({ projectRoot: project, bundleIdentifier: "org.example.private", name: "Private", route: "/private" });
    expect(parseManifest(resolve(project, result.createdPaths[0])).runtime?.policy?.public).toBeUndefined();
    expect(result.nextSteps.length).toBeGreaterThan(0);
  });
  it.each([true, false])("preserves an explicit public=%s policy and windowed presentation", async isPublic => {
    const policy = { public: isPublic, requiresLogin: !isPublic, requiredCapabilities: ["documents.read"], requiredAccessClasses: ["team"] };
    const result = await scaffold({ projectRoot: project, bundleIdentifier: "org.example.inspector", name: "Inspector", route: "/inspector", policy, presentation: "window" });
    expect(parseManifest(resolve(project, result.createdPaths[0])).runtime).toEqual({ policy, presentation: "window" });
    expect((await validateProject({ projectRoot: project, typescript: false })).ok).toBe(true);
  });
  it("rejects policy fields and presentations outside the installed manifest schema before writing", async () => {
    await expect(scaffold({ projectRoot: project, bundleIdentifier: "org.example.bad", name: "Bad", route: "/bad", policy: { access: "public" } })).rejects.toThrow();
    await expect(scaffold({ projectRoot: project, bundleIdentifier: "org.example.bad", name: "Bad", route: "/bad", presentation: "floating" })).rejects.toThrow();
    expect((await inspectProject({ projectRoot: project })).bundles).toEqual([]);
  });
  it.each([false, true])("adds a toolbar item only when requested (%s)", async applicationMenuToolbar => {
    const result = await scaffold({ projectRoot: project, bundleIdentifier: "org.example.primary", name: "Primary", route: "/primary", applicationMenuToolbar });
    const module = readFileSync(resolve(project, "applications/Primary.app/Contents/index.tsx"), "utf8");
    expect(module.includes('NSEToolbarItem.applicationMenu("gear")')).toBe(applicationMenuToolbar);
    expect(module.includes("static override mainWindow")).toBe(applicationMenuToolbar);
    expect(parseManifest(resolve(project, result.createdPaths[0])).runtime?.presentation).toBeUndefined();
  });
  it.each([
    ["authentication: \"disabled\", application: { bundleIdentifier: \"org.example.primary\" }", undefined, false],
    ["application: { bundleIdentifier: \"org.example.primary\" }", undefined, false],
    ["authentication: \"optional\", application: { bundleIdentifier: \"org.example.primary\", frame: \"declared\" }", "window", false],
    ["authentication: \"required\", application: { bundleIdentifier: \"org.example.primary\" }", undefined, true],
  ])("does not flag supported literal host configurations: %s", async (options, presentation, applicationMenuToolbar) => {
    await scaffold({ projectRoot: project, bundleIdentifier: "org.example.primary", name: "Primary", route: "/primary", presentation, applicationMenuToolbar });
    put("src/main.tsx", `import { mountSynCloudOS } from "@syndromatic/syncloudos/browser"; mountSynCloudOS({ ${options} });`);
    const result = await validateProject({ projectRoot: project, typescript: false });
    expect(result.host.status).toBe("checked");
    expect(result.ok).toBe(true);
  });
  it.each([
    "authentication: \"disabled\", application: { bundleIdentifier: \"org.example.primary\" }",
    "application: { bundleIdentifier: \"org.example.primary\" }",
  ])("flags a primary that requires sign-in on a host that disables it: %s", async (options) => {
    await scaffold({ projectRoot: project, bundleIdentifier: "org.example.primary", name: "Primary", route: "/primary", policy: { requiresLogin: true } });
    put("src/main.tsx", `import { mountSynCloudOS } from "@syndromatic/syncloudos/browser"; mountSynCloudOS({ ${options} });`);
    const result = await validateProject({ projectRoot: project, typescript: false, launch: false });
    expect(result.findings).toContainEqual(expect.objectContaining({ file: "applications/Primary.app/Contents/Info.ts", rule: "synware.public-policy", message: expect.stringContaining("remove requiresLogin") }));
    expect(result.ok).toBe(false);
  });
  it("does not ask a primary on a no-sign-in host to be public", async () => {
    await scaffold({ projectRoot: project, bundleIdentifier: "org.example.primary", name: "Primary", route: "/primary" });
    put("src/main.tsx", 'import { mountSynCloudOS } from "@syndromatic/syncloudos/browser"; mountSynCloudOS({ application: { bundleIdentifier: "org.example.primary" } });');
    const result = await validateProject({ projectRoot: project, typescript: false, launch: false });
    expect(result.findings.filter((finding: { rule: string }) => finding.rule === "synware.public-policy")).toEqual([]);
    expect(result.ok).toBe(true);
  });
  it("reads a top-level awaited mount whose unrelated options use shorthand properties", async () => {
    await scaffold({ projectRoot: project, bundleIdentifier: "org.example.primary", name: "Primary", route: "/primary" });
    put("src/main.tsx", "import { mountSynCloudOS } from \"@syndromatic/syncloudos/browser\"; const element = document.body, bundles = []; const host = await mountSynCloudOS({ element, bundles, application: { bundleIdentifier: \"org.example.primary\", frame: \"fullscreen\" }, authentication: \"optional\" });");
    const result = await validateProject({ projectRoot: project, typescript: false });
    expect(result.host).toMatchObject({ status: "checked", authentication: "optional", application: { bundleIdentifier: "org.example.primary", frame: "fullscreen" } });
    expect(result.findings).toEqual([]);
  });
  it("leaves a shorthand authentication or application value unresolved", async () => {
    await scaffold({ projectRoot: project, bundleIdentifier: "org.example.primary", name: "Primary", route: "/primary" });
    put("src/main.tsx", "import { mountSynCloudOS } from \"@syndromatic/syncloudos/browser\"; const authentication = \"optional\"; mountSynCloudOS({ application: { bundleIdentifier: \"org.example.primary\" }, authentication });");
    expect((await validateProject({ projectRoot: project, typescript: false })).host.status).toBe("unresolved");
  });
  it.each([
    "mountSynCloudOS(options)",
    "mountSynCloudOS({ ...options, application: { bundleIdentifier: \"org.example.primary\" }, authentication: \"optional\" })",
    "mountSynCloudOS({ application: { bundleIdentifier: primaryId }, authentication: \"optional\" })",
    "mountSynCloudOS({ application: { bundleIdentifier: \"org.example.primary\" }, authentication: auth })",
    "mountSynCloudOS({ application: { bundleIdentifier: \"org.example.primary\", frame: frameMode }, authentication: \"optional\" })",
    "mountSynCloudOS({ application: { bundleIdentifier: \"org.example.primary\", ...application }, authentication: \"optional\" })",
    "mountSynCloudOS({ application: { bundleIdentifier: \"org.example.primary\" }, authentication: { ...auth, policy: \"optional\" } })",
    "mountSynCloudOS({ application: { bundleIdentifier: \"org.example.primary\" }, authentication: \"disabled\", authentication: auth })",
    "function start(mountSynCloudOS) { mountSynCloudOS({ application: { bundleIdentifier: \"org.example.primary\" }, authentication: \"optional\" }); }",
  ])("does not guess computed host configuration: %s", async call => {
    await scaffold({ projectRoot: project, bundleIdentifier: "org.example.primary", name: "Primary", route: "/primary" });
    put("src/main.tsx", `import { mountSynCloudOS } from "@syndromatic/syncloudos/browser"; ${call};`);
    const result = await validateProject({ projectRoot: project, typescript: false });
    expect(result.host.status).toBe("unresolved");
    expect(result.findings).toEqual([]);
  });
  it("leaves ambiguous mounts unresolved and ignores unrelated similarly named functions", async () => {
    await scaffold({ projectRoot: project, bundleIdentifier: "org.example.primary", name: "Primary", route: "/primary" });
    put("src/main.tsx", "import { mountSynCloudOS } from \"@syndromatic/syncloudos/browser\"; mountSynCloudOS({ application: { bundleIdentifier: \"org.example.primary\" }, authentication: \"optional\" }); mountSynCloudOS({ shell });");
    expect((await validateProject({ projectRoot: project, typescript: false })).host.status).toBe("unresolved");
    put("src/main.tsx", "function mountSynCloudOS(options: unknown) {} mountSynCloudOS({ application: { bundleIdentifier: \"org.example.primary\" }, authentication: \"optional\" });");
    const result = await validateProject({ projectRoot: project, typescript: false });
    expect(result.host.status).toBe("not-found");
    expect(result.findings).toEqual([]);
  });
  it("reports no idiom warnings for the default class scaffold", async () => {
    await scaffold({ projectRoot: project, bundleIdentifier: "org.example.field", name: "Field", route: "/field", policy: { public: true }, applicationMenuToolbar: true });
    const result = await validateProject({ projectRoot: project, typescript: false });
    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.idiomAudit.applications).toEqual([expect.objectContaining({ bundleIdentifier: "org.example.field", classAuthoring: true, rawControls: 0, unmanagedLifecycle: 0, preferenceDocumentWrites: 0 })]);
  });
  it("allows static tables and overflow warnings but fails a renderer's raw HUD control", async () => {
    put("package.json", JSON.stringify({ name:"consumer", dependencies:{ "@syndromatic/syncloudos":sdkVersion, three:"^0.181.2" } }));
    put("applications/Lab.app/Contents/Info.ts", 'export default { bundleIdentifier: "org.example.lab", displayName: "Lab", version: "1.0.0" };');
    const application = 'import { NSEApplication } from "@syndromatic/syncloudos"; export default class Lab extends NSEApplication { mainMenu = null; }\n';
    put("applications/Lab.app/Contents/index.tsx", application + 'const view = <pre style={{overflow:"auto"}}><table><tbody><tr><td>42</td></tr></tbody></table></pre>;');
    put("samples.css", 'pre { overflow: auto; }');
    const content = await validateProject({projectRoot:project, typescript:false, launch:false});
    expect(content.ok).toBe(true);
    expect(content.idiomAudit.errors).toBe(0);
    expect(content.findings.filter((finding: { rule: string }) => finding.rule === "idiom.scroll-view")).toHaveLength(2);
    const renderer = 'import * as THREE from "three"; const renderer = new THREE.WebGLRenderer({canvas}); const view = <main><canvas /><button>Reset</button></main>;';
    put("applications/Lab.app/Contents/index.tsx", application + 'import "./Scene";');
    put("applications/Lab.app/Contents/Scene.tsx", renderer);
    const hud = await validateProject({projectRoot:project, typescript:false, launch:false});
    expect(hud.ok).toBe(false);
    expect(hud.findings).toContainEqual(expect.objectContaining({rule:"idiom.nse-controls", severity:"error"}));
    put("applications/Lab.app/Contents/Scene.tsx", renderer.replace('<button>Reset</button>', '<NSEButton title="Reset" />'));
    expect((await validateProject({projectRoot:project, typescript:false, launch:false})).ok).toBe(true);
  });
  it("fails clear-cut authoring misuse while retaining heuristic warnings", async () => {
    put("applications/Lab.app/Contents/Info.ts", 'export default { bundleIdentifier: "org.example.lab", displayName: "Lab", version: "1.0.0" } as const;\n');
    put("applications/Lab.app/Contents/index.tsx", 'import App from "../../../lib/App";\nexport default App;\n');
    put("lib/App.tsx", [
      'import { useEffect, useState } from "react";',
      'import { SCOS } from "@syndromatic/syncloudos";',
      'import "./theme.css";',
      'export default function App() {',
      '  const [count, setCount] = useState(0);',
      '  const [rows] = useState<number[]>([]);',
      '  useEffect(() => { const frame = requestAnimationFrame(() => {}); const worker = new Worker("x.js"); return () => { cancelAnimationFrame(frame); worker.terminate(); }; }, []);',
      '  useEffect(() => { SCOS.preferences.set("runs", { rows, count }); SCOS.preferences.set("theme", "light"); }, [rows, count]);',
      '  return <main><button onClick={() => setCount(count + 1)}>Run</button><input type="range" /><input type="hidden" /><select /><table onClick={() => {}} /></main>;',
      '}',
      '',
    ].join("\n"));
    put("lib/theme.css", `/* Atmo-Onyx dark palette */\n${Array.from({ length: 14 }, (_, index) => `.c${index} { color: #${String(index).padStart(3, "0")}; }`).join("\n")}\n`);
    put("src/legacy.css", ".x { background: rgb(0 0 0); }\n");
    const result = await validateProject({ projectRoot: project, typescript: false });
    expect(result.ok).toBe(false);
    expect(result.findings.some((finding: { severity?: string }) => finding.severity === "error")).toBe(true);
    expect(result.idiomAudit.errors).toBeGreaterThan(0);
    expect(result.idiomatic).toBe(false);
    const rules = result.findings.map((finding: { rule: string }) => finding.rule);
    expect(rules).toEqual(expect.arrayContaining(["idiom.cocoa-class-authoring", "idiom.nse-controls", "idiom.managed-lifecycle", "idiom.document-state", "idiom.ui-colour"]));
    expect(rules).not.toContain("idiom.atmo-appearance");
    const message = (rule: string, text: string) => result.findings.find((finding: { rule: string; message: string }) => finding.rule === rule && finding.message.includes(text));
    expect(message("idiom.cocoa-class-authoring", "2 useState")).toBeDefined();
    expect(message("idiom.nse-controls", "NSEButton")).toMatchObject({ file: "lib/App.tsx", line: 9 });
    expect(message("idiom.nse-controls", "<input>")).toBeDefined();
    expect(message("idiom.nse-controls", "NSETableView")).toBeDefined();
    expect(message("idiom.managed-lifecycle", "requestAnimationFrame")?.message).toContain("manageDisplayLink");
    expect(message("idiom.managed-lifecycle", "new Worker")?.message).toContain("managedTask");
    expect(rules.filter((rule: string) => rule === "idiom.document-state")).toHaveLength(1);
    expect(result.findings.some((finding: { file: string }) => finding.file === "src/legacy.css")).toBe(true);
    expect(result.idiomAudit.applications[0]).toMatchObject({ classAuthoring: false, stateHooks: 2, rawControls: 4, unmanagedLifecycle: 2, preferenceDocumentWrites: 1 });
    expect(result.idiomAudit.stylesheets).toMatchObject({ scanned: 2, colourLiterals: 15 });
    expect((await validateProject({ projectRoot: project, typescript: false, idioms: false })).findings).toEqual([]);
  });
  it("returns each SDK symbol once with its entries, outlining long declarations", async () => {
    const members = Array.from({ length: 40 }, (_, index) => "  /** Member " + index + ". */\n  member" + index + "(value: string): string;").join("\n");
    put("node_modules/@syndromatic/syncloudos/shared.d.ts", "export declare class Widget {\n" + members + "\n  private secret;\n}\nexport declare function makeWidget(): Widget;\n");
    put("node_modules/@syndromatic/syncloudos/a.d.ts", 'export * from "./shared";\n');
    put("node_modules/@syndromatic/syncloudos/b.d.ts", 'export * from "./shared";\n');
    put("node_modules/@syndromatic/syncloudos/package.json", JSON.stringify({ name: "@syndromatic/syncloudos", version: sdkVersion, exports: { "./a": { types: "./a.d.ts" }, "./b": { types: "./b.d.ts" } } }));
    const result = await lookupSdk({ projectRoot: project, query: "Widget" });
    const widget = result.symbols.filter((symbol: { name: string }) => symbol.name === "Widget");
    expect(widget).toHaveLength(1);
    expect(widget[0]).toMatchObject({ entry: "a", entries: ["a", "b"], outlined: true, file: "shared.d.ts", line: 1 });
    expect(widget[0].signature).toContain("member39(value: string): string;");
    expect(widget[0].signature).not.toContain("Member 3.");
    expect(widget[0].signature).not.toContain("secret");
    const full = await lookupSdk({ projectRoot: project, query: "Widget", full: true });
    expect(full.symbols.find((symbol: { name: string }) => symbol.name === "Widget").signature).toContain("Member 3.");
  });
  it("finds the host entry and reports why the launch check was skipped", async () => {
    put("index.html", '<!doctype html><div id="root"></div><script src="./src/main.tsx" type="module"></script>\n');
    expect(hostEntryFor(project)).toBe("/src/main.tsx");
    const result = await validateProject({ projectRoot: project, typescript: false, idioms: false });
    expect(result.launch).toEqual({ ran: false, reason: "Install vite and jsdom in the project to run the launch check." });
    expect((await validateProject({ projectRoot: project, typescript: false, idioms: false, launch: false })).launch).toEqual({ ran: false, reason: "Skipped by launch: false." });
  });
  it("launches the host entry in a page and reports launch failures and system alerts", async () => {
    // The fixture SDK ships no Vite plugin, and this page needs none.
    rmSync(resolve(project, "vite.config.ts"), { force: true });
    for (const name of ["vite", "jsdom"]) symlinkSync(resolve(repository, "node_modules", name), resolve(project, "node_modules", name), "junction");
    put("index.html", '<!doctype html><div id="root"></div><script type="module" src="/src/main.ts"></script>\n');
    put("src/main.ts", 'new Worker("worker.js").postMessage(1);\ndocument.getElementById("root")!.textContent = "Ready";\n');
    const clean = await runLaunchCheck(project);
    expect(clean).toMatchObject({ ran: true, entry: "/src/main.ts", findings: [] });
    expect(clean.limits.length).toBeGreaterThan(0);
    put("src/main.ts", 'throw new Error("The workspace could not be opened");\n');
    expect((await runLaunchCheck(project)).findings).toEqual([expect.objectContaining({ rule: "launch.failed", message: expect.stringContaining("The workspace could not be opened") })]);
    put("src/main.ts", [
      'console.error("TypeError: Cannot read properties of undefined");',
      'document.getElementById("root")!.innerHTML = \'<div class="syncloudos-system-alert"><h2>Notes could not complete that action.</h2><button class="nse-alert-disclosure">Technical details</button></div>\';',
      'document.querySelector(".nse-alert-disclosure")!.addEventListener("click", () => { document.querySelector(".syncloudos-system-alert")!.insertAdjacentHTML("beforeend", \'<pre class="nse-alert-details-text">Code: APP_CONTENT_FAILED</pre>\'); });',
      "",
    ].join("\n"));
    const alert = (await runLaunchCheck(project)).findings;
    expect(alert).toHaveLength(1);
    expect(alert[0]).toMatchObject({ rule: "launch.stopped" });
    expect(alert[0].severity).toBeUndefined();
    expect(alert[0].message).toContain("Notes could not complete that action.");
    expect(alert[0].message).toContain("Code: APP_CONTENT_FAILED");
    expect(alert[0].message).toContain("Cannot read properties of undefined");
  }, 120000);
  it("type-checks each project a solution-style tsconfig references", async () => {
    // A bare tsc --noEmit on { "files": [], "references": [...] } checks no file at all.
    symlinkSync(resolve(repository, "node_modules/typescript"), resolve(project, "node_modules/typescript"), "junction");
    put("tsconfig.json", JSON.stringify({ files: [], references: [{ path: "./tsconfig.app.json" }] }));
    put("tsconfig.app.json", JSON.stringify({ compilerOptions: { noEmit: true, strict: true, skipLibCheck: true, types: [] }, include: ["lib"] }));
    put("lib/broken.ts", 'export const count: number = "seven";\n');
    const result = await validateProject({ projectRoot: project, typescript: true, idioms: false });
    expect(result.typescript).toMatchObject({ ran: true, projects: ["tsconfig.app.json"] });
    expect(result.typescript.exitCode).not.toBe(0);
    expect(result.ok).toBe(false);
    expect(result.findings).toContainEqual(expect.objectContaining({ file: "lib/broken.ts", line: 1, rule: "TS2322" }));
  });
  it("reports only visibly structured preference values as document state", async () => {
    put("applications/Prefs.app/Contents/Info.ts", 'export default { bundleIdentifier: "org.example.prefs", displayName: "Prefs", version: "1.0.0" } as const;\n');
    put("applications/Prefs.app/Contents/index.tsx", 'export { default } from "../../../lib/prefs";\n');
    put("lib/prefs.ts", [
      'import { SCOS, type NSEPreferenceDescriptor } from "@syndromatic/syncloudos";',
      "export default function prefs(opacity: number, saved: readonly string[]) {",
      '  SCOS.preferences.set("opacity", opacity);',
      '  SCOS.preferences.set("theme", "light");',
      "  const next = [...saved, \"run\"].slice(-50);",
      '  SCOS.preferences.set("runs", next);',
      '  SCOS.preferences.setJSON("history", saved);',
      "}",
      'export const RUNS: NSEPreferenceDescriptor<readonly { id: string }[]> = { key: "runs", version: 0, parse: () => [] } as never;',
      'export const SIZE: NSEPreferenceDescriptor<number> = { key: "size", version: 0, parse: () => 1 } as never;',
      "",
    ].join("\n"));
    const result = await validateProject({ projectRoot: project, typescript: false });
    const lines = result.findings.filter((finding: { rule: string }) => finding.rule === "idiom.document-state").map((finding: { line: number }) => finding.line);
    expect(lines).toEqual([6, 7, 9]);
    expect(result.idiomAudit.applications[0].preferenceDocumentWrites).toBe(3);
  });
  it("reports var(--nse-*) tokens the installed SDK does not define", async () => {
    put("node_modules/@syndromatic/syncloudos/nse/styles.css", ":root { --nse-colour-label: #000; }\n");
    put("node_modules/@syndromatic/syncloudos/appearance.js", 'export const set = (element) => element.style.setProperty("--nse-runtime-tint", "red");\n');
    put("lib/app.css", [
      ":root { --nse-own-gap: 4px; }",
      ".a { color: var(--nse-colour-label); background: var(--nse-runtime-tint); gap: var(--nse-own-gap); }",
      ".b { color: var(--nse-label-primary, CanvasText); border-color: var( --nse-separator-color); }",
      "",
    ].join("\n"));
    const result = await validateProject({ projectRoot: project, typescript: false });
    const tokens = result.findings.filter((finding: { rule: string }) => finding.rule === "idiom.nse-token");
    expect(tokens).toHaveLength(2);
    expect(tokens.every((finding: { file: string; line: number; severity: string }) => finding.file === "lib/app.css" && finding.line === 3 && finding.severity === "warning")).toBe(true);
    expect(tokens[0].message).toContain("does not define: --nse-label-primary. ");
    expect(result.idiomAudit.stylesheets.unknownTokens).toBe(2);
    expect(result.ok).toBe(true);
  });
  it("scaffolds a valid app without overwriting any existing bundle", async () => {
    const result = await scaffold({ projectRoot: project, bundleIdentifier: "org.example.notes", name: "Notes", route: "/notes" });
    expect(result.createdPaths).toContain("applications/Notes.app/Contents/Info.ts");
    const checked = await validateProject({ projectRoot: project, typescript: false });
    expect(checked.ok).toBe(true);
    expect((await inspectProject({ projectRoot: project })).bundles[0].bundleIdentifier).toBe("org.example.notes");
    await expect(scaffold({ projectRoot: project, bundleIdentifier: "org.example.notes", name: "Notes", route: "/notes" })).rejects.toThrow(/exist/i);
    await expect(scaffold({ projectRoot: project, bundleIdentifier: "org.example.bad", name: "../Escape", route: "/bad" })).rejects.toThrow();
  });
  it("leaves the developer's own files free of SynCloudOS's copyright and licence", async () => {
    const application = await scaffold({ projectRoot: project, bundleIdentifier: "org.example.notes", name: "Notes", route: "/notes" });
    put("vite.config.ts", 'import { synCloudOS } from "@syndromatic/syncloudos/vite"; export default {plugins:[synCloudOS({appsDirectory:"applications"})]};');
    const webspring = await scaffold({ projectRoot: project, kind: "webspring", bundleIdentifier: "org.example.site", name: "Site" });
    for (const path of [...application.createdPaths, ...webspring.createdPaths]) {
      expect(readFileSync(resolve(project, path), "utf8"), path).not.toMatch(/Copyright|SPDX|Designed by/u);
    }
  });
  it("scaffolds the application menu as a toolbar button unless a menu bar is asked for", async () => {
    await scaffold({ projectRoot: project, bundleIdentifier: "org.example.notes", name: "Notes", route: "/notes" });
    const entry = readFileSync(resolve(project, "applications/Notes.app/Contents/index.tsx"), "utf8");
    expect(entry).toContain("NSEToolbarItem.applicationMenu");
    expect(entry).not.toContain("mainMenu");
    await scaffold({ projectRoot: project, bundleIdentifier: "org.example.desk", name: "Desk", route: "/desk", applicationMenuToolbar: false });
    expect(readFileSync(resolve(project, "applications/Desk.app/Contents/index.tsx"), "utf8")).toContain("mainMenu");
  });
  it("counts every finding but returns a capped list with errors first", async () => {
    await scaffold({ projectRoot: project, bundleIdentifier: "org.example.loud", name: "Loud", route: "/loud" });
    put("applications/Loud.app/Contents/Views/LoudView.tsx", `export const LoudView = () => <>${Array.from({ length: 70 }, () => '\n  <p style={{ overflow: "auto", color: "#ff0000" }} />').join("")}\n</>;\n`);
    const all = await validateProject({ projectRoot: project, typescript: false, launch: false, limit: 1000 });
    const errors = all.findings.filter((finding: any) => finding.severity !== "warning").length;
    expect(errors).toBeGreaterThanOrEqual(70);
    expect(all.summary).toMatchObject({ errors, warnings: all.findings.length - errors, shown: all.findings.length });
    expect(all.summary.byRule["idiom.ui-colour"]).toBe(70);
    const capped = await validateProject({ projectRoot: project, typescript: false, launch: false });
    expect(capped.findings).toHaveLength(50);
    expect(capped.findings.every((finding: any) => finding.severity !== "warning")).toBe(true);
    expect(capped.summary).toMatchObject({ errors, warnings: all.summary.warnings, shown: 50 });
    expect(capped.ok).toBe(false);
  });
  it("validates one application without its neighbours' findings", async () => {
    await scaffold({ projectRoot: project, bundleIdentifier: "org.example.loud", name: "Loud", route: "/loud" });
    await scaffold({ projectRoot: project, bundleIdentifier: "org.example.quiet", name: "Quiet", route: "/quiet" });
    put("applications/Loud.app/Contents/Views/LoudView.tsx", 'export const LoudView = () => <p style={{ color: "#ff0000" }} />;\n');
    const quiet = await validateProject({ projectRoot: project, typescript: false, launch: false, application: "org.example.quiet" });
    expect(quiet).toMatchObject({ ok: true, idiomatic: true, findings: [] });
    expect(quiet.bundles.map((bundle: any) => bundle.bundleIdentifier)).toEqual(["org.example.quiet"]);
    expect(quiet.summary.elsewhere).toEqual({ errors: 1, warnings: 0 });
    const loud = await validateProject({ projectRoot: project, typescript: false, launch: false, application: "Loud" });
    expect(loud).toMatchObject({ ok: false, idiomatic: false });
    expect(loud.findings).toHaveLength(1);
    await expect(validateProject({ projectRoot: project, typescript: false, launch: false, application: "Missing" })).rejects.toThrow(/Missing.*Loud.*Quiet/u);
  });
  it("reports manifest, missing bundle entry and TypeScript findings structurally", async () => {
    await scaffold({ projectRoot: project, bundleIdentifier: "org.example.notes", name: "Notes", route: "/notes" });
    put("applications/Notes.app/Contents/Info.ts", 'export default { bundleIdentifier: "INVALID ID", displayName: "Notes", version: "1.0.0" };');
    let result = await validateProject({ projectRoot: project, typescript: false });
    expect(result.ok).toBe(false);
    expect(result.findings[0]).toMatchObject({ rule: "synware.manifest", line: expect.any(Number), file: expect.stringContaining("Info.ts") });
    rmSync(resolve(project, "applications/Notes.app/Contents/index.tsx"));
    result = await validateProject({ projectRoot: project, typescript: false });
    expect(result.findings.some((finding: {rule:string}) => finding.rule === "synware.structure")).toBe(true);
    symlinkSync(resolve(repository, "node_modules/typescript"), resolve(project, "node_modules/typescript"), "junction");
    put("tsconfig.json", JSON.stringify({compilerOptions:{strict:true,types:[],skipLibCheck:true},include:["src"]}));
    put("src/broken.ts", "\n\nconst value: string = 3;\n");
    result = await validateProject({ projectRoot: project });
    expect(result.findings).toContainEqual({file:"src/broken.ts",line:3,column:7,rule:"TS2322",message:"Type 'number' is not assignable to type 'string'."});
  });
  it.each(["[NSE_CONTROLLER_DISPOSED]", "AFX_LAYER_DISPOSED"])("explains exact code tokens in pasted messages: %s", async code => {
    const result = await explainError({ projectRoot: project, query: `Resource is no longer available. ${code}` });
    expect(result.matches[0].code).toBe(code.replace(/[[\]]/gu, ""));
    expect(result.classification.kind).toBe("catalogue");
    expect(result.related).toEqual([]);
  });
  it("picks the known failure a pasted message matches under a generic code", async () => {
    const result = await explainError({ projectRoot: project, query: "Code: APP_CONTENT_FAILED\nMessage: NSEMenuBar requires an NSEOverlayProvider." });
    expect(result.matches[0]).toMatchObject({ code: "APP_CONTENT_FAILED", diagnosis: { docs: expect.stringContaining("menus-toolbars-and-inspectors.md") } });
    expect(result.nextSteps[0]).toMatch(/known failure/u);
    const plain = await explainError({ projectRoot: project, query: "Code: APP_CONTENT_FAILED\nMessage: x is undefined" });
    expect(plain.matches[0].diagnosis).toBeNull();
  });
  it("keeps fuzzy symptoms separate from diagnoses and excludes partial code tokens", async () => {
    const result = await explainError({ projectRoot: project, query: "optional authentication login session account UI missing" });
    expect(result.matches).toEqual([]);
    expect(result.classification.kind).toBe("unclassified");
    expect(result.relatedThreshold).toBe(0.3);
    expect(result.related.every((entry: {score:number}) => entry.score >= result.relatedThreshold)).toBe(true);
    expect((await explainError({ projectRoot: project, query: "NOT_APP_NOT_FOUND_SUFFIX" })).matches).toEqual([]);
    const disposed = await explainError({ projectRoot: project, query: 'Controller "open-account" is disposed.' });
    expect(disposed.matches).toEqual([]);
    expect(disposed.related.some((entry: {code:string}) => entry.code === "NSE_CONTROLLER_DISPOSED")).toBe(true);
  });
  it("recognises public SDK error classes through installed declaration re-exports", async () => {
    put("node_modules/@syndromatic/syncloudos/sdk.d.ts", 'export { GFXColourParseError } from "./graphics.js";');
    put("node_modules/@syndromatic/syncloudos/graphics.d.ts", '/** Invalid colour input. */\nexport declare class GFXColourParseError extends Error { readonly reason: string; }\ndeclare class PrivateParseError extends Error {}');
    put("node_modules/@syndromatic/syncloudos/docs/framework/graphics.md", '# Graphics\n\n## Colour parsing\n\nCatch GFXColourParseError and inspect its reason.\n');
    const result = await explainError({ projectRoot: project, query: 'GFXColourParseError: Cannot parse colour "definitely-not-a-colour": syntax.' });
    expect(result.classification.kind).toBe("sdk-error");
    expect(result.matches).toEqual([]);
    expect(result.sdkErrors[0]).toMatchObject({ name: "GFXColourParseError", file: "graphics.d.ts" });
    expect(result.sdkErrors[0].signature).toContain("extends Error");
    expect(result.sdkErrors[0].docs[0].file).toBe("docs/framework/graphics.md");
    expect((await explainError({ projectRoot: project, query: "PrivateParseError: invalid" })).sdkErrors).toEqual([]);
  });
  it("classifies TypeScript diagnostics outside the runtime catalogue with symbol lookup guidance", async () => {
    const result = await explainError({ projectRoot: project, query: "src/main.tsx(9,36): error TS2345: Argument of type 'MountSynCloudOSOptions' is not assignable." });
    expect(result.classification).toMatchObject({ kind: "typescript", catalogue: false, codes: ["TS2345"] });
    expect(result.matches).toEqual([]);
    expect(result.related).toEqual([]);
    expect(result.suggestedLookups).toContain("MountSynCloudOSOptions");
    expect(result.nextSteps.length).toBeGreaterThan(0);
  });
  it.each(["npm warn 1 package had install scripts blocked: esbuild", "npm WARN deprecated example@1.0.0"])("classifies npm warnings outside the runtime catalogue: %s", async query => {
    const result = await explainError({ projectRoot: project, query });
    expect(result.classification).toMatchObject({ kind: "npm-warning", catalogue: false });
    expect(result.matches).toEqual([]);
    expect(result.related).toEqual([]);
    expect(result.nextSteps.length).toBeGreaterThan(0);
  });
  it("follows declaration re-exports without exposing private declarations", async () => {
    put("node_modules/@syndromatic/syncloudos/sdk.d.ts", 'export { publicFunction as renamedFunction } from "./inner.js";');
    put("node_modules/@syndromatic/syncloudos/inner.d.ts", '/** Public operation. */\nexport declare function publicFunction(value: string): number;\ndeclare const privateValue: number;');
    const result = await lookupSdk({projectRoot:project,entry:"sdk",query:"renamedFunction"});
    expect(result.symbols[0]).toMatchObject({name:"renamedFunction",jsDoc:"Public operation."});
    expect(result.symbols[0].signature).toContain("value: string");
    expect((await lookupSdk({projectRoot:project,entry:"sdk",query:"privateValue"})).symbols).toEqual([]);
  });
  it("requires matching versions and explicit overrides for computed Vite options", async () => {
    put("vite.config.ts", 'import { synCloudOS as os } from "@syndromatic/syncloudos/vite"; const apps = "elsewhere"; export default {plugins:[os({appsDirectory:apps,webspringEntry:false})]};');
    await expect(inspectProject({projectRoot:project})).rejects.toThrow(/Computed Vite/);
    expect((await inspectProject({projectRoot:project,appsDirectory:"elsewhere"})).vite.options.appsDirectory).toBe("elsewhere");
    put("node_modules/@syndromatic/syncloudos/package.json", JSON.stringify({name:"@syndromatic/syncloudos",version:"9.0.0"}));
    await expect(inspectProject({projectRoot:project})).rejects.toThrow(/requires installed SDK/);
  });
  it("reports unsupported imports and a missing project compiler without passing", async () => {
    await scaffold({projectRoot:project,bundleIdentifier:"org.example.notes",name:"Notes",route:"/notes"});
    put("applications/Notes.app/Contents/index.tsx", 'import secret from "framework/private"; export default secret;');
    const result = await validateProject({projectRoot:project});
    expect(result.ok).toBe(false);
    expect(result.findings.map((finding:{rule:string})=>finding.rule)).toContain("synware.imports");
    expect(result.findings.map((finding:{rule:string})=>finding.rule)).toContain("typescript.missing");
  });
  it("serves real MCP tool schemas and structured results over stdio", async () => {
    const client = new Client({name:"unit-test",version:"1.0.0"});
    const transport = new StdioClientTransport({command:process.execPath,args:[resolve(repository,"scripts/developer-mcp/server.mjs"),"--project",project],stderr:"pipe"});
    try {
      await client.connect(transport);
      const listed = await client.listTools();
      expect(listed.tools.map(tool=>tool.name).sort()).toEqual(["act", "check", "close_device", "explain_error", "inspect", "inspect_project", "list_devices", "list_scenarios", "look", "lookup_sdk", "open_device", "run_scenario", "scaffold", "scaffold_theme", "trace", "validate", "validate_theme"]);
      expect(listed.tools.find(tool=>tool.name==="scaffold")?.inputSchema.required).toEqual(["name"]);
      expect(listed.tools.find(tool=>tool.name==="scaffold")?.inputSchema.properties?.applicationMenuToolbar).toMatchObject({ type: "boolean" });
      const invalidLimit = await client.callTool({ name: "lookup_sdk", arguments: { limit: 101 } });
      expect(invalidLimit.isError).toBe(true);
      const misnamed = await client.callTool({ name: "open_device", arguments: { device: "desktop" } });
      expect(misnamed.isError).toBe(true);
      expect(JSON.stringify(misnamed.content)).toContain("device");
      expect(listed.tools.filter(tool => tool.inputSchema.additionalProperties !== false).map(tool => tool.name)).toEqual([]);
      const invalidPolicy = await client.callTool({ name: "scaffold", arguments: { name: "Rejected", policy: { allowEverything: true } } });
      expect(invalidPolicy.isError).toBe(true);
      expect((await inspectProject({ projectRoot: project })).bundles).toHaveLength(0);
      const scaffolded = await client.callTool({ name: "scaffold", arguments: { bundleIdentifier: "org.example.menu", name: "Menu", route: "/menu", applicationMenuToolbar: true } });
      expect(scaffolded.isError).not.toBe(true);
      expect(readFileSync(resolve(project, "applications/Menu.app/Contents/index.tsx"), "utf8")).toContain("NSEToolbarItem.applicationMenu");
      const response = await client.callTool({name:"inspect_project",arguments:{}});
      expect(response.isError).not.toBe(true);
      expect(response.structuredContent).toMatchObject({sdk:{version:sdkVersion}});
      const scenarios = await client.callTool({name:"list_scenarios",arguments:{}});
      expect(scenarios.isError).not.toBe(true);
      expect(scenarios.structuredContent).toEqual({scenarios:[]});
    } finally {await client.close();}
  });
  it("opens a device, returns what it sees as an image, and closes it over stdio", async () => {
    const pages = await servePages();
    const client = new Client({name:"unit-test",version:"1.0.0"});
    const transport = new StdioClientTransport({command:process.execPath,args:[resolve(repository,"scripts/developer-mcp/server.mjs"),"--project",project],stderr:"pipe"});
    try {
      await client.connect(transport);
      const devices = await client.callTool({ name: "list_devices", arguments: {} });
      expect((devices.structuredContent as any).profiles.map((profile: any) => profile.name)).toContain("iphone");
      const opened = await client.callTool({ name: "open_device", arguments: { profile: "android", url: pages.url + "controls.html" } });
      expect(opened.isError).not.toBe(true);
      const { sessionId, environment } = opened.structuredContent as any;
      expect(environment).toMatchObject({ kind: "emulated", engine: "chromium" });
      const seen = await client.callTool({ name: "look", arguments: { sessionId, outline: true } });
      const content = seen.content as any[];
      expect(content[0]).toMatchObject({ type: "image", mimeType: "image/png" });
      expect(content[0].data.length).toBeGreaterThan(1000);
      expect(JSON.stringify(seen.structuredContent)).not.toContain(content[0].data.slice(0, 40));
      const tree = await client.callTool({ name: "inspect", arguments: { sessionId, target: { control: "window" } } });
      expect((tree.structuredContent as any).nodes[0]).toMatchObject({ control: "window" });
      expect((await client.callTool({ name: "close_device", arguments: { sessionId } })).structuredContent).toEqual({ closed: true });
      const after = await client.callTool({ name: "look", arguments: { sessionId } });
      expect(after.isError).toBe(true);
    } finally { await client.close(); await pages.close(); }
  }, 90_000);
  it("assembles a lockstep companion and generates offline SDK data from framework sources", async () => {
    const sdk = resolve(project,"node_modules/@syndromatic/syncloudos");
    await writeDeveloperSdkData({repositoryRoot:repository,directory:sdk,commit:"fixture",source:{sha256:"fixture-source"}});
    expect(JSON.parse(readFileSync(resolve(sdk,"tooling/error-catalogue.json"),"utf8"))).toEqual(errorCatalogue);
    expect(JSON.parse(readFileSync(resolve(sdk,"tooling/build-receipt.json"),"utf8"))).toMatchObject({commit:"fixture",sourceSha256:"fixture-source"});
    expect(readFileSync(resolve(sdk,"docs/framework/developer-mcp.md"),"utf8")).toContain("mcp_servers.syncloudos");
    const companion = resolve(project,"companion");
    const manifest = writeDeveloperMcpPackage({repositoryRoot:repository,directory:companion,sdkVersion});
    // An optional peer still has to match when installed, so Playwright is a range, not the version we build with.
    expect(manifest.peerDependencies).toEqual({"@syndromatic/syncloudos":sdkVersion,playwright:"^1.49.0"});
    expect(manifest.peerDependenciesMeta).toEqual({playwright:{optional:true}});
    for (const shipped of ["scripts/developer-mcp/inpage/agent.js","scripts/developer-mcp/devices/profiles.mjs","scripts/developer-mcp/sessions.mjs"]) expect(existsSync(resolve(companion,shipped))).toBe(true);
    expect(manifest.bin).toEqual({"syncloudos-mcp":"scripts/developer-mcp/server.mjs"});
    expect(manifest.dependencies["@modelcontextprotocol/sdk"]).toBeTruthy();
    expect(readFileSync(resolve(companion,"scripts/synware/validation-core.mjs"),"utf8")).toContain("createSynWareValidator");
  });
  it.each(["Circular slider", "angle dial", "knob", "NSSlider.SliderType.circular"])("lookup_sdk resolves %s to NSESlider with circular usage and gallery example", async query => {
    put("node_modules/@syndromatic/syncloudos/nse.d.ts", [
      '/** Linear or circular slider control. */',
      'export declare function NSESlider(props: { sliderType?: "linear" | "circular"; value?: number }): unknown;',
      'export declare function NSEColourWell(props: { value?: string }): unknown;',
      'export declare function NSEPopUpButton(props: { items?: string[] }): unknown;',
      'export declare class NSEUndoManager {}',
    ].join("\n"));
    cpSync(resolve(repository, "docs/framework/appkit-counterparts.json"), resolve(project, "node_modules/@syndromatic/syncloudos/docs/framework/appkit-counterparts.json"));
    put("node_modules/@syndromatic/syncloudos/docs/framework/values-and-progress.md", '# Values and Progress\n\n## NSESlider\n\nUse `NSESlider` with `sliderType="circular"` for an angle dial or rotary knob.\n');
    const result = await lookupSdk({ projectRoot: project, query });
    expect(result.symbols[0]).toMatchObject({
      name: "NSESlider",
      usage: 'NSESlider sliderType="circular"',
      galleryExample: "Wrapping angle dial",
    });
    expect(result.concept).toMatchObject({
      usage: 'NSESlider sliderType="circular"',
      galleryExample: "Wrapping angle dial",
    });
    expect(result.docs[0].file).toBe("docs/framework/values-and-progress.md");
  });
  describe("human interface guidelines", () => {
    const guide = "docs/framework/human-interface-guidelines.md";
    const install = () => cpSync(resolve(repository, guide), resolve(project, "node_modules/@syndromatic/syncloudos", guide));
    it.each([
      ["phone layout", "## Phone screen layout"],
      ["how should I lay out a phone screen", "## Phone screen layout"],
      ["menu bar on mobile", "## Menu bars and application menus"],
      ["spacing", "## Spacing and alignment"],
      ["button order", "## Buttons"],
      ["delete confirmation", "## Deleting and losing work"],
      ["brand color", "## Your brand colour"],
      ["empty state", "## Empty, loading and failed"],
      ["touch target size", "## Touch and pointer targets"],
      ["sidebar or tabs", "## Navigation"],
      ["sheet or popover", "## Sheets, popovers and alerts"],
      ["tab bar", "## Navigation"],
      ["font size", "## Text and reading"],
      ["where do I put the settings button on iPhone", "## Menu bars and application menus"],
      ["make my app look like Journal", "## Your look is yours"],
      ["how big should list rows be", "## Touch and pointer targets"],
      ["can I use my own font", "## Your look is yours"],
      ["should I use Atmo", "## Your look is yours"],
      ["add a leather texture", "## Your look is yours"],
      ["HIG", "# Human interface guidelines"],
      ["design guidelines", "# Human interface guidelines"],
    ])("lookup_sdk answers %s with the guideline %s", async (query, heading) => {
      install();
      const result = await lookupSdk({ projectRoot: project, query });
      expect(result.guidelines[0]).toMatchObject({ file: guide, heading, truncated: false });
      expect(result.guidelines[0].text.startsWith(heading)).toBe(true);
    });
    it("leaves guidelines out of a symbol lookup, and out of an SDK that has no guide", async () => {
      expect(await lookupSdk({ projectRoot: project, query: "phone layout" })).not.toHaveProperty("guidelines");
      install();
      for (const query of ["createSynWare", "NSEButton", "NSPopUpButton"])
        expect(await lookupSdk({ projectRoot: project, query })).not.toHaveProperty("guidelines");
    });
    it("can find every section of the guide, and returns each one whole", async () => {
      const headings = [...readFileSync(resolve(repository, guide), "utf8").matchAll(/^#{1,6} .+$/gmu)].map(match => match[0]!.trim());
      expect(Object.keys(guidelineTopics)).toEqual(headings);
      install();
      for (const heading of headings) {
        const { guidelines } = await lookupSdk({ projectRoot: project, query: heading.replace(/^#+ /u, "") });
        expect(guidelines[0]).toMatchObject({ heading, truncated: false });
      }
    }, 60_000);
  });
  it("lookup_sdk reverse-indexes AppKit class names from appkit-counterparts.json", async () => {
    put("node_modules/@syndromatic/syncloudos/nse.d.ts", [
      'export declare function NSEColourWell(props: { value?: string }): unknown;',
      'export declare function NSEPopUpButton(props: { items?: string[] }): unknown;',
      'export declare class NSEUndoManager {}',
    ].join("\n"));
    cpSync(resolve(repository, "docs/framework/appkit-counterparts.json"), resolve(project, "node_modules/@syndromatic/syncloudos/docs/framework/appkit-counterparts.json"));
    expect((await lookupSdk({ projectRoot: project, query: "NSUndoManager" })).symbols[0].name).toBe("NSEUndoManager");
    expect((await lookupSdk({ projectRoot: project, query: "NSColorWell" })).symbols[0].name).toBe("NSEColourWell");
    expect((await lookupSdk({ projectRoot: project, query: "NSPopUpButton" })).symbols[0].name).toBe("NSEPopUpButton");
  });
  it("detects rendered duplicate titlebars, toolbars, QuickSwitch toggles and window actions during launch check", async () => {
    rmSync(resolve(project, "vite.config.ts"), { force: true });
    for (const name of ["vite", "jsdom"]) symlinkSync(resolve(repository, "node_modules", name), resolve(project, "node_modules", name), "junction");
    put("index.html", '<!doctype html><div id="root"></div><script type="module" src="/src/main.ts"></script>\n');
    put("src/main.ts", [
      'document.getElementById("root")!.innerHTML = `',
      '  <div data-nse-control="window">',
      '    <header data-nse-part="header" data-nse-chrome="true">System Title</header>',
      '    <header class="app-titlebar">App Title</header>',
      '    <div role="toolbar" data-nse-control="toolbar">Bar 1</div>',
      '    <div role="toolbar">Bar 2</div>',
      '    <button data-nse-quickswitch-trigger="true">Notes</button>',
      '    <button aria-label="QuickSwitch">Notes 2</button>',
      '    <button data-nse-toolbar-command="workspace.returnToWebspring">Home</button>',
      '    <button aria-label="Return to Webspring">Home 2</button>',
      '    <button data-nse-toolbar-item-id="applicationMenu">Menu 1</button>',
      '    <button data-nse-role="application-menu">Menu 2</button>',
      '  </div>`;',
    ].join("\n"));
    const report = await runLaunchCheck(project);
    expect(report.ran).toBe(true);
    expect(report.findings).toContainEqual(expect.objectContaining({ rule: "idiom.duplicate-chrome", severity: "error", message: expect.stringContaining("title bars") }));
    expect(report.findings).toContainEqual(expect.objectContaining({ rule: "idiom.duplicate-chrome", severity: "error", message: expect.stringContaining("toolbars") }));
    expect(report.findings).toContainEqual(expect.objectContaining({ rule: "idiom.duplicate-quickswitch", severity: "error" }));
    expect(report.findings).toContainEqual(expect.objectContaining({ rule: "idiom.duplicate-window-action", severity: "warning", message: expect.stringContaining("Return to Webspring") }));
    expect(report.findings).toContainEqual(expect.objectContaining({ rule: "idiom.duplicate-window-action", severity: "warning", message: expect.stringContaining("application-menu") }));
  }, 120000);
});
