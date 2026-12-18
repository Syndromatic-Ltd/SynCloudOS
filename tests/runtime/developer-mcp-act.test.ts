/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { closeAllSessions, getSession, openSession } from "../../scripts/developer-mcp/sessions.mjs";
import { act } from "../../scripts/developer-mcp/act.mjs";
import { look } from "../../scripts/developer-mcp/observe.mjs";
import { servePages } from "../fixtures/developer-mcp/serve-pages.mjs";

describe("act", () => {
  let pages: { url: string; close(): Promise<void> };
  let project: string;
  beforeAll(async () => { pages = await servePages(); });
  afterEach(async () => { await closeAllSessions(); if (project) rmSync(project, { recursive: true, force: true }); });
  afterAll(async () => { await pages.close(); });
  const open = async (profile = "android") => {
    project = mkdtempSync(resolve(tmpdir(), "syncloudos-act-"));
    writeFileSync(resolve(project, "package.json"), "{}");
    const { sessionId } = await openSession({ projectRoot: project, profile, url: pages.url + "launcher.html" });
    return getSession(sessionId);
  };
  const launched = (session: any) => session.page.evaluate("() => window.launched");

  it.each(["android", "iphone"])("launches an app by display name or bundle identifier, by route or by its icon on %s", async profile => {
    const session = await open(profile);
    const result = await act(session, [
      { act: "launch", app: "journal", via: "route" },
      { act: "launch", app: "com.example.notes", via: "icon" },
    ]);
    expect(result.results.every((entry: any) => entry.ok)).toBe(true);
    expect(await launched(session)).toEqual(["route:com.example.journal", "icon:com.example.notes"]);
  }, 60_000);

  it("fails a launch that stops at a sign-in gate, saying so", async () => {
    const session = await open();
    const result = await act(session, [{ act: "launch", app: "Vault" }]);
    expect(result.results[0]).toMatchObject({ ok: false, detail: expect.stringMatching(/Vault asks for sign-in/u) });
  }, 60_000);

  it.each(["android", "iphone"])("follows a page that navigates itself while loading, and survives it reloading mid-step on %s", async profile => {
    const { sessionId } = await openSession({ projectRoot: project, profile, url: pages.url + "redirects-itself.html" });
    const session = getSession(sessionId);
    expect(await session.page.evaluate("() => location.search")).toBe("?again");
    await session.page.goto(pages.url + "reloads-once.html");
    expect(await session.page.evaluate("() => new Promise(done => setTimeout(() => done(sessionStorage.getItem('reloaded')), 500))")).toBe("1");
    // Loads the browser abandoned for the reload are not errors in the page.
    expect(session.page.driverErrors()).toEqual([]);
    // The same failure with no navigation after it is kept.
    await session.page.evaluate("() => { Promise.reject(new TypeError('Importing a module script failed.')); }");
    await new Promise(done => setTimeout(done, 300));
    expect(session.page.driverErrors()).toEqual([expect.stringContaining("Importing a module script failed.")]);
  }, 60_000);

  it("does not let a request that never answers keep the page from settling", async () => {
    const { sessionId } = await openSession({ projectRoot: project, profile: "android", url: pages.url + "reloads-once.html" });
    const result = await act(getSession(sessionId), [{ act: "wait", for: "settled", timeoutMs: 12_000 }]);
    expect(result.results[0]).toMatchObject({ ok: true });
  }, 60_000);

  it("reports the system alert a refused route launch leaves behind", async () => {
    const session = await open();
    const result = await act(session, [{ act: "launch", app: "Vault", via: "route" }]);
    expect(result.results[0]).toMatchObject({ ok: false, detail: expect.stringMatching(/Vault stopped on a system alert: "Vault could not launch\. This action requires additional capabilities: vault\.open\."/u) });
  }, 60_000);

  it("does not blame a launch for an alert that was already showing", async () => {
    const session = await open();
    await act(session, [{ act: "launch", app: "Vault", via: "route" }]);
    const result = await act(session, [{ act: "launch", app: "Notes", via: "route" }]);
    expect(result.results[0]).toMatchObject({ ok: true, detail: "Notes opened by route" });
  }, 60_000);

  it("rejects an unknown or ambiguous app name with the candidates", async () => {
    const session = await open();
    const unknown = await act(session, [{ act: "launch", app: "Jour" }]);
    expect(unknown.results[0]).toMatchObject({ ok: false, detail: expect.stringMatching(/No app named Jour\. Did you mean: Journal, Journal Publisher\?/u) });
    expect(unknown.pending).toBeDefined();
  }, 60_000);

  it.each(["android", "iphone"])("sends one touch press and one click for a tap on %s", async profile => {
    const { sessionId } = await openSession({ projectRoot: project, profile, url: pages.url + "tap-count.html" });
    const session = getSession(sessionId);
    await act(session, [{ act: "tap", target: { label: "Count" } }]);
    expect(await session.page.evaluate("() => window.seen")).toEqual(["pointerdown:touch", "pointerup:touch", "click"]);
  }, 60_000);

  it("taps and types into a field", async () => {
    const session = await open();
    await act(session, [{ act: "tap", target: { label: "Field" } }, { act: "type", text: "hello" }]);
    expect(await session.page.evaluate("() => document.getElementById('field').value")).toBe("hello");
  }, 60_000);

  it.each([["android", 412], ["iphone", 393]])("holds an over-scroll at the top edge until the next step on %s", async (profile, width) => {
    const session = await open(profile);
    const result = await act(session, [{ act: "overscroll", target: { control: "scroll-view" }, edge: "top", distance: 120, hold: true }]);
    expect(result.results[0].ok).toBe(true);
    expect(await session.page.evaluate("() => window.lastPull")).toBeGreaterThan(40);
    expect(await session.page.evaluate("() => document.getElementById('content').style.transform")).toMatch(/translateY\(\d/u);
    const shot = await look(session, { name: "held" });
    expect(shot.width).toBe(width);
    await act(session, [{ act: "wait", for: "time", ms: 10 }]);
    expect(await session.page.evaluate("() => document.getElementById('content').style.transform")).toBe("");
  }, 60_000);

  it("reports what is still running when a wait for settled times out", async () => {
    const session = await open("desktop");
    await session.page.evaluate("() => { delete window.__SYNCLOUDOS_PROBE__; }");
    const result = await act(session, [{ act: "tap", target: { text: "Spin" } }, { act: "wait", for: "settled", timeoutMs: 800 }]);
    expect(result.results[1]).toMatchObject({ ok: false, detail: expect.stringContaining("did not settle") });
    expect(result.pending.animations.join(" ")).toContain("spinner");
  }, 60_000);
});
