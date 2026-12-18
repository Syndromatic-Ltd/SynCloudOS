/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Resolve a tool from the project first, then from the Developer MCP's own install. */
export function resolveFromProjectOrTool(root, specifier) {
  for (const base of [resolve(root, "package.json"), fileURLToPath(import.meta.url)]) {
    try { return createRequire(base).resolve(specifier); } catch {}
  }
  return null;
}
