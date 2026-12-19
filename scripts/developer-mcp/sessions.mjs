/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { describeProfiles, resolveProfile } from "./devices/profiles.mjs";
import { createPlaywrightPage } from "./devices/playwright-page.mjs";
import { resolveFromProjectOrTool } from "./resolve-tool.mjs";
import { androidConnector } from "./devices/android.mjs";
import { iphoneConnector } from "./devices/ios.mjs";
import { AGENT_INIT_SCRIPT } from "./observe.mjs";

const sessions = new Map();
const servers = new Map();
const browsers = new Map();
const connectors = new Map();
let openingCount = 0;
let poolLeaseCount = 0;
let envStartupChain = Promise.resolve();
let settings = { idleMs: 600_000, maxSessions: 4 };

const SAFE_ENV_KEY = /^(?:VITE_|SYNCLOUDOS_(?!ADB$))[A-Z0-9_]+$/u;

/** Keep Vite dev servers and Playwright browsers warm across a multi-device batch (e.g. runScenario). */
export function retainSessionPools() { poolLeaseCount += 1; }
export async function releaseSessionPools() {
  poolLeaseCount = Math.max(0, poolLeaseCount - 1);
  if (poolLeaseCount > 0 || sessions.size > 0 || openingCount > 0) return;
  for (const [key, starting] of [...servers.entries()]) {
    const entry = await starting.catch(() => null);
    if (entry && entry.users === 0) { servers.delete(key); await entry.server.close().catch(() => {}); }
  }
  for (const [engine, launching] of [...browsers.entries()]) {
    browsers.delete(engine);
    await launching.then(browser => browser.close()).catch(() => {});
  }
}

/** Tests shorten the idle timeout and the session cap. */
export function configureSessions(next) { settings = { ...settings, ...next }; }

/** Real-device drivers register here, so sessions stay ignorant of adb and WebDriver. */
export function registerDeviceConnector(kind, connector) { connectors.set(kind, connector); }

async function loadPlaywright(projectRoot) {
  const path = resolveFromProjectOrTool(projectRoot, "playwright");
  if (!path) throw new Error("Install playwright in the project (and its browsers with `npx playwright install chromium webkit`) to open device sessions.");
  const loaded = await import(pathToFileURL(path).href);
  // Playwright is CommonJS: plain Node puts its exports under default, a bundler may not.
  return loaded.devices && loaded.chromium ? loaded : loaded.default;
}

registerDeviceConnector("android", androidConnector);
registerDeviceConnector("iphone", iphoneConnector);

export async function listDevices({ projectRoot = process.cwd() } = {}) {
  let profiles = [];
  let reason;
  try { profiles = describeProfiles((await loadPlaywright(projectRoot)).devices); } catch (error) { reason = error.message; }
  const connected = [];
  const unavailable = [];
  for (const [kind, connector] of connectors) {
    try {
      const found = await connector.list();
      connected.push(...found.devices.map(device => ({ ...device, kind, profile: `${kind}:${device.id}` })));
      if (found.reason) unavailable.push({ kind, reason: found.reason });
    } catch (error) { unavailable.push({ kind, reason: error.message }); }
  }
  return { profiles, connected, unavailable, ...(reason ? { reason } : {}) };
}

async function browserFor(playwright, engine) {
  if (browsers.has(engine)) {
    const existing = await browsers.get(engine).catch(() => null);
    if (existing?.isConnected?.()) return existing;
    browsers.delete(engine);
  }
  const launching = playwright[engine].launch({ headless: true }).then(browser => {
    browser.once("disconnected", () => { if (browsers.get(engine) === launching) browsers.delete(engine); });
    return browser;
  }).catch(error => {
    browsers.delete(engine);
    throw new Error(`Could not start ${engine}: ${error.message.split("\n")[0]}. Install it with \`npx playwright install ${engine}\`.`);
  });
  browsers.set(engine, launching);
  return launching;
}

async function devServerFor(projectRoot, mode = "development", env = {}, exposure = "local") {
  for (const key of Object.keys(env ?? {})) {
    if (!SAFE_ENV_KEY.test(key)) throw new Error(`Refusing unsupported dev-server env key ${key}. Only VITE_* and SYNCLOUDOS_* (except SYNCLOUDOS_ADB) are allowed.`);
  }
  const key = JSON.stringify([resolve(projectRoot), mode, env, exposure]);
  if (!servers.has(key)) {
    const starting = (async () => {
      const vitePath = resolveFromProjectOrTool(projectRoot, "vite");
      if (!vitePath) throw new Error("Install vite in the project to open device sessions on it, or pass url.");
      const { createServer } = await import(pathToFileURL(vitePath).href);
      // Serialize process.env mutation around Vite startup so concurrent openSession calls never race.
      const runWithEnv = async () => {
        const previous = Object.fromEntries(Object.keys(env).map(name => [name, process.env[name]]));
        Object.assign(process.env, env);
        try {
          // A free port of our own, so an agent never shares HMR state with the developer's own dev server.
          const server = await createServer({ root: projectRoot, mode, logLevel: "silent", clearScreen: false, server: { host: exposure === "lan" ? "0.0.0.0" : "127.0.0.1", port: 0, strictPort: false,
            // Screenshots land in .syncloudos; a plugin that watches the project root would otherwise reload on each one.
            watch: { ignored: ["**/.syncloudos/**"] } } });
          await server.listen();
          const address = server.httpServer?.address();
          const url = `http://127.0.0.1:${address.port}/`;
          return { server, url, port: Number(new URL(url).port), users: 0 };
        } finally {
          for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
        }
      };
      const turn = envStartupChain.then(runWithEnv, runWithEnv);
      envStartupChain = turn.then(() => {}, () => {});
      return turn;
    })();
    servers.set(key, starting);
    starting.catch(() => servers.delete(key));
  }
  const entry = await servers.get(key);
  entry.users += 1;
  return { ...entry, release: async () => {
    entry.users -= 1;
    if (entry.users > 0 || poolLeaseCount > 0) return;
    servers.delete(key);
    await entry.server.close().catch(() => {});
  } };
}

// Runs before any page script, so the framework sees the request when it mounts.
const PROBE_REQUEST = "if (!window.__SYNCLOUDOS_PROBE__) window.__SYNCLOUDOS_PROBE__ = { requested: 1 };";

async function openEmulated(options, playwright) {
  const profile = resolveProfile(options.profile, { inApp: options.inApp, devices: playwright.devices });
  const contextOptions = {
    ...profile.contextOptions,
    colorScheme: options.colourScheme ?? "light",
    reducedMotion: options.reducedMotion ? "reduce" : "no-preference",
  };
  let context;
  let cleanup;
  if (options.inApp && profile.engine === "chromium") {
    // WebViews in Instagram, X and Facebook raise text below 8px; a Chromium profile preference does the same.
    const userData = mkdtempSync(join(tmpdir(), "syncloudos-inapp-"));
    mkdirSync(join(userData, "Default"), { recursive: true });
    writeFileSync(join(userData, "Default", "Preferences"), JSON.stringify({ webkit: { webprefs: { minimum_font_size: 8, minimum_logical_font_size: 8 } } }));
    // The headless shell ignores profile preferences, so this mode runs full Chromium headless.
    context = await playwright.chromium.launchPersistentContext(userData, { headless: true, channel: "chromium", ...contextOptions });
    cleanup = () => rmSync(userData, { recursive: true, force: true });
  } else {
    const browser = await browserFor(playwright, profile.engine);
    context = await browser.newContext(contextOptions);
  }
  try {
    await context.addInitScript(PROBE_REQUEST);
    await context.addInitScript(AGENT_INIT_SCRIPT);
    const page = context.pages()[0] ?? await context.newPage();
    const devicePage = createPlaywrightPage({ page, context, engine: profile.engine, touch: Boolean(contextOptions.hasTouch), onClose: cleanup });
    if (options.cpuThrottle) {
      await devicePage.cpuThrottle(options.cpuThrottle);
      profile.approximations.push(`CPU slowed ${options.cpuThrottle}× to approximate a phone`);
    }
    const environment = {
      kind: "emulated", engine: profile.engine, profile: profile.name + (options.inApp ? ":inApp" : ""), device: profile.device ?? null, os: profile.os,
      approximations: profile.approximations, timing: "relative-only",
    };
    return { page: devicePage, environment };
  } catch (error) {
    await context.close().catch(() => {});
    cleanup?.();
    throw error;
  }
}

function armIdle(session) {
  clearTimeout(session.idleTimer);
  session.idleTimer = setTimeout(() => { closeSession(session.id).catch(() => {}); }, settings.idleMs);
  session.idleTimer.unref?.();
}

async function signInLocally(page) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const clicked = await page.evaluate(`() => {
      const button = [...document.querySelectorAll("button")].find(item => /^Sign in locally as /u.test((item.getAttribute("aria-label") ?? item.textContent ?? "").trim()));
      if (!button) return false;
      button.click();
      return true;
    }`).catch(() => false);
    if (clicked) {
      while (Date.now() < deadline + 15_000) {
        if (!await page.evaluate("() => Boolean(document.querySelector('.syncloudos-login-gate'))").catch(() => true)) return true;
        await new Promise(done => setTimeout(done, 100));
      }
      throw new Error("Signed in locally, but the login gate never closed.");
    }
    await new Promise(done => setTimeout(done, 200));
  }
  return false;
}

/** Open a device session: an emulated profile, or a connected phone named `android:<serial>` or `iphone:<udid>`. */
export async function openSession(options = {}) {
  const { projectRoot = process.cwd(), profile = "android" } = options;
  if (sessions.size >= settings.maxSessions) throw new Error(`Close a session first: ${settings.maxSessions} are open.`);
  if (options.url !== undefined && !/^https?:\/\//iu.test(options.url)) throw new Error("url must be an http or https address.");
  if (options.exposure === "lan" && !/^iphone:/u.test(profile)) throw new Error('exposure: "lan" is only for a real iPhone, which cannot reach this computer\'s 127.0.0.1.');
  const server = options.url ? null : await devServerFor(projectRoot, options.mode, options.env, options.exposure);
  let opened;
  openingCount += 1;
  try {
    const [kind, id] = profile.includes(":") && !profile.endsWith(":inApp") ? profile.split(/:(.*)/su) : [null, null];
    if (kind) {
      const connector = connectors.get(kind);
      if (!connector) throw new Error(`No ${kind} device support is available.`);
      opened = await connector.open({ id, url: options.url ?? server.url, options: { ...options, probeRequest: PROBE_REQUEST, agentInitScript: AGENT_INIT_SCRIPT }, loadPlaywright: () => loadPlaywright(projectRoot) });
    } else {
      const name = profile.endsWith(":inApp") ? profile.slice(0, -":inApp".length) : profile;
      opened = await openEmulated({ ...options, profile: name, inApp: options.inApp || profile.endsWith(":inApp") }, await loadPlaywright(projectRoot));
    }
  } catch (error) {
    await server?.release();
    throw error;
  } finally {
    openingCount -= 1;
  }
  const id = randomUUID().slice(0, 8);
  const session = {
    id, projectRoot: resolve(projectRoot), page: opened.page, environment: opened.environment,
    url: opened.url ?? options.url ?? server.url, server, shots: 0, traces: new Map(),
    runDirectory: resolve(projectRoot, ".syncloudos/runs", id),
  };
  sessions.set(id, session);
  armIdle(session);
  try {
    await session.page.goto(session.url);
    if (options.signIn === "local") session.signedIn = await signInLocally(session.page);
  } catch (error) {
    await closeSession(id);
    throw error;
  }
  return { sessionId: id, environment: session.environment, url: session.url, ...(options.signIn ? { signedIn: session.signedIn } : {}) };
}

/** The live session; every use pushes back its idle timeout. */
export function getSession(id) {
  const session = sessions.get(id);
  if (!session) throw new Error(`Session ${id} is closed.`);
  armIdle(session);
  return session;
}

export async function closeSession(id) {
  const session = sessions.get(id);
  if (!session) return { closed: false };
  sessions.delete(id);
  clearTimeout(session.idleTimer);
  await session.page.close().catch(() => {});
  await session.server?.release();
  if (sessions.size === 0 && openingCount === 0 && poolLeaseCount === 0) {
    for (const [engine, launching] of browsers) {
      browsers.delete(engine);
      await launching.then(browser => browser.close()).catch(() => {});
    }
  }
  return { closed: true };
}

export async function closeAllSessions() {
  for (const id of [...sessions.keys()]) await closeSession(id);
  if (poolLeaseCount === 0 && openingCount === 0) {
    for (const [key, starting] of [...servers.entries()]) {
      const entry = await starting.catch(() => null);
      if (entry && entry.users === 0) { servers.delete(key); await entry.server.close().catch(() => {}); }
    }
    for (const [engine, launching] of [...browsers.entries()]) {
      browsers.delete(engine);
      await launching.then(browser => browser.close()).catch(() => {});
    }
  }
}
