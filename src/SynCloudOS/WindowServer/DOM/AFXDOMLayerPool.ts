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

const DEFAULT_MAX_POOLED_PER_TAG = 256;

export interface AFXDOMLayerPoolStats {
  readonly created: number;
  readonly reused: number;
  readonly pooled: number;
}

/**
 * Element & Text node pool for AFXDOMRenderer.
 * Recycles detached layer elements (scrubbing inline styles, classes, and attributes)
 * and mutates leaf text directly via `Text.nodeValue` without tearing down child nodes.
 */
export class AFXDOMLayerPool {
  readonly #doc: Document;
  readonly #maxPerTag: number;
  readonly #pools = new Map<string, HTMLElement[]>();
  readonly #textNodes = new WeakMap<HTMLElement, Text>();
  #created = 0;
  #reused = 0;

  constructor(doc: Document, maxPerTag = DEFAULT_MAX_POOLED_PER_TAG) {
    this.#doc = doc;
    this.#maxPerTag = Math.max(0, maxPerTag);
  }

  acquire(tag = "div", layoutMode: "flow" | "positioned" = "positioned"): HTMLElement {
    const key = tag.toLowerCase();
    const bucket = this.#pools.get(key);
    let el = bucket?.pop();
    if (el) {
      this.#reused += 1;
    } else {
      el = this.#doc.createElement(key);
      this.#created += 1;
    }
    el.style.contain = "layout style paint";
    if (layoutMode === "positioned") {
      el.style.position = "absolute";
      el.style.left = "0px";
      el.style.top = "0px";
      el.style.boxSizing = "border-box";
    }
    return el;
  }

  release(element: HTMLElement): void {
    element.remove();
    const key = element.tagName.toLowerCase();
    let bucket = this.#pools.get(key);
    if (!bucket) {
      bucket = [];
      this.#pools.set(key, bucket);
    }
    if (bucket.length >= this.#maxPerTag) return;
    // Scrub attributes, inline styles, and child nodes before returning to pool.
    element.removeAttribute("style");
    element.removeAttribute("class");
    const attrs = element.attributes;
    for (let i = attrs.length - 1; i >= 0; i -= 1) {
      element.removeAttribute(attrs[i]!.name);
    }
    const existingText = this.#textNodes.get(element);
    if (existingText) {
      existingText.nodeValue = "";
      if (element.childNodes.length !== 1 || element.firstChild !== existingText) {
        element.replaceChildren(existingText);
      }
    } else if (element.firstChild) {
      element.replaceChildren();
    }
    bucket.push(element);
  }

  /** Direct `Text.nodeValue` mutation: zero VDOM diffing, zero childList teardown. */
  setText(element: HTMLElement, text: string): void {
    let textNode = this.#textNodes.get(element);
    if (!textNode) {
      textNode = this.#doc.createTextNode(text);
      this.#textNodes.set(element, textNode);
      element.appendChild(textNode);
      return;
    }
    if (textNode.nodeValue !== text) {
      textNode.nodeValue = text;
    }
    if (textNode.parentNode !== element) {
      element.appendChild(textNode);
    }
  }

  clear(): void {
    this.#pools.clear();
  }

  stats(): AFXDOMLayerPoolStats {
    let pooled = 0;
    for (const bucket of this.#pools.values()) pooled += bucket.length;
    return Object.freeze({ created: this.#created, reused: this.#reused, pooled });
  }
}
