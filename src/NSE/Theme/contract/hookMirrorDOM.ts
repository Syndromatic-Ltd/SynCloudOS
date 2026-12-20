/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. AGPL-3.0-or-later. */
import { derivedMirrorTokens, isMirrorToken, mirroredHookName, mirroredHookNames, mirrorTokens } from "./hookMirror.mjs";

const attributeFilter = [...mirroredHookNames].map(name => `data-nse-${name}`);
const selector = attributeFilter.map(attribute => `[${attribute}]`).join(",");

function hasAnyHookAttribute(element: Element): boolean {
  const attrs = element.attributes;
  for (let i = 0; i < attrs.length; i += 1) {
    if (mirroredHookName(attrs[i]!.name)) return true;
  }
  return false;
}

/** Makes an element's mirror tokens agree with its hook attributes; writes nothing when they already do. */
function reconcile(element: Element): void {
  const attrs = element.attributes;
  let hasHook = false;
  for (let i = 0; i < attrs.length; i += 1) {
    if (mirroredHookName(attrs[i]!.name)) { hasHook = true; break; }
  }
  const classAttr = element.getAttribute("class");
  const hasMirrorClass = classAttr !== null && classAttr.includes("nse:");
  // Fast zero-allocation exit for plain non-NSE elements (the 90% case on class mutations).
  if (!hasHook && !hasMirrorClass) return;

  const wanted = new Set<string>();
  if (hasHook) {
    for (let i = 0; i < attrs.length; i += 1) {
      const attr = attrs[i]!;
      const name = mirroredHookName(attr.name);
      if (name) for (const token of mirrorTokens(name, attr.value)) wanted.add(token);
    }
    const derived = derivedMirrorTokens((name) => element.getAttribute(`data-nse-${name}`));
    for (let i = 0; i < derived.length; i += 1) wanted.add(derived[i]!);
  }
  const list = element.classList;
  // Collect first: removing while iterating a live list skips tokens.
  let stale: string[] | null = null;
  if (hasMirrorClass) {
    for (let i = 0; i < list.length; i += 1) {
      const token = list[i]!;
      if (isMirrorToken(token) && !wanted.has(token)) {
        if (!stale) stale = [];
        stale.push(token);
      }
    }
    if (stale) list.remove(...stale);
  }
  for (const token of wanted) if (!list.contains(token)) list.add(token);
}

/**
 * @internal Writes a contract hook and its mirror tokens together, for code that sets hooks without React.
 * A null value removes the hook.
 */
export function setNSEHook(element: Element, name: string, value: string | null): void {
  const attribute = `data-nse-${name}`;
  if (value === null) element.removeAttribute(attribute);
  else if (element.getAttribute(attribute) !== value) element.setAttribute(attribute, value);
  if (mirroredHookNames.has(name)) reconcile(element);
}

const installed = new WeakMap<Document, { count: number; disconnect(): void }>();

function walkAddedSubtree(root: Element, seen: Set<Element>): void {
  const stack: Element[] = [root];
  while (stack.length > 0) {
    const el = stack.pop()!;
    if (!seen.has(el)) {
      seen.add(el);
      if (hasAnyHookAttribute(el)) reconcile(el);
    }
    for (let child = el.firstElementChild; child; child = child.nextElementSibling) {
      stack.push(child);
    }
  }
}

/**
 * @internal Keeps mirror tokens in step for hooks the JSX runtime did not write: imperative DOM writes
 * and applications built without the SynWare plugin. Elements already in step cost one attribute scan.
 */
export function installNSEHookMirror(document: Document): () => void {
  let entry = installed.get(document);
  if (!entry) {
    const view = document.defaultView;
    if (!view || typeof view.MutationObserver !== "function") return () => undefined;
    const observer = new view.MutationObserver((records) => {
      const seen = new Set<Element>();
      for (let r = 0; r < records.length; r += 1) {
        const record = records[r]!;
        if (record.type === "attributes") {
          const el = record.target as Element;
          if (!seen.has(el)) { seen.add(el); reconcile(el); }
          continue;
        }
        const added = record.addedNodes;
        for (let i = 0; i < added.length; i += 1) {
          const node = added[i]!;
          if (node.nodeType === 1) walkAddedSubtree(node as Element, seen);
        }
      }
    });
    // `class` too: a renderer that rewrites className would otherwise drop tokens it did not write.
    observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: [...attributeFilter, "class"] });
    for (const element of document.querySelectorAll(selector)) reconcile(element);
    entry = { count: 0, disconnect: () => observer.disconnect() };
    installed.set(document, entry);
  }
  entry.count++;
  const current = entry;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--current.count === 0) { current.disconnect(); installed.delete(document); }
  };
}
