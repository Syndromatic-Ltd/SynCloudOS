// @vitest-environment jsdom
import * as React from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NSEApplication } from "../../src/NSE/Application/NSEApplication";
import { NSEViewController, nseUpdateTraits } from "../../src/NSE/Application/NSEViewController";
import { NSEWindowController } from "../../src/NSE/Application/NSEWindowController";
import { useObserve } from "../../src/NSE/Objects/useObserve";
import { NSEPageController } from "../../src/NSE/Page";
import { connectPageTurnPace } from "../../src/NSE/Page/pageTurnPace";
import { pageCurlConnection } from "../../src/NSE/Page/pageCurlConnection";
import { pageSurfaceKey } from "../../src/NSE/Page/pageSurfaceKey";
import type { PageEvent, PageHandle } from "../../src/NSE/Page/pageTypes";
import { createClassApplicationHost, type ClassApplicationHost } from "./fixtures/classApplicationHost";

const hosts: ClassApplicationHost[] = [];
afterEach(async () => {
  cleanup();
  for (const host of hosts.splice(0)) await host.dispose();
});

interface Entry { readonly kind: "folder" | "note"; readonly name: string }
let pageRenders = 0;

class EntryPage extends NSEViewController {
  constructor(readonly kind: string) { super(); }
  static override view = function EntryPageView({ controller }: { readonly controller: EntryPage }) {
    pageRenders++;
    useObserve(controller);
    const object = controller.representedObject as Entry | string | undefined;
    const name = typeof object === "string" ? object : object?.name ?? "";
    return <p id={`entry-${controller.kind}-${name.replaceAll(" ", "-")}`}>{controller.kind}: {name}</p>;
  };
}

/** A history of folders and notes; every folder shares one page, as do the notes. */
class History extends NSEPageController<Entry> {
  readonly made: string[] = [];
  readonly transitions: string[] = [];
  constructor() {
    super({ title: "Notes" });
    this.arrangedObjects = [{ kind: "folder", name: "All notes" }];
  }
  override identifierForObject(entry: Entry) { return entry.kind; }
  override viewControllerForIdentifier(identifier: string) {
    this.made.push(identifier);
    return this.addChild(EntryPage, identifier);
  }
  override didTransitionToObject(entry: Entry) { this.transitions.push(entry.name); }
}

class Days extends NSEPageController<string> {
  constructor() {
    super({ transitionStyle: "horizontalStrip", title: "Days" });
    this.arrangedObjects = ["Saturday", "Sunday", "Monday"];
  }
  override viewControllerForIdentifier(identifier: string) { return this.addChild(EntryPage, identifier); }
}

it("describes a single curling page without exposing the curl engine", () => {
  const book = new NSEPageController({ transitionStyle: "pageCurl" });
  expect(book.spineLocation).toBe("min");
  expect(book.getSnapshot()).toEqual({ selectedIndex: 0, count: 0, turnProgress: 0, turnDirection: null });
  book.spineLocation = "mid";
  expect(book.spineLocation).toBe("mid");
  expect(() => { book.spineLocation = "max" as never; }).toThrow(TypeError);
  book.dispose();
});

class Book extends NSEPageController<Entry> {
  readonly transitions: string[] = [];
  constructor() {
    super({ transitionStyle: "pageCurl" });
    this.arrangedObjects = Array.from({ length: 5 }, (_, index) => ({ kind: "note", name: `Page ${index + 1}` }));
  }
  override identifierForObject(entry: Entry) { return entry.kind; }
  override viewControllerForIdentifier(identifier: string) { return this.addChild(EntryPage, identifier); }
  override didTransitionToObject(entry: Entry) { this.transitions.push(entry.name); }
}

function curlEvent(progress: number, direction: "forward" | "backward" = "forward", phase: "dragging" | "turning" | "idle" = "turning", reason: PageEvent["reason"] = "gesture"): PageEvent {
  return { reason, snapshot: { progress, direction, phase, reason, targetProgress: 1, mode: "curl", edge: direction === "forward" ? "right" : "left", torn: false, turnId: 1, updatedAt: 0 } };
}

it("navigates arranged pages before its view loads", () => {
  const book = new Book();
  book.navigateForward();
  expect(book.selectedIndex).toBe(1);
  expect(book.transitions).toEqual(["Page 2"]);
  book.navigateBack();
  expect(book.selectedIndex).toBe(0);
  book.dispose();
});

it("keeps selection and represented pages until the curl completes, including a returned drag", () => {
  const book = new Book();
  expect(book.viewControllerAt(0)).not.toBe(book.viewControllerAt(1));
  expect(book.viewControllerAt(0)!.representedObject).toBe(book.arrangedObjects[0]);
  const engine = pageCurlConnection(book);
  engine.progress(.5, curlEvent(.5, "forward", "dragging"));
  expect(book.selectedIndex).toBe(0);
  expect(book.getSnapshot()).toMatchObject({ turnProgress: .5, turnDirection: "forward" });
  engine.progress(1, curlEvent(1));
  expect(book.transitions).toEqual([]);
  engine.end(curlEvent(1, "forward", "idle"));
  expect(book.selectedIndex).toBe(1);
  expect(book.transitions).toEqual(["Page 2"]);
  expect(book.getSnapshot()).toMatchObject({ turnProgress: 0, turnDirection: null });
  engine.progress(.15, curlEvent(.15, "backward", "dragging"));
  engine.progress(0, curlEvent(0, "backward", "idle", "cancel"));
  expect(book.selectedIndex).toBe(1);
  expect(book.getSnapshot()).toMatchObject({ turnProgress: 0, turnDirection: null });
  expect(book.transitions).toEqual(["Page 2"]);
  book.dispose();
});

it("turns spreads in both directions, gates overlapping commands, and cancels on replacement", () => {
  const book = new Book();
  book.spineLocation = "mid";
  const engine = pageCurlConnection(book);
  const turns: string[] = [];
  const attach = (direction: "forward" | "backward") => engine.attach(direction, {
    reset() {}, setProgress() {}, getSnapshot: () => curlEvent(0, direction).snapshot, turnTo(progress, options) { turns.push(`${direction}:${progress}:${options?.edge}`); },
  } as PageHandle);
  attach("forward"); attach("backward");
  book.navigateForward(); book.navigateForward();
  expect(turns).toEqual(["forward:1:right"]);
  expect(book.selectedIndex).toBe(0);
  engine.end(curlEvent(1, "forward", "idle"));
  expect(book.selectedIndex).toBe(2);
  book.navigateBack();
  expect(turns.at(-1)).toBe("backward:1:left");
  engine.end(curlEvent(1, "backward", "idle"));
  expect(book.selectedIndex).toBe(0);
  book.navigateForward();
  book.selectedIndex = 4;
  engine.end(curlEvent(1, "forward", "idle", "superseded"));
  expect(book.selectedIndex).toBe(4);
  expect(book.canNavigateForward).toBe(false);
  expect(book.transitions).toEqual(["Page 3", "Page 1"]);
  book.dispose();
});

/** A book whose leaves only record what they are asked to do. */
function recordedBook(pages: number, spineLocation: "min" | "mid") {
  const book = new Book();
  book.arrangedObjects = Array.from({ length: pages }, (_, index) => ({ kind: "note", name: `Page ${index + 1}` }));
  book.spineLocation = spineLocation;
  const engine = pageCurlConnection(book);
  const turns: { direction: string; durationMs: number }[] = [];
  const paces: number[] = [];
  let phase: "turning" | "dragging" = "turning";
  for (const direction of ["forward", "backward"] as const) {
    const leaf = {
      reset() {}, setProgress() {}, getSnapshot: () => curlEvent(0, direction, phase).snapshot,
      turnTo(_progress, options) { turns.push({ direction, durationMs: options!.durationMs! }); },
    } as PageHandle;
    connectPageTurnPace(leaf, (rate) => { paces.push(rate); });
    engine.attach(direction, leaf);
  }
  /** The leaf in flight lands and the view shows its page. */
  const land = (direction: "forward" | "backward" = "forward") => { engine.end(curlEvent(1, direction, "idle")); engine.shown(); };
  return { book, engine, turns, paces, land, hold: () => { phase = "dragging"; } };
}

it("turns once for every command given while a leaf is turning, hurrying to catch up", () => {
  const { book, turns, paces, land } = recordedBook(12, "mid");
  book.navigateForward(); book.navigateForward(); book.navigateForward();
  expect(turns).toHaveLength(1);
  expect(paces.at(-1)).toBeGreaterThan(1);
  land();
  expect(book.selectedIndex).toBe(2);
  expect(turns).toHaveLength(2);
  expect(turns[1]!.durationMs).toBeLessThan(turns[0]!.durationMs);
  land(); land();
  expect(book.selectedIndex).toBe(6);
  expect(turns).toHaveLength(3);
  book.dispose();
});

it("counts a command back against the turns still waiting, and never past the last page", () => {
  const { book, turns, paces, land } = recordedBook(5, "min");
  book.navigateForward(); book.navigateForward(); book.navigateBack();
  expect(paces.at(-1)).toBe(1);
  land();
  expect(book.selectedIndex).toBe(1);
  expect(turns).toHaveLength(1);
  for (let press = 0; press < 9; press++) book.navigateForward();
  for (let leaf = 0; leaf < 9; leaf++) land();
  expect(book.selectedIndex).toBe(4);
  book.dispose();
});

it("turns one leaf straight to a distant page, either way, once the leaf shows it", () => {
  const { book, engine, turns, land } = recordedBook(20, "mid");
  book.setSelectedIndex(13, true);
  expect(engine.target("forward")).toBe(12);
  expect(book.viewControllerAt(12)).toBeDefined();
  expect(book.viewControllerAt(13)).toBeDefined();
  expect(turns).toEqual([]);
  engine.shown();
  expect(turns).toHaveLength(1);
  land();
  expect(book.selectedIndex).toBe(13);
  expect(book.transitions).toEqual(["Page 14"]);
  expect(engine.target("forward")).toBe(14);
  book.setSelectedIndex(2, true); engine.shown();
  expect(engine.target("backward")).toBe(2);
  expect(turns.at(-1)!.direction).toBe("backward");
  land("backward");
  expect(book.selectedIndex).toBe(2);
  book.dispose();
});

it("lands the turn under way before a direct one, and forgets both when the leaf is taken in hand", () => {
  const { book, engine, turns, land, hold } = recordedBook(20, "mid");
  book.navigateForward(); book.setSelectedIndex(10, true);
  land();
  expect(engine.target("forward")).toBe(10);
  engine.shown(); land();
  expect(book.selectedIndex).toBe(10);
  expect(turns).toHaveLength(2);
  book.navigateForward(); book.navigateForward();
  engine.end(curlEvent(0, "forward", "idle"));
  engine.shown();
  expect(book.selectedIndex).toBe(10);
  expect(turns).toHaveLength(3);
  book.navigateForward(); hold(); book.setSelectedIndex(0, true);
  land();
  expect(book.selectedIndex).toBe(12);
  expect(turns).toHaveLength(4);
  book.dispose();
});

it("sets the index without a turn when not animated, or within the open spread", () => {
  const { book, engine, turns } = recordedBook(8, "mid");
  book.setSelectedIndex(5, false);
  expect(book.selectedIndex).toBe(5);
  book.setSelectedIndex(4, true); engine.shown();
  expect(book.selectedIndex).toBe(4);
  expect(turns).toEqual([]);
  book.dispose();
});

it("allows navigation to take over a cosmetic dog-ear peek", () => {
  const book = new Book();
  const engine = pageCurlConnection(book);
  const peek = curlEvent(.01);
  peek.snapshot.targetProgress = .025;
  const turns: number[] = [];
  engine.attach("forward", { reset() {}, getSnapshot: () => peek.snapshot, turnTo(progress) { turns.push(progress); } } as PageHandle);
  engine.progress(.01, peek);
  book.navigateForward();
  expect(turns).toEqual([1]);
  book.dispose();
});

let history!: History;
let days!: Days;
let liveBook!: Book;
let livePad!: Pad;
class Pad extends NSEPageController<Entry> {
  constructor() {
    super({ transitionStyle: "pageCurl", curlStyle: "notepad", title: "Pad" });
    this.arrangedObjects = Array.from({ length: 3 }, (_, index) => ({ kind: "note", name: `Sheet ${index + 1}` }));
  }
  override identifierForObject(entry: Entry) { return entry.kind; }
  override viewControllerForIdentifier(identifier: string) { return this.addChild(EntryPage, identifier); }
}
class Content extends NSEViewController {
  readonly history = this.addChild(History);
  readonly days = this.addChild(Days);
  readonly book = this.addChild(Book);
  readonly pad = this.addChild(Pad);
  constructor() { super(); history = this.history; days = this.days; liveBook = this.book; livePad = this.pad; this.book.title = "Book"; }
  static override view = function ContentView({ controller }: { readonly controller: Content }) {
    return <><controller.history.view /><controller.days.view /><controller.book.view /><controller.pad.view /></>;
  };
}
class MainWindow extends NSEWindowController {
  constructor() { super(); this.contentViewController = new Content(); }
}
class Application extends NSEApplication { static override mainWindow = MainWindow; }

async function launch() {
  const host = createClassApplicationHost(Application, "com.example.page-controller");
  hosts.push(host);
  await host.launch();
  host.mountWindows();
  await act(async () => { await host.openMainWindow(); });
  return host;
}

it("renders one live child per printed page and completes real reduced-motion button turns", async () => {
  await launch();
  const view = screen.getByLabelText("Book");
  await act(async () => { liveBook[nseUpdateTraits]({ ...liveBook.traitCollection, reducedMotion: true }); });
  expect(view.getAttribute("data-transition-style")).toBe("pageCurl");
  expect(view.querySelectorAll('.nse-page__face--front [data-nse-view-controller]')).toHaveLength(1);
  const before = pageRenders;
  await act(async () => {
    for (let frame = 1; frame < 20; frame++) pageCurlConnection(liveBook).progress(frame / 40, curlEvent(frame / 40, "forward", "dragging"));
  });
  expect(pageRenders).toBe(before);
  await act(async () => { liveBook.selectedIndex = liveBook.selectedIndex; });
  await act(async () => { fireEvent.click(within(view).getByRole("button", { name: "Next page" })); });
  expect(liveBook.selectedIndex).toBe(1);
  expect(liveBook.transitions).toEqual(["Page 2"]);
  await waitFor(() => {
    const backward = view.querySelector<HTMLElement>(".nse-page-controller__leaf--backward .nse-page__face--front")!;
    const forward = view.querySelector<HTMLElement>(".nse-page-controller__leaf--forward .nse-page__face--front")!;
    expect(pageSurfaceKey(backward)).toBe(pageSurfaceKey(forward));
  });
  await act(async () => { fireEvent.click(within(view).getByRole("button", { name: "Previous page" })); });
  expect(liveBook.selectedIndex).toBe(0);
  expect(liveBook.transitions).toEqual(["Page 2", "Page 1"]);
  await act(async () => { liveBook.spineLocation = "mid"; });
  expect(view.querySelectorAll('.nse-page__face--front [data-nse-view-controller]')).toHaveLength(2);
  await act(async () => { liveBook.navigateForward(); });
  expect(liveBook.selectedIndex).toBe(2);
  expect(liveBook.getSnapshot()).toMatchObject({ turnProgress: 0, turnDirection: null });
  expect(() => liveBook.navigateForwardToObject(liveBook.arrangedObjects[0]!)).toThrow(/distant page/);
  await act(async () => {
    fireEvent.pointerDown(view, { pointerId: 11, button: 0, isPrimary: true, clientX: 200, clientY: 100 });
    fireEvent.pointerUp(view, { pointerId: 11, button: 0, clientX: 300, clientY: 102 });
  });
  expect(liveBook.selectedIndex).toBe(0);
});

it("keeps a notepad's previous sheet, waiting unseen to be laid back, out of reach", async () => {
  await launch();
  await act(async () => { livePad.selectedIndex = 1; });
  const pages = [...screen.getByLabelText("Pad").querySelectorAll<HTMLElement>(".nse-page-controller__page")];
  const page = (name: string) => pages.find(candidate => candidate.textContent === `note: ${name}`)!;
  expect(page("Sheet 2").hasAttribute("inert")).toBe(false);
  expect(page("Sheet 1").hasAttribute("inert")).toBe(true);
});

it("lays the new print flat after normal-motion button turns so every click navigates", async () => {
  await launch();
  const view = screen.getByLabelText("Book");
  await act(async () => { liveBook[nseUpdateTraits]({ ...liveBook.traitCollection, reducedMotion: false }); });
  vi.useFakeTimers();
  try {
    for (const selectedIndex of [1, 2]) {
      await act(async () => { fireEvent.click(within(view).getByRole("button", { name: "Next page" })); });
      await act(async () => { vi.runAllTimers(); });
      expect(liveBook.selectedIndex).toBe(selectedIndex);
      expect([...view.querySelectorAll<HTMLElement>(".nse-page")].map(page => page.dataset.progress)).toEqual(["0.000", "0.000"]);
    }
  } finally { vi.useRealTimers(); }
});

it("cancels a held edge drag when the selected index is assigned again", async () => {
  await launch();
  await act(async () => { liveBook[nseUpdateTraits]({ ...liveBook.traitCollection, reducedMotion: true }); });
  const view = screen.getByLabelText("Book");
  const leaf = view.querySelector<HTMLElement>(".nse-page-controller__leaf--forward")!;
  Object.defineProperties(leaf, {
    getBoundingClientRect: { configurable: true, value: () => ({ x: 0, y: 0, left: 0, top: 0, right: 320, bottom: 480, width: 320, height: 480 }) },
    setPointerCapture: { configurable: true, value: vi.fn() },
    releasePointerCapture: { configurable: true, value: vi.fn() },
  });
  await act(async () => {
    fireEvent.pointerDown(leaf, { pointerId: 12, isPrimary: true, button: 0, clientX: 318, clientY: 240 });
    fireEvent.pointerMove(leaf, { pointerId: 12, buttons: 1, clientX: 160, clientY: 240 });
    liveBook.selectedIndex = liveBook.selectedIndex;
    fireEvent.pointerMove(leaf, { pointerId: 12, buttons: 1, clientX: 8, clientY: 240 });
    fireEvent.pointerUp(leaf, { pointerId: 12, button: 0, clientX: 8, clientY: 240 });
  });
  expect(liveBook.selectedIndex).toBe(0);
  expect(liveBook.transitions).toEqual([]);
  expect(liveBook.getSnapshot()).toMatchObject({ turnProgress: 0, turnDirection: null });
});

it("keeps a history: forward to a new page drops the pages after the selected one (stackHistory)", async () => {
  await launch();
  expect(history.transitionStyle).toBe("stackHistory");
  expect(await screen.findByText("folder: All notes")).toBeTruthy();
  expect(history.canNavigateBack).toBe(false);

  await act(async () => { history.navigateForwardToObject({ kind: "folder", name: "Travel" }); });
  expect(await screen.findByText("folder: Travel")).toBeTruthy();
  // Both folders share the one folder page, which now shows Travel.
  expect(history.made).toEqual(["folder"]);
  await act(async () => { history.navigateForwardToObject({ kind: "note", name: "Lisbon" }); });
  expect(await screen.findByText("note: Lisbon")).toBeTruthy();
  expect(screen.queryByText(/^folder:/)).toBeNull();
  expect(history.arrangedObjects.map(entry => entry.name)).toEqual(["All notes", "Travel", "Lisbon"]);

  await act(async () => { history.navigateBack(); });
  expect(await screen.findByText("folder: Travel")).toBeTruthy();
  expect(history.canNavigateForward).toBe(true);
  await act(async () => { history.navigateBack(); });
  expect(await screen.findByText("folder: All notes")).toBeTruthy();
  await act(async () => { history.navigateForwardToObject({ kind: "note", name: "Shopping" }); });
  expect(history.arrangedObjects.map(entry => entry.name)).toEqual(["All notes", "Shopping"]);
  expect(history.selectedIndex).toBe(1);
  expect(history.transitions).toEqual(["Travel", "Lisbon", "Travel", "All notes", "Shopping"]);

  // A swipe to the right goes back.
  const view = screen.getByLabelText("Notes");
  await act(async () => {
    fireEvent.pointerDown(view, { pointerId: 1, isPrimary: true, clientX: 100, clientY: 10 });
    fireEvent.pointerUp(view, { pointerId: 1, clientX: 220, clientY: 12 });
  });
  expect(history.selectedIndex).toBe(0);
});

it("lays its pages side by side and turns them with a swipe (horizontalStrip)", async () => {
  await launch();
  await screen.findByText("Saturday: Saturday");
  const view = screen.getByLabelText("Days");
  const pages = [...view.querySelectorAll("[aria-roledescription='page']")];
  expect(pages).toHaveLength(3);
  expect(pages.map(page => page.getAttribute("data-active"))).toEqual(["true", "false", "false"]);
  expect(pages[1]!.hasAttribute("inert")).toBe(true);
  expect(screen.getByText("Monday: Monday")).toBeTruthy();

  await act(async () => {
    fireEvent.pointerDown(view, { pointerId: 1, isPrimary: true, clientX: 200, clientY: 10 });
    fireEvent.pointerUp(view, { pointerId: 1, clientX: 100, clientY: 14 });
  });
  expect(days.selectedIndex).toBe(1);
  expect(view.getAttribute("data-selected-index")).toBe("1");
  expect((view.querySelector(".nse-container-sliding-view-track") as HTMLElement).style.transform).toBe("translate3d(-100%, 0, 0)");
  // A short or vertical drag does not turn the page, nor does a swipe past the first page.
  await act(async () => {
    fireEvent.pointerDown(view, { pointerId: 2, isPrimary: true, clientX: 100, clientY: 10 });
    fireEvent.pointerUp(view, { pointerId: 2, clientX: 120, clientY: 10 });
  });
  expect(days.selectedIndex).toBe(1);
  await act(async () => { days.selectedIndex = 0; });
  await act(async () => {
    fireEvent.pointerDown(view, { pointerId: 3, isPrimary: true, clientX: 100, clientY: 10 });
    fireEvent.pointerUp(view, { pointerId: 3, clientX: 220, clientY: 10 });
  });
  expect(days.selectedIndex).toBe(0);
});

it("refuses a page that is not its child", async () => {
  await launch();
  class Stray extends NSEPageController<string> {
    override viewControllerForIdentifier() { return days.viewControllerAt(0)!; }
  }
  const stray = history.parent!.addChild(Stray);
  expect(() => { stray.arrangedObjects = ["Lost"]; }).toThrow(/must be a child of its page controller/);
});
