/*
 * SynCloudOS
 * Copyright © 2026 Syndromatic Ltd. All rights reserved.
 *
 * Designed by Kavish Krishnakumar in Manchester.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but with ABSOLUTELY NO WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <http://www.gnu.org/licenses/>.
 */

// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, expect, it } from "vitest";
import { SynCloudOSProvider } from "../../src/SynCloudOSReact";
import { WebspringHost } from "../../src/Webspring/WebspringHost";
import { createTestLauncher, createTestWebspring } from "./webspringTestShell";
import { authoriseTestRuntime, createTestBundle, createTestRuntime } from "./helpers";

afterEach(cleanup);

const shell = createTestWebspring({
  info: { bundleIdentifier: "com.example.webspring.direct", displayName: "Direct", branding: { name: { key: "site.name", fallback: "Direct" } } },
  launcher: createTestLauncher(() => <main data-testid="board" />, "persistent"),
});

function fixture() {
  const runtime = authoriseTestRuntime(createTestRuntime({
    id: "runtime:webspring-direct-launch",
    initialBundles: [createTestBundle({
      bundleIdentifier: "com.example.showcase", route: "/showcase", presentation: "stage",
      frame: { material: "standard", topBar: "standard", smoothSurface: "off" },
    }, { loadModule: async () => ({ default: () => <div data-testid="showcase" /> }) })],
  }));
  render(<SynCloudOSProvider runtime={runtime}><WebspringHost shell={shell} /></SynCloudOSProvider>);
  return runtime;
}

it("launches an application opened by address from the boot screen, building the board only for Home", async () => {
  const runtime = fixture();
  let boardSeen = false;
  const observer = new MutationObserver(() => { boardSeen ||= screen.queryByTestId("board") !== null; });
  observer.observe(document.body, { childList: true, subtree: true });
  await act(async () => { await runtime.boot({ initialPathname: "/showcase" }); });
  await screen.findByTestId("showcase");
  // The boot screen leaves once the application has painted, and its launch then plays.
  await waitFor(() => expect(screen.queryByRole("status", { name: "Starting SynCloudOS" })).toBeNull());
  await waitFor(() => expect(runtime.store.getSnapshot().webspring.launchPhase).not.toBe("staging"));
  expect(boardSeen).toBe(false);
  expect(screen.queryByTestId("board")).toBeNull();
  observer.disconnect();

  await act(async () => { await runtime.commands.dispatch("workspace.returnToWebspring", undefined, { source: "test" }); });
  expect(await screen.findByTestId("board")).toBeTruthy();
});

it("builds the board behind the boot screen when booting to the shell's home", async () => {
  const runtime = fixture();
  expect(screen.getByTestId("board")).toBeTruthy();
  await act(async () => { await runtime.boot({ initialPathname: "/" }); });
  expect(screen.getByTestId("board")).toBeTruthy();
});

it("holds a staged launch until the hold is released", () => {
  const runtime = createTestRuntime({ id: "runtime:launch-stage-hold" });
  const release = runtime.webspring.holdLaunchStages();
  runtime.store.mutate((draft) => {
    draft.webspring.launchPhase = "staging";
    draft.webspring.launchTransitionId = "launch-1";
    draft.webspring.launchingAppId = "com.example.app";
    draft.application.activeAppId = "com.example.app";
  });
  expect(runtime.webspring.completeLaunchStage("launch-1", "com.example.app")).toBe(false);
  expect(runtime.store.getSnapshot().webspring.launchStagePrepared).toBe("launch-1");
  expect(runtime.store.getSnapshot().webspring.launchPhase).toBe("staging");
  release();
  expect(runtime.store.getSnapshot().webspring.launchPhase).not.toBe("staging");
  release();
});

it("never brings the boot screen back over a launch from the shell", async () => {
  const runtime = fixture();
  await act(async () => { await runtime.boot({ initialPathname: "/" }); });
  await waitFor(() => expect(screen.queryByRole("status", { name: "Starting SynCloudOS" })).toBeNull());
  let coverSeen = false;
  const observer = new MutationObserver(() => {
    coverSeen ||= screen.queryByRole("status", { name: "Starting SynCloudOS" }) !== null;
  });
  observer.observe(document.body, { childList: true, subtree: true });
  await act(async () => { await runtime.routes.openRoute("/showcase").result; });
  await screen.findByTestId("showcase");
  observer.disconnect();
  expect(coverSeen).toBe(false);
});
