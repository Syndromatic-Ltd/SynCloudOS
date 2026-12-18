/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. AGPL-3.0-or-later. */
// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { AFXAnimationDefinition, AFXAnimationSettlement } from "../../src/FX/AnimationFX/animationTypes";
import { AnimationEnvironmentProvider, type Animator } from "../../src/NSE/Animation/NSEAnimationEnvironment";
import { NSEViewController } from "../../src/NSE/Application/NSEViewController";
import { nseUnowned } from "../../src/NSE/Controllers/ownership";
import { NSESplitViewController, NSESplitViewItem } from "../../src/NSE/DataViews/Split";
import { nseNavigationTransitionSpecs } from "../../src/NSE/Navigation/nseNavigationTransition";
import { ViewControllerView } from "../../src/SynCloudOS/AppHosting/applicationHosting";
import { createStaticPresentationTraits } from "../fixtures/presentationTraits";
import { tabViewController, TestContentViewController, updateTraits } from "../fixtures/tabViewController";

afterEach(cleanup);

interface Played {
  readonly target: Element;
  readonly definition: AFXAnimationDefinition;
  cancelled: boolean;
  settle(): Promise<void>;
}

function recordingAnimator(played: Played[]): Animator {
  return {
    ownerAppId: "com.example.test",
    animations: {
      acquireOwner: owner => Object.freeze({ ...owner, epoch: 1, release() {} }),
      animate(target, definition) {
        let resolve!: (settlement: AFXAnimationSettlement) => void;
        const finished = new Promise<AFXAnimationSettlement>(done => { resolve = done; });
        const entry: Played = {
          target: target as Element, definition: definition as AFXAnimationDefinition, cancelled: false,
          async settle() { resolve({ state: "completed", reduced: false }); await act(async () => { await finished; }); },
        };
        played.push(entry);
        return { id: String(played.length), finished, progress: 0, state: "running",
          cancel: () => { entry.cancelled = true; resolve({ state: "cancelled", reduced: false }); },
          seek() {}, pause() {}, resume() {} };
      },
    } as Animator["animations"],
  };
}

async function settleAll(played: Played[]) {
  for (const entry of [...played]) await entry.settle();
  await act(async () => { await Promise.resolve(); });
}

const keyPaths = (entry: Played) => entry.definition.animations.map(animation => animation.keyPath);
const traits = (width: number, height: number, reducedMotion = false) => ({ ...createStaticPresentationTraits({ width, height }), reducedMotion });

describe("navigation transition specs", () => {
  it("pushes the incoming pane in from the trailing edge while the root recedes with parallax using AFXSpring", () => {
    const push = nseNavigationTransitionSpecs("push", { reducedMotion: false });
    expect(push.incoming.tracks).toEqual([{ keyPath: "transform", unit: "%", values: [{ x: 100 }, { x: 0 }] }]);
    expect(push.outgoing.tracks).toEqual([
      { keyPath: "transform", unit: "%", values: [{ x: 0 }, { x: -30 }] },
    ]);
    expect(push.timing).toMatchObject({ kind: "spring", mass: 1 });
    expect(push.duration).toBeGreaterThan(0.35);
    expect(push.duration).toBeLessThan(0.85);
  });

  it("pops in lockstep reverse and mirrors for right-to-left using AFXSpring", () => {
    const pop = nseNavigationTransitionSpecs("pop", { reducedMotion: false });
    expect(pop.outgoing.tracks).toEqual([{ keyPath: "transform", unit: "%", values: [{ x: 0 }, { x: 100 }] }]);
    expect(pop.incoming.tracks).toEqual([
      { keyPath: "transform", unit: "%", values: [{ x: -30 }, { x: 0 }] },
    ]);
    expect(pop.timing).toMatchObject({ kind: "spring", mass: 1 });
    expect(pop.duration).toBeGreaterThan(0.35);
    expect(pop.duration).toBeLessThan(0.85);
    const rtl = nseNavigationTransitionSpecs("push", { reducedMotion: false, rtl: true });
    expect(rtl.incoming.tracks[0]).toEqual({ keyPath: "transform", unit: "%", values: [{ x: -100 }, { x: 0 }] });
  });

  it("uses theme motion when given, and a short crossfade with no travel under reduced motion", () => {
    const themed = nseNavigationTransitionSpecs("push", { reducedMotion: false, motion: { duration: 0.5, timingFunction: [0.1, 0.2, 0.3, 1] } });
    expect(themed.duration).toBe(0.5);
    expect(themed.timing).toEqual({ kind: "cubic-bezier", x1: 0.1, y1: 0.2, x2: 0.3, y2: 1 });
    const reduced = nseNavigationTransitionSpecs("pop", { reducedMotion: true });
    expect(reduced.duration).toBeLessThanOrEqual(0.12);
    expect(reduced.incoming.tracks).toEqual([{ keyPath: "opacity", values: [0, 1] }]);
    expect(reduced.outgoing.tracks).toEqual([{ keyPath: "opacity", values: [1, 0] }]);
  });
});

describe("AdaptiveTabView More push and pop", () => {
  function mount(reducedMotion = false) {
    const played: Played[] = [];
    const controller = tabViewController({ content: id => <p>{id} page</p> });
    const view = render(<AnimationEnvironmentProvider animator={recordingAnimator(played)}><ViewControllerView controller={controller} /></AnimationEnvironmentProvider>);
    updateTraits(controller, traits(390, 844, reducedMotion));
    return { played, controller, view };
  }
  const content = (container: HTMLElement) => container.querySelector<HTMLElement>(".nse-adaptive-tab-content")!;
  const historyPanel = () => screen.getByText("History page").closest<HTMLElement>(".nse-adaptive-tab-panel")!;
  async function openMoreList(played: Played[]) {
    fireEvent.click(screen.getByRole("tab", { name: "More destinations" }));
    await screen.findByRole("region", { name: "More destinations" });
    await settleAll(played);
    played.length = 0;
  }

  it("slides More → detail in and Back out again, keeping both panes on screen only while moving", async () => {
    const { played, controller, view } = mount();
    await openMoreList(played);
    const list = screen.getByRole("region", { name: "More destinations" });
    fireEvent.click(within(list).getByRole("button", { name: "History destination" }));
    await act(async () => { await Promise.resolve(); });
    expect(controller.selectedTabViewItem?.identifier).toBe("History");
    expect(content(view.container).getAttribute("data-nse-navigation-transition")).toBe("push");
    // The receding More page stays drawn for the slide but leaves the accessibility tree.
    expect(screen.queryByRole("region", { name: "More destinations" })).toBeNull();
    expect(screen.getByRole("region", { name: "More destinations", hidden: true })).toBeTruthy();
    expect(historyPanel().hidden).toBe(false);
    const incoming = played.find(entry => entry.target === historyPanel());
    expect(incoming && keyPaths(incoming)).toContain("transform");
    const outgoing = played.find(entry => entry.target !== historyPanel());
    expect(outgoing && keyPaths(outgoing)).toEqual(expect.arrayContaining(["transform"]));
    await settleAll(played);
    expect(content(view.container).hasAttribute("data-nse-navigation-transition")).toBe(false);
    expect(screen.queryByRole("region", { name: "More destinations", hidden: true })).toBeNull();
    expect(historyPanel().hidden).toBe(false);
    played.length = 0;

    fireEvent.click(screen.getByRole("tab", { name: "More destinations" }));
    await act(async () => { await Promise.resolve(); });
    expect(content(view.container).getAttribute("data-nse-navigation-transition")).toBe("pop");
    expect(historyPanel().hidden).toBe(false);
    expect(screen.getByRole("region", { name: "More destinations" })).toBeTruthy();
    expect(played.some(entry => entry.target === historyPanel())).toBe(true);
    await settleAll(played);
    expect(content(view.container).hasAttribute("data-nse-navigation-transition")).toBe(false);
    expect(historyPanel().hidden).toBe(true);
    controller.dispose();
  });

  it("keeps the receding More panel unhidden and leaves no terminal styles behind", async () => {
    const played: Played[] = [];
    const animator = recordingAnimator(played);
    const animate = animator.animations.animate;
    // A hidden or backgrounded target gets its end state written inline instead of animating.
    animator.animations.animate = (target, definition, lease, generation) => {
      const element = target as HTMLElement;
      if (element.hidden || (definition as AFXAnimationDefinition).fill === "forwards") element.style.transform = "translate(-30%, 0%)";
      if (element.hidden) element.style.filter = "brightness(0.9)";
      return animate(target, definition, lease, generation);
    };
    const controller = tabViewController({ content: id => <p>{id} page</p> });
    const view = render(<AnimationEnvironmentProvider animator={animator}><ViewControllerView controller={controller} /></AnimationEnvironmentProvider>);
    updateTraits(controller, traits(390, 844));
    await openMoreList(played);
    const morePanel = view.container.querySelector<HTMLElement>('[data-nse-tab-panel="__nse-more"]')!;
    fireEvent.click(within(screen.getByRole("region", { name: "More destinations" })).getByRole("button", { name: "History destination" }));
    await act(async () => { await Promise.resolve(); });
    const outgoing = played.find(entry => entry.target === morePanel);
    expect(outgoing).toBeTruthy();
    expect(morePanel.hidden).toBe(false);
    await settleAll(played);
    expect(morePanel.style.transform).toBe("");
    expect(morePanel.style.filter).toBe("");
    controller.dispose();
  });

  it("removes held native fills once the transition ends", async () => {
    const played: Played[] = [];
    const animator = recordingAnimator(played);
    const animate = animator.animations.animate;
    const held = new Map<Element, { playState: string; cancelled: boolean; cancel(): void }[]>();
    const original = (Element.prototype as { getAnimations?: unknown }).getAnimations;
    (Element.prototype as { getAnimations?: unknown }).getAnimations = function (this: Element) { return held.get(this) ?? []; };
    // A settled platform animation keeps its forwards fill even after the AFX handle is cancelled.
    animator.animations.animate = (target, definition, lease, generation) => {
      const native = { playState: "finished", cancelled: false, cancel() { this.cancelled = true; } };
      held.set(target as Element, [...(held.get(target as Element) ?? []), native]);
      return animate(target, definition, lease, generation);
    };
    try {
      const controller = tabViewController({ content: id => <p>{id} page</p> });
      const view = render(<AnimationEnvironmentProvider animator={animator}><ViewControllerView controller={controller} /></AnimationEnvironmentProvider>);
      updateTraits(controller, traits(390, 844));
      await openMoreList(played);
      const morePanel = view.container.querySelector<HTMLElement>('[data-nse-tab-panel="__nse-more"]')!;
      const before = new Set(held.get(morePanel) ?? []);
      fireEvent.click(within(screen.getByRole("region", { name: "More destinations" })).getByRole("button", { name: "History destination" }));
      await act(async () => { await Promise.resolve(); });
      await settleAll(played);
      const added = (held.get(morePanel) ?? []).filter(animation => !before.has(animation));
      expect(added.length).toBeGreaterThan(0);
      expect(added.every(animation => animation.cancelled)).toBe(true);
      controller.dispose();
    } finally {
      (Element.prototype as { getAnimations?: unknown }).getAnimations = original;
    }
  });

  it("cancels cleanly when interrupted mid-push", async () => {
    const { played, controller, view } = mount();
    await openMoreList(played);
    fireEvent.click(within(screen.getByRole("region", { name: "More destinations" })).getByRole("button", { name: "History destination" }));
    await act(async () => { await Promise.resolve(); });
    const pushAnimations = [...played];
    expect(pushAnimations.length).toBeGreaterThan(0);
    act(() => controller.selectTabViewItem("Home"));
    await act(async () => { await Promise.resolve(); });
    expect(pushAnimations.every(entry => entry.cancelled)).toBe(true);
    await settleAll(played);
    expect(content(view.container).hasAttribute("data-nse-navigation-transition")).toBe(false);
    expect(historyPanel().hidden).toBe(true);
    expect(screen.getByText("Home page").closest<HTMLElement>(".nse-adaptive-tab-panel")!.hidden).toBe(false);
    expect(screen.getByRole("tabpanel", { name: /Home/ })).toBeTruthy();
    controller.dispose();
  });

  it("crossfades without travel under reduced motion", async () => {
    const { played, controller } = mount(true);
    await openMoreList(played);
    fireEvent.click(within(screen.getByRole("region", { name: "More destinations" })).getByRole("button", { name: "History destination" }));
    await act(async () => { await Promise.resolve(); });
    expect(played.length).toBeGreaterThan(0);
    for (const entry of played) expect(keyPaths(entry)).toEqual(["opacity"]);
    await settleAll(played);
    controller.dispose();
  });
});

describe("compact NSESplitViewController push and pop", () => {
  it("slides the detail pane over the sidebar and back", async () => {
    const played: Played[] = [];
    const split = new NSESplitViewController({ id: "hierarchy", splitViewItems: [
      new NSESplitViewItem({ identifier: "sidebar", behavior: "sidebar", viewController: new TestContentViewController("Sources", () => <p>Sources list</p>) }),
      new NSESplitViewItem({ identifier: "detail", viewController: new TestContentViewController("Detail", () => <p>Detail body</p>) }),
    ] });
    const view = render(<AnimationEnvironmentProvider animator={recordingAnimator(played)}><ViewControllerView controller={split} /></AnimationEnvironmentProvider>);
    updateTraits(split, traits(390, 844));
    expect(split.snapshot.presentation).toBe("single-pane");
    act(() => { split.compactItem = split.splitViewItems[0]!; });
    await settleAll(played);
    played.length = 0;
    const root = () => view.container.querySelector<HTMLElement>('[data-presentation="single-pane"] .nse-split-pane-stack')!;

    act(() => { split.compactItem = split.splitViewItems[1]!; });
    expect(root().getAttribute("data-nse-navigation-transition")).toBe("push");
    expect(root().querySelectorAll('[data-nse-part="split-pane"]')).toHaveLength(2);
    expect(played.map(keyPaths).flat()).toContain("transform");
    await settleAll(played);
    expect(root().hasAttribute("data-nse-navigation-transition")).toBe(false);
    expect(root().querySelectorAll('[data-nse-part="split-pane"]')).toHaveLength(1);
    expect(screen.getByText("Detail body")).toBeTruthy();
    played.length = 0;

    act(() => { split.compactItem = split.splitViewItems[0]!; });
    expect(root().getAttribute("data-nse-navigation-transition")).toBe("pop");
    await settleAll(played);
    expect(root().querySelectorAll('[data-nse-part="split-pane"]')).toHaveLength(1);
    expect(screen.getByText("Sources list")).toBeTruthy();
    split.dispose();
  });
});

describe("NSEViewController push and pop transition options", () => {
  it("offers push and pop as single effects that combine with allowUserInteraction", () => {
    const { push, pop, allowUserInteraction, slideLeft } = NSEViewController.TransitionOptions;
    expect(push).toBeGreaterThan(allowUserInteraction);
    expect(pop).toBeGreaterThan(allowUserInteraction);
    expect(push & pop).toBe(0);
    const parent = new TestContentViewController("Parent", () => null);
    const a = parent.addChild(TestContentViewController, "A", () => null);
    const b = parent.addChild(TestContentViewController, "B", () => null);
    for (const options of [push, pop, push | allowUserInteraction]) {
      expect(() => parent.transition(a, b, options)).toThrow(/mounted child slot/);
    }
    expect(() => parent.transition(a, b, push | pop)).toThrow(/at most one effect/);
    expect(() => parent.transition(a, b, push | slideLeft)).toThrow(/at most one effect/);
    parent.dispose();
  });
});

describe("NSEViewController push and pop child transitions", () => {
  class Child extends NSEViewController {
    renderView() { return <p>{this.title}</p>; }
  }
  class Container extends NSEViewController {
    readonly first = this.addChild(Child, { title: "Root page" });
    readonly second = this.addChild(Child, { title: "Detail page" });
    renderView() { return <this.first.view />; }
  }

  it("slides with parallax, shadows the travelling pane, and pops back", async () => {
    const played: Played[] = [];
    const parent = new Container({ owner: nseUnowned });
    render(<AnimationEnvironmentProvider animator={recordingAnimator(played)}><ViewControllerView controller={parent} /></AnimationEnvironmentProvider>);
    const completion = { pushed: 0 };
    act(() => { parent.transition(parent.first, parent.second, NSEViewController.TransitionOptions.push, () => { completion.pushed++; }); });
    const incomingPane = screen.getByText("Detail page").parentElement!.closest<HTMLElement>("[data-nse-child-transition] > div")!;
    const outgoingPane = screen.getByText("Root page").parentElement!.closest<HTMLElement>("[data-nse-child-transition] > div")!;
    expect(incomingPane.style.zIndex).toBe("1");
    expect(incomingPane.getAttribute("data-nse-navigation-layer")).toBe("top");
    expect(outgoingPane.getAttribute("data-nse-navigation-layer")).toBe("under");
    expect(incomingPane.parentElement!.getAttribute("data-nse-navigation-transition")).toBe("push");
    const incoming = played.find(entry => entry.target === incomingPane)!;
    const outgoing = played.find(entry => entry.target === outgoingPane)!;
    expect(keyPaths(incoming)).toEqual(["transform"]);
    expect(keyPaths(outgoing)).toEqual(["transform"]);
    await settleAll(played);
    expect(completion.pushed).toBe(1);
    expect(screen.queryByText("Root page")).toBeNull();
    played.length = 0;

    act(() => { parent.transition(parent.second, parent.first, NSEViewController.TransitionOptions.pop); });
    const popping = screen.getByText("Detail page").parentElement!.closest<HTMLElement>("[data-nse-child-transition] > div")!;
    expect(popping.style.zIndex).toBe("1");
    expect(popping.getAttribute("data-nse-navigation-layer")).toBe("top");
    const returning = played.find(entry => entry.target !== popping)!;
    expect(keyPaths(returning)).toEqual(["transform"]);
    await settleAll(played);
    expect(screen.getByText("Root page")).toBeTruthy();
    expect(screen.queryByText("Detail page")).toBeNull();
    act(() => { parent.dispose(); });
  });
});
