/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { closeAllSessions, getSession, openSession } from "../../scripts/developer-mcp/sessions.mjs";
import { check } from "../../scripts/developer-mcp/rules.mjs";
import { inspectTree } from "../../scripts/developer-mcp/observe.mjs";
import { servePages } from "../fixtures/developer-mcp/serve-pages.mjs";

describe("invariant checks", () => {
  let pages: { url: string; close(): Promise<void> };
  let project: string;
  beforeAll(async () => {
    pages = await servePages();
    project = mkdtempSync(resolve(tmpdir(), "syncloudos-rules-"));
    writeFileSync(resolve(project, "package.json"), "{}");
  });
  afterEach(async () => { await closeAllSessions(); });
  afterAll(async () => { await pages.close(); rmSync(project, { recursive: true, force: true }); });
  const open = async (page: string, profile = "desktop") => {
    const { sessionId } = await openSession({ projectRoot: project, profile, url: pages.url + "rules/" + page });
    await new Promise(done => setTimeout(done, 150));
    return getSession(sessionId);
  };
  const rulesOf = (result: any) => [...new Set(result.findings.map((finding: any) => finding.rule))];
  const firstBaselineOffset = async (session: any) => {
    const tree = await inspectTree(session, { target: { selector: "#ruled" } });
    const node = tree.nodes[0];
    const top = await session.page.evaluate("() => { const e = document.getElementById('ruled'); const s = getComputedStyle(e); return e.getBoundingClientRect().top + parseFloat(s.borderTopWidth) + parseFloat(s.paddingTop); }");
    return node.text.baselines[0] - top;
  };

  it.each([
    ["text-overflow.html", "text.overflow"],
    ["text-clipped.html", "text.clipped"],
    ["text-oversized.html", "text.oversized"],
    ["text-min-font.html", "text.min-font"],
    ["layer-misaligned.html", "layer.misaligned"],
    ["part-escapes-owner.html", "part.escapes-owner"],
    ["control-collapsed.html", "control.collapsed"],
    ["content-occluded.html", "content.occluded"],
    ["window-header-occluded.html", "content.occluded"],
    ["window-header-oversized.html", "text.oversized"],
    ["bottom-bar-occluded.html", "content.occluded"],
    ["page-errors.html", "page.errors"],
  ])("%s fires exactly %s", async (page, rule) => {
    const session = await open(page);
    const result = await check(session, {});
    expect(rulesOf(result)).toEqual([rule]);
    expect(result.findings[0].message.length).toBeGreaterThan(10);
  }, 60_000);

  it("finds text off its ruling when given the pitch and origin", async () => {
    const session = await open("grid-baseline.html");
    const origin = await firstBaselineOffset(session);
    expect(rulesOf(await check(session, { rules: ["grid.baseline"], params: { "grid.baseline": { selector: "#ruled", pitch: 28, origin } } }))).toEqual([]);
    const off = await check(session, { rules: ["grid.baseline"], params: { "grid.baseline": { selector: "#ruled", pitch: 28, origin: origin + 3 } } });
    expect(rulesOf(off)).toEqual(["grid.baseline"]);
    expect(off.findings[0].message).toMatch(/3(\.0)?px/u);
  }, 60_000);

  it.each([["clean-a.html", "desktop"], ["clean-b.html", "desktop"], ["clean-a.html", "android"], ["clean-b.html", "iphone"]])("%s on %s has no findings under its theme", async (page, profile) => {
    const session = await open(page, profile);
    const origin = await firstBaselineOffset(session);
    const pitch = page === "clean-a.html" ? 28 : 32;
    const result = await check(session, { params: { "grid.baseline": { selector: "#ruled", pitch, origin } } });
    expect(result.findings).toEqual([]);
  }, 60_000);

  it("reports a page error once, not again on every later check", async () => {
    const session = await open("page-errors.html");
    expect(rulesOf(await check(session, {}))).toEqual(["page.errors"]);
    expect((await check(session, {})).findings).toEqual([]);
  }, 60_000);

  it("does not flag a sheet attached under the title bar, at rest or while it slides out", async () => {
    const session = await open("clean-attached-sheet.html");
    expect((await check(session, {})).findings).toEqual([]);
  }, 60_000);

  it.each([["android"], ["iphone"]])("does not flag content under a bottom bar that scrolling moves clear, on %s", async profile => {
    const session = await open("clean-bottom-bar.html", profile);
    expect((await check(session, {})).findings).toEqual([]);
  }, 60_000);

  it("moves a finding the page allows on purpose into allowed, with its reason", async () => {
    const session = await open("allowed.html");
    const result = await check(session, {});
    expect(result.findings).toEqual([]);
    expect(result.allowed).toEqual([expect.objectContaining({ rule: "text.overflow", reason: "a marquee title that scrolls on purpose" })]);
  }, 60_000);

  it("warns about touch targets under the contract's minimum on touch devices only", async () => {
    const desktop = await open("text-min-font.html", "desktop");
    expect(rulesOf(await check(desktop, { rules: ["control.collapsed"] }))).toEqual([]);
    await closeAllSessions();
    const phone = await open("../launcher.html", "android");
    const result = await check(phone, { rules: ["control.collapsed"] });
    expect(result.findings.some((finding: any) => finding.severity === "warning" && /24/u.test(finding.message))).toBe(true);
  }, 60_000);
});
