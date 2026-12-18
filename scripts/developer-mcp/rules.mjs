/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { callAgent } from "./observe.mjs";

export const RULES = ["text.overflow", "text.clipped", "text.oversized", "text.min-font", "layer.misaligned", "part.escapes-owner", "control.collapsed", "content.occluded", "grid.baseline", "page.errors"];
// The same relations the theme contract publishes, for projects whose installed SDK predates them.
const DEFAULT_GEOMETRY = {
  contained: [{ part: "fill", within: "track" }, { part: "segment", within: "track" }, { part: "knob", within: "track", centre: true }],
  layers: ["backdrop", "background", "effects", "shadow", "surface"],
};
const PER_RULE_LIMIT = 25;

function installedContract(projectRoot) {
  try {
    const require = createRequire(resolve(projectRoot, "package.json"));
    const sdkEntry = require.resolve("@syndromatic/syncloudos/package.json");
    const path = resolve(dirname(sdkEntry), "tooling/nse-theme-contract.json");
    if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8"));
  } catch { /* No installed SDK: the defaults stand in. */ }
  return null;
}

/** Run the theme-neutral rules on the session's current screen. */
export async function check(session, { rules, params, target } = {}) {
  const unknown = (rules ?? []).filter(rule => !RULES.includes(rule));
  if (unknown.length) throw new Error(`Unknown rule ${unknown.join(", ")}. Rules: ${RULES.join(", ")}.`);
  const contract = installedContract(session.projectRoot);
  const result = await callAgent(session.page, "check", {
    rules, params, target,
    geometry: contract?.geometry ?? DEFAULT_GEOMETRY,
    minimumHitTarget: contract?.limits?.minimumHitTarget?.regular ?? 24,
    touch: Boolean(session.page.touch),
  });
  if (!rules?.length || rules.includes("page.errors")) {
    const seen = new Set(result.findings.filter(finding => finding.rule === "page.errors").map(finding => finding.message));
    for (const error of session.page.driverErrors()) {
      // The agent and the driver can both see one error; keep it once.
      const text = error.replace(/^(pageerror|console\.error): /u, "");
      if ([...seen].some(message => message.includes(text) || text.includes(message.replace(/^(pageerror|console\.error|unhandledrejection): /u, "")))) continue;
      seen.add(error);
      result.findings.push({ rule: "page.errors", severity: "error", message: error });
    }
    session.page.clearDriverErrors();
  }
  const counts = new Map();
  const findings = [];
  const truncated = {};
  for (const finding of result.findings) {
    const count = (counts.get(finding.rule) ?? 0) + 1;
    counts.set(finding.rule, count);
    if (count <= PER_RULE_LIMIT) findings.push(finding);
    else truncated[finding.rule] = count - PER_RULE_LIMIT;
  }
  return { findings, allowed: result.allowed, ...(Object.keys(truncated).length ? { truncated } : {}), environment: session.environment };
}
