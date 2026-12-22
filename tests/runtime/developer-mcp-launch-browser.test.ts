/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { launchSnapshot } from "../../scripts/developer-mcp/launch-check.mjs";
import { closeAllSessions, getSession, openSession } from "../../scripts/developer-mcp/sessions.mjs";
import { servePages } from "../fixtures/developer-mcp/serve-pages.mjs";

let pages: Awaited<ReturnType<typeof servePages>>;
beforeAll(async () => { pages = await servePages(); });
afterAll(async () => { await closeAllSessions(); await pages.close(); });

async function snapshotOf(page: string) {
  const { sessionId } = await openSession({ profile: "legacy-desktop", url: pages.url + page });
  return launchSnapshot(getSession(sessionId).page);
}

it("measures a single application's window, not the flat wrapper around it", async () => {
  expect((await snapshotOf("single-application.html")).primaryRect).toEqual({ width: 1280, height: 800 });
});

it("still reports a window that collapsed, whatever its header measures", async () => {
  expect((await snapshotOf("collapsed-application.html")).primaryRect.height).toBe(0);
});
