/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { closeAllSessions, closeSession, getSession, openSession, registerDeviceConnector } from "../../scripts/developer-mcp/sessions.mjs";
import { listIPhones, openIPhone, startSafariDriver } from "../../scripts/developer-mcp/devices/ios.mjs";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==";

describe("real iPhone over Safari's WebDriver", () => {
  let fake: Server;
  let driverUrl: string;
  let project: string;
  const requests: { method: string; path: string; body: any }[] = [];
  const of = (method: string, path: RegExp) => requests.filter(request => request.method === method && path.test(request.path));
  beforeAll(async () => {
    project = mkdtempSync(resolve(tmpdir(), "syncloudos-ios-"));
    writeFileSync(resolve(project, "package.json"), "{}");
    fake = createServer((request, response) => {
      let raw = "";
      request.on("data", chunk => { raw += chunk; });
      request.on("end", () => {
        const body = raw ? JSON.parse(raw) : null;
        requests.push({ method: request.method!, path: request.url!, body });
        let value: unknown = null;
        if (request.url === "/session") value = { sessionId: "s1", capabilities: { browserName: "Safari", platformName: "iOS", "safari:deviceName": "iPhone 15" } };
        else if (request.url!.endsWith("/screenshot")) value = PNG;
        else if (request.url!.endsWith("/execute/async")) {
          const script = String(body.script);
          value = script.includes("canvas") ? { ok: true, value: PNG }
            : script.includes("innerWidth") ? { ok: true, value: { width: 393, height: 659, dpr: 3 } }
            : { ok: true, value: 42 };
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ value }));
      });
    });
    await new Promise<void>(done => fake.listen(0, "127.0.0.1", done));
    driverUrl = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
    const startDriver = async () => ({ url: driverUrl, stop: async () => {} });
    registerDeviceConnector("iphone", {
      list: async () => ({ devices: [{ id: "00008110-TEST", model: "Test iPhone", state: "device" }] }),
      open: (args: any) => openIPhone({ ...args, startDriver, lanAddress: "192.168.1.20", platform: "darwin" }),
    });
  });
  afterEach(async () => { await closeAllSessions(); requests.length = 0; });
  afterAll(async () => { await new Promise(done => fake.close(done)); rmSync(project, { recursive: true, force: true }); });

  it("says a Mac is needed anywhere else", async () => {
    if (process.platform === "darwin") return;
    expect(await listIPhones()).toEqual({ devices: [], reason: "Real iPhone sessions need a Mac (Safari's remote automation)." });
  });

  it("refuses to open a real iPhone anywhere but a Mac, before starting anything", async () => {
    let started = false;
    const attempt = openIPhone({ id: "x", url: "http://192.168.1.20:5173/", options: { exposure: "lan" }, platform: "win32", startDriver: async () => { started = true; return { url: driverUrl, stop: async () => {} }; } });
    await expect(attempt).rejects.toThrow("Real iPhone sessions need a Mac (Safari's remote automation).");
    expect(started).toBe(false);
  });

  it("reports a safaridriver that cannot be started instead of crashing the server", async () => {
    await expect(startSafariDriver("syncloudos-no-such-safaridriver")).rejects.toThrow(/safaridriver could not start/u);
  });

  it("asks Safari for the phone by UDID and opens the page at the computer's LAN address with the probe on", async () => {
    const { sessionId, environment } = await openSession({ projectRoot: project, profile: "iphone:00008110-TEST", url: "http://127.0.0.1:5198/journal", exposure: "lan" });
    expect(of("POST", /^\/session$/u)[0].body).toEqual({ capabilities: { alwaysMatch: { browserName: "safari", platformName: "iOS", "safari:deviceUDID": "00008110-TEST" } } });
    expect(of("POST", /\/url$/u)[0].body.url).toBe("http://192.168.1.20:5198/journal?syncloudos-probe=1");
    expect(environment).toMatchObject({ kind: "device", engine: "webkit", profile: "iphone:00008110-TEST", device: "iPhone 15", timing: "real" });
    expect(environment.approximations).toContain("served on the local network so the phone can reach it");
    const page = getSession(sessionId).page;
    expect(await page.evaluate("(value) => value + 1", 41)).toBe(42);
    const execute = of("POST", /\/execute\/async$/u).at(-1)!.body;
    expect(execute.script).toContain("(value) => value + 1");
    expect(execute.args[0]).toBe(41);
    await closeSession(sessionId);
    expect(of("DELETE", /^\/session\/s1$/u)).toHaveLength(1);
  });

  it("refuses a loopback page unless the session is exposed on the LAN", async () => {
    await expect(openSession({ projectRoot: project, profile: "iphone:00008110-TEST", url: "http://127.0.0.1:5198/" })).rejects.toThrow(/exposure: "lan"/u);
  });

  it("taps and drags with touch pointer actions, and holds a drag until release", async () => {
    const { sessionId } = await openSession({ projectRoot: project, profile: "iphone:00008110-TEST", url: "https://example.test/" });
    const page = getSession(sessionId).page;
    await page.tap(100, 200);
    const tap = of("POST", /\/actions$/u)[0].body.actions[0];
    expect(tap).toMatchObject({ type: "pointer", parameters: { pointerType: "touch" } });
    expect(tap.actions.map((action: any) => action.type)).toEqual(["pointerMove", "pointerDown", "pointerUp"]);
    expect(tap.actions[0]).toMatchObject({ x: 100, y: 200, origin: "viewport" });
    await page.drag({ x: 50, y: 40 }, { x: 50, y: 300 }, { steps: 4, durationMs: 200, hold: true });
    const drag = of("POST", /\/actions$/u)[1].body.actions[0].actions;
    expect(drag.map((action: any) => action.type)).toEqual(["pointerMove", "pointerDown", "pointerMove", "pointerMove", "pointerMove", "pointerMove"]);
    expect(drag.at(-1)).toMatchObject({ x: 50, y: 300, duration: 50 });
    await page.release();
    expect(of("POST", /\/actions$/u)[2].body.actions[0].actions.map((action: any) => action.type)).toEqual(["pointerUp"]);
    const shot = await page.screenshot({ clip: { x: 10, y: 10, width: 100, height: 50 } });
    expect(Buffer.isBuffer(shot)).toBe(true);
    expect(of("GET", /\/screenshot$/u)).toHaveLength(1);
    await expect(page.cpuThrottle(4)).rejects.toThrow(/iPhone/u);
  });
});
