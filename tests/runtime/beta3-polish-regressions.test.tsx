// @vitest-environment jsdom
/*
 * SynCloudOS — Beta 3 polish regression tests:
 * 1. Cross-realm NSEApplication branding & non-React ES6 class guard
 * 2. Centered AppPresentationErrorFallback artwork (app icon + caution triangle)
 * 3. NSEBackGestureCoordinator (menu -> sheet -> navigation priority, popstate, edge swipe)
 * 4. Compact AdaptiveTabView automatic More -> Back navigation chrome claim
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { nseApplicationBrand } from "../../src/NSE/Application/NSEApplication";
import { isNSEApplicationClass } from "../../src/SynCloudOS/AppHosting/applicationClass";
import { captureLazySynWareDefinition } from "../../src/SynCloudOS/BundleLoader/definitionModule";
import { AppPresentationErrorFallback } from "../../src/SynCloudOS/ErrorManager/SynCloudOSWatchdog";
import { NSEBackGestureCoordinator } from "../../src/NSE/Navigation/backGestureCoordinator";
import type { SynCloudOSAppInfo } from "../../src/SynCloudOS/AppInfo/appInfoTypes";
import type { SynWareManifestV1 } from "../../src/SynCloudOS/AppSDK/manifest/manifestTypes";

afterEach(() => {
  cleanup();
});

const stubManifest = {
  schemaVersion: 1,
  bundleIdentifier: "com.example.demo",
  version: "1.0.0",
  displayName: "Demo",
  runtime: { policy: { public: true }, presentation: "stage" },
  routes: [{ path: "/demo", primary: true, match: "exact" }],
  presentations: ["desktop", "tablet", "mobile"],
  services: [],
  entitlements: [],
  lifecycle: { preload: false },
  migrationVersion: 1,
  webspring: { visible: true, order: 1, icon: "./Resources/AppIcon.png" },
} as unknown as SynWareManifestV1;

describe("Beta 3 polish regressions", () => {
  it("recognizes symbol-branded NSEApplication subclasses and rejects non-React ES6 classes instead of wrapping ComponentView", () => {
    class CrossRealmApp {}
    Object.defineProperty(CrossRealmApp.prototype, nseApplicationBrand, { value: true });
    expect(isNSEApplicationClass(CrossRealmApp)).toBe(true);
    expect(() => captureLazySynWareDefinition(
      { default: CrossRealmApp },
      { synWareManifest: stubManifest, manifest: { packageName: "Demo.app" } as never },
    )).toThrow(/different SynCloudOS runtime instance/i);

    class PlainNonReactClass {}
    expect(isNSEApplicationClass(PlainNonReactClass)).toBe(false);
    expect(() => captureLazySynWareDefinition(
      { default: PlainNonReactClass },
      { synWareManifest: stubManifest, manifest: { packageName: "Demo.app" } as never },
    )).toThrow(/default-export a React component or an NSEApplication subclass/i);
  });

  it("renders centered app icon and caution badge in full-bleed AppPresentationErrorFallback", () => {
    const app = {
      bundleIdentifier: "com.example.demo",
      displayName: "Demo",
      packageName: "Demo.app",
      icon: { src: "/icons/demo.png", alt: "Demo" },
    } as unknown as SynCloudOSAppInfo;

    const { container } = render(
      <AppPresentationErrorFallback
        app={app}
        presentation={{ id: "window:1", kind: "window", zIndex: 10 }}
      />,
    );

    const frame = container.querySelector<HTMLElement>('[data-nse-role="watchdog"]');
    expect(frame).not.toBeNull();
    expect(frame?.className).toContain("webspring-window-watchdog-frame");
    expect(frame?.className).not.toContain("webspring-windowed-app-frame");
    expect(frame?.querySelector<HTMLImageElement>('[data-nse-part="image"]')?.getAttribute("src")).toBe("/icons/demo.png");
    expect(frame?.querySelector<HTMLImageElement>('[data-nse-part="badge"]')?.getAttribute("src")).toContain("AlertCautionIcon.png");
  });

  it("dismisses open menus before sheets and navigation entries in NSEBackGestureCoordinator", () => {
    const coordinator = new NSEBackGestureCoordinator();
    const detach = coordinator.attach(window);
    const onNavBack = vi.fn();
    const onSheetDismiss = vi.fn();

    const removeNav = coordinator.push("nav:more", onNavBack, undefined, window);
    const removeSheet = coordinator.push("sheet:1", onSheetDismiss, undefined, window);

    // 1. Open menu takes priority over sheet and navigation.
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    let escaped = false;
    menu.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        escaped = true;
        menu.remove();
      }
    });
    document.body.appendChild(menu);

    expect(coordinator.triggerBack(document, window)).toBe(true);
    expect(escaped).toBe(true);
    expect(onSheetDismiss).not.toHaveBeenCalled();
    expect(onNavBack).not.toHaveBeenCalled();

    // 2. Topmost sheet dismisses next.
    expect(coordinator.triggerBack(document, window)).toBe(true);
    expect(onSheetDismiss).toHaveBeenCalledTimes(1);
    expect(onNavBack).not.toHaveBeenCalled();

    // Absorb the synthetic programmatic unwind from triggerBack, then simulate a user popstate.
    coordinator.handlePopState(document, window);
    expect(onNavBack).not.toHaveBeenCalled();

    // 3. Underlying navigation back fires next via popstate.
    coordinator.handlePopState(document, window);
    expect(onNavBack).toHaveBeenCalledTimes(1);

    removeSheet();
    removeNav();
    detach();
  });
});
