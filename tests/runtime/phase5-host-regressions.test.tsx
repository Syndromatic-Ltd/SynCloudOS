// @vitest-environment jsdom
/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";
import { createSynWareTestHost, StandaloneControlHost } from "../../src/SynCloudOS/AppSDK/testing/sdkPackageEntry";
import { NSEApplication, NSEViewController, NSEWindowController, action } from "../../src/SynCloudOS/AppSDK/rootPackageEntry";
import { NSEToolbar, NSEToolbarItem } from "../../src/NSE/sdkPackageEntry";
import { NSEPopUpButton } from "../../src/NSE/public/controls";

describe("Phase 5 — Beta 3 Test Host & Application Menu DX", () => {
  it("#24: createSynWareTestHost names denied capabilities in SecurityError and exports StandaloneControlHost", async () => {
    const manifest = {
      schemaVersion: 1 as const,
      bundleIdentifier: "com.example.sec",
      displayName: "Sec",
      version: "1.0.0",
      routes: [{ path: "/sec", primary: true }],
    };
    class SecViewController extends NSEViewController {
      override renderView() { return <div>Sec</div>; }
    }
    class SecApp extends NSEApplication {
      static override mainViewController = SecViewController;
    }
    const host = createSynWareTestHost({ application: SecApp, manifest, document });
    try {
      await host.render();
      await expect(host.appContext.pasteboards.system.read()).rejects.toThrow(/clipboard\.read/u);
    } finally {
      await host.dispose();
    }

    const { getByRole, unmount } = render(
      <StandaloneControlHost>
        <NSEPopUpButton items={[{ value: "kg", title: "Kilograms" }, { value: "lb", title: "Pounds" }]} value="kg" aria-label="Unit" />
      </StandaloneControlHost>,
    );
    expect(getByRole("button", { name: /Kilograms|Unit/u })).toBeTruthy();
    unmount();
  });

  it("#25: @action({ title }) on showPreferences() controls the application menu Preferences label", async () => {
    class PrefsViewController extends NSEViewController {
      override renderView() { return <div>Main</div>; }
    }
    class PrefsWindow extends NSEWindowController {
      static override contentViewControllerClass = PrefsViewController;
      override windowDidLoad() {
        const menu = NSEToolbarItem.applicationMenu("gear");
        this.window.toolbar = new NSEToolbar({ identifier: "prefs-toolbar", items: [menu], defaultItemIdentifiers: [menu.id] });
      }
    }
    class PrefsApp extends NSEApplication {
      static override mainWindow = PrefsWindow;
      prefsOpened = false;
      @action({ title: "Vitalica Settings…" })
      showPreferences() {
        this.prefsOpened = true;
      }
    }
    const host = createSynWareTestHost({
      application: PrefsApp,
      manifest: {
        schemaVersion: 1,
        bundleIdentifier: "com.example.vitalica-prefs",
        displayName: "Vitalica",
        version: "1.0.0",
        routes: [{ path: "/vitalica", primary: true }],
      },
      document,
      surface: "window",
    });
    try {
      const view = await host.render();
      const trigger = view.container.querySelector('[data-nse-role="application-menu"] button, button[aria-label*="Menu"]') as HTMLButtonElement | null;
      expect(trigger).not.toBeNull();
      fireEvent.click(trigger!);
      host.clock.runAll();
      await waitFor(() => {
        const items = [...document.querySelectorAll('[role="menuitem"]')].map(el => el.textContent?.trim());
        expect(items).toContain("Vitalica Settings…");
      });
    } finally {
      await host.dispose();
    }
  });
});
