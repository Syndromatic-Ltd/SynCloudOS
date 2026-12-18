/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { execFile, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { createWebDriverPage } from "./webdriver-page.mjs";

const NEEDS_MAC = "Real iPhone sessions need a Mac (Safari's remote automation).";
const ENABLE = "On the iPhone turn on Settings › Apps › Safari › Advanced › Remote Automation (and Web Inspector), and on the Mac run `safaridriver --enable` once.";

const run = (command, args, timeoutMs = 15_000) => new Promise((done, fail) => {
  execFile(command, args, { timeout: timeoutMs }, (error, stdout, stderr) => error ? fail(new Error((stderr || error.message).trim())) : done(String(stdout)));
});

/** iPhones the Mac can see through devicectl. */
export async function listIPhones() {
  if (process.platform !== "darwin") return { devices: [], reason: NEEDS_MAC };
  const directory = mkdtempSync(join(tmpdir(), "syncloudos-devicectl-"));
  try {
    const output = join(directory, "devices.json");
    await run("xcrun", ["devicectl", "list", "devices", "--json-output", output]);
    const devices = JSON.parse(readFileSync(output, "utf8")).result?.devices ?? [];
    return {
      devices: devices
        .filter(device => device.hardwareProperties?.platform === "iOS")
        .map(device => {
          const reachable = device.connectionProperties?.tunnelState === "connected" || device.connectionProperties?.transportType === "wired";
          return {
            id: device.hardwareProperties?.udid ?? device.identifier,
            model: device.deviceProperties?.name ?? device.hardwareProperties?.marketingName ?? "iPhone",
            os: device.deviceProperties?.osVersionNumber ? `iOS ${device.deviceProperties.osVersionNumber}` : "iOS",
            state: reachable ? "device" : "unavailable",
            ...(reachable ? {} : { hint: "Unlock the phone and connect it by cable, or pair it with this Mac in Xcode." }),
          };
        }),
    };
  } catch (error) {
    return { devices: [], reason: `devicectl could not list devices (${error.message.split("\n")[0]}). Install Xcode or its command line tools.` };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const freePort = () => new Promise(done => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => done(port)); });
});

export async function startSafariDriver(command = "safaridriver") {
  const port = await freePort();
  const child = spawn(command, ["--port", String(port)], { stdio: "ignore" });
  // A missing binary arrives as an 'error' event, which would otherwise take the whole server down.
  let failure = null;
  child.once("error", error => { failure = error; });
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (failure) throw new Error(`safaridriver could not start (${failure.code ?? failure.message}). ${ENABLE}`);
    if (child.exitCode !== null) break;
    if (await fetch(`${url}/status`).then(response => response.ok, () => false)) return { url, stop: async () => { child.kill(); } };
    await new Promise(done => setTimeout(done, 150));
  }
  child.kill();
  throw new Error(`safaridriver could not start. ${ENABLE}`);
}

/** The first private IPv4 address, which a phone on the same Wi-Fi can reach. */
export function lanAddress() {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) if (entry.family === "IPv4" && !entry.internal) return entry.address;
  }
  return null;
}

const isLoopback = hostname => ["127.0.0.1", "localhost", "[::1]"].includes(hostname);

/** Drive Safari on a real iPhone through safaridriver; the page must be reachable from the phone. */
export async function openIPhone({ id, url, options, startDriver = startSafariDriver, lanAddress: address = lanAddress(), platform = process.platform }) {
  if (platform !== "darwin") throw new Error(NEEDS_MAC);
  const target = new URL(url);
  const approximations = [];
  if (isLoopback(target.hostname)) {
    if (options.exposure !== "lan") throw new Error(`An iPhone cannot reach this computer's ${target.hostname}. Open the session with exposure: "lan" to serve it on your local network.`);
    if (!address) throw new Error("This computer has no local network address the iPhone could reach.");
    target.hostname = address;
    approximations.push("served on the local network so the phone can reach it");
  }
  const driver = await startDriver();
  try {
    const response = await fetch(`${driver.url}/session`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ capabilities: { alwaysMatch: { browserName: "safari", platformName: "iOS", "safari:deviceUDID": id } } }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.value?.sessionId) throw new Error(`Safari refused the automation session: ${payload.value?.message ?? response.status}. ${ENABLE}`);
    const capabilities = payload.value.capabilities ?? {};
    // Rewrite the session's loopback address to the LAN one, and turn the framework's probe on by query.
    const withProbe = next => {
      const parsed = new URL(next, target);
      if (isLoopback(parsed.hostname) && address) parsed.hostname = address;
      parsed.searchParams.set("syncloudos-probe", "1");
      return parsed.href;
    };
    const page = createWebDriverPage({ driverUrl: driver.url, sessionId: payload.value.sessionId, withProbe, onClose: () => driver.stop() });
    return {
      page,
      url: target.href,
      environment: {
        kind: "device", engine: "webkit", profile: `iphone:${id}`, device: capabilities["safari:deviceName"] ?? "iPhone",
        os: capabilities.platformVersion ? `iOS ${capabilities.platformVersion}` : "iOS", approximations, timing: "real",
      },
    };
  } catch (error) {
    await driver.stop();
    throw error;
  }
}

export const iphoneConnector = { list: listIPhones, open: openIPhone };
