/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const AGENT_SOURCE = readFileSync(new URL("./inpage/agent.js", import.meta.url), "utf8");
/** Init script installed once per Playwright context so hot polling calls avoid re-sending 35 KB of JS. */
export const AGENT_INIT_SCRIPT = `if (!window.__SCOS_MCP__) (() => {\n${AGENT_SOURCE}\n})();`;

/** Calls one agent method with a tiny fast path when already installed, falling back to combined install+call if needed. */
export async function callAgent(page, method, arg) {
  const fast = await page.evaluate(`(arg) => window.__SCOS_MCP__ ? { ok: true, value: window.__SCOS_MCP__.${method}(arg) } : { ok: false }`, arg);
  if (fast?.ok) return fast.value;
  return page.evaluate(`(arg) => {\nif (!window.__SCOS_MCP__) (() => {\n${AGENT_SOURCE}\n})();\nreturn window.__SCOS_MCP__.${method}(arg);\n}`, arg);
}

export function describeTarget(target) {
  if (!target) return "the screen";
  if (target.app) return `app ${target.app}`;
  if (target.x !== undefined) return `point ${target.x},${target.y}`;
  return Object.entries(target).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(" ");
}

/** Resolves a target to a visible element's rectangle, or a point. Throws when nothing matches. */
export async function locate(page, target) {
  if (target?.x !== undefined && target?.y !== undefined) return { rect: { x: target.x, y: target.y, width: 0, height: 0 }, point: { x: target.x, y: target.y }, count: 1 };
  const found = await callAgent(page, "locate", target);
  if (!found) throw new Error(`No visible element matches ${describeTarget(target)}.`);
  const { rect } = found;
  return { ...found, point: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } };
}

function pngSize(buffer) { return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }; }

/** Screenshot the screen or one element, saved under the project's ignored .syncloudos/runs folder. */
export async function look(session, { target, outline = false, scale = "css", name } = {}) {
  const { page } = session;
  let clip;
  if (target) {
    const { rect } = await locate(page, target);
    const viewport = await page.viewport();
    const x = Math.max(0, Math.floor(rect.x)), y = Math.max(0, Math.floor(rect.y));
    const right = Math.min(viewport.width, Math.ceil(rect.x + rect.width));
    const bottom = Math.min(viewport.height, Math.ceil(rect.y + rect.height));
    const width = right - x, height = bottom - y;
    if (width <= 0 || height <= 0) throw new Error(`Target ${describeTarget(target)} is outside the viewport.`);
    clip = { x, y, width, height };
  }
  let outlined = 0;
  if (outline) outlined = await callAgent(page, "outline", true);
  let buffer;
  try { buffer = await page.screenshot({ clip, scale }); }
  finally { if (outline) await callAgent(page, "outline", false).catch(() => {}); }
  const root = resolve(session.projectRoot, ".syncloudos");
  mkdirSync(session.runDirectory, { recursive: true });
  if (!existsSync(resolve(root, ".gitignore"))) writeFileSync(resolve(root, ".gitignore"), "*\n");
  session.shots += 1;
  const safe = String(name ?? "look").replace(/[^a-z0-9._-]+/giu, "-").slice(0, 60);
  const path = resolve(session.runDirectory, `${session.shots}-${safe}.png`);
  writeFileSync(path, buffer);
  return { path, ...pngSize(buffer), outlined, environment: session.environment, image: { data: buffer.toString("base64"), mimeType: "image/png" } };
}

/** The NSE control and part tree, with rectangles, states and text metrics. */
export async function inspectTree(session, { target, depth = 6 } = {}) {
  const result = await callAgent(session.page, "inspect", { target, depth });
  if (result.missing) throw new Error(`No element matches ${describeTarget(target)}.`);
  return { ...result, environment: session.environment };
}
