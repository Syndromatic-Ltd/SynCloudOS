import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent } from "react";
import { flushSync } from "react-dom";
import type { NSEPageController } from "./NSEPageController";
import { pageCurlConnection } from "./pageCurlConnection";
import { rememberPagePrintSource } from "./pageSurfaceKey";
import { UntransitionedChildView } from "../Application/viewControllerRenderer";
import { PageCurlLeaf } from "./PageCurlLeaf";
import type { PageCorner, PageHandle } from "./pageTypes";
import "./pageCurlController.css";

type Direction = "forward" | "backward";

/** Repeated print is DOM, never a second live controller/outlet/effect tree. */
function PrintReplica({ source, name }: { source: () => HTMLElement | undefined; name: string }) {
  const host = useRef<HTMLDivElement>(null);
  const id = useId().replace(/:/g, "");
  useLayoutEffect(() => {
    let observer: MutationObserver | undefined;
    let frame = 0;
    let disposed = false;
    const connect = () => {
      if (disposed) return;
      const original = source();
      if (!original || !host.current) { frame = requestAnimationFrame(connect); return; }
      const copy = () => {
        if (!host.current) return;
        const clone = original.cloneNode(true) as HTMLElement;
        rememberPagePrintSource(clone, original);
        clone.inert = true;
        clone.setAttribute("aria-hidden", "true");
        const identifiers = new Map<string, string>();
        for (const element of [clone, ...clone.querySelectorAll<HTMLElement>("[id]")]) {
          if (element.id) { const next = `page-print-${id}-${element.id}`; identifiers.set(element.id, next); element.id = next; }
        }
        for (const element of [clone, ...clone.querySelectorAll("*")]) for (const attribute of Array.from(element.attributes)) {
          let value = attribute.value;
          for (const [old, next] of identifiers) {
            value = value.replaceAll(`url(#${old})`, `url(#${next})`);
            if (["for", "aria-labelledby", "aria-describedby", "aria-controls"].includes(attribute.name)) value = value.split(" ").map(token => token === old ? next : token).join(" ");
            if (attribute.name === "href" && value === `#${old}`) value = `#${next}`;
          }
          if (value !== attribute.value) element.setAttribute(attribute.name, value);
        }
        const canvases = original.querySelectorAll("canvas");
        clone.querySelectorAll("canvas").forEach((canvas, index) => {
          try { canvas.getContext("2d")?.drawImage(canvases[index]!, 0, 0); } catch { /* A lost graphics surface retains its DOM fallback. */ }
        });
        host.current.replaceChildren(clone);
      };
      copy();
      observer = new MutationObserver(copy);
      observer.observe(original, { subtree: true, childList: true, attributes: true, characterData: true });
    };
    connect();
    return () => { disposed = true; cancelAnimationFrame(frame); observer?.disconnect(); };
  }, [source, id]);
  return <div ref={host} className="nse-page-controller__print" data-page-print={name} aria-hidden="true" inert />;
}

/** @internal The existing book-curl leaves, composed from child controller views. */
export function PageCurlView({ controller }: { readonly controller: NSEPageController<unknown> }) {
  // Re-render only when discrete pagination/turn-direction state changes, never
  // on 60fps turnProgress ticks (which would reconcile the whole page tree mid-curl
  // and clobber fast-path DOM/WebGL frames). Keep data-turn-progress synced imperatively.
  const subscribe = useCallback((listener: () => void) => controller.subscribe(listener), [controller]);
  useSyncExternalStore(
    subscribe,
    () => {
      const s = controller.getSnapshot();
      return `${s.selectedIndex}:${s.count}:${controller.spineLocation}:${s.turnDirection ?? ""}:${controller.title}`;
    },
  );
  const controllerHostRef = useRef<HTMLDivElement>(null);
  useEffect(() => controller.subscribe(() => {
    const host = controllerHostRef.current;
    if (host) host.dataset.turnProgress = String(controller.getSnapshot().turnProgress);
  }), [controller]);
  const state = controller.getSnapshot();
  const bridge = pageCurlConnection(controller);
  const objects = controller.arrangedObjects;
  const spread = controller.spineLocation === "mid";
  const notepad = !spread && controller.curlStyle === "notepad";
  const index = controller.selectedIndex;
  const base = spread ? index - index % 2 : index;
  const [corners, setCorners] = useState<{ forward: PageCorner; backward: PageCorner }>({ forward: "bottom-right", backward: "bottom-left" });
  const sources = useRef(new Map<unknown, HTMLElement>());
  const surfaceCacheRef = useRef(new Map<string, unknown>());
  const swipe = useRef<{ pointerId: number; x: number; y: number; triggered: boolean } | null>(null);
  const singlePagePresetOverrides = useMemo(() => ({
    interaction: {
      snapThreshold: 0.18,
      edgeActivationSize: 120,
      touch: { snapThreshold: 0.16, edgeActivationSize: 120, dragSlopPx: 4 },
    },
  }), []);
  const notepadPresetOverrides = useMemo(() => ({
    corner: "bottom-right" as const,
    motion: {
      curlPath: "notepad" as const,
      durationMs: 760,
    },
    interaction: {
      snapThreshold: 0.18,
      edgeActivationSize: 120,
      dogEar: false,
      touch: { snapThreshold: 0.16, edgeActivationSize: 120, dragSlopPx: 4 },
    },
  }), []);
  const spreadPresetOverrides = useMemo(() => ({
    interaction: {
      snapThreshold: 0.34,
      edgeActivationSize: 140,
      touch: { snapThreshold: 0.22, edgeActivationSize: 140, dragSlopPx: 4 },
    },
  }), []);
  // A surface keeps its source callback across progress renders, so replicas
  // never restart or run React views during a drag frame.
  const readers = useRef(new Map<unknown, () => HTMLElement | undefined>());
  const sourceFor = (object: unknown) => {
    let read = readers.current.get(object);
    if (!read) { read = () => sources.current.get(object); readers.current.set(object, read); }
    return read;
  };
  const clamp = (value: number) => Math.max(0, Math.min(objects.length - 1, value));
  const frontBack = clamp(spread ? base : index);
  const frontForward = clamp(spread ? base + 1 : index);
  const owners = new Map<unknown, string>();
  // The visible fronts own the real views; hidden repeats are inert print.
  owners.set(objects[frontForward], "forward-front");
  if (spread && frontBack !== frontForward) owners.set(objects[frontBack], "backward-front");
  function face(pageIndex: number, name: string) {
    if (!objects.length) return null;
    const page = clamp(pageIndex);
    const object = objects[page];
    if (!owners.has(object)) owners.set(object, name);
    if (owners.get(object) !== name) return <PrintReplica key={`${name}:${page}`} source={sourceFor(object)} name={name} />;
    const Page = controller.viewControllerAt(page);
    return <div className="nse-page-controller__page" ref={element => {
      if (element) sources.current.set(object, element);
      else sources.current.delete(object);
    }} inert={name.endsWith("front") ? undefined : true}>
      {Page ? <UntransitionedChildView key={page} controller={Page} /> : null}
    </div>;
  }
  const attachForward = useCallback((leaf: PageHandle | null) => bridge.attach("forward", leaf), [bridge]);
  const attachBackward = useCallback((leaf: PageHandle | null) => bridge.attach("backward", leaf), [bridge]);
  useLayoutEffect(() => () => bridge.reset(), [bridge]);
  // The engine first paints the endpoint, then the controller changes the
  // print. Lay the retained leaves flat after that DOM commit, as Portfolio
  // did in viewDidLayout; resetting inside onTurnEnd races its final snapshot.
  useLayoutEffect(() => { bridge.layFlat(); }, [bridge, index, spread]);
  const captureCorner = (direction: Direction, event: PointerEvent<HTMLElement>) => {
    if (state.turnDirection) return;
    const box = event.currentTarget.getBoundingClientRect();
    const corner: PageCorner = `${event.clientY < box.top + box.height / 2 ? "top" : "bottom"}-${direction === "forward" ? "right" : "left"}`;
    flushSync(() => setCorners(current => current[direction] === corner ? current : { ...current, [direction]: corner }));
  };
  function leaf(direction: Direction) {
    const forward = direction === "forward";
    const reverseUncurl = notepad && !forward;
    const canTurn = forward ? controller.canNavigateForward : controller.canNavigateBack;
    const front = reverseUncurl ? clamp(index - 1) : forward ? frontForward : frontBack;
    const inside = reverseUncurl ? index : spread ? base + (forward ? 3 : -2) : index + (forward ? 1 : -1);
    const back = spread ? base + (forward ? 2 : -1) : inside;
    const leafEdge = reverseUncurl ? "right" : forward ? "right" : "left";
    const leafCorner: PageCorner = notepad ? "bottom-right" : corners[direction];
    return <PageCurlLeaf
      ref={forward ? attachForward : attachBackward}
      preset="bookCurl"
      presetOverrides={spread ? spreadPresetOverrides : notepad ? notepadPresetOverrides : singlePagePresetOverrides}
      curlUnderside={spread ? "back" : "print-through"}
      edge={leafEdge}
      corner={leafCorner}
      onPointerDownCapture={notepad ? undefined : event => captureCorner(direction, event)}
      direction={direction}
      reducedMotion={controller.traitCollection.reducedMotion}
      className={`nse-page-controller__leaf nse-page-controller__leaf--${direction}`}
      data-reverse-uncurl={reverseUncurl ? "true" : undefined}
      surfaceCache={surfaceCacheRef.current}
      pageKey={reverseUncurl ? `notepad-back:${front}` : `${spread ? "mid" : notepad ? "notepad" : "min"}:${front}:${back}`}
      holdOnPageSwap={!reverseUncurl}
      front={face(front, `${direction}-front`)}
      inside={reverseUncurl ? null : face(inside, `${direction}-inside`)}
      back={<>
        <div className="nse-page-controller__reverse">{face(back, `${direction}-back`)}</div>
        <div className="nse-page__curl-ghost" data-nse-part="face" data-nse-role="page-ghost" aria-hidden="true">{face(front, `${direction}-ghost`)}</div>
      </>}
      dogEar={!notepad && canTurn}
      dogEarLabel={forward ? "Next page" : "Previous page"}
      disabled={!canTurn || (state.turnDirection != null && state.turnDirection !== direction)}
      // A notepad turns by swipe or button only, always as a whole turn, never under the finger.
      interactive={notepad ? false : { edges: [leafEdge], edgeActivationSize: spread ? 140 : 120, snapThreshold: spread ? 0.34 : 0.18, preventScroll: true }}
      onProgressChange={bridge.progress}
      onTurnEnd={bridge.end}
    />;
  }
  return <div ref={controllerHostRef} className="nse-page-controller nse-page-controller--curl" aria-label={controller.title}
    data-nse-control="page-controller" data-nse-part="content" data-transition-style="pageCurl" data-spine-location={controller.spineLocation}
    data-selected-index={index} data-turn-progress={state.turnProgress} data-turn-direction={state.turnDirection ?? undefined}
    onPointerDown={event => {
      // Edge drags already belong to the leaf. A swipe over ordinary page
      // content (middle of page or opposite direction, including the last
      // page) uses the same curl cleanly without breaking center taps.
      swipe.current = null;
      if (!event.isPrimary || event.button !== 0 || event.defaultPrevented || state.turnDirection) return;
      if ((event.target as Element).closest("button, a, input, select, textarea, [contenteditable='true'], [data-nse-page-no-drag]")) return;
      swipe.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, triggered: false };
    }}
    onPointerMove={event => {
      const start = swipe.current;
      if (!start || start.triggered || start.pointerId !== event.pointerId) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (Math.abs(dx) < 24 || Math.abs(dx) <= Math.abs(dy) * 1.15) return;
      start.triggered = true;
      swipe.current = null;
      if (dx < 0) {
        if (controller.canNavigateForward) controller.navigateForward();
      } else if (controller.canNavigateBack) {
        controller.navigateBack();
      }
    }}
    onPointerUp={event => {
      const start = swipe.current;
      swipe.current = null;
      if (!start || start.triggered || start.pointerId !== event.pointerId) return;
      const dx = event.clientX - start.x;
      if (Math.abs(dx) < 24 || Math.abs(dx) <= Math.abs(event.clientY - start.y)) return;
      if (dx < 0) controller.navigateForward(); else controller.navigateBack();
    }}
    onPointerCancel={() => { swipe.current = null; }}>
    {objects.length ? leaf("forward") : null}
    {spread || controller.canNavigateBack ? leaf("backward") : null}
  </div>;
}
