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

import type { SynCloudOSRuntime } from "../Runtime/runtimeInstanceTypes";

/** What the Developer MCP reads from a running page. Not public API: it exists only when a page asks for it. */
export interface SynCloudOSDeveloperProbe {
  readonly version: 1;
  apps(): { bundleIdentifier: string; displayName: string; route: string | null }[];
  launch(appId: string): Promise<{ ok: boolean; reason?: string }>;
  launchState(): { phase: string; active: string | null };
  settled(): { settled: boolean; pending: { animations: string[]; fonts: string; launches: number } };
}

type ProbeWindow = Window & { __SYNCLOUDOS_PROBE__?: unknown };

const BUSY_PHASES = new Set(["staging", "launching", "returning"]);

function requested(window: ProbeWindow, search: string): boolean {
  const request = window.__SYNCLOUDOS_PROBE__ as { requested?: unknown } | undefined;
  return request?.requested === 1 || new URLSearchParams(search).get("syncloudos-probe") === "1";
}

function describeTarget(animation: Animation): string {
  const target = (animation.effect as KeyframeEffect | null)?.target;
  if (!target) return animation.id || "animation";
  const hooks = [target.getAttribute("data-nse-control"), target.getAttribute("data-nse-part")].filter(Boolean).join(".");
  const name = (animation as CSSAnimation).animationName ?? (animation as CSSTransition).transitionProperty ?? animation.id;
  return `${hooks || target.tagName.toLowerCase() + (target.className && typeof target.className === "string" ? "." + target.className.split(/\s+/u)[0] : "")}${name ? " " + name : ""}`;
}

/**
 * Installs the developer probe when the page asked for it before mount, by the MCP's init script
 * or a syncloudos-probe=1 query. It ships dormant in every build and costs nothing otherwise.
 */
export function installDeveloperProbe(runtime: SynCloudOSRuntime): { dispose(): void } | null {
  const window = runtime.environment.browser.getWindow() as ProbeWindow | null;
  if (!window || !requested(window, runtime.environment.browser.getLocation().search)) return null;
  const previous = window.__SYNCLOUDOS_PROBE__;
  const readLaunchPhase = (): string => runtime.store.getSnapshot().webspring.launchPhase;
  const probe: SynCloudOSDeveloperProbe = {
    version: 1,
    apps: () => runtime.apps.getAllApps().map(app => ({ bundleIdentifier: app.bundleIdentifier, displayName: app.displayName, route: app.route ?? null })),
    async launch(appId) {
      if (!runtime.apps.getApp(appId)) return { ok: false, reason: `No application ${appId}.` };
      return runtime.launchServices.openApp(appId) ? { ok: true } : { ok: false, reason: `${appId} did not open.` };
    },
    launchState() {
      const phase = readLaunchPhase();
      const webspring = runtime.store.getSnapshot().webspring;
      return { phase, active: phase === "idle" ? null : webspring.launchingAppId ?? webspring.returningAppId ?? null };
    },
    settled() {
      const document = runtime.environment.browser.getDocument();
      const animations = (typeof document?.getAnimations === "function" ? document.getAnimations() : [])
        .filter(animation => animation.playState === "running" && Number.isFinite(Number(animation.effect?.getComputedTiming().endTime)))
        .map(describeTarget);
      const fonts = document?.fonts?.status ?? "loaded";
      // Webspring keeps isAnimating set while an app covers the board, so a covered app counts as at rest.
      const phase = readLaunchPhase();
      const launches = BUSY_PHASES.has(phase) || (phase !== "covered" && runtime.store.getSnapshot().webspring.isAnimating) ? 1 : 0;
      return { settled: animations.length === 0 && fonts === "loaded" && launches === 0, pending: { animations, fonts, launches } };
    },
  };
  window.__SYNCLOUDOS_PROBE__ = probe;
  return {
    dispose() {
      if (window.__SYNCLOUDOS_PROBE__ === probe) window.__SYNCLOUDOS_PROBE__ = previous;
    },
  };
}
