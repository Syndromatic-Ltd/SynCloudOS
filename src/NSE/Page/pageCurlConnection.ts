import type { NSEPageController } from "./NSEPageController";
import type { PageEvent, PageHandle } from "./pageTypes";

/** Private renderer connection; no engine types appear on the public controller. */
export interface PageCurlConnection {
  attach(direction: "forward" | "backward", leaf: PageHandle | null): void;
  progress(progress: number, event: PageEvent): void;
  end(event: PageEvent): void;
  layFlat(): void;
  /** Called once the leaves show the pages asked for: starts a turn waiting on them. */
  shown(): void;
  /** The page a turn that way lands on: the next one, or the distant one a direct turn is for. */
  target(direction: "forward" | "backward"): number;
  /** Whether a leaf is turning by itself, rather than peeking or under a finger. */
  turning(): boolean;
  /** Makes the page at `index`, so it can be printed ahead of time. */
  prepare(index: number): void;
  reset(): void;
}
const connections = new WeakMap<NSEPageController<unknown>, PageCurlConnection>();
export function connectPageCurl(controller: NSEPageController<unknown>, connection: PageCurlConnection): void { connections.set(controller, connection); }
export function pageCurlConnection(controller: NSEPageController<unknown>): PageCurlConnection { return connections.get(controller)!; }
