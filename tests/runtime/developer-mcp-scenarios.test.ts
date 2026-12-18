/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { closeAllSessions, registerDeviceConnector } from "../../scripts/developer-mcp/sessions.mjs";
import { androidConnector } from "../../scripts/developer-mcp/devices/android.mjs";
import { iphoneConnector } from "../../scripts/developer-mcp/devices/ios.mjs";
import { listScenarios, runScenario } from "../../scripts/developer-mcp/scenarios.mjs";
import { servePages } from "../fixtures/developer-mcp/serve-pages.mjs";

describe("scenarios", () => {
  let pages: { url: string; close(): Promise<void> };
  let project: string;
  const write = (name: string, scenario: object) => writeFileSync(resolve(project, "scenarios", `${name}.scenario.json`), JSON.stringify(scenario));
  beforeAll(async () => { pages = await servePages(); });
  afterEach(async () => { await closeAllSessions(); rmSync(project, { recursive: true, force: true }); });
  afterAll(async () => { await pages.close(); });
  const setup = () => {
    project = mkdtempSync(resolve(tmpdir(), "syncloudos-scenarios-"));
    writeFileSync(resolve(project, "package.json"), "{}");
    mkdirSync(resolve(project, "scenarios"));
  };

  it("lists scenarios and reports a step that names two kinds", async () => {
    setup();
    write("good", { name: "good", description: "Opens and looks.", session: { url: pages.url + "launcher.html" }, steps: [{ look: "start" }] });
    write("bad", { name: "bad", description: "Broken.", steps: [{ look: "x", check: {} }] });
    const listed = await listScenarios({ projectRoot: project });
    expect(listed.find((entry: any) => entry.name === "good")).toMatchObject({ description: "Opens and looks.", devices: ["android", "iphone", "android:inApp"] });
    expect(listed.find((entry: any) => entry.name === "bad").errors.join(" ")).toMatch(/exactly one of act, look, check, trace, expect/u);
  });

  it("runs steps on each device and reports timing budgets from emulation as not measured on a phone", async () => {
    setup();
    write("jank", {
      name: "jank", description: "A janky animation.", devices: ["desktop", "android"],
      session: { url: pages.url + "trace.html" },
      steps: [
        { trace: { start: "run" } },
        { act: "wait", for: "time", ms: 50 },
        { look: "before" },
        { trace: { stop: "run" } },
        { check: { rules: ["page.errors"] } },
        { expect: { findings: { max: 0 } } },
        { expect: { trace: "run", droppedFrames: { max: 100 }, marksAbsent: ["syncloudos:page-curl:fallback"] } },
        { expect: { exists: { selector: "#box" } } },
      ],
    });
    const report = await runScenario({ projectRoot: project, names: ["jank"] });
    expect(report.runs.map((run: any) => run.device)).toEqual(["desktop", "android"]);
    for (const run of report.runs) {
      expect(run.ok).toBe(true);
      expect(run.images).toHaveLength(1);
      expect(run.expectations.map((entry: any) => entry.status)).toEqual(["pass", "not-measured-on-phone", "pass"]);
    }
    expect(report.ok).toBe(true);
  }, 120_000);

  it("runs only phones that are ready, skips the rest with their hint, and serves a real iPhone on the LAN", async () => {
    setup();
    write("plain", { name: "plain", description: "Looks.", devices: ["desktop"], session: { url: pages.url + "launcher.html" }, steps: [{ look: "start" }] });
    const opened: any[] = [];
    registerDeviceConnector("android", { list: async () => ({ devices: [{ id: "S1", model: "Pixel", state: "unauthorized", hint: "Accept the USB debugging prompt on the phone." }] }), open: async () => { throw new Error("should not open"); } });
    registerDeviceConnector("iphone", { list: async () => ({ devices: [{ id: "U1", model: "iPhone", state: "device" }] }), open: async (args: any) => { opened.push(args.options); throw new Error("stand-in phone"); } });
    try {
      const result = await runScenario({ projectRoot: project, names: ["plain"] });
      expect(result.runs.map((run: any) => run.device)).toEqual(["desktop", "iphone:U1"]);
      expect(result.skipped).toEqual([{ device: "android:S1", reason: "Accept the USB debugging prompt on the phone." }]);
      expect(opened[0]).toMatchObject({ exposure: "lan" });
    } finally {
      registerDeviceConnector("android", androidConnector);
      registerDeviceConnector("iphone", iphoneConnector);
    }
  }, 60_000);

  it("stops a device whose step never settles, with what was pending, and still runs the next device", async () => {
    setup();
    write("stuck", {
      name: "stuck", description: "Never settles.", devices: ["desktop", "desktop-webkit"],
      session: { url: pages.url + "launcher.html" },
      steps: [{ act: "tap", target: { text: "Spin" } }, { act: "wait", for: "settled", timeoutMs: 600 }, { look: "after" }],
    });
    const report = await runScenario({ projectRoot: project, names: ["stuck"] });
    expect(report.runs).toHaveLength(2);
    for (const run of report.runs) {
      expect(run.ok).toBe(false);
      expect(run.stoppedAt).toBe(1);
      expect(run.pending).toBeDefined();
    }
    expect(report.ok).toBe(false);
    expect(report.inlineImages.length).toBeLessThanOrEqual(4);
  }, 120_000);
});
