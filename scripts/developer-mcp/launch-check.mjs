/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// Launch smoke check: loads the project's host entry in a jsdom page through the project's own
// Vite configuration, so the production browser host launches the application exactly as a
// browser would. validate runs it in a child process; it never shares globals with the server.
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { format } from "node:util";

const TIMEOUT_MS = (() => {
  const raw = Number(process.env.SYNCLOUDOS_LAUNCH_TIMEOUT_MS);
  return Number.isFinite(raw) && raw >= 500 ? raw : 60000;
})();
const SETTLE_MS = Math.min(2000, Math.max(150, Math.floor(TIMEOUT_MS / 4)));
const SOFT_WATCHDOG_MS = Math.max(250, TIMEOUT_MS - Math.min(3000, Math.floor(TIMEOUT_MS * 0.25)));
const MARKER = "__SYNCLOUDOS_LAUNCH_CHECK__";
// jsdom reports browser features it does not implement (canvas contexts, layout, media) through
// console.error. They are limits of the check, not faults in the application.
/** What the check cannot see, so a passing launch is not read as more than it is. */
const LIMITS = Object.freeze(["No layout, canvas drawing or WebGL: visual problems are not detected.", "Workers start but never reply: work they do is not checked."]);
const ENVIRONMENT_NOISE =/^(?:Error: )?Not implemented:|^Could not parse CSS stylesheet/u;

/** The module script the project's index.html loads, as a root-relative URL. */
export function hostEntryFor(root) {
  const html = resolve(root, "index.html");
  if (!existsSync(html)) return null;
  const match = /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["']/iu.exec(readFileSync(html, "utf8"))
    ?? /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*\btype=["']module["']/iu.exec(readFileSync(html, "utf8"));
  if (!match || /^[a-z]+:/iu.test(match[1])) return null;
  return match[1].startsWith("/") ? match[1] : `/${match[1].replace(/^\.\//u, "")}`;
}

/** Runs the launch check for `root` in a child process and returns findings. */
export async function runLaunchCheck(root) {
  const require = createRequire(resolve(root, "package.json"));
  const missing = ["vite", "jsdom"].filter(name => { try { require.resolve(name); return false; } catch { return true; } });
  if (missing.length) return { ran: false, reason: `Install ${missing.join(" and ")} in the project to run the launch check.`, findings: [] };
  const entry = hostEntryFor(root);
  if (!entry) return { ran: false, reason: "No module script in index.html names the host entry.", findings: [] };
  const report = await new Promise(done => {
    execFile(process.execPath, [fileURLToPath(import.meta.url), root, entry], { cwd: root, timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const line = stdout.split(/\r?\n/u).find(value => value.startsWith(MARKER));
      if (line) { done(JSON.parse(line.slice(MARKER.length))); return; }
      const stderrSummary = (stderr ?? "").replace(/\u001b\[[0-9;]*m/gu, "").trim().split(/\r?\n/u).slice(-4).join(" | ");
      const timeoutMsg = `LAUNCH_TIMEOUT: The launch did not settle within ${TIMEOUT_MS / 1000} seconds.${stderrSummary ? ` Last output: ${stderrSummary}` : ""}`;
      done({ problems: [{ kind: "load", message: error?.killed ? timeoutMsg : String(error?.message ?? "The launch check process failed.") }], stopped: false });
    });
  });
  const findings = [];
  const file = entry.replace(/^\//u, "");
  for (const problem of report.problems) {
    const fatal = problem.kind === "load";
    findings.push({ file, line: 1, rule: fatal ? "launch.failed" : "launch.error", ...(fatal ? {} : { severity: "warning" }), message: fatal ? `The application did not launch: ${problem.message}` : `${problem.kind === "console.error" ? "Logged during launch" : "Thrown during launch"}: ${problem.message}` });
  }
  if (report.stopped) {
    // The errors logged while it failed say why; fold them into the one finding.
    const logged = findings.filter(finding => finding.rule === "launch.error").map(finding => finding.message.replace(/^Logged during launch: |^Thrown during launch: /u, ""));
    findings.splice(0, findings.length, ...findings.filter(finding => finding.rule !== "launch.error"));
    findings.push({ file, line: 1, rule: "launch.stopped", message: `The application showed a system alert during launch: "${report.text}"${logged.length ? ` Errors logged: ${logged.join(" ; ")}` : ""}` });
  }
  for (const finding of report.chromeFindings ?? []) {
    findings.push({ file, line: 1, rule: finding.rule, ...(finding.severity ? { severity: finding.severity } : {}), message: finding.message });
  }
  return { ran: true, entry, limits: LIMITS, ...(report.diagnostics ? { diagnostics: report.diagnostics } : {}), findings };
}

export function resolveFromProjectOrTool(root, specifier) {
  for (const base of [resolve(root, "package.json"), fileURLToPath(import.meta.url)]) {
    try { return createRequire(base).resolve(specifier); } catch {}
  }
  return null;
}

/** Runs a real-browser Playwright Chromium smoke check at desktop (1280x800) and mobile (390x844). */
export async function runBrowserLaunchCheck(root) {
  const vitePath = resolveFromProjectOrTool(root, "vite");
  const playwrightPath = resolveFromProjectOrTool(root, "playwright");
  if (!vitePath || !playwrightPath) {
    const missing = [!vitePath && "vite", !playwrightPath && "playwright"].filter(Boolean);
    return { ran: false, reason: `Install ${missing.join(" and ")} to run the browser launch check.`, findings: [] };
  }
  const entry = hostEntryFor(root);
  if (!entry) return { ran: false, reason: "No module script in index.html names the host entry.", findings: [] };
  const file = entry.replace(/^\//u, "");
  const { createServer } = await import(pathToFileURL(vitePath).href);
  const { chromium } = await import(pathToFileURL(playwrightPath).href);
  const findings = [];
  const viewports = [];
  let server;
  let browser;
  try {
    server = await createServer({ root, logLevel: "silent", server: { host: "127.0.0.1", port: 0, strictPort: false } });
    await server.listen();
    const address = server.httpServer?.address();
    const url = server.resolvedUrls?.local?.[0] ?? (typeof address === "object" && address ? `http://127.0.0.1:${address.port}/` : null);
    if (!url) return { ran: false, reason: "Vite dev server did not report a local address.", findings: [] };
    browser = await chromium.launch({ headless: true });
    const targets = [
      { name: "desktop", width: 1280, height: 800 },
      { name: "mobile", width: 390, height: 844 },
    ];
    for (const target of targets) {
      const context = await browser.newContext({ viewport: { width: target.width, height: target.height } });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(`pageerror: ${error.message}`));
      page.on("console", message => {
        if (message.type() === "error") {
          const text = message.text();
          if (!/favicon\.ico/iu.test(text)) errors.push(`console.error: ${text}`);
        }
      });
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.waitForFunction(() => {
          const rootEl = document.getElementById("root");
          return Boolean(rootEl && (rootEl.childElementCount > 0 || (rootEl.textContent ?? "").trim().length > 0));
        }, null, { timeout: 10000 }).catch(() => {});
        await page.waitForTimeout(500);
        const snapshot = await page.evaluate(() => {
          const squash = (value) => (value ?? "").replace(/\s+/gu, " ").trim();
          const alertEl = document.querySelector(".syncloudos-system-alert");
          const alertText = alertEl ? squash(alertEl.textContent).slice(0, 500) : "";
          const rootEl = document.getElementById("root");
          const primaryEl = document.querySelector('[data-nse-control="window"], .syncloudos-stage-viewport, .syncloudos-stage-surface, #root > *') ?? rootEl;
          const rootRect = rootEl ? rootEl.getBoundingClientRect() : { width: 0, height: 0 };
          const primaryRect = primaryEl ? primaryEl.getBoundingClientRect() : { width: 0, height: 0 };
          const stageEl = document.querySelector(".syncloudos-stage-viewport, .syncloudos-stage-shell");
          const stageInfo = stageEl ? (() => {
            const style = getComputedStyle(stageEl);
            const rect = stageEl.getBoundingClientRect();
            return { present: true, position: style.position, width: Math.round(rect.width), height: Math.round(rect.height) };
          })() : { present: false, position: "", width: 0, height: 0 };
          return {
            stopped: Boolean(alertEl),
            alertText,
            rootRect: { width: Math.round(rootRect.width), height: Math.round(rootRect.height) },
            primaryRect: { width: Math.round(primaryRect.width), height: Math.round(primaryRect.height) },
            stageInfo,
          };
        });
        viewports.push({ name: target.name, width: target.width, height: target.height, primaryRect: snapshot.primaryRect, stageInfo: snapshot.stageInfo, errors: errors.length });
        for (const err of errors) {
          findings.push({ file, line: 1, rule: "browser.launch.error", message: `[${target.name} ${target.width}x${target.height}] ${err}` });
        }
        if (snapshot.stopped) {
          findings.push({ file, line: 1, rule: "browser.launch.stopped", message: `[${target.name} ${target.width}x${target.height}] The application showed a system alert in Chromium: "${snapshot.alertText}"` });
        }
        if (snapshot.primaryRect.width <= 0 || snapshot.primaryRect.height <= 0) {
          findings.push({ file, line: 1, rule: "browser.launch.layout", message: `[${target.name} ${target.width}x${target.height}] Primary application content rendered with zero bounds (${snapshot.primaryRect.width}x${snapshot.primaryRect.height}). Ensure @syndromatic/syncloudos/browser/styles.css is imported and the root container fills the viewport.` });
        }
        if (snapshot.stageInfo.present && (snapshot.stageInfo.width <= 0 || snapshot.stageInfo.height <= 0 || (snapshot.stageInfo.position !== "fixed" && snapshot.stageInfo.height < 100))) {
          findings.push({ file, line: 1, rule: "browser.launch.styles", message: `[${target.name} ${target.width}x${target.height}] Stage viewport styles appear missing or collapsed (position=${snapshot.stageInfo.position || "static"}, ${snapshot.stageInfo.width}x${snapshot.stageInfo.height}). Import @syndromatic/syncloudos/browser/styles.css.` });
        }
      } finally {
        await context.close();
      }
    }
    return { ran: true, entry, viewports, findings };
  } catch (error) {
    findings.push({ file, line: 1, rule: "browser.launch.failed", message: `Real-browser launch check failed: ${describe(error)}` });
    return { ran: true, entry, viewports, findings };
  } finally {
    try { await browser?.close(); } catch {}
    try { await server?.close(); } catch {}
  }
}

function describe(error) {
  const parts = [];
  for (let value = error, depth = 0; value && depth < 4; value = value.cause ?? value.error, depth++) {
    let part;
    if (value instanceof Error) part = `${value.name}: ${value.message}`;
    else if (typeof value === "object") {
      // A captured SynCloudOS error report or operation result: its code, then what went wrong.
      part = [value.code, value.technicalMessage ?? value.message, value.technicalDetails].filter(item => typeof item === "string" && item).join(": ");
      if (!part && !value.error && !value.cause) part = JSON.stringify(value).slice(0, 300);
    } else part = String(value);
    // Wrapped errors repeat their cause's message; keep a link only when it adds something.
    const message = part?.replace(/^[\w-]+: /u, "");
    if (part && !parts.some(previous => message && previous.includes(message))) parts.push(part);
  }
  return parts.join(" <- caused by ").replace(/\u001b\[[0-9;]*m/gu, "").slice(0, 1200);
}

function callerFrame(skip = 2) {
  const lines = (new Error().stack ?? "").split(/\r?\n/u).slice(skip + 1);
  const frame = lines.find(line => !line.includes("launch-check.mjs") && !line.includes("node:internal")) ?? lines[0];
  return frame ? frame.trim().replace(/^at\s+/u, "") : "unknown";
}

function createFastComputedStyle(page) {
  const nativeGetComputedStyle = page.getComputedStyle.bind(page);
  let cachedSignature = "";
  let cachedTokens = new Map();
  const readDocumentTokens = () => {
    const styles = page.document.querySelectorAll("style");
    let signature = `${styles.length}:`;
    for (const style of styles) signature += `${style.textContent?.length ?? 0},`;
    if (signature === cachedSignature) return cachedTokens;
    const map = new Map();
    const tokenPattern = /(--[A-Za-z0-9_-]+)\s*:\s*([^;{}]+?)(?=[;}])/gu;
    for (const style of styles) {
      const css = style.textContent ?? "";
      for (const match of css.matchAll(tokenPattern)) map.set(match[1], match[2].trim());
    }
    cachedSignature = signature;
    cachedTokens = map;
    return map;
  };
  const resolveInlineCustomProperty = (element, name) => {
    for (let current = element; current && current.nodeType === 1; current = current.parentElement) {
      const value = current.style?.getPropertyValue?.(name)?.trim();
      if (value) return value;
    }
    return "";
  };
  const resolveTokenValue = (element, name, depth = 0) => {
    if (depth > 4) return "";
    let raw = resolveInlineCustomProperty(element, name);
    if (!raw) raw = readDocumentTokens().get(name) ?? "";
    if (!raw) return "";
    const varMatch = /^var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*([^)]+))?\)$/u.exec(raw);
    if (varMatch) {
      const resolved = resolveTokenValue(element, varMatch[1], depth + 1);
      return resolved || (varMatch[2]?.trim() ?? "");
    }
    return raw;
  };
  return (element, pseudoElement) => {
    if (pseudoElement || !element || element.nodeType !== 1) return nativeGetComputedStyle(element, pseudoElement);
    let realStyle = null;
    const ensureReal = () => {
      if (!realStyle) realStyle = nativeGetComputedStyle(element);
      return realStyle;
    };
    return new Proxy({}, {
      get(_target, prop) {
        if (prop === "getPropertyValue") {
          return (name) => {
            if (typeof name === "string" && name.startsWith("--")) return resolveTokenValue(element, name);
            return ensureReal().getPropertyValue(name);
          };
        }
        const style = ensureReal();
        const value = Reflect.get(style, prop, style);
        return typeof value === "function" ? value.bind(style) : value;
      },
      has(_target, prop) { return prop in ensureReal(); },
      ownKeys() { return Reflect.ownKeys(ensureReal()); },
      getOwnPropertyDescriptor(_target, prop) { return Object.getOwnPropertyDescriptor(ensureReal(), prop); },
    });
  };
}

async function child(root, entry) {
  const require = createRequire(resolve(root, "package.json"));
  const { JSDOM } = require("jsdom");
  const { createServer } = await import(pathToFileURL(require.resolve("vite")).href);
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: "http://localhost/", pretendToBeVisual: true });
  const page = dom.window;
  let phase = "initializing-dom";
  let lastCustomPropertyRead = null;
  const activeRafFrames = new Map();
  const activeIntervals = new Map();
  const nativeRaf = page.requestAnimationFrame?.bind(page) ?? ((cb) => setTimeout(() => cb(Date.now()), 16));
  const nativeCancelRaf = page.cancelAnimationFrame?.bind(page) ?? clearTimeout;
  page.requestAnimationFrame = (callback) => {
    const frame = callerFrame(2);
    const id = nativeRaf((ts) => {
      activeRafFrames.delete(id);
      callback(ts);
    });
    activeRafFrames.set(id, frame);
    return id;
  };
  page.cancelAnimationFrame = (id) => {
    activeRafFrames.delete(id);
    return nativeCancelRaf(id);
  };
  const nativeSetInterval = globalThis.setInterval.bind(globalThis);
  const nativeClearInterval = globalThis.clearInterval.bind(globalThis);
  globalThis.setInterval = (callback, ms, ...args) => {
    const frame = callerFrame(2);
    const handle = nativeSetInterval(callback, ms, ...args);
    activeIntervals.set(handle, `${frame} (${ms ?? 0}ms)`);
    return handle;
  };
  globalThis.clearInterval = (handle) => {
    activeIntervals.delete(handle);
    return nativeClearInterval(handle);
  };
  page.setInterval = globalThis.setInterval;
  page.clearInterval = globalThis.clearInterval;
  const fastComputedStyle = createFastComputedStyle(page);
  page.getComputedStyle = (element, pseudo) => {
    const style = fastComputedStyle(element, pseudo);
    return new Proxy(style, {
      get(target, prop, receiver) {
        if (prop === "getPropertyValue") {
          const fn = Reflect.get(target, prop, receiver);
          return (name) => {
            if (typeof name === "string" && name.startsWith("--")) lastCustomPropertyRead = `${name} @ ${callerFrame(2)}`;
            return fn(name);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  };
  for (const key of Object.getOwnPropertyNames(page)) {
    if (key in globalThis) continue;
    try { Object.defineProperty(globalThis, key, { value: page[key], configurable: true, writable: true }); } catch {}
  }
  page.matchMedia ??= () => ({ matches: false, media: "", onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent() { return false; } });
  for (const key of ["window", "document", "navigator", "location", "history", "localStorage", "sessionStorage", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle", "matchMedia"]) {
    try { Object.defineProperty(globalThis, key, { value: page[key], configurable: true, writable: true }); } catch {}
  }
  // jsdom runs no workers. A worker that accepts messages and never answers lets an application
  // that starts one finish launching; work it hands to the worker simply stays pending.
  class LaunchCheckWorker extends page.EventTarget {
    constructor() { super(); this.onmessage = null; this.onerror = null; this.onmessageerror = null; }
    postMessage() {}
    terminate() {}
  }
  for (const key of ["Worker", "SharedWorker"]) {
    if (globalThis[key] === undefined) { page[key] = LaunchCheckWorker; globalThis[key] = LaunchCheckWorker; }
  }
  const problems = [];
  const note =(kind, message) => { const text = message.replace(/\u001b\[[0-9;]*m/gu, "").trim(); if (text && !ENVIRONMENT_NOISE.test(text) && !text.includes("Error when evaluating SSR module")) problems.push({ kind, message: text.split(/\r?\n/u).slice(0, 4).join(" | ").slice(0, 1200) }); };
  const write = process.stdout.write.bind(process.stdout);
  const softWatchdog = setTimeout(() => {
    const activeWork = [
      ...[...activeRafFrames.values()].slice(-3).map(frame => `rAF: ${frame}`),
      ...[...activeIntervals.values()].slice(-3).map(frame => `interval: ${frame}`),
      ...(lastCustomPropertyRead ? [`last getComputedStyle: ${lastCustomPropertyRead}`] : []),
    ];
    const diagnostics = { phase, activeRafCount: activeRafFrames.size, activeIntervalCount: activeIntervals.size, activeWork };
    const detail = activeWork.length ? ` Pending work: ${activeWork.join("; ")}.` : "";
    problems.push({ kind: "load", message: `LAUNCH_TIMEOUT: The launch did not settle within ${TIMEOUT_MS / 1000} seconds (phase: ${phase}).${detail}` });
    write(MARKER + JSON.stringify({ problems, stopped: false, text: "", chromeFindings: [], diagnostics }) + "\n");
    process.exit(0);
  }, SOFT_WATCHDOG_MS);
  softWatchdog.unref?.();
  console.error = (...args) => note("console.error", format(...args.map(value => value instanceof Error ? describe(value) : value)));
  console.warn = () => {};
  console.log = () => {};
  process.on("unhandledRejection", reason => note("uncaught", describe(reason)));
  process.on("uncaughtException", error => note("uncaught", describe(error)));
  page.addEventListener("error", event => note("uncaught", describe(event.error ?? event.message)));
  // Browser module namespaces hold data properties, which SynCloudOS requires of a lazy SynWare
  // entry; Vite's module runner exposes getters. Snapshot the project module's lazy imports.
  const browserNamespaces = {
    name: "syncloudos-launch-check",
    enforce: "post",
    transform(code, id, options) {
      if (!options?.ssr || !id.includes("virtual:syncloudos") || !code.includes("import(")) return null;
      return { code: "const __scosNamespace = (module) => module.then((value) => Object.freeze({ ...value }));\n" + code.replace(/\bimport\(([^()]*)\)/gu, "__scosNamespace(import($1))"), map: null };
    },
  };
  let server;
  try {
    phase = "creating-vite-server";
    server = await createServer({ root, logLevel: "silent", appType: "custom", plugins: [browserNamespaces], server: { middlewareMode: true, hmr: false, ws: false }, ssr: { noExternal: [/^@syndromatic\//u] } });
    phase = "loading-entry";
    await server.ssrLoadModule(entry);
    phase = "settling";
    await new Promise(done => setTimeout(done, SETTLE_MS));
  } catch (error) {
    problems.push({ kind: "load", message: describe(error) });
  }
  phase = "inspecting-dom";
  clearTimeout(softWatchdog);
  // A launch that commits can still end on a system alert (a render failure, a crash after
  // launch). Report the alert's own words, plus its technical details when it rendered them.
  const alert = page.document.querySelector(".syncloudos-system-alert");
  const squash = value => (value ?? "").replace(/\s+/gu, " ").trim();
  let text = squash(page.document.body.textContent);
  if (alert) {
    alert.querySelector(".nse-alert-disclosure")?.click();
    await new Promise(done => setTimeout(done, 100));
    const copy = [...alert.querySelectorAll("h1,h2,h3,p")].map(node => squash(node.textContent)).filter(Boolean).join(" ");
    const details = squash(alert.querySelector(".nse-alert-details-text")?.textContent);
    text = `${copy}${details ? `" Technical details: "${details}` : ""}`;
  }
  const stopped = Boolean(alert);
  const chromeFindings = stopped ? [] : inspectRenderedChrome(page.document);
  write(MARKER + JSON.stringify({ problems, stopped, text: text.slice(0, 600), chromeFindings }) + "\n");
  try { await server?.close(); } catch {}
  process.exit(0);
}

/** Inspect rendered DOM chrome per window after launch settles. */
function inspectRenderedChrome(document) {
  const findings = [];
  const isVisible = (element) => {
    if (!element || element.hidden) return false;
    if (element.getAttribute("aria-hidden") === "true") return false;
    if (element.closest("[hidden], [aria-hidden='true'], [inert]")) return false;
    for (let current = element; current && current.nodeType === 1; current = current.parentElement) {
      const style = current.style;
      if (style?.display === "none" || style?.visibility === "hidden") return false;
    }
    return true;
  };
  const isInteractiveControl = (element) => element.matches('button, [role="button"], a[href]');
  const windowRoots = [...document.querySelectorAll('[data-nse-control="window"]')].filter(isVisible);
  const scopes = windowRoots.length > 0 ? windowRoots : [document.body];
  const ownedInScope = (scope, selector) => [...scope.querySelectorAll(selector)].filter((element) => {
    if (!isVisible(element)) return false;
    if (scope !== document.body) {
      const nearestWindow = element.closest('[data-nse-control="window"]');
      if (nearestWindow && nearestWindow !== scope) return false;
    }
    return true;
  });
  for (const scope of scopes) {
    const titlebars = ownedInScope(scope, '[data-nse-part="header"][data-nse-chrome], [data-nse-control="window"] > [data-nse-part="header"], header[class*="titlebar" i], header[class*="title-bar" i], header[class*="topbar" i]');
    if (titlebars.length > 1) {
      findings.push({
        rule: "idiom.duplicate-chrome",
        severity: "error",
        message: `A rendered window shows ${titlebars.length} visible title bars. Drop "titled" from styleMask when drawing custom window chrome, or use NSEWindowController's system title bar.`,
      });
    }
    const toolbars = ownedInScope(scope, '[role="toolbar"], [data-nse-control="toolbar"]').filter((element) => {
      if (element.getAttribute("data-nse-type") === "tool-button-group") return false;
      const parentToolbar = element.parentElement?.closest('[role="toolbar"], [data-nse-control="toolbar"]');
      return !parentToolbar || parentToolbar === element;
    });
    if (toolbars.length > 1) {
      findings.push({
        rule: "idiom.duplicate-chrome",
        severity: "error",
        message: `A rendered window shows ${toolbars.length} visible toolbars. Keep one toolbar per window.`,
      });
    }
    const quickSwitches = ownedInScope(scope, '[data-nse-quickswitch-trigger], button[aria-label*="QuickSwitch" i]').filter(isInteractiveControl);
    if (quickSwitches.length > 1) {
      findings.push({
        rule: "idiom.duplicate-quickswitch",
        severity: "error",
        message: `A rendered window shows ${quickSwitches.length} visible QuickSwitch toggle titles. Keep at most one visible QuickSwitch toggle per window.`,
      });
    }
    const returnButtons = ownedInScope(scope, '[data-nse-toolbar-command="workspace.returnToWebspring"], [data-nse-role="return-to-webspring"], button[aria-label*="Return to Webspring" i]').filter(isInteractiveControl);
    if (returnButtons.length > 1) {
      findings.push({
        rule: "idiom.duplicate-window-action",
        severity: "warning",
        message: `A rendered window shows ${returnButtons.length} visible Return to Webspring buttons. Keep one Return to Webspring button per window.`,
      });
    }
    const appMenuButtons = ownedInScope(scope, '[data-nse-toolbar-item-id^="applicationMenu"], [data-nse-role="application-menu"], button[aria-label*="Application Menu" i]').filter(isInteractiveControl);
    if (appMenuButtons.length > 1) {
      findings.push({
        rule: "idiom.duplicate-window-action",
        severity: "warning",
        message: `A rendered window shows ${appMenuButtons.length} visible application-menu buttons. Keep one application-menu button per window.`,
      });
    }
  }
  return findings;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await child(resolve(process.argv[2]), process.argv[3]);
