/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NSEViewController, type NSEViewControllerPresentationAnimator } from "../../src/NSE/Application/NSEViewController";
import { NSETabViewController, NSETabViewItem } from "../../src/NSE/Navigation/NSETabViewController";
import { ApplicationNavigationChromeController } from "../../src/NSE/Navigation/NSEApplicationNavigationChrome";
import { nseAttachView } from "../../src/NSE/applicationHostInterop";
import { nseUnowned } from "../../src/NSE/sdkPackageEntry";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Phase 3 Beta 3 unit regressions (#33, #40, #48)", () => {
  it("#33 fires viewWillDisappear/viewDidDisappear and viewWillAppear/viewDidAppear on every NSETabViewController selection change", () => {
    const events: string[] = [];
    class TabPage extends NSEViewController {
      readonly tag: string;
      constructor(tag: string) {
        super();
        this.tag = tag;
      }
      override viewWillAppear() { events.push(`${this.tag}:willAppear`); }
      override viewDidAppear() { events.push(`${this.tag}:didAppear`); }
      override viewWillDisappear() { events.push(`${this.tag}:willDisappear`); }
      override viewDidDisappear() { events.push(`${this.tag}:didDisappear`); }
      override renderView() { return <div>{this.tag}</div>; }
    }
    class Tabs extends NSETabViewController {
      readonly a = this.addChild(TabPage, "A");
      readonly b = this.addChild(TabPage, "B");
      constructor() {
        super({ owner: nseUnowned, tabStyle: "sidebarAdaptable", tabTransition: "crossfade" });
        this.addTabViewItem(new NSETabViewItem({ identifier: "a", label: "A", viewController: this.a }));
        this.addTabViewItem(new NSETabViewItem({ identifier: "b", label: "B", viewController: this.b }));
      }
    }

    const tabs = new Tabs();
    expect(tabs.tabTransition).toBe("crossfade");
    const elA = document.createElement("div");
    const elB = document.createElement("div");
    const detachA = tabs.a[nseAttachView]({ element: elA });
    expect(events).toEqual(["A:willAppear", "A:didAppear"]);
    events.length = 0;

    // Switch A -> B (B is not yet attached, so A disappears and then B mounts)
    tabs.selectTabViewItem("b");
    const detachB = tabs.b[nseAttachView]({ element: elB });
    expect(events).toEqual(["A:willDisappear", "A:didDisappear", "B:willAppear", "B:didAppear"]);
    events.length = 0;

    // Switch B -> A (both are already mounted in DOM; must fire disappear on B and appear on A!)
    tabs.selectTabViewItem("a");
    expect(events).toEqual(["B:willDisappear", "B:didDisappear", "A:willAppear", "A:didAppear"]);
    events.length = 0;

    // Switch A -> B again
    tabs.selectTabViewItem("b");
    expect(events).toEqual(["A:willDisappear", "A:didDisappear", "B:willAppear", "B:didAppear"]);

    detachA();
    detachB();
    tabs.dispose();
  });

  it("#48 present(_:animator:) accepts a controller class + args without NSE_CONTROLLER_UNOWNED and supports sheetPresentationStyle", () => {
    class DetailSheet extends NSEViewController {
      readonly topic: string;
      constructor(topic: string) {
        super();
        this.topic = topic;
        this.sheetPresentationStyle = "stack";
      }
      override renderView() { return <div>{this.topic}</div>; }
    }
    class HostController extends NSEViewController {
      constructor() { super({ owner: nseUnowned }); }
      override renderView() { return <div />; }
    }
    const animator: NSEViewControllerPresentationAnimator = {
      animatePresentation: vi.fn(),
      animateDismissal: vi.fn(),
    };
    const host = new HostController();
    const presented = host.present(DetailSheet, animator, "Squat Set");
    expect(presented).toBeInstanceOf(DetailSheet);
    expect(presented.topic).toBe("Squat Set");
    expect(presented.sheetPresentationStyle).toBe("stack");
    expect(presented.presentingViewController).toBe(host);
    expect(host.presentedViewControllers).toContain(presented);
    expect(() => { presented.sheetPresentationStyle = "invalid" as never; }).toThrow(TypeError);
    host.dismiss(presented);
    expect(presented.isDisposed).toBe(true);
    host.dispose();
  });

  it("#40 ApplicationNavigationChromeController preserves back button showLabel, controlSize and bezelStyle", () => {
    const controller = new ApplicationNavigationChromeController({ owner: nseUnowned });
    const onActivate = vi.fn();
    const claim = controller.claim("workout-detail");
    expect(claim).not.toBeNull();
    claim!.update({
      title: "Exercise",
      back: {
        label: "Workout",
        onActivate,
        showLabel: true,
        controlSize: "small",
        bezelStyle: "texturedRounded",
      },
    });
    expect(controller.getSnapshot().active?.back).toEqual({
      label: "Workout",
      onActivate,
      showLabel: true,
      controlSize: "small",
      bezelStyle: "texturedRounded",
    });
    claim!.release();
    controller.dispose();
  });
});
