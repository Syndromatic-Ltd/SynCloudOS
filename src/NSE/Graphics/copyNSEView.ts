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

/**
 * A still copy of a live view: its DOM, cloned as it is now, with its canvases' pixels drawn
 * across. Unlike {@link snapshotNSEView} nothing is rasterised, so it is made in a few
 * milliseconds and looks exactly like the view. Show it with {@link mountNSEViewCopy}.
 */
export interface NSEViewCopy {
  readonly kind: "nse-view-copy";
  /** The copy's outermost box, laid out at `width` by `height`. Clone it to show it. */
  readonly element: HTMLElement;
  readonly width: number;
  readonly height: number;
}

/** Options for {@link copyNSEView}. */
export interface NSEViewCopyOptions {
  /** Selectors for parts of the view the copy leaves out. */
  readonly exclude?: readonly string[];
}

const FLAT_BOX: Readonly<Record<string, string>> = Object.freeze({
  position: "relative", inset: "auto", margin: "0", padding: "0", border: "0",
  transform: "none", translate: "none", rotate: "none", scale: "none", zoom: "1",
  animation: "none", transition: "none", opacity: "1", visibility: "visible", filter: "none",
  "clip-path": "none", mask: "none", "-webkit-mask": "none", overflow: "hidden", display: "block",
  "box-sizing": "border-box",
});

const SCROLL_ATTRIBUTE = "data-nse-copy-scroll";

/** A clone starts scrolled to the top: note where each scrolled part of the view was. */
function noteScrollOffsets(source: HTMLElement, copy: HTMLElement): void {
  const sources = [source, ...Array.from(source.querySelectorAll<HTMLElement>("*"))];
  const copies = [copy, ...Array.from(copy.querySelectorAll<HTMLElement>("*"))];
  for (let index = 0; index < sources.length; index += 1) {
    const from = sources[index]!, to = copies[index];
    if (to && (from.scrollTop || from.scrollLeft)) to.setAttribute(SCROLL_ATTRIBUTE, `${from.scrollTop} ${from.scrollLeft}`);
  }
}

function restoreScrollOffsets(root: HTMLElement): void {
  for (const element of root.querySelectorAll<HTMLElement>(`[${SCROLL_ATTRIBUTE}]`)) {
    const [top, left] = (element.getAttribute(SCROLL_ATTRIBUTE) ?? "0 0").split(" ").map(Number);
    element.scrollTop = top || 0;
    element.scrollLeft = left || 0;
  }
}

function flatten(element: HTMLElement, width: number, height: number): void {
  for (const [property, value] of Object.entries(FLAT_BOX)) element.style.setProperty(property, value, "important");
  element.style.setProperty("width", `${width}px`, "important");
  element.style.setProperty("height", `${height}px`, "important");
}

function copyCanvasPixels(sources: ArrayLike<HTMLCanvasElement>, copies: ArrayLike<HTMLCanvasElement>): void {
  for (let index = 0; index < copies.length; index += 1) {
    const source = sources[index];
    const copy = copies[index];
    if (!source || !copy || source.width < 1 || source.height < 1) continue;
    copy.width = source.width;
    copy.height = source.height;
    // A canvas whose drawing moved to a worker still shows its last committed frame here.
    try { copy.getContext("2d")?.drawImage(source, 0, 0); } catch { /* An unreadable canvas stays clear. */ }
  }
}

/**
 * Copies `element` as it looks now. The copy is wrapped in bare copies of the element's
 * ancestors, so styles that depend on where the view sits (its window, its host, their
 * custom properties) still apply wherever the copy is shown.
 */
export function copyNSEView(element: HTMLElement, options: NSEViewCopyOptions = {}): NSEViewCopy {
  if (!element.isConnected) throw new TypeError("copyNSEView needs an element that is in the document.");
  const width = Math.max(1, element.offsetWidth || element.getBoundingClientRect().width);
  const height = Math.max(1, element.offsetHeight || element.getBoundingClientRect().height);
  const copy = element.cloneNode(true) as HTMLElement;
  noteScrollOffsets(element, copy);
  copyCanvasPixels(element.querySelectorAll("canvas"), copy.querySelectorAll("canvas"));
  for (const selector of options.exclude ?? []) for (const part of copy.querySelectorAll(selector)) part.remove();
  copy.removeAttribute("id");
  for (const part of copy.querySelectorAll("[id]")) part.removeAttribute("id");
  flatten(copy, width, height);
  let root: HTMLElement = copy;
  const body = element.ownerDocument.body;
  for (let ancestor = element.parentElement; ancestor && ancestor !== body && ancestor !== element.ownerDocument.documentElement; ancestor = ancestor.parentElement) {
    const shell = ancestor.cloneNode(false) as HTMLElement;
    shell.removeAttribute("id");
    shell.removeAttribute("inert");
    shell.removeAttribute("aria-hidden");
    flatten(shell, width, height);
    shell.appendChild(root);
    root = shell;
  }
  root.setAttribute("aria-hidden", "true");
  root.setAttribute("inert", "");
  root.style.setProperty("pointer-events", "none", "important");
  return Object.freeze({ kind: "nse-view-copy", element: root, width, height });
}

/** Whether `value` is a copy made by {@link copyNSEView}. */
export function isNSEViewCopy(value: unknown): value is NSEViewCopy {
  return typeof value === "object" && value !== null && (value as { kind?: unknown }).kind === "nse-view-copy";
}

/**
 * Shows a fresh clone of `copy` covering `host`, evenly scaled and centred, and returns the
 * function that takes it away again. One copy can be shown in several places at once.
 */
export function mountNSEViewCopy(host: HTMLElement, copy: NSEViewCopy): () => void {
  const shown = copy.element.cloneNode(true) as HTMLElement;
  copyCanvasPixels(copy.element.querySelectorAll("canvas"), shown.querySelectorAll("canvas"));
  const frame = host.ownerDocument.createElement("div");
  frame.setAttribute("aria-hidden", "true");
  Object.assign(frame.style, {
    position: "absolute", left: "0", top: "0", width: `${copy.width}px`, height: `${copy.height}px`,
    transformOrigin: "0 0", pointerEvents: "none", overflow: "hidden",
  });
  frame.appendChild(shown);
  // Covers the host, never stretched and never leaving strips: scaled evenly until both edges
  // reach the host's, centred, with what overflows (a home screen's filler) cropped.
  const fit = () => {
    const width = host.clientWidth, height = host.clientHeight;
    if (width <= 0 || height <= 0) return;
    const scale = Math.max(width / copy.width, height / copy.height);
    frame.style.transform = `translate(${(width - copy.width * scale) / 2}px, ${(height - copy.height * scale) / 2}px) scale(${scale})`;
  };
  fit();
  host.appendChild(frame);
  restoreScrollOffsets(frame);
  const Observer = host.ownerDocument.defaultView?.ResizeObserver;
  const observer = Observer ? new Observer(fit) : null;
  observer?.observe(host);
  return () => { observer?.disconnect(); frame.remove(); };
}
