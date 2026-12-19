/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// The Developer MCP's in-page agent. It only reads the page, apart from the outline overlay it adds and removes.
(function installAgent() {
  if (window.__SCOS_MCP__) return;
  const agent = { version: 1 };
  const collected = [];
  const longTasks = [];

  window.addEventListener("error", event => collected.push(`pageerror: ${event.message}`));
  window.addEventListener("unhandledrejection", event => collected.push(`unhandledrejection: ${event.reason?.message ?? String(event.reason)}`));
  const consoleError = console.error;
  console.error = function (...args) {
    collected.push(`console.error: ${args.map(value => value instanceof Error ? value.message : typeof value === "string" ? value : safeJSON(value)).join(" ")}`.slice(0, 500));
    return consoleError.apply(this, args);
  };
  try {
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) longTasks.push({ start: entry.startTime, duration: entry.duration });
      if (longTasks.length > 200) longTasks.splice(0, longTasks.length - 200);
    }).observe({ type: "longtask", buffered: true });
  } catch { /* WebKit has no long-task timing. */ }

  function safeJSON(value) { try { return JSON.stringify(value); } catch { return String(value); } }
  const round = value => Math.round(value * 2) / 2;
  const rectOf = element => {
    const box = element.getBoundingClientRect();
    return { x: round(box.left), y: round(box.top), width: round(box.width), height: round(box.height) };
  };
  function isVisible(element) {
    const box = element.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return false;
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    }
    return true;
  }
  function accessibleName(element) {
    const label = element.getAttribute("aria-label");
    if (label) return label.trim();
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      const text = labelledBy.split(/\s+/u).map(id => document.getElementById(id)?.textContent ?? "").join(" ").trim();
      if (text) return text;
    }
    const title = element.getAttribute("title") ?? element.getAttribute("alt");
    if (title) return title.trim();
    const text = (element.textContent ?? "").replace(/\s+/gu, " ").trim();
    return text.length && text.length <= 80 ? text : null;
  }
  const IMPLICIT_ROLES = { BUTTON: "button", A: "link", INPUT: "textbox", SELECT: "combobox", TEXTAREA: "textbox", METER: "meter", PROGRESS: "progressbar", NAV: "navigation", H1: "heading", H2: "heading", H3: "heading", IMG: "img", DIALOG: "dialog", UL: "list", OL: "list", LI: "listitem" };
  const roleOf = element => element.getAttribute("role") ?? IMPLICIT_ROLES[element.tagName] ?? null;
  function statesOf(element) {
    const states = {};
    for (const attribute of element.attributes) {
      const name = attribute.name;
      if (name === "data-nse-control" || name === "data-nse-part") continue;
      if (name.startsWith("data-nse-") || name === "data-state" || /^aria-(selected|checked|disabled|expanded|pressed|current|hidden)$/u.test(name)) states[name] = attribute.value;
    }
    if (element.disabled) states.disabled = "true";
    return states;
  }

  const metricsCache = new Map();
  const canvas = document.createElement("canvas").getContext("2d");
  // Canvas reports the same ascent the platform uses for layout, which differs by OS for fonts with mismatched metrics.
  function fontMetrics(style) {
    const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    if (!metricsCache.has(font)) {
      canvas.font = font;
      const measured = canvas.measureText("Hg");
      metricsCache.set(font, { ascent: measured.fontBoundingBoxAscent, descent: measured.fontBoundingBoxDescent });
    }
    return metricsCache.get(font);
  }
  const ownText = element => [...element.childNodes].filter(node => node.nodeType === 3 && node.data.trim());
  /** Each line's baseline: the top of its inline box plus the font's ascent. Reads layout only. */
  function lineBaselines(element) {
    const style = getComputedStyle(element);
    const { ascent } = fontMetrics(style);
    const tops = [];
    const range = document.createRange();
    for (const node of ownText(element)) {
      range.selectNodeContents(node);
      for (const box of range.getClientRects()) {
        if (box.width <= 0) continue;
        if (!tops.some(top => Math.abs(top - box.top) < 1)) tops.push(box.top);
      }
    }
    return tops.sort((a, b) => a - b).map(top => round(top + ascent));
  }
  function textInfo(element) {
    const nodes = ownText(element);
    if (!nodes.length) return null;
    const style = getComputedStyle(element);
    const family = style.fontFamily;
    const first = family.split(",")[0].trim().replace(/^["']|["']$/gu, "");
    let loaded = null;
    try { loaded = document.fonts.check(`${style.fontSize} "${first}"`); } catch { /* Generic families have no face to check. */ }
    return {
      content: nodes.map(node => node.data).join("").replace(/\s+/gu, " ").trim().slice(0, 80),
      font: family, firstFamilyLoaded: loaded, size: parseFloat(style.fontSize), lineHeight: style.lineHeight, baselines: lineBaselines(element),
    };
  }

  const isHooked = element => element.hasAttribute("data-nse-control") || element.hasAttribute("data-nse-part");
  function describe(element) {
    const node = {
      control: element.getAttribute("data-nse-control") ?? undefined,
      part: element.getAttribute("data-nse-part") ?? undefined,
      tag: element.tagName.toLowerCase(),
      role: roleOf(element) ?? undefined,
      name: accessibleName(element) ?? undefined,
      states: statesOf(element),
      rect: rectOf(element),
      visible: isVisible(element),
    };
    const text = textInfo(element);
    if (text) node.text = text;
    return node;
  }
  function collect(element, depth, maxDepth) {
    const out = [];
    for (const child of element.children) {
      if (isHooked(child) || (roleOf(child) && child.getAttribute("role"))) {
        const node = describe(child);
        if (depth < maxDepth) node.children = collect(child, depth + 1, maxDepth);
        out.push(node);
      } else {
        out.push(...collect(child, depth, maxDepth));
      }
    }
    return out;
  }

  /** Finds elements by NSE hooks, accessible name, text or selector; visible matches come first. */
  function findAll(target = {}) {
    const esc = value => (typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(String(value)) : String(value).replace(/["\\]/gu, "\\$&"));
    let candidates;
    if (target.selector) candidates = [...document.querySelectorAll(target.selector)];
    else {
      const c = target.control ? esc(target.control) : "";
      const p = target.part ? esc(target.part) : "";
      const selector = target.control && target.part ? `[data-nse-control="${c}"] [data-nse-part="${p}"], [data-nse-control="${c}"][data-nse-part="${p}"]`
        : target.control ? `[data-nse-control="${c}"]` : target.part ? `[data-nse-part="${p}"]` : "*";
      candidates = [...document.querySelectorAll(selector)];
    }
    const label = target.label ?? target.text;
    if (label !== undefined) {
      const wanted = String(label).trim().toLowerCase();
      // A control also answers to its visible title, as a Webspring icon named "Open Journal" shows "Journal".
      const titleOf = element => element.hasAttribute("data-nse-control") ? element.querySelector(':scope [data-nse-part="title"]')?.textContent : null;
      const matches = element => [accessibleName(element), titleOf(element)].some(name => (name ?? "").trim().toLowerCase() === wanted);
      candidates = candidates.filter(matches);
      // For a bare text target, keep the innermost element carrying that text.
      if (!target.control && !target.part && !target.selector) candidates = candidates.filter(element => ![...element.children].some(matches));
    }
    const visible = candidates.filter(isVisible);
    return visible.length ? visible : candidates;
  }
  agent.locate = target => {
    const found = findAll(target);
    if (!found.length) return null;
    return { count: found.length, rect: rectOf(found[0]), visible: isVisible(found[0]), element: describe(found[0]) };
  };
  const scrolls = element => /(auto|scroll)/u.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight;
  agent.scrollToEdge = ({ target, edge }) => {
    let element = findAll(target)[0];
    while (element && element !== document.body && !scrolls(element)) element = element.parentElement;
    const scroller = element && element !== document.body ? element : document.scrollingElement;
    scroller.scrollTop = edge === "bottom" ? scroller.scrollHeight : 0;
    return scroller.scrollTop;
  };
  agent.inspect = ({ target, depth = 6 } = {}) => {
    const root = target ? findAll(target)[0] : document.body;
    if (!root) return { nodes: [], missing: true };
    const nodes = target && isHooked(root) ? [Object.assign(describe(root), { children: collect(root, 1, depth) })] : collect(root, 0, depth);
    return { nodes, viewport: { width: innerWidth, height: innerHeight, scrollX, scrollY } };
  };

  let overlay = null;
  agent.outline = on => {
    overlay?.remove();
    overlay = null;
    if (!on) return 0;
    overlay = document.createElement("div");
    overlay.setAttribute("data-scos-mcp-overlay", "");
    overlay.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
    let count = 0;
    for (const element of document.querySelectorAll("[data-nse-control],[data-nse-part]")) {
      if (!isVisible(element)) continue;
      const box = element.getBoundingClientRect();
      const control = element.hasAttribute("data-nse-control");
      const frame = document.createElement("div");
      frame.style.cssText = `position:fixed;left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;box-sizing:border-box;border:1px solid ${control ? "rgba(0,122,255,.9)" : "rgba(255,149,0,.9)"};`;
      const tag = document.createElement("span");
      tag.textContent = element.getAttribute(control ? "data-nse-control" : "data-nse-part");
      tag.style.cssText = `position:absolute;left:0;top:0;font:9px/11px monospace;padding:0 2px;color:#fff;background:${control ? "rgba(0,122,255,.9)" : "rgba(255,149,0,.9)"};`;
      frame.append(tag);
      overlay.append(frame);
      count += 1;
    }
    document.documentElement.append(overlay);
    return count;
  };

  function describeAnimation(animation) {
    const target = animation.effect?.target;
    const hooks = target ? [target.getAttribute?.("data-nse-control"), target.getAttribute?.("data-nse-part")].filter(Boolean).join(".") : "";
    const name = animation.animationName ?? animation.transitionProperty ?? animation.id ?? "";
    const where = hooks || (target ? target.tagName.toLowerCase() + (typeof target.className === "string" && target.className ? "." + target.className.trim().split(/\s+/u)[0] : "") : "document");
    return `${where}${name ? " " + name : ""}`;
  }
  agent.describeAnimation = describeAnimation;
  agent.runningAnimations = ({ finiteOnly = true } = {}) => (document.getAnimations?.() ?? [])
    .filter(animation => animation.playState === "running" && (!finiteOnly || Number.isFinite(Number(animation.effect?.getComputedTiming().endTime))))
    .map(describeAnimation);
  agent.pending = () => {
    const probe = window.__SYNCLOUDOS_PROBE__;
    const now = performance.now();
    return {
      animations: agent.runningAnimations(),
      fonts: document.fonts?.status ?? "loaded",
      launch: typeof probe?.launchState === "function" ? probe.launchState() : null,
      recentLongTasks: longTasks.filter(task => now - task.start < 5000).map(task => ({ startedMsAgo: Math.round(now - task.start), duration: Math.round(task.duration) })),
    };
  };
  agent.settled = () => {
    const probe = window.__SYNCLOUDOS_PROBE__;
    if (typeof probe?.settled === "function") return probe.settled();
    const animations = agent.runningAnimations();
    const fonts = document.fonts?.status ?? "loaded";
    return { settled: animations.length === 0 && fonts === "loaded", pending: { animations, fonts, launches: 0 } };
  };
  agent.errors = () => {
    const found = [...collected];
    const overlayElement = document.querySelector("vite-error-overlay");
    if (overlayElement) found.push(`vite-error-overlay: ${(overlayElement.shadowRoot?.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 800)}`);
    const alert = document.querySelector(".syncloudos-system-alert");
    if (alert) found.push(`system-alert: ${(alert.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 500)}`);
    return found;
  };
  agent.clearErrors = () => { collected.length = 0; };
  // ---- Invariant rules. They compare geometry with geometry in this page, never with a look.
  const hooked = element => element.closest("[data-nse-control],[data-nse-part]");
  const hostOf = element => element.parentElement?.closest("[data-nse-control],[data-nse-part]") ?? null;
  const BAR_SELECTOR = '[data-nse-control="toolbar"],[data-nse-control="menu-bar"],[data-nse-part="toolbar-row"],[data-nse-part="floating-titlebar"],[data-nse-part="titlebar-accessories"],[data-nse-control="tab-view"] > [data-nse-part="header"],[data-nse-control="tab-view"][data-nse-part="header"],[data-nse-control="window"][data-nse-part="header"],[role="navigation"],[role="banner"]';
  const barOf = element => element.closest(BAR_SELECTOR);
  function where(element) {
    const owner = hooked(element) ?? element;
    const control = owner.closest("[data-nse-control]");
    return { control: control?.getAttribute("data-nse-control") ?? undefined, part: owner.getAttribute("data-nse-part") ?? undefined, name: accessibleName(owner) ?? undefined, tag: element.tagName.toLowerCase() };
  }
  const label = element => { const w = where(element); return [w.control, w.part].filter(Boolean).join(".") || w.tag; };
  // Bars may be aria-hidden surfaces that still paint over content, so they skip the aria test.
  function displayed(element, ignoreAria = false) {
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || node.hidden || (!ignoreAria && node.getAttribute("aria-hidden") === "true")) return false;
    }
    return true;
  }
  function inkLines(element) {
    const style = getComputedStyle(element);
    canvas.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const { ascent } = fontMetrics(style);
    const lines = [];
    const range = document.createRange();
    for (const node of ownText(element)) {
      const ink = canvas.measureText(node.data.trim());
      // Lines span their words only: a space kept at a wrap point hangs past the edge by design.
      const byLine = new Map();
      for (const word of node.data.matchAll(/\S+/gu)) {
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        for (const box of range.getClientRects()) {
          if (box.width <= 0) continue;
          const key = Math.round(box.top);
          const line = byLine.get(key);
          if (line) { line.left = Math.min(line.left, box.left); line.right = Math.max(line.right, box.right); }
          else byLine.set(key, { left: box.left, right: box.right, top: box.top });
        }
      }
      for (const line of byLine.values()) {
        const baseline = line.top + ascent;
        lines.push({ left: line.left, right: line.right, top: baseline - ink.actualBoundingBoxAscent, bottom: baseline + ink.actualBoundingBoxDescent });
      }
    }
    return lines;
  }
  const clips = (style, axis) => { const value = axis === "x" ? style.overflowX : style.overflowY; return value === "hidden" || value === "clip"; };
  const scrollsAxis = (style, axis) => { const value = axis === "x" ? style.overflowX : style.overflowY; return value === "auto" || value === "scroll"; };
  function innerBox(element) {
    const box = element.getBoundingClientRect(), style = getComputedStyle(element);
    return { left: box.left + parseFloat(style.borderLeftWidth), right: box.right - parseFloat(style.borderRightWidth), top: box.top + parseFloat(style.borderTopWidth), bottom: box.bottom - parseFloat(style.borderBottomWidth) };
  }
  function overrun(lines, box, axis) {
    let worst = 0;
    for (const line of lines) {
      worst = axis === "x" ? Math.max(worst, box.left - line.left, line.right - box.right) : Math.max(worst, box.top - line.top, line.bottom - box.bottom);
    }
    return worst;
  }
  const textElements = () => [...document.querySelectorAll("body *")].filter(element => ownText(element).length && displayed(element) && element.getBoundingClientRect().width > 2);

  function textRules(add, rules) {
    for (const element of textElements()) {
      if (element.closest("[data-scos-mcp-overlay]")) continue;
      const style = getComputedStyle(element);
      if (rules.has("text.min-font") && parseFloat(style.fontSize) < 8 && element.getBoundingClientRect().height > 2)
        add("text.min-font", "warning", element, `Text "${textInfo(element).content}" is ${parseFloat(style.fontSize)}px; in-app browsers raise anything under 8px, which reflows it.`);
      if (!rules.has("text.overflow") && !rules.has("text.clipped") && !rules.has("text.oversized")) continue;
      // The box text must fit is its nearest hooked block; an inline part only wraps its own text.
      let owner = hooked(element);
      while (owner && getComputedStyle(owner).display === "inline") owner = hostOf(owner);
      if (!owner) continue;
      // Text taken out of flow below the owner is laid out against its containing block, so measure it there.
      for (let node = element; node && node !== owner; node = node.parentElement) {
        const position = getComputedStyle(node).position;
        if (position === "fixed") { owner = null; break; }
        if (position !== "absolute") continue;
        let block = node.parentElement;
        while (block && block !== document.body && getComputedStyle(block).position === "static") block = block.parentElement;
        owner = block && block !== document.body ? (hooked(block) ?? block) : null;
        break;
      }
      if (!owner) continue;
      // A clip anywhere up to the outer of the owner and its control cuts this text.
      const control = element.closest("[data-nse-control]") ?? owner;
      const limit = owner.contains(control) ? owner : control;
      const lines = inkLines(element);
      if (!lines.length) continue;
      for (const axis of ["x", "y"]) {
        let clipper = null;
        for (let node = element; node; node = node.parentElement) {
          const nodeStyle = getComputedStyle(node);
          if (scrollsAxis(nodeStyle, axis)) { clipper = "scroll"; break; }
          if (clips(nodeStyle, axis)) { clipper = node; break; }
          if (node === limit) break;
        }
        if (clipper === "scroll") continue;
        const box = clipper ? innerBox(clipper) : innerBox(owner);
        if (clipper) {
          // A collapsed box, a line clamp or text wholly outside its clip (a slide off to the side) is hidden on purpose.
          const [start, end] = axis === "x" ? ["left", "right"] : ["top", "bottom"];
          if (box[end] - box[start] <= 0) continue;
          const clamp = getComputedStyle(clipper).getPropertyValue("-webkit-line-clamp");
          if (axis === "y" && clamp && clamp !== "none") continue;
          if (!lines.some(line => line[end] > box[start] && line[start] < box[end])) continue;
        }
        const amount = overrun(lines, box, axis);
        // Glyphs may overhang a tight line box; visible text overflows only once a quarter of the font is out.
        const tolerance = !clipper && axis === "y" ? Math.max(1, parseFloat(style.fontSize) * 0.25) : 1;
        if (amount <= tolerance) continue;
        if (clipper && axis === "x" && (getComputedStyle(clipper).textOverflow === "ellipsis" || style.textOverflow === "ellipsis")) continue;
        const inBar = barOf(element);
        const rule = inBar ? "text.oversized" : clipper ? "text.clipped" : "text.overflow";
        const what = `"${textInfo(element).content}"`;
        const message = rule === "text.oversized"
          ? `${what} is ${Math.round(amount * 10) / 10}px too ${axis === "x" ? "wide" : "tall"} for its bar (${label(inBar)}).`
          : rule === "text.clipped"
            ? `${what} is cut off by ${Math.round(amount * 10) / 10}px ${axis === "x" ? "horizontally" : "vertically"} inside ${label(clipper)}.`
            : `${what} runs ${Math.round(amount * 10) / 10}px outside ${label(owner)} ${axis === "x" ? "horizontally" : "vertically"}.`;
        if (rules.has(rule)) add(rule, "error", element, message);
        break;
      }
    }
  }

  function layerRule(add, geometry) {
    const layers = new Set(geometry.layers ?? []);
    for (const element of document.querySelectorAll("[data-nse-part]")) {
      const part = element.getAttribute("data-nse-part");
      if (!layers.has(part) || !displayed(element)) continue;
      const style = getComputedStyle(element);
      if (style.position !== "absolute" && style.position !== "fixed") continue;
      const host = hostOf(element);
      if (!host) continue;
      const l = element.getBoundingClientRect(), h = host.getBoundingClientRect();
      if (l.width < h.width / 2 || l.height < h.height / 2) continue;
      const shifts = [
        ["x", l.left - h.left, l.right - h.right, h.width, ["left", "right"]],
        ["y", l.top - h.top, l.bottom - h.bottom, h.height, ["up", "down"]],
      ];
      for (const [, start, end, size, words] of shifts) {
        if (Math.sign(start) !== Math.sign(end) || Math.sign(start) === 0) continue;
        const shift = Math.min(Math.abs(start), Math.abs(end));
        const threshold = part === "shadow" ? Math.max(4, size * 0.1) : 2;
        if (shift >= threshold) add("layer.misaligned", "error", element, `The ${part} layer is shifted ${Math.round(shift * 10) / 10}px ${start < 0 ? words[0] : words[1]} from its ${label(host)}.`);
      }
    }
  }

  function containedRule(add, geometry) {
    for (const relation of geometry.contained ?? []) {
      for (const element of document.querySelectorAll(`[data-nse-part="${relation.part}"]`)) {
        if (!displayed(element)) continue;
        const control = element.closest("[data-nse-control]");
        if (!control) continue;
        const owner = control.getAttribute("data-nse-part") === relation.within ? control : control.querySelector(`[data-nse-part="${relation.within}"]`);
        if (!owner || owner === element) continue;
        const p = element.getBoundingClientRect(), o = owner.getBoundingClientRect();
        if (p.width === 0 && p.height === 0) continue;
        const horizontal = o.width >= o.height;
        const [start, end, oStart, oEnd] = horizontal ? [p.left, p.right, o.left, o.right] : [p.top, p.bottom, o.top, o.bottom];
        const out = relation.centre ? Math.max(oStart - (start + end) / 2, (start + end) / 2 - oEnd) : Math.max(oStart - start, end - oEnd);
        if (out > 1) add("part.escapes-owner", "error", element, `The ${relation.part} of ${label(control)} reaches ${Math.round(out * 10) / 10}px past its ${relation.within}.`);
      }
    }
  }

  const COLLAPSIBLE = new Set(["button", "segmented-control", "slider", "switch", "stepper", "pop-up-button", "text-field", "search-field", "secure-text-field", "level-indicator", "progress-indicator", "combo-box", "date-picker", "colour-well", "token-field"]);
  const INTERACTIVE = 'button, [role="button"], a[href], input:not([type="hidden"]), select, textarea, [role="tab"], [role="switch"], [role="slider"], [role="checkbox"], [role="radio"], [role="menuitem"]';
  function collapsedRule(add, touch, minimum) {
    for (const element of document.querySelectorAll("[data-nse-control]")) {
      if (!COLLAPSIBLE.has(element.getAttribute("data-nse-control")) || !displayed(element)) continue;
      if (getComputedStyle(element).display === "contents") continue;
      const box = element.getBoundingClientRect();
      if ((box.width <= 0 || box.height <= 0) && (element.children.length || (element.textContent ?? "").trim()))
        add("control.collapsed", "error", element, `${label(element)} has collapsed to ${Math.round(box.width)}×${Math.round(box.height)}.`);
    }
    if (!touch) return;
    for (const element of document.querySelectorAll(INTERACTIVE)) {
      if (!displayed(element) || element.disabled) continue;
      const box = element.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) continue;
      if (box.width < minimum || box.height < minimum)
        add("control.collapsed", "warning", element, `The touch target ${label(element)}${accessibleName(element) ? ` "${accessibleName(element)}"` : ""} is ${Math.round(box.width)}×${Math.round(box.height)}, under ${minimum}×${minimum}.`);
    }
  }

  // Content may sit under a top bar until scrolled back, or under a bottom bar until scrolled on; only what no scroll can free counts.
  function stuckUnder(element, bar) {
    if (scrollX) return false;
    const b = bar.getBoundingClientRect();
    const atBottom = b.top + b.height / 2 > innerHeight / 2;
    const scrollers = [];
    for (let node = element.parentElement; node; node = node.parentElement) {
      if (node.scrollLeft) return false;
      if (scrollsAxis(getComputedStyle(node), "y") && node.scrollHeight > node.clientHeight + 1) scrollers.push(node);
    }
    if (document.scrollingElement) scrollers.push(document.scrollingElement);
    return !scrollers.some(node => atBottom ? node.scrollTop + node.clientHeight < node.scrollHeight - 1 : node.scrollTop > 0);
  }
  function occludedRule(add) {
    const bars = [...document.querySelectorAll(BAR_SELECTOR)].filter(bar => {
      if (!displayed(bar, true)) return false;
      for (let node = bar; node; node = node.parentElement) { const position = getComputedStyle(node).position; if (position === "fixed" || position === "sticky") return true; }
      return false;
    });
    if (!bars.length) return;
    const covering = (x, y, element) => {
      const hit = document.elementFromPoint(x, y);
      if (!hit || element.contains(hit) || hit.contains(element)) return null;
      return bars.find(bar => bar.contains(hit) && !bar.contains(element)) ?? null;
    };
    for (const element of document.querySelectorAll(INTERACTIVE)) {
      if (!displayed(element) || barOf(element)) continue;
      const box = element.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0 || box.bottom < 0 || box.top > innerHeight) continue;
      const bar = covering(box.left + box.width / 2, box.top + box.height / 2, element);
      if (bar && stuckUnder(element, bar)) add("content.occluded", "error", element, `${label(element)}${accessibleName(element) ? ` "${accessibleName(element)}"` : ""} sits under ${label(bar)}.`);
    }
    // A sheet sliding out from under its title bar is there on purpose until the slide ends.
    const moving = document.getAnimations().filter(animation => animation.playState === "running").map(animation => animation.effect?.target).filter(Boolean);
    for (const sheet of document.querySelectorAll('[data-nse-part="sheet"]')) {
      if (!displayed(sheet) || moving.some(target => target.contains(sheet))) continue;
      const box = sheet.getBoundingClientRect();
      const bar = covering(box.left + box.width / 2, box.top + 2, sheet);
      if (bar && stuckUnder(sheet, bar)) add("content.occluded", "error", sheet, `The top edge of the sheet is under ${label(bar)}.`);
    }
  }

  function baselineRule(add, params) {
    if (!params?.selector || !params.pitch) return;
    const tolerance = params.tolerance ?? 1;
    for (const element of document.querySelectorAll(params.selector)) {
      const style = getComputedStyle(element);
      const top = element.getBoundingClientRect().top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop);
      const origin = params.origin ?? (params.originProperty ? parseFloat(style.getPropertyValue(params.originProperty)) : NaN);
      const texts = [element, ...element.querySelectorAll("*")].filter(node => ownText(node).length && displayed(node));
      const baselines = texts.flatMap(lineBaselines).sort((a, b) => a - b);
      if (!baselines.length) continue;
      const pitch = params.pitch;
      const offsets = baselines.map(baseline => {
        const phase = (((baseline - top - (Number.isFinite(origin) ? origin : 0)) % pitch) + pitch) % pitch;
        return phase > pitch / 2 ? phase - pitch : phase;
      });
      if (!Number.isFinite(origin)) {
        const spread = Math.max(...offsets) - Math.min(...offsets);
        if (spread > tolerance * 2) add("grid.baseline", "error", element, `Lines drift ${Math.round(spread * 10) / 10}px against a ${pitch}px ruling.`);
        continue;
      }
      const off = offsets.filter(offset => Math.abs(offset) > tolerance);
      if (!off.length) continue;
      const worst = off.reduce((a, b) => Math.abs(b) > Math.abs(a) ? b : a);
      add("grid.baseline", "error", element, `${off.length} of ${offsets.length} lines sit off the ruling, up to ${Math.round(Math.abs(worst) * 10) / 10}px ${worst > 0 ? "below" : "above"} it.`);
    }
  }

  // data-syncloudos-allow="rule: reason; rule: reason" on the element or an ancestor exempts it, with the reason kept.
  function allowanceFor(element, rule) {
    for (let holder = element.closest("[data-syncloudos-allow]"); holder; holder = holder.parentElement?.closest("[data-syncloudos-allow]") ?? null) {
      for (const entry of holder.getAttribute("data-syncloudos-allow").split(";")) {
        const [name, ...reason] = entry.split(":");
        if (name.trim() === rule) return reason.join(":").trim();
      }
    }
    return null;
  }

  agent.check = ({ rules: wanted, params = {}, geometry = {}, minimumHitTarget = 24, touch = false } = {}) => {
    const all = ["text.overflow", "text.clipped", "text.oversized", "text.min-font", "layer.misaligned", "part.escapes-owner", "control.collapsed", "content.occluded", "grid.baseline", "page.errors"];
    const rules = new Set(wanted?.length ? wanted : all);
    const findings = [], allowed = [];
    const add = (rule, severity, element, message) => {
      const reason = allowanceFor(element, rule);
      const entry = { rule, severity, message, element: where(element), rect: rectOf(element) };
      if (reason !== null) allowed.push({ ...entry, reason });
      else findings.push(entry);
    };
    textRules(add, rules);
    if (rules.has("layer.misaligned")) layerRule(add, geometry);
    if (rules.has("part.escapes-owner")) containedRule(add, geometry);
    if (rules.has("control.collapsed")) collapsedRule(add, touch, minimumHitTarget);
    if (rules.has("content.occluded")) occludedRule(add);
    if (rules.has("grid.baseline")) baselineRule(add, params["grid.baseline"]);
    // Each check reports the errors raised since the last one, so a fixed error stops being reported.
    if (rules.has("page.errors")) { for (const error of agent.errors()) findings.push({ rule: "page.errors", severity: "error", message: error }); agent.clearErrors(); }
    return { findings, allowed };
  };

  // ---- Trace recorder: frames from requestAnimationFrame, event-tracked animations (zero per-frame style recalc), and browser timing entries.
  const recordings = new Map();
  const MAX_TRACE_FRAMES = 12_000;
  const supported = type => (PerformanceObserver.supportedEntryTypes ?? []).includes(type);
  function describeAnimationTarget(target, name) {
    const hooks = target?.getAttribute ? [target.getAttribute("data-nse-control"), target.getAttribute("data-nse-part")].filter(Boolean).join(".") : "";
    const where = hooks || (target?.tagName ? target.tagName.toLowerCase() + (typeof target.className === "string" && target.className ? "." + target.className.trim().split(/\s+/u)[0] : "") : "document");
    return `${where}${name ? " " + name : ""}`;
  }
  agent.traceStart = name => {
    if (recordings.has(name)) throw new Error(`A trace named ${name} is already running.`);
    const startedAt = performance.now();
    const recording = {
      startedAt, frames: [], animations: new Map(), activeByEventKey: new Map(),
      longTasks: [], frameTiming: [], marks: [], layoutShift: 0, layoutShiftSources: [],
      resources: [], resourceTimings: [], observers: [], listeners: [], running: true,
    };
    // Snapshot already-running animations ONCE at start (never inside rAF, where getAnimations() forces synchronous style recalc).
    for (const animation of document.getAnimations?.() ?? []) {
      if (animation.playState !== "running") continue;
      recording.animations.set(animation, { label: describeAnimation(animation), start: startedAt, end: startedAt, open: true });
    }
    const listen = (eventType, handler) => {
      document.addEventListener(eventType, handler, { capture: true, passive: true });
      recording.listeners.push([eventType, handler]);
    };
    const onAnimStart = event => {
      const time = performance.now();
      const animName = event.animationName ?? event.propertyName ?? "";
      const key = `${describeAnimationTarget(event.target, animName)}#${recording.activeByEventKey.size}`;
      const record = { label: describeAnimationTarget(event.target, animName), start: time, end: time, open: true };
      recording.animations.set(key, record);
      const lookupKey = `${event.type.startsWith("transition") ? "t" : "a"}:${animName}`;
      let list = recording.activeByEventKey.get(event.target);
      if (!list) { list = new Map(); recording.activeByEventKey.set(event.target, list); }
      list.set(lookupKey, record);
    };
    const onAnimEnd = event => {
      const time = performance.now();
      const animName = event.animationName ?? event.propertyName ?? "";
      const lookupKey = `${event.type.startsWith("transition") ? "t" : "a"}:${animName}`;
      const record = recording.activeByEventKey.get(event.target)?.get(lookupKey);
      if (record) { record.end = time; record.open = false; recording.activeByEventKey.get(event.target).delete(lookupKey); }
    };
    listen("animationstart", onAnimStart);
    listen("animationend", onAnimEnd);
    listen("animationcancel", onAnimEnd);
    listen("transitionrun", onAnimStart);
    listen("transitionend", onAnimEnd);
    listen("transitioncancel", onAnimEnd);
    // The callback's own clock, not rAF's timestamp: that is the frame's scheduled start and hides a blocked thread.
    const tick = () => {
      if (!recording.running) return;
      if (recording.frames.length < MAX_TRACE_FRAMES) recording.frames.push(performance.now());
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const observe = (type, handle) => {
      if (!supported(type)) return;
      const observer = new PerformanceObserver(list => { for (const entry of list.getEntries()) if (entry.startTime >= recording.startedAt) handle(entry); });
      observer.observe({ type, buffered: true });
      recording.observers.push({ observer, handle });
    };
    observe("longtask", entry => recording.longTasks.push({ start: entry.startTime, duration: entry.duration }));
    observe("long-animation-frame", entry => recording.frameTiming.push({
      start: entry.startTime, duration: entry.duration, blocking: entry.blockingDuration,
      scripts: (entry.scripts ?? []).map(script => ({ source: script.sourceURL ? script.sourceURL.split("/").pop().split("?")[0] : "", function: script.sourceFunctionName || script.invoker || "", start: script.startTime, duration: script.duration })),
    }));
    observe("mark", entry => recording.marks.push({ name: entry.name, time: entry.startTime, detail: entry.detail ?? null }));
    observe("layout-shift", entry => {
      if (entry.hadRecentInput) return;
      recording.layoutShift += entry.value;
      if (recording.layoutShiftSources.length < 20) {
        const nodes = (entry.sources ?? []).map(source => source.node instanceof Element ? where(source.node) : null).filter(Boolean);
        if (nodes.length) recording.layoutShiftSources.push({ value: entry.value, time: entry.startTime, nodes });
      }
    });
    observe("resource", entry => {
      const url = entry.name.split("?")[0];
      recording.resources.push(url);
      if (recording.resourceTimings.length < 100) {
        recording.resourceTimings.push({ url, duration: Math.round(entry.duration * 10) / 10, transferSize: entry.transferSize ?? 0, initiatorType: entry.initiatorType ?? "" });
      }
    });
    recordings.set(name, recording);
    return { started: recording.startedAt, longTaskTiming: supported("longtask") };
  };
  agent.traceStop = name => {
    const recording = recordings.get(name);
    if (!recording) return null;
    recordings.delete(name);
    recording.running = false;
    const now = performance.now();
    for (const [eventType, handler] of recording.listeners) document.removeEventListener(eventType, handler, true);
    // Final one-shot snapshot for WAAPI animations started programmatically without CSS events.
    for (const animation of document.getAnimations?.() ?? []) {
      const label = describeAnimation(animation);
      const existing = recording.animations.get(animation);
      if (existing) { existing.end = now; existing.open = false; }
      else if (animation.playState === "running") {
        const start = typeof animation.startTime === "number" ? Math.max(recording.startedAt, animation.startTime) : recording.startedAt;
        recording.animations.set(animation, { label, start, end: now, open: false });
      }
    }
    for (const entry of recording.animations.values()) if (entry.open) { entry.end = now; entry.open = false; }
    // Drain buffered entries into their handlers BEFORE disconnecting so final bursts are never lost.
    for (const { observer, handle } of recording.observers) {
      for (const entry of observer.takeRecords?.() ?? []) if (entry.startTime >= recording.startedAt) handle(entry);
      observer.disconnect();
    }
    return {
      startedAt: recording.startedAt, stoppedAt: now, frames: recording.frames,
      animations: [...recording.animations.values()].map(({ label, start, end }) => ({ label, start, end })),
      longTasks: recording.longTasks, frameTiming: recording.frameTiming,
      marks: recording.marks, layoutShift: recording.layoutShift, layoutShiftSources: recording.layoutShiftSources,
      resources: [...new Set(recording.resources)].slice(0, 60), resourceTimings: recording.resourceTimings,
      longTaskTiming: supported("longtask"),
    };
  };

  agent.internal = { isVisible, accessibleName, rectOf, findAll, describe, textInfo, fontMetrics, lineBaselines, ownText, longTasks };

  window.__SCOS_MCP__ = agent;
})();
