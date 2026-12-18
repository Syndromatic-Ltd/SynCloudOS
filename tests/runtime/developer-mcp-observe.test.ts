/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { closeAllSessions, getSession, openSession } from "../../scripts/developer-mcp/sessions.mjs";
import { inspectTree, look } from "../../scripts/developer-mcp/observe.mjs";
import { servePages } from "../fixtures/developer-mcp/serve-pages.mjs";

// Independent of the agent: a zero-size inline-block beside each line's first character sits on that line's baseline.
const measuredBaselines = `() => {
  const element = document.getElementById("ruled");
  const text = element.firstChild;
  const tops = [];
  const range = document.createRange();
  for (let index = 0; index < text.length; index++) {
    range.setStart(text, index); range.setEnd(text, index + 1);
    const top = Math.round(range.getBoundingClientRect().top);
    if (!tops.length || top !== tops[tops.length - 1].top) tops.push({ top, index });
  }
  const html = element.innerHTML;
  // An inline-block is a break opportunity, so it rides in a no-wrap span with the line's whole first word.
  const marked = tops.map(entry => entry.index).reverse().reduce((value, index) => {
    const end = value.indexOf(" ", index) === -1 ? value.length : value.indexOf(" ", index);
    return value.slice(0, index) + '<span style="white-space:nowrap"><i class="probe" style="display:inline-block;width:0;height:0;vertical-align:baseline"></i>' + value.slice(index, end) + '</span>' + value.slice(end);
  }, element.textContent);
  element.innerHTML = marked;
  const baselines = [...element.querySelectorAll(".probe")].map(probe => probe.getBoundingClientRect().bottom);
  element.innerHTML = html;
  return baselines;
}`;

describe("look and inspect", () => {
  let pages: { url: string; close(): Promise<void> };
  let project: string;
  beforeAll(async () => { pages = await servePages(); });
  afterEach(async () => { await closeAllSessions(); if (project) rmSync(project, { recursive: true, force: true }); });
  afterAll(async () => { await pages.close(); });
  const open = async (page: string, profile = "desktop") => {
    project = mkdtempSync(resolve(tmpdir(), "syncloudos-observe-"));
    writeFileSync(resolve(project, "package.json"), "{}");
    const { sessionId } = await openSession({ projectRoot: project, profile, url: pages.url + page });
    return getSession(sessionId);
  };
  const flatten = (nodes: any[]): any[] => nodes.flatMap(node => [node, ...flatten(node.children ?? [])]);

  it("returns the page's controls and parts with their rectangles", async () => {
    const session = await open("controls.html");
    const nodes = flatten((await inspectTree(session, {})).nodes);
    const window = nodes.find(node => node.control === "window");
    expect(window).toMatchObject({ name: "Fixture window", visible: true, rect: { x: 20, y: 20, width: 322, height: 202 } });
    expect(nodes.find(node => node.part === "title")?.text?.content).toBe("Fixture title");
    expect(nodes.find(node => node.control === "button")).toMatchObject({ name: "Done", states: expect.objectContaining({ "data-nse-state": "enabled" }) });
  }, 60_000);

  it("reports each line's baseline where the browser sets it", async () => {
    for (const profile of ["desktop", "desktop-webkit"]) {
      const session = await open("ruled.html", profile);
      const expected = await session.page.evaluate(measuredBaselines) as number[];
      const node = flatten((await inspectTree(session, {})).nodes).find(item => item.part === "content");
      expect(expected.length).toBeGreaterThan(2);
      expect(node.text.baselines).toHaveLength(expected.length);
      node.text.baselines.forEach((baseline: number, index: number) => expect(Math.abs(baseline - expected[index])).toBeLessThanOrEqual(0.5));
      await closeAllSessions();
    }
  }, 60_000);

  it("re-injects itself after the page reloads", async () => {
    const session = await open("controls.html");
    await inspectTree(session, {});
    await session.page.reload();
    expect(flatten((await inspectTree(session, {})).nodes).some(node => node.control === "window")).toBe(true);
  }, 60_000);

  it("survives a reload that lands in the middle of a call", async () => {
    const session = await open("controls.html");
    await inspectTree(session, {});
    // The page reloads after the driver's first evaluate of the next call, as a Vite reload can.
    const real = session.page;
    let reloaded = false;
    const page = { ...real, evaluate: async (source: string, arg?: unknown) => {
      const result = await real.evaluate(source, arg);
      if (!reloaded) { reloaded = true; await real.reload(); }
      return result;
    } };
    const nodes = flatten((await inspectTree({ ...session, page }, {})).nodes);
    expect(nodes.some(node => node.control === "window")).toBe(true);
  }, 60_000);

  it("saves a screenshot under the project's ignored runs folder and returns it", async () => {
    const session = await open("controls.html", "android");
    const shot = await look(session, { name: "first", outline: true });
    expect(shot.path).toMatch(/\.syncloudos[\\/]runs[\\/].+[\\/]1-first\.png$/u);
    expect(existsSync(shot.path)).toBe(true);
    expect(readFileSync(resolve(project, ".syncloudos/.gitignore"), "utf8").trim()).toBe("*");
    expect({ width: shot.width, height: shot.height }).toEqual({ width: 412, height: 839 });
    expect(shot.image.mimeType).toBe("image/png");
    const element = await look(session, { target: { control: "button", label: "Done" } });
    expect(element.width).toBeLessThan(120);
  }, 60_000);
});
