/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createPlaywrightPage } from "./playwright-page.mjs";

const HINTS = {
  unauthorized: "Unlock the phone and tap Allow USB debugging, then try again.",
  offline: "Reconnect the cable, or run adb kill-server and plug the phone in again.",
  "no permissions": "This computer's user cannot reach the phone over USB; check the udev rules.",
};

function adbPath() {
  if (process.env.SYNCLOUDOS_ADB) return process.env.SYNCLOUDOS_ADB;
  const home = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
  const name = process.platform === "win32" ? "adb.exe" : "adb";
  if (home && existsSync(join(home, "platform-tools", name))) return join(home, "platform-tools", name);
  return name;
}

/** Run adb; a script path (the tests' fake adb) runs under this Node. */
export function adb(args, { timeoutMs = 15_000 } = {}) {
  const path = adbPath();
  const [command, argv] = /\.m?js$/u.test(path) ? [process.execPath, [path, ...args]] : [path, args];
  return new Promise((done, fail) => {
    execFile(command, argv, { timeout: timeoutMs, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        if (error.code === "ENOENT") fail(new Error("adb was not found. Install Android platform tools, or set SYNCLOUDOS_ADB or ANDROID_HOME."));
        else fail(new Error(`adb ${args.join(" ")} failed: ${(stderr || error.message).trim()}`));
        return;
      }
      done(String(stdout));
    });
  });
}

/** Phones adb can see, including ones waiting for the owner to allow debugging. */
export async function listAndroid() {
  let output;
  try { output = await adb(["devices", "-l"], { timeoutMs: 5_000 }); }
  catch (error) { return { devices: [], reason: error.message }; }
  const devices = [];
  for (const line of output.split(/\r?\n/u).slice(1)) {
    const match = /^(\S+)\s+(device|unauthorized|offline|no permissions|recovery|sideload|bootloader)\b(.*)$/u.exec(line.trim());
    if (!match) continue;
    const [, id, state, rest] = match;
    const model = /\bmodel:(\S+)/u.exec(rest)?.[1]?.replace(/_/gu, " ") ?? null;
    devices.push({ id, model, state, ...(HINTS[state] ? { hint: HINTS[state] } : {}) });
  }
  return { devices };
}

const loopback = url => { try { const parsed = new URL(url); return ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname) ? parsed.port || "80" : null; } catch { return null; } };

/** Drive Chrome on a USB phone: start it, forward its DevTools socket, and map the page's local port back to this computer. */
export async function openAndroid({ id, url, options, loadPlaywright }) {
  const { devices, reason } = await listAndroid();
  if (reason) throw new Error(reason);
  const device = devices.find(entry => entry.id === id);
  if (!device) throw new Error(`No Android phone ${id} is connected. Connected: ${devices.map(entry => entry.id).join(", ") || "none"}.`);
  if (device.state !== "device") throw new Error(`Android phone ${id} is ${device.state}. ${device.hint ?? ""}`.trim());
  const playwright = await loadPlaywright();
  const serial = ["-s", id];
  const cleanups = [];
  const cleanup = async () => { for (const step of cleanups.reverse()) await step().catch(() => {}); };
  try {
    await adb([...serial, "shell", "am", "start", "-a", "android.intent.action.VIEW", "-n", "com.android.chrome/com.google.android.apps.chrome.Main", "-d", "about:blank"]);
    const port = (await adb([...serial, "forward", "tcp:0", "localabstract:chrome_devtools_remote"])).trim();
    if (!/^\d+$/u.test(port)) throw new Error(`adb forward did not return a port (${port}). Is Chrome installed and USB debugging on?`);
    cleanups.push(() => adb([...serial, "forward", "--remove", `tcp:${port}`]));
    const pagePort = loopback(url);
    if (pagePort) {
      await adb([...serial, "reverse", `tcp:${pagePort}`, `tcp:${pagePort}`]);
      cleanups.push(() => adb([...serial, "reverse", "--remove", `tcp:${pagePort}`]));
    }
    let browser;
    const connectDeadline = Date.now() + 5_000;
    while (true) {
      try {
        browser = await playwright.chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 15_000 });
        break;
      } catch (error) {
        if (Date.now() >= connectDeadline) throw error;
        await new Promise(done => setTimeout(done, 250));
      }
    }
    cleanups.push(() => browser.close());
    const context = browser.contexts()[0] ?? await browser.newContext();
    await context.addInitScript(options.probeRequest);
    if (options.agentInitScript) await context.addInitScript(options.agentInitScript);
    const page = await context.newPage();
    if (options.colourScheme || options.reducedMotion) await page.emulateMedia({ colorScheme: options.colourScheme, reducedMotion: options.reducedMotion ? "reduce" : undefined });
    const os = (await adb([...serial, "shell", "getprop", "ro.build.version.release"]).catch(() => "")).trim();
    const devicePage = createPlaywrightPage({ page, context, engine: "chromium", touch: true, ownsContext: false, onClose: cleanup });
    return {
      page: devicePage,
      environment: { kind: "device", engine: "chromium", profile: `android:${id}`, device: device.model, os: os ? `Android ${os}` : "Android", approximations: [], timing: "real" },
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export const androidConnector = { list: listAndroid, open: openAndroid };
