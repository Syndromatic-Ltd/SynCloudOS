/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { chromium, type Browser } from "playwright";
import { closeAllSessions, closeSession, getSession, listDevices, openSession } from "../../scripts/developer-mcp/sessions.mjs";
import { listAndroid } from "../../scripts/developer-mcp/devices/android.mjs";
import { look } from "../../scripts/developer-mcp/observe.mjs";
import { servePages } from "../fixtures/developer-mcp/serve-pages.mjs";

const freePort = () => new Promise<number>(done => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => { const { port } = server.address() as { port: number }; server.close(() => done(port)); });
});

describe("real Android over adb", () => {
  let pages: { url: string; close(): Promise<void> };
  let project: string;
  let statePath: string;
  let phone: Browser;
  let cdpPort: number;
  const state = () => JSON.parse(readFileSync(statePath, "utf8"));
  beforeAll(async () => {
    pages = await servePages();
    project = mkdtempSync(resolve(tmpdir(), "syncloudos-android-"));
    writeFileSync(resolve(project, "package.json"), "{}");
    cdpPort = await freePort();
    // A local Chromium with a debugging port plays the phone's Chrome.
    phone = await chromium.launch({ headless: true, args: [`--remote-debugging-port=${cdpPort}`] });
    statePath = resolve(project, "adb-state.json");
    writeFileSync(statePath, JSON.stringify({
      cdpPort, calls: [], forwards: [], reverses: [],
      devices: [{ serial: "R58M123", state: "device", model: "SM_S911B" }, { serial: "emulator-5554", state: "unauthorized", model: "sdk_gphone64" }],
    }));
    process.env.SYNCLOUDOS_ADB = resolve(import.meta.dirname, "../fixtures/developer-mcp/fake-adb.mjs");
    process.env.SYNCLOUDOS_FAKE_ADB_STATE = statePath;
  });
  afterEach(async () => { await closeAllSessions(); });
  afterAll(async () => {
    delete process.env.SYNCLOUDOS_ADB;
    delete process.env.SYNCLOUDOS_FAKE_ADB_STATE;
    await phone.close();
    await pages.close();
    rmSync(project, { recursive: true, force: true });
  });

  it("lists phones from adb devices -l, keeping an unauthorised one with how to fix it", async () => {
    const found = await listAndroid();
    expect(found.devices).toEqual([
      expect.objectContaining({ id: "R58M123", model: "SM S911B", state: "device" }),
      expect.objectContaining({ id: "emulator-5554", state: "unauthorized", hint: expect.stringMatching(/Allow USB debugging/u) }),
    ]);
    const listed = await listDevices({ projectRoot: project });
    expect(listed.connected.map((device: any) => device.profile)).toEqual(["android:R58M123", "android:emulator-5554"]);
  });

  it("opens Chrome on the phone over its debugging socket, maps the page's port back, and removes both on close", async () => {
    const { sessionId, environment } = await openSession({ projectRoot: project, profile: "android:R58M123", url: pages.url + "controls.html" });
    expect(environment).toMatchObject({ kind: "device", engine: "chromium", profile: "android:R58M123", device: "SM S911B", os: "Android 15", timing: "real", approximations: [] });
    const port = new URL(pages.url).port;
    expect(state().forwards).toEqual([`tcp:${cdpPort}`]);
    expect(state().reverses).toEqual([`tcp:${port}`]);
    expect(state().calls).toEqual(expect.arrayContaining([expect.stringMatching(/^R58M123 shell am start .*com\.android\.chrome/u)]));
    const shot = await look(getSession(sessionId), { name: "phone" });
    expect(shot.width).toBeGreaterThan(0);
    await closeSession(sessionId);
    expect(state().forwards).toEqual([]);
    expect(state().reverses).toEqual([]);
    expect(phone.isConnected()).toBe(true);
  }, 60_000);

  it("refuses an unauthorised phone with what to do", async () => {
    await expect(openSession({ projectRoot: project, profile: "android:emulator-5554", url: pages.url + "controls.html" })).rejects.toThrow(/Allow USB debugging/u);
  });
});
