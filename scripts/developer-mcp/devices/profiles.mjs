/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** Emulation profiles. Phones use Playwright's descriptors; a device name is only a size and density, never a promise of that phone's speed. */
export const PROFILES = {
  android: { device: "Pixel 7", engine: "chromium", os: "android" },
  "android-small": { device: "Galaxy S9+", engine: "chromium", os: "android" },
  iphone: { device: "iPhone 15", engine: "webkit", os: "ios" },
  "iphone-small": { device: "iPhone SE", engine: "webkit", os: "ios" },
  desktop: { engine: "chromium", os: "desktop", viewport: { width: 1280, height: 800 } },
  "desktop-webkit": { engine: "webkit", os: "desktop", viewport: { width: 1280, height: 800 } },
  "legacy-desktop": { engine: "chromium", os: "desktop", viewport: { width: 1280, height: 800 }, hidden: true },
  "legacy-mobile": { engine: "chromium", os: "desktop", viewport: { width: 390, height: 844 }, hidden: true },
};

/** Resolve a profile name, with the in-app browser modifier, into Playwright context options and what it cannot emulate. */
export function resolveProfile(name, { inApp = false, devices } = {}) {
  const profile = PROFILES[name];
  if (!profile) throw new Error(`Unknown device profile ${name}. Use one of: ${Object.keys(PROFILES).filter(key => !PROFILES[key].hidden).join(", ")}.`);
  const descriptor = profile.device ? { ...devices[profile.device] } : { viewport: profile.viewport, deviceScaleFactor: 1, isMobile: false, hasTouch: false };
  delete descriptor.defaultBrowserType;
  const approximations = [];
  if (profile.os === "ios") approximations.push("safe-area insets not emulated");
  if (profile.engine === "webkit" && descriptor.hasTouch) approximations.push("touch drags are synthesised in the page");
  if (inApp) {
    approximations.push("text scaling not emulated");
    if (profile.engine === "webkit") approximations.push("minimum font size not emulated");
  }
  return { name, ...profile, inApp, contextOptions: descriptor, approximations };
}

/** Profiles an agent may pick, for list_devices. */
export function describeProfiles(devices) {
  return Object.entries(PROFILES).filter(([, profile]) => !profile.hidden).map(([name, profile]) => {
    const options = resolveProfile(name, { devices }).contextOptions;
    return { name, engine: profile.engine, os: profile.os, device: profile.device ?? null, viewport: options.viewport, dpr: options.deviceScaleFactor, touch: options.hasTouch };
  });
}
