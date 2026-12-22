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

import { createSynCloudOSFacade, type SynCloudOSRuntime } from "../SynCloudOS";
import {
  clearDefaultSynCloudOSRuntime,
  getDefaultSynCloudOSRuntime,
  setDefaultSynCloudOSRuntime,
} from "../Runtime/defaultRuntime";

type SynCloudOSDeveloperWindow = Window & {
  SynCloudOS?: unknown;
  SCOS?: unknown;
  NSE?: unknown;
};

export interface SynCloudOSDeveloperExposure {
  dispose(): void;
}

/** `full` is the canonical facade, for development. `public` is safe to leave on a live site. */
export type SynCloudOSConsoleAccess = "full" | "public" | false;

type ConsoleStateOptions = Readonly<{ appId?: string; pathname?: string }>;

/** What a live site's visitors get: where SynCloudOS is, and moves it would let them make anyway. */
function createPublicConsole(runtime: SynCloudOSRuntime, version: string) {
  const { statechart } = runtime;
  const publicStatechart = Object.freeze({
    getCurrentState: () => statechart.getCurrentState(),
    gotoState(state: Parameters<typeof statechart.gotoState>[0], { appId, pathname }: ConsoleStateOptions = {}) {
      if (statechart.getCurrentState().startsWith("locked")) throw new Error("Sign in to SynCloudOS first.");
      statechart.gotoState(state, { source: "developer", appId, pathname });
    },
  });
  return Object.freeze({ version, statechart: publicStatechart, Statechart: publicStatechart });
}

/** Installs `SynCloudOS` and its short name `SCOS`, and returns what puts the page back. */
function installGlobals(target: SynCloudOSDeveloperWindow, value: object) {
  const previous = { SynCloudOS: target.SynCloudOS, SCOS: target.SCOS };
  target.SynCloudOS = value;
  target.SCOS = value;
  return () => {
    if (target.SynCloudOS === value) target.SynCloudOS = previous.SynCloudOS;
    if (target.SCOS === value) target.SCOS = previous.SCOS;
  };
}

/**
 * Development globals are a presentation of the same cached facade used by
 * production callers.  The only added member is Developer; no service is
 * swapped for a console-only adapter or process-global fallback.
 */
export function exposeSynCloudOS(
  runtime: SynCloudOSRuntime,
  suppliedFacade: Record<string, any> = createSynCloudOSFacade(runtime),
  access: SynCloudOSConsoleAccess = import.meta.env.DEV ? "full" : false,
  target: SynCloudOSDeveloperWindow | null = runtime.environment.browser.getWindow() as SynCloudOSDeveloperWindow | null,
): SynCloudOSDeveloperExposure | null {
  if (!access || !target) return null;

  const facade = createSynCloudOSFacade(runtime) as Record<string, any>;
  if (suppliedFacade !== facade) {
    throw new Error("SynCloudOS developer exposure requires the canonical runtime facade.");
  }
  if (access === "public") return { dispose: installGlobals(target, createPublicConsole(runtime, facade.version)) };
  const previousDeveloper = facade.Developer;
  let nsePromise: Promise<unknown> | null = null;
  const loadNSE = () => {
    nsePromise ??= import("../../NSE/NSE").then((module) => {
      target.NSE = module.NSE;
      return module.NSE;
    });
    return nsePromise;
  };

  facade.Developer = {
    loadNSE,
    getConformanceSnapshot: () => runtime.inspector.getConformanceSnapshot(),
    loadDeveloperGlobals: async () => ({
      NSE: await loadNSE(),
      Inspector: runtime.inspector.getConformanceSnapshot(),
    }),
  };
  if (getDefaultSynCloudOSRuntime() !== runtime) setDefaultSynCloudOSRuntime(runtime);
  const removeGlobals = installGlobals(target, facade);
  let disposed = false;
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      removeGlobals();
      if (previousDeveloper === undefined) delete facade.Developer;
      else facade.Developer = previousDeveloper;
      clearDefaultSynCloudOSRuntime(runtime);
    },
  };
}
