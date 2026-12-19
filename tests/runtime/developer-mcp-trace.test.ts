/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { closeAllSessions, getSession, openSession } from "../../scripts/developer-mcp/sessions.mjs";
import { summariseTrace, trace } from "../../scripts/developer-mcp/trace.mjs";
import { servePages } from "../fixtures/developer-mcp/serve-pages.mjs";

describe("trace", () => {
  let pages: { url: string; close(): Promise<void> };
  let project: string;
  beforeAll(async () => {
    pages = await servePages();
    project = mkdtempSync(resolve(tmpdir(), "syncloudos-trace-"));
    writeFileSync(resolve(project, "package.json"), "{}");
  });
  afterEach(async () => { await closeAllSessions(); });
  afterAll(async () => { await pages.close(); rmSync(project, { recursive: true, force: true }); });
  const record = async (profile: string) => {
    const { sessionId } = await openSession({ projectRoot: project, profile, url: pages.url + "trace.html" });
    const session = getSession(sessionId);
    await trace(session, { action: "start", name: "jank" });
    await session.page.evaluate("() => window.runJank()");
    await new Promise(done => setTimeout(done, 1500));
    return trace(session, { action: "stop", name: "jank" });
  };

  it("names the long task that landed during an animation, on Chromium", async () => {
    const summary = await record("desktop");
    expect(summary.timing).toBe("relative-only");
    expect(summary.frames).toBeGreaterThan(20);
    expect(summary.droppedFrames).toBeGreaterThanOrEqual(1);
    expect(summary.longestFrameMs).toBeGreaterThan(100);
    const task = summary.longTasks.find((entry: any) => entry.duration >= 100);
    expect(task).toBeDefined();
    expect(task.during.join(" ")).toContain("div.box slide");
    expect(task.during.join(" ")).toContain("launch");
    expect(summary.marks.map((mark: any) => mark.name)).toEqual(expect.arrayContaining(["syncloudos:launch:requested", "syncloudos:launch:presented"]));
    expect(summary.headline).toMatch(/during/u);
  }, 60_000);

  it("still counts frames on WebKit, and says it has no long-task timing", async () => {
    const summary = await record("desktop-webkit");
    expect(summary.frames).toBeGreaterThan(20);
    expect(summary.longestFrameMs).toBeGreaterThan(100);
    expect(summary.longTasks).toEqual([]);
    expect(summary.approximations).toContain("WebKit has no long-task timing; frame gaps stand in for it");
  }, 60_000);

  it("refuses to stop a trace that was never started", async () => {
    const { sessionId } = await openSession({ projectRoot: project, profile: "desktop", url: pages.url + "trace.html" });
    await expect(trace(getSession(sessionId), { action: "stop", name: "missing" })).rejects.toThrow("No trace named missing is running.");
  }, 60_000);

  it("reports cdpMetrics on Chromium and never masks sustained 30 fps jank or full freezes", async () => {
    const summary = await record("desktop");
    expect(summary.cdpMetrics).toBeDefined();
    expect(typeof summary.cdpMetrics.recalcStyleCount).toBe("number");
    expect(typeof summary.cdpMetrics.layoutCount).toBe("number");

    // Sustained 30 fps (every frame 33.4 ms) must still report dropped frames rather than shifting median to 33.4 ms.
    const slowFrames = Array.from({ length: 30 }, (_, i) => i * 33.4);
    const slow = summariseTrace("slow", {
      startedAt: 0, stoppedAt: 1000, frames: slowFrames, animations: [], longTasks: [],
      frameTiming: [], marks: [], layoutShift: 0, resources: [], longTaskTiming: true,
    }, { kind: "emulated", approximations: [] });
    expect(slow.droppedFrames).toBeGreaterThanOrEqual(29);

    // Complete 800 ms freeze with <2 rAF callbacks must report the full freeze duration, not 0.
    const frozen = summariseTrace("freeze", {
      startedAt: 0, stoppedAt: 800, frames: [0], animations: [], longTasks: [],
      frameTiming: [], marks: [], layoutShift: 0, resources: [], longTaskTiming: true,
    }, { kind: "emulated", approximations: [] });
    expect(frozen.longestFrameMs).toBe(800);
    expect(frozen.droppedFrames).toBeGreaterThan(40);
  }, 60_000);
});
