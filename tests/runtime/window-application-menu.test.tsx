// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { NSEApplication, NSEWindowController } from "../../src/NSE/Application";
import { createAppSCOS } from "../../src/SynCloudOS/AppSDK";
import { NSEMenu } from "../../src/NSE/Menus";
import { NSEToolbar, NSEToolbarItem } from "../../src/NSE/Toolbars";
import { createSynWareDefinitionFromApplicationClass } from "../../src/SynCloudOS/AppHosting/applicationClass";
import { useApplicationMenuTrigger } from "../../src/SynCloudOSReact/ApplicationMenuTrigger";
import { createSynWareTestHost } from "../../src/SynCloudOS/AppSDK/testing/createSynWareTestHost";

afterEach(cleanup);

it.each([[false, false], [true, false], [false, true], [true, true]])(
  "keeps the File menu bar (%s) and a toolbar application menu (%s) independent", async (bar, item) => {
    class Main extends NSEWindowController {
      static override view = () => <p>Window content</p>;
      override windowDidLoad() {
        if (bar) this.app.mainMenu = new NSEMenu({ owner: this.app, runtime: createAppSCOS("com.example.window-menus").menus.runtime, title: "Menus", items: [{ title: "File", submenu: [] }] });
        if (item) {
          const menu = NSEToolbarItem.applicationMenu("person");
          this.window.toolbar = new NSEToolbar({ identifier: "test-toolbar", items: [menu], defaultItemIdentifiers: [menu.id] });
        }
      }
    }
    class Application extends NSEApplication { static override mainWindow = Main; }
    const app = createSynWareDefinitionFromApplicationClass(Application, {
      schemaVersion: 1, bundleIdentifier: "com.example.window-menus", displayName: "Window Menus", version: "1.0.0",
    });
    const container = document.createElement("div");
    document.body.append(container);
    const host = createSynWareTestHost({ app, document, container, surface: "window" });
    try {
      await act(() => host.render());
      await screen.findByText("Window content");
      const menuBar = screen.queryByRole("menubar");
      expect(Boolean(menuBar)).toBe(bar);
      if (menuBar) expect(menuBar.firstElementChild?.textContent).toContain("Window Menus");
      const button = screen.queryByRole("button", { name: "Application Menu" });
      expect(Boolean(button)).toBe(item);
      if (button) {
        fireEvent.click(button);
        expect(button.getAttribute("aria-expanded")).toBe("true");
        await waitFor(async () => {
          await act(async () => { host.clock.advance(25); });
          expect(document.querySelector("[data-nse-application-menu]")?.textContent).toContain("System Preferences");
        });
      }
    } finally {
      await host.dispose();
      container.remove();
    }
  },
);

/** Renders a windowed application with a File menu at a phone's width. */
async function renderOnPhone(view: () => React.ReactNode, toolbarItem: boolean) {
  class Main extends NSEWindowController {
    static override view = view;
    override windowDidLoad() {
      this.app.mainMenu = new NSEMenu({ owner: this.app, runtime: createAppSCOS("com.example.phone-menus").menus.runtime, title: "Menus",
        items: [{ title: "File", submenu: [{ title: "New Note", action: "newNote" }] }] });
      if (!toolbarItem) return;
      const menu = NSEToolbarItem.applicationMenu("person");
      this.window.toolbar = new NSEToolbar({ identifier: "phone-toolbar", items: [menu], defaultItemIdentifiers: [menu.id] });
    }
  }
  class Application extends NSEApplication { static override mainWindow = Main; }
  const app = createSynWareDefinitionFromApplicationClass(Application, {
    schemaVersion: 1, bundleIdentifier: "com.example.phone-menus", displayName: "Phone Menus", version: "1.0.0",
    windowDefaults: { title: "Phone Menus", width: 390, height: 640 },
  });
  const container = document.createElement("div");
  document.body.append(container);
  const host = createSynWareTestHost({ app, document, container, surface: "window" });
  await act(() => host.render());
  await screen.findByText("Window content");
  return { host, dispose: async () => { await host.dispose(); container.remove(); } };
}

it.each([false, true])("never draws a menu bar on a phone, and offers one application menu button (toolbar item: %s)", async toolbarItem => {
  const { host, dispose } = await renderOnPhone(() => <p>Window content</p>, toolbarItem);
  try {
    expect(screen.queryByRole("menubar")).toBeNull();
    const buttons = screen.getAllByRole("button", { name: "Application Menu" });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]!);
    // The File menu the bar would have shown is in the application menu instead.
    await waitFor(async () => {
      await act(async () => { host.clock.advance(25); });
      expect(document.querySelector("[data-nse-application-menu]")?.textContent).toContain("File");
    });
  } finally { await dispose(); }
});

it("leaves the button to an application that draws its own application menu trigger", async () => {
  const { dispose } = await renderOnPhone(function View() {
    const menu = useApplicationMenuTrigger();
    return <p>Window content<button type="button" onClick={() => menu?.toggle()}>My menu</button></p>;
  }, false);
  try {
    expect(screen.queryByRole("menubar")).toBeNull();
    expect(screen.getByRole("button", { name: "My menu" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Application Menu" })).toBeNull();
  } finally { await dispose(); }
});
