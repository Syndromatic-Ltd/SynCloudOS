/** Controller hosts are not print. Prefetch reuses a neighbour's semantic
 * content when it becomes the front. Reverse/ghost transforms remain part
 * of a back-face key, so a mirrored back can never stand in for a front. */
const printSources = new WeakMap<Element, HTMLElement>();

/** @internal A clone's remapped IDs are accessibility identity, not new print. */
export function rememberPagePrintSource(replica: Element, source: HTMLElement): void { printSources.set(replica, source); }

function appearanceSignature(element: Element): string {
  const mode = element.closest("[data-mode]")?.getAttribute("data-mode") ?? "";
  const scheme = element.closest("[data-nse-colour-scheme-resolved]")?.getAttribute("data-nse-colour-scheme-resolved") ?? "";
  const view = element.ownerDocument.defaultView;
  const computed = view ? view.getComputedStyle(element) : null;
  const child = element.firstElementChild;
  const childComputed = child && view ? view.getComputedStyle(child) : null;
  return `${mode}|${scheme}|${computed?.backgroundColor ?? ""}|${childComputed?.backgroundColor ?? ""}|${computed?.color ?? ""}`;
}

export function pageSurfaceKey(container: HTMLElement): string {
  if (container.classList.contains("nse-page__inside") || container.classList.contains("nse-page__face--front")
    || container.classList.contains("nse-page-controller__press")) {
    const page = container.querySelector(".nse-page-controller__page");
    const source = page ? printSources.get(page) ?? page : null;
    const view = source?.querySelector("[data-nse-view-controller]");
    if (view) return `controller-print:${appearanceSignature(view)}:${view.innerHTML}`;
  }
  return `${appearanceSignature(container)}:${container.innerHTML}`;
}

/** Semantic front-face key of the reversed page inside a two-page spread's back face,
 *  so un-mirroring the rendered back canvas warms the facing leaf's next front for free. */
export function pageBackFrontSurfaceKey(back: HTMLElement): string | null {
  const reverse = back.querySelector(".nse-page-controller__reverse");
  if (!reverse) return null;
  const page = reverse.querySelector(".nse-page-controller__page");
  const source = page ? printSources.get(page) ?? page : null;
  const view = source?.querySelector("[data-nse-view-controller]");
  return view ? `controller-print:${appearanceSignature(view)}:${view.innerHTML}` : null;
}

/**
 * Draws a page known by `key`. Drawing takes several frames, and the page may come to show
 * something else meanwhile: then the drawing is of neither page, and null is returned.
 */
export async function drawnAs<Drawing>(key: string, currentKey: () => string, draw: () => Promise<Drawing>): Promise<Drawing | null> {
  if (currentKey() !== key) return null;
  const drawing = await draw();
  return currentKey() === key ? drawing : null;
}
