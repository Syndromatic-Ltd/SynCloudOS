/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { installDeveloperProbe } from "../../src/SynCloudOS/Developer/developerProbe";
import { createTestRuntime } from "./helpers";

type ProbeWindow = Window & { __SYNCLOUDOS_PROBE__?: any };
const probeWindow = window as ProbeWindow;

describe("developer probe", () => {
  afterEach(() => { delete probeWindow.__SYNCLOUDOS_PROBE__; });

  it("stays dormant unless the page asked for it", () => {
    const runtime = createTestRuntime();
    expect(installDeveloperProbe(runtime)).toBeNull();
    expect(probeWindow.__SYNCLOUDOS_PROBE__).toBeUndefined();
  });

  it("replaces the request with the probe and restores it on dispose", async () => {
    const request = { requested: 1 };
    probeWindow.__SYNCLOUDOS_PROBE__ = request;
    const runtime = createTestRuntime();
    const installed = installDeveloperProbe(runtime);
    expect(installed).not.toBeNull();
    const probe = probeWindow.__SYNCLOUDOS_PROBE__;
    expect(probe.version).toBe(1);
    expect(probe.apps()).toEqual(runtime.apps.getAllApps().map(app => ({ bundleIdentifier: app.bundleIdentifier, displayName: app.displayName, route: app.route ?? null })));
    await expect(probe.launch("com.example.missing")).resolves.toMatchObject({ ok: false });
    expect(probe.launchState()).toEqual({ phase: "idle", active: null });
    expect(probe.settled()).toMatchObject({ settled: expect.any(Boolean), pending: { animations: [], launches: 0 } });
    installed!.dispose();
    expect(probeWindow.__SYNCLOUDOS_PROBE__).toBe(request);
  });

  it("counts an app resting over the board as settled, and a launch in motion as not", () => {
    probeWindow.__SYNCLOUDOS_PROBE__ = { requested: 1 };
    const runtime = createTestRuntime();
    const installed = installDeveloperProbe(runtime);
    const probe = probeWindow.__SYNCLOUDOS_PROBE__;
    const appId = "com.example.notes";
    runtime.webspring.setLaunching(appId);
    expect(probe.settled().pending.launches).toBe(1);
    runtime.webspring.coverForApp(appId);
    expect(runtime.store.getSnapshot().webspring.launchPhase).toBe("covered");
    expect(probe.settled().pending.launches).toBe(0);
    installed!.dispose();
  });
});
