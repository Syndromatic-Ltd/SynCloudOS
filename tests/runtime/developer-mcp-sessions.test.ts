/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { look } from "../../scripts/developer-mcp/observe.mjs";
import { deriveNSEThemeContract } from "../../scripts/synware/build-theme-contract.mjs";
import { closeAllSessions, closeSession, configureSessions, getSession, listDevices, openSession } from "../../scripts/developer-mcp/sessions.mjs";
import { servePages } from "../fixtures/developer-mcp/serve-pages.mjs";

const repository = resolve(import.meta.dirname, "../..");

describe("theme contract geometry", () => {
  it("publishes which parts stay inside which, and which parts are layers of their host", () => {
    expect(deriveNSEThemeContract(repository).geometry).toEqual({
      contained: [
        { part: "fill", within: "track" },
        { part: "segment", within: "track" },
        { part: "knob", within: "track", centre: true },
      ],
      layers: ["backdrop", "background", "effects", "shadow", "surface"],
    });
  });
});

describe("device sessions", () => {
  let pages: { url: string; close(): Promise<void> };
  beforeAll(async () => { pages = await servePages(); });
  afterEach(async () => { configureSessions({ idleMs: 600_000, maxSessions: 4 }); await closeAllSessions(); });
  afterAll(async () => { await pages.close(); });
  const open = (profile: string, extra: Record<string, unknown> = {}) =>
    openSession({ projectRoot: repository, profile, url: pages.url + "basic.html", ...extra });

  it("lists emulated Android and iPhone profiles", async () => {
    const names = (await listDevices({ projectRoot: repository })).profiles.map((profile: { name: string }) => profile.name);
    expect(names).toEqual(expect.arrayContaining(["android", "android-small", "iphone", "iphone-small", "desktop", "desktop-webkit"]));
  });

  it("opens an emulated Android phone in Chromium", async () => {
    const { sessionId, environment } = await open("android");
    expect(environment).toMatchObject({ kind: "emulated", engine: "chromium", profile: "android", os: "android", timing: "relative-only" });
    expect(await getSession(sessionId).page.viewport()).toEqual({ width: 412, height: 839, dpr: 2.625 });
  }, 60_000);

  it("opens an emulated iPhone in WebKit and says what it cannot emulate", async () => {
    const { sessionId, environment } = await open("iphone");
    expect(environment).toMatchObject({ kind: "emulated", engine: "webkit", profile: "iphone", os: "ios" });
    expect(environment.approximations).toContain("safe-area insets not emulated");
    expect(await getSession(sessionId).page.viewport()).toEqual({ width: 393, height: 659, dpr: 3 });
  }, 60_000);

  it("raises small text to 8px in the in-app browser mode", async () => {
    const widths = async (inApp: boolean) => {
      const { sessionId } = await openSession({ projectRoot: repository, profile: "android", inApp, url: pages.url + "min-font.html" });
      const result = await getSession(sessionId).page.evaluate("() => [document.getElementById('small').getBoundingClientRect().width, document.getElementById('floor').getBoundingClientRect().width]");
      await closeSession(sessionId);
      return result as [number, number];
    };
    const [plainSmall, plainFloor] = await widths(false);
    expect(plainSmall).toBeLessThan(plainFloor - 5);
    const [inAppSmall, inAppFloor] = await widths(true);
    expect(Math.abs(inAppSmall - inAppFloor)).toBeLessThanOrEqual(1);
  }, 60_000);

  it("refuses a closed session", async () => {
    const { sessionId } = await open("desktop");
    await closeSession(sessionId);
    expect(() => getSession(sessionId)).toThrow(`Session ${sessionId} is closed.`);
  }, 60_000);

  it("closes a session left idle", async () => {
    configureSessions({ idleMs: 200, maxSessions: 4 });
    const { sessionId } = await open("desktop");
    await new Promise(done => setTimeout(done, 600));
    expect(() => getSession(sessionId)).toThrow(`Session ${sessionId} is closed.`);
  }, 60_000);

  it("refuses more than the open-session cap", async () => {
    configureSessions({ idleMs: 600_000, maxSessions: 2 });
    await open("desktop");
    await open("desktop");
    await expect(open("desktop")).rejects.toThrow("Close a session first: 2 are open.");
  }, 60_000);

  it("keeps its own screenshots out of the dev server's watch, so a look never reloads the page", async () => {
    const project = mkdtempSync(resolve(tmpdir(), "syncloudos-watch-"));
    try {
      mkdirSync(resolve(project, "node_modules"));
      symlinkSync(resolve(repository, "node_modules/vite"), resolve(project, "node_modules/vite"), "junction");
      writeFileSync(resolve(project, "package.json"), JSON.stringify({ name: "watch", type: "module" }));
      writeFileSync(resolve(project, "index.html"), "<!doctype html><html><body><p>Watched</p></body></html>");
      // Like the SynCloudOS plugin, which watches the whole project root and reloads when a file is added.
      writeFileSync(resolve(project, "vite.config.mjs"), 'export default { plugins: [{ name: "reload-on-add", configureServer(server) { server.watcher.add(server.config.root); server.watcher.on("add", () => server.ws.send({ type: "full-reload" })); } }] };');
      const { sessionId } = await openSession({ projectRoot: project, profile: "desktop" });
      const session = getSession(sessionId);
      const origin = () => session.page.evaluate("() => performance.timeOrigin");
      const before = await origin();
      await look(session, { name: "first" });
      await new Promise(done => setTimeout(done, 1500));
      expect(await origin()).toBe(before);
    } finally {
      await closeAllSessions();
      rmSync(project, { recursive: true, force: true });
    }
  }, 60_000);
});
