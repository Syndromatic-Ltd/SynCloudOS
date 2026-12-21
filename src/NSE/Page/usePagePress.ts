/*
 * SynCloudOS
 * Copyright © 2026 Syndromatic Ltd. All rights reserved.
 *
 * Designed by Kavish Krishnakumar in Manchester.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but with ABSOLUTELY NO WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <http://www.gnu.org/licenses/>.
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { presentationSettled } from "./presentationSettled";
import { drawnAs, pageBackFrontSurfaceKey, pageSurfaceKey } from "./pageSurfaceKey";
import { drawPage, keepSurfacesNear, pressScale, rememberSurface, type DrawnPage } from "./usePageCurlSurface";

/** How long a page rests before the pages further on are printed. */
const PRESS_REST_MS = 140;

const pause = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });
const idle = () => new Promise<void>((done) => {
  if (typeof requestIdleCallback === "function") requestIdleCallback(() => { done(); }, { timeout: 300 });
  else setTimeout(done, 16);
});

export interface PagePressOptions {
  readonly enabled: boolean;
  readonly host: RefObject<HTMLElement | null>;
  /** Makes the page at an index, before it is laid out. */
  readonly prepare: (index: number) => void;
  readonly press: RefObject<HTMLElement | null>;
  readonly cache: Map<string, DrawnPage>;
  readonly objects: readonly unknown[];
  /** The pages worth having ready, nearest first. */
  readonly pages: readonly number[];
}

/**
 * Prints the pages beyond the open ones while the book rests, so a reader who flips fast
 * finds each already drawn. One page at a time is laid out unseen, drawn and taken away;
 * returns the page to lay out now, or null. A turn stops the press: the main thread is its.
 */
export function usePagePress({ enabled, host, prepare, press, cache, objects, pages }: PagePressOptions): number | null {
  const [page, setPage] = useState<number | null>(null);
  const printed = useRef(new Map<unknown, string>());
  const order = pages.join(",");
  useEffect(() => {
    if (!enabled || !order || typeof WebGL2RenderingContext === "undefined") return;
    const abort = new AbortController();
    const { signal } = abort;
    /** The open pages and those printed ahead stay; anything else makes way for them. */
    const keepNear = (root: HTMLElement) => {
      const near = new Set<string>(order.split(",").flatMap((index) => printed.current.get(objects[Number(index)]) ?? []));
      for (const face of root.querySelectorAll<HTMLElement>(".nse-page__inside, .nse-page__face--front")) near.add(pageSurfaceKey(face));
      for (const back of root.querySelectorAll<HTMLElement>(".nse-page__curl-flap")) {
        const facing = pageBackFrontSurfaceKey(back);
        if (facing) near.add(facing);
      }
      keepSurfacesNear(cache, near);
    };
    const run = async () => {
      await pause(PRESS_REST_MS);
      signal.throwIfAborted();
      if (host.current) keepNear(host.current);
      for (const index of order.split(",").map(Number)) {
        const known = printed.current.get(objects[index]);
        if (known !== undefined && cache.has(known)) continue;
        await idle();
        signal.throwIfAborted();
        const root = host.current;
        const front = root?.querySelector<HTMLElement>(".nse-page__face--front");
        if (!root || !front) return;
        await presentationSettled(root.ownerDocument, signal);
        prepare(index);
        // Laid out at once: a late commit would leave the last page here under this one's name.
        flushSync(() => { setPage(index); });
        const sheet = press.current;
        if (!sheet?.firstElementChild) continue;
        await Promise.all(Array.from(sheet.querySelectorAll("img"), (image) => image.decode().catch(() => undefined)));
        signal.throwIfAborted();
        const key = pageSurfaceKey(sheet);
        printed.current.set(objects[index], key);
        if (cache.has(key)) continue;
        const drawn = await drawnAs(key, () => pageSurfaceKey(sheet), () =>
          drawPage(sheet, getComputedStyle(front).backgroundColor, { signal, idle: true, scale: pressScale() }));
        signal.throwIfAborted();
        if (!drawn) continue;
        keepNear(root);
        if (!rememberSurface(cache, key, drawn, true)) return;
      }
    };
    void run().catch(() => undefined).finally(() => { if (!signal.aborted) setPage(null); });
    return () => { abort.abort(); setPage(null); };
  }, [cache, enabled, host, objects, order, prepare, press]);
  return enabled ? page : null;
}
