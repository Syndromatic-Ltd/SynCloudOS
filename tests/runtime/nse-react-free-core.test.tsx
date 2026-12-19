// @vitest-environment jsdom
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { describe, expect, it } from "vitest";
import { createAFXRenderServer } from "../../src/SynCloudOS/WindowServer";
import {
  NSEApplicationMain,
  NSEBundle,
  NSECoreControl,
  NSECoreView,
  NSECoreViewController,
  NSECoreWindow,
  defineAppInfo,
  jsx,
} from "../../src/NSE/Core";
import { NSEReactHostingView } from "../../src/SynCloudOSReact/NSEReactHostingView";

describe("React-free NSE Core Spine and NSEReactHostingView", () => {
  it("contains zero React imports anywhere under src/NSE/Core", () => {
    const coreDir = resolve(import.meta.dirname, "../../src/NSE/Core");
    const files = readdirSync(coreDir).filter((name) => name.endsWith(".ts") || name.endsWith(".tsx"));
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const file of files) {
      const source = readFileSync(resolve(coreDir, file), "utf8");
      expect(source, file).not.toMatch(/from\s+["']react(?:\/|-dom)/u);
    }
  });

  it("runs NSEApplicationMain -> NSECoreWindow -> zero-VDOM jsx() -> AFXRenderServer -> AFXDOMRenderer with responder chain dispatch", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const server = createAFXRenderServer({ backend: "dom", rootElement: root });
    const bundle = NSEBundle.inMemory(
      defineAppInfo({ bundleIdentifier: "com.syndromatic.core-test", displayName: "Core Test", version: "4.0.0" }),
      { "greeting.txt": "Hello from NSEBundle" },
    );

    let receivedAction = 0;
    class SampleController extends NSECoreViewController {
      override loadView(): NSECoreView {
        return jsx("div", {
          layoutMode: "positioned",
          frame: { width: 400, height: 300 },
          cornerRadius: 14,
          cornerCurve: "continuous",
          children: [
            jsx("span", { children: String(bundle.resource("greeting.txt")) }),
            jsx("button", { actionSelector: "increment:", children: "Tap" }),
          ],
        }) as NSECoreView;
      }
      override viewDidLoad(): void {
        this.registerAction("increment:", () => { receivedAction += 1; });
      }
    }

    const app = NSEApplicationMain(bundle, server, (application) => {
      const win = new NSECoreWindow({ title: "Pure AppKit Window", frame: { width: 400, height: 300 } });
      win.setContentViewController(new SampleController());
      application.addWindow(win);
    });

    const controllerView = app.windows[0]!.contentView.subviews[0]!;
    const label = controllerView.subviews[0]!;
    const button = controllerView.subviews[1]! as NSECoreControl;
    expect(label.hostDOMElement?.textContent).toBe("Hello from NSEBundle");
    expect(button.hostDOMElement?.tagName).toBe("BUTTON");

    // Click routed passively through WindowServer BrowserEventRouter into responder chain!
    button.hostDOMElement!.click();
    expect(receivedAction).toBe(1);

    // Updating label text mutates the Text node in place (zero VDOM).
    const textNode = label.hostDOMElement!.firstChild;
    label.setText("Updated directly");
    expect(label.hostDOMElement!.firstChild).toBe(textNode);
    expect(textNode?.nodeValue).toBe("Updated directly");

    app.dispose();
    server.dispose();
    root.remove();
  });

  it("mounts React 19 subtrees inside a React-free NSECoreWindow via NSEReactHostingView", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const server = createAFXRenderServer({ backend: "dom", rootElement: root });
    const win = new NSECoreWindow({ title: "Hybrid Window" });
    const hosting = new NSEReactHostingView(<p data-hosted="yes">Hello from React 19</p>);
    win.contentView.addSubview(hosting);

    await act(async () => {
      win.makeKeyAndOrderFront(server);
    });
    expect(root.querySelector('[data-hosted="yes"]')?.textContent).toBe("Hello from React 19");

    await act(async () => {
      win.dispose();
    });
    server.dispose();
    root.remove();
  });
});
